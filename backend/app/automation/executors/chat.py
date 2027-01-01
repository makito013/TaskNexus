"""`ChatExecutor` (claude): a run is a V3 chat opened without a person (ADR-AUT-01) and watched by its observer.

The run ends when the chat is *settled* (turn ended, queue empty, no background task or shell), not at the first
`turn.ended`. Failure is decided by `is_error` and `api_error_status` of the final result, never by `assistant_error`
alone (it keeps the last error of the turn even when the turn recovered).
"""
from __future__ import annotations

import logging
import os
from typing import Any, Callable

from ...chat import normalizer
from ...chat.agents import expanded_env
from ...chat.engine import UnattendedPolicy
from ...chat.errors import ChatError, public_detail
from ...chat.runtime import MAX_SEND_CHARS
from .. import capabilities, catalog
from ..retry_policy import CONVERSATION_BUSY, RESUME_FAILED
from .base import (
    AttemptSpec, CapabilityUnavailable, Closed, ExecutorCapabilities, Failed, PreflightError, RateLimited, RunWarning,
    Sink, StartError, TurnEnded,
)

logger = logging.getLogger(__name__)

# What `create_unattended` can raise, in the codes of the runs. `capacity_exceeded` is a retry, not a failure.
_PREFLIGHT_CODES = {
    "model_not_allowed": "model_not_allowed", "agent_not_found": "agent_unavailable",
    "agent_not_chat_capable": "agent_unavailable", "project_not_found": "folder_unavailable",
    "first_message_too_long": "prompt_too_long", "invalid_frame": "command_not_dispatchable",
}
# What `resume_unattended` raises when the conversation itself could not go on: the runner decides what follows.
_RESUME_CODES = frozenset({"resume_unavailable", RESUME_FAILED, CONVERSATION_BUSY})
# A refusal of the API that says nothing about the conversation: the credential (contingency C11) or the limit.
_NOT_A_REJECTION = frozenset({401, 403, 429})


class _Observer:
    """Translates what the chat reports into events of the contract. Called from the runtime's own task: it only
    puts in the sink."""

    def __init__(self, sink: Sink, resumed: bool = False):
        self._sink = sink
        self._resumed = resumed  # the attempt goes on in the conversation of an earlier one
        self._resets_at: float | None = None
        self.generation = 0  # the turn the next events belong to: 1 once the custom text was sent

    def on_settled(self, summary: dict) -> None:
        status = summary.get("api_error_status")
        http_error = isinstance(status, int) and not isinstance(status, bool) and status >= 400
        if summary.get("is_error") or http_error:
            if status == 429:
                self._sink(RateLimited(resets_at=self._resets_at, detail="api_error_status=429", generation=self.generation))
            else:
                subtype = summary.get("subtype") or "error"
                self._sink(Failed(
                    kind="resume_rejected" if self._conversation_refused(status, summary) else "turn_failed", detail=f"subtype={public_detail(subtype)[:60]}",
                    api_error_status=status if http_error else None, generation=self.generation,
                ))
            return
        denials = tuple(str(name) for name in summary.get("permission_denials") or [])
        self._sink(TurnEnded(outcome="warnings" if denials else "ok", denials=denials, generation=self.generation))

    def _conversation_refused(self, status: Any, summary: dict) -> bool:
        """The API refused the request before any work of the resumed turn: what it refuses is the history the
        conversation carries, and it would refuse it again."""
        return (
            self._resumed and self.generation == 0 and isinstance(status, int) and 400 <= status < 500
            and status not in _NOT_A_REJECTION and not summary.get("worked")
        )

    def on_live_event(self, kind: str, payload: dict) -> None:
        if kind != "rate_limit":
            return
        rejected, resets_at = normalizer.rate_limit_rejection(payload)
        if rejected:
            self._resets_at = resets_at
            self._sink(RateLimited(resets_at=resets_at, detail="rate_limit rejected", generation=self.generation))

    def on_closed(self, reason: str) -> None:
        self._sink(Closed(exit_code=None, generation=self.generation))


class ChatHandle:
    def __init__(self, service, key: str, observer: _Observer | None = None):
        self._service = service
        self._observer = observer
        self.refs = {"chat_session_key": key}

    async def send(self, text: str) -> int:
        """The custom text of "Ao finalizar" as a second turn of the same chat, under the same policy (contract C11).
        The observer marks what comes next as generation 1 BEFORE the text is posted, so the settle of this turn is
        never taken for the main one. Raises what the chat refuses (`ChatError`)."""
        if self._observer is None:
            raise CapabilityUnavailable("this chat has no observer for a second turn")
        self._observer.generation = 1
        await self._service.send_unattended_followup(self.refs["chat_session_key"], text)
        return 1

    def quiesce(self) -> None:
        """Nothing to stop: a chat has no watcher of its own between two turns."""

    async def cancel(self, reason: str) -> None:
        # Not `interrupt` nor `close`: both are refused while the run is active. `end_unattended` takes the policy
        # off, closes the process and returns the row to `default`.
        await self._service.end_unattended(self.refs["chat_session_key"], reason)

    async def close(self) -> None:
        await self._service.end_unattended(self.refs["chat_session_key"], "run_finished")


class ChatExecutor:
    agent_kind = "claude"

    def __init__(self, *, chat_service, get_agent: Callable[[str], Any]):
        self._service = chat_service
        self._get_agent = get_agent

    def capabilities(self) -> ExecutorCapabilities:
        return capabilities.CAPABILITIES["claude"]

    def has_capacity(self) -> bool:
        return self._service.manager.can_reserve()

    async def preflight(self, spec: AttemptSpec) -> tuple[RunWarning, ...]:
        """Nothing is created: the model, the size of the prompt and (for a slash command) the command itself, in the
        folders of the run (contract C19.7). A command the app does not run is refused; a name no command of these
        folders has goes on as plain text with a `slash_command_unknown` warning (C20)."""
        if spec.model and not await self._service.chat_store.model_enabled(spec.model):
            raise PreflightError("model_not_allowed", "the model is not in the catalog")
        if spec.prompt is None or len(spec.prompt) > MAX_SEND_CHARS:
            raise PreflightError("prompt_too_long", f"the prompt is at most {MAX_SEND_CHARS} characters")
        if not spec.prompt.startswith("/"):
            return ()
        available = await self.commands(spec.cwd, list(spec.add_dirs), spec.agent_id)
        verdict = catalog.classify_slash_command(spec.prompt, available)
        if verdict == "not_dispatchable":
            raise PreflightError("command_not_dispatchable", f"/{catalog.slash_name(spec.prompt)} is not a command the app runs")
        if verdict == "unknown":
            return ({"code": "slash_command_unknown", "command": catalog.slash_name(spec.prompt)[:64]},)
        return ()

    async def commands(self, cwd: str, add_dirs: list[str], agent_id: str) -> list[dict]:
        """The commands a conversation of this agent would offer in these folders (no conversation needed)."""
        return await self._service.catalog.for_folders(cwd, add_dirs, self._config_dir(agent_id))

    def _config_dir(self, agent_id: str) -> str | None:
        """The `CLAUDE_CONFIG_DIR` of the agent, expanded like the PTY does (`%VAR%`, `~`): the commands of the run
        are the ones of that profile, not of the user's default one."""
        value = expanded_env(self._get_agent(agent_id)).get("CLAUDE_CONFIG_DIR")
        return os.path.expanduser(value) if value else None

    async def start(self, spec: AttemptSpec, sink: Sink) -> ChatHandle:
        policy = UnattendedPolicy(
            mode=spec.policy["mode"], allowed_tools=tuple(spec.policy["allowed_tools"]), run_id=spec.run_id,
        )
        observer = _Observer(sink, resumed=spec.resume_session_key is not None)
        try:
            if spec.resume_session_key is not None:
                key = await self._service.resume_unattended(
                    spec.resume_session_key, model=spec.model, policy=policy, run_id=spec.run_id,
                    original_message=spec.prompt, last_ended_at=spec.resume_ended_at, observer=observer,
                )
            else:
                key = await self._service.create_unattended(
                    project_ref=spec.project_ref, agent_id=spec.agent_id, model=spec.model, policy=policy,
                    run_id=spec.run_id, first_message=spec.prompt, observer=observer,
                    title=spec.title,
                )
        except ChatError as exc:
            if spec.resume_session_key is not None and exc.code in _RESUME_CODES:
                raise StartError(exc.code, public_detail(exc.message)) from None
            if exc.code == "capacity_exceeded":
                raise StartError("capacity", "no free slot for a conversation", retry_later=True) from None
            if exc.code in _PREFLIGHT_CODES:
                raise PreflightError(_PREFLIGHT_CODES[exc.code], public_detail(exc.message)) from None
            raise StartError("spawn_failed", public_detail(exc.message), session_key=getattr(exc, "session_key", None)) from None
        except Exception as exc:  # noqa: BLE001 - the chat could not be opened
            logger.warning("automation run %s: opening the chat failed (%s)", spec.run_id, type(exc).__name__)
            raise StartError("spawn_failed", type(exc).__name__, session_key=getattr(exc, "session_key", None)) from None
        return ChatHandle(self._service, key, observer)

    async def conversation_busy(self, session_key: str) -> bool:
        return await self._service.conversation_busy(session_key)

    async def reconcile(self, attempt: dict) -> None:
        key = attempt.get("chat_session_key")
        if key:
            await self._service.end_unattended(key, "server_restart")

    def shutdown(self) -> None:
        self._service.detach_observers()
