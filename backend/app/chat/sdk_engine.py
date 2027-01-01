"""The real engine: the Claude Agent SDK driving the installed `claude` binary (ADR-30).

This is the only module that loads the SDK for work, and only inside functions (ADR-41), so the
backend boots and serves the V2 even when the package is missing or broken. (`availability`
also imports it, once, to report whether it is usable: ADR-41's check.)

Everything that reaches the command line was validated by `ChatSpec.validate_for_spawn()` first
(GHSA-h4mw-j7qp-8mwm: a value starting with `-` would become a flag of the CLI).
"""
from __future__ import annotations

import asyncio
import contextlib
import dataclasses
import importlib
import logging
import os
import signal
from collections import deque
from typing import Any, AsyncIterator

from . import browser, connectors, permissions
from .engine import (
    ChatProcess,
    ChatSpec,
    EngineCallbacks,
    EngineMessage,
    EngineUnavailable,
    PermissionContext,
    PermissionDecision,
    ResumeFailed,
    SpawnFailed,
)

logger = logging.getLogger(__name__)

CLOSE_TIMEOUT_SECONDS = 10.0
_STDERR_KEEP = 20
# Largest single JSON line the SDK reader accepts. Its 1 MB default is too small: one tool result
# carrying an image (base64) or a long file is several MB, and past the limit the reader dies with
# "JSON message exceeded maximum buffer size", ending the conversation.
MAX_MESSAGE_BYTES = 64 * 1024 * 1024
RESUME_REFUSED_MARK = "No conversation found"
EDIT_HOOK_MATCHER = "|".join(sorted(permissions.EDIT_GATED_TOOLS))
MODE_GATE_HOOK_MATCHER = "|".join(sorted(permissions.ACCEPT_EDITS_ASK_TOOLS | permissions.ALWAYS_ASK_TOOLS))
ACCEPT_EDITS = "acceptEdits"
# Set in the environment, this variable makes the CLI load Claude in Chrome with no flag; `--no-chrome` wins over it.
CHROME_ENV = "CLAUDE_CODE_ENABLE_CFC"


def load_sdk() -> Any:
    try:
        return importlib.import_module("claude_agent_sdk")
    except Exception as exc:  # noqa: BLE001 - a broken dependency can raise anything
        raise EngineUnavailable(f"{type(exc).__name__}: {exc}") from exc


def read_session_messages(claude_session_id: str, cwd: str) -> list:
    """The SDK's own transcript reader (G0.13), for the history import. Blocking: callers run
    it in a thread."""
    return load_sdk().get_session_messages(claude_session_id, directory=cwd)


class SessionRuleUpdate:
    """What the SDK serialises for one `updated_permissions` entry, in the form the CLI honours.

    The SDK only calls `to_dict()` on each entry (`PermissionUpdate` is a type annotation there),
    so this stands in for it. SDK 0.1.69 serialised a rule without content as
    `{"toolName": "Write", "ruleContent": null}` and the CLI ignores the whole update (observed
    live on 2.1.318: the tool asks again); the same rule without the key is honoured.
    The pinned SDK (0.2.189) leaves the key out on its own; this stays so the wire form the
    product relies on does not depend on the SDK version.
    """

    def __init__(self, update: dict):
        self._update = update

    def to_dict(self) -> dict:
        return {
            **self._update,
            "rules": [
                {key: value for key, value in rule.items() if not (key == "ruleContent" and value is None)}
                for rule in self._update.get("rules") or []
            ],
        }


def permission_result(sdk: Any, decision: PermissionDecision) -> Any:
    """The SDK's answer to `can_use_tool` for a decision of the chat."""
    if decision.behavior == "allow":
        updates = [SessionRuleUpdate(item) for item in decision.updated_permissions]
        return sdk.PermissionResultAllow(updated_input=decision.updated_input, updated_permissions=updates or None)
    return sdk.PermissionResultDeny(message=decision.message, interrupt=decision.interrupt)


def _safe_append(text: str | None) -> str | None:
    """The agent's own prompt goes to the CLI as `--append-system-prompt <text>`: a text that
    starts with a dash must not read as an option."""
    if not text:
        return None
    return "\n" + text if text.lstrip().startswith("-") else text


# -- SDK message -> EngineMessage --------------------------------------------------------------

_TASK_FIELDS = (
    "description", "task_type", "subagent_type", "status", "summary", "usage", "last_tool_name", "is_backgrounded",
)


def _usage(usage: Any) -> dict | None:
    if not isinstance(usage, dict):
        return None
    return {key: usage[key] for key in ("total_tokens", "tool_uses", "duration_ms") if isinstance(usage.get(key), int)}


def _task_message(event: str, message: Any, **fields: Any) -> EngineMessage:
    data = {"event": event, "task_id": message.task_id, "tool_use_id": getattr(message, "tool_use_id", None)}
    data.update({key: fields.get(key) for key in _TASK_FIELDS})
    return EngineMessage(kind="task", data=data)



class SdkTranslator:
    """Stateful only for the id of the main agent's message its stream of deltas belongs to.

    The CLI sends one `AssistantMessage` per content block of the same API message, so the id
    lasts until the main agent's next `message_start`."""

    def __init__(self) -> None:
        self._stream_message_id: str | None = None

    def translate(self, message: Any) -> list[EngineMessage]:
        handler = getattr(self, f"_{type(message).__name__}", None)
        return handler(message) if handler else self._other(message)

    def _other(self, message: Any) -> list[EngineMessage]:
        return [EngineMessage(kind="system_other", subtype=type(message).__name__)]

    def _SystemMessage(self, message: Any) -> list[EngineMessage]:
        data = message.data if isinstance(message.data, dict) else {}
        if message.subtype != "init":
            return [EngineMessage(kind="system_other", subtype=message.subtype)]
        return [EngineMessage(
            kind="init",
            session_id=data.get("session_id"),
            model=data.get("model"),
            data={
                "permission_mode": data.get("permissionMode"),
                "cwd": data.get("cwd"),
                "additional_directories": data.get("additional_directories") or [],
                "claude_code_version": data.get("claude_code_version"),
                "api_key_source": data.get("apiKeySource"),
                "mcp_servers": data.get("mcp_servers") or [],
                "tools": data.get("tools") or [],
                "slash_commands": data.get("slash_commands") or [],
            },
        )]

    def _StreamEvent(self, message: Any) -> list[EngineMessage]:
        event = message.event if isinstance(message.event, dict) else {}
        parent = message.parent_tool_use_id
        if event.get("type") == "message_start":
            if parent is None:
                self._stream_message_id = (event.get("message") or {}).get("id")
            return []
        delta = event.get("delta") or {}
        if event.get("type") == "content_block_delta" and delta.get("type") == "text_delta":
            return [EngineMessage(
                kind="text_delta", message_id=self._stream_message_id if parent is None else None,
                text=delta.get("text", ""), parent_tool_use_id=parent,
            )]
        return []

    def _AssistantMessage(self, message: Any) -> list[EngineMessage]:
        blocks: list[dict] = []
        for block in message.content or []:
            name = type(block).__name__
            if name == "TextBlock":
                blocks.append({"type": "text", "text": block.text})
            elif name == "ToolUseBlock":
                blocks.append({"type": "tool_use", "id": block.id, "name": block.name,
                               "input": block.input})
            elif name == "ThinkingBlock":
                blocks.append({"type": "thinking"})
        # `error` is the SDK's code for a turn the API refused (`rate_limit`, `billing_error`...): a code, no content.
        error = getattr(message, "error", None)
        return [EngineMessage(
            kind="assistant", message_id=getattr(message, "message_id", None),
            model=message.model, blocks=blocks, parent_tool_use_id=message.parent_tool_use_id,
            data={"error": str(error) if error is not None else None},
        )]

    def _UserMessage(self, message: Any) -> list[EngineMessage]:
        content = message.content
        parent = message.parent_tool_use_id
        if isinstance(content, str):
            return [EngineMessage(kind="user_text", text=content, parent_tool_use_id=parent)]
        results, texts = [], []
        for block in content or []:
            name = type(block).__name__
            if name == "ToolResultBlock":
                results.append({"tool_use_id": block.tool_use_id, "is_error": bool(block.is_error),
                                "content": block.content})
            elif name == "TextBlock":
                texts.append(block.text)
        if results:
            return [EngineMessage(kind="user_tool_result", results=results, parent_tool_use_id=parent)]
        return [EngineMessage(kind="user_text", text="\n".join(texts), parent_tool_use_id=parent)]

    def _ResultMessage(self, message: Any) -> list[EngineMessage]:
        return [EngineMessage(kind="result", data={
            "subtype": message.subtype,
            "is_error": message.is_error,
            "terminal_reason": getattr(message, "terminal_reason", None) or message.stop_reason,
            "cost_usd": message.total_cost_usd,
            "duration_ms": message.duration_ms,
            "num_turns": message.num_turns,
            "permission_denials": message.permission_denials or [],
            # The HTTP status of the failing API call (429, 529...) when the turn ended in an API error.
            "api_error_status": getattr(message, "api_error_status", None),
        })]

    # The task lifecycle (sub-agents, background shells...). Each class is a subclass of
    # `SystemMessage`; the dispatch is by exact class name, so a task message never reaches
    # `_SystemMessage`. What the real CLI sends is in 03b-provas-fase4.md (probe H-C).

    def _TaskStartedMessage(self, message: Any) -> list[EngineMessage]:
        data = message.data if isinstance(message.data, dict) else {}
        backgrounded = data.get("is_backgrounded")
        return [_task_message(
            "started", message, description=message.description, task_type=message.task_type,
            # Only in the raw frame: the criterion of a background task (S6). None when the frame does not say it: a
            # resumed task then keeps what its first start said (card 423).
            is_backgrounded=backgrounded if isinstance(backgrounded, bool) else None,
            subagent_type=data.get("subagent_type") if isinstance(data.get("subagent_type"), str) else None,
        )]

    def _TaskProgressMessage(self, message: Any) -> list[EngineMessage]:
        return [_task_message(
            "progress", message, description=message.description, usage=_usage(message.usage),
            last_tool_name=message.last_tool_name,
        )]

    def _TaskNotificationMessage(self, message: Any) -> list[EngineMessage]:
        # `output_file` is a local path under the user's profile: it never leaves the engine.
        return [_task_message(
            "notification", message, status=message.status, summary=message.summary,
            usage=_usage(message.usage),
        )]

    def _TaskUpdatedMessage(self, message: Any) -> list[EngineMessage]:
        patch = message.patch if isinstance(message.patch, dict) else {}
        return [_task_message("updated", message, status=message.status or patch.get("status"))]

    def _RateLimitEvent(self, message: Any) -> list[EngineMessage]:
        data = dataclasses.asdict(message) if dataclasses.is_dataclass(message) else {}
        return [EngineMessage(kind="rate_limit", data=data)]


# -- the process ---------------------------------------------------------------------------------


def _client_pid(client: Any) -> int | None:
    process = getattr(getattr(client, "_transport", None), "_process", None)
    pid = getattr(process, "pid", None)
    return pid if isinstance(pid, int) else None


class SdkProcess:
    def __init__(self, client: Any):
        self._client = client
        self._translator = SdkTranslator()
        self.pid: int | None = _client_pid(client)

    async def query(self, text: str) -> None:
        await self._client.query(text)

    async def interrupt(self) -> None:
        await self._client.interrupt()

    async def set_model(self, alias: str) -> None:
        await self._client.set_model(alias)

    async def set_permission_mode(self, mode: str) -> None:
        # `mode` is the product's; the CLI hears the mode it runs in (never one outside its three).
        await self._client.set_permission_mode(permissions.cli_permission_mode(mode))

    async def get_mcp_status(self) -> dict:
        return await self._client.get_mcp_status()

    async def get_server_info(self) -> dict:
        return await self._client.get_server_info() or {}

    async def messages(self) -> AsyncIterator[EngineMessage]:
        async for message in self._client.receive_messages():
            for translated in self._translator.translate(message):
                yield translated

    async def close(self) -> None:
        try:
            await asyncio.wait_for(self._client.disconnect(), CLOSE_TIMEOUT_SECONDS)
        except (asyncio.TimeoutError, Exception) as exc:  # noqa: BLE001 - closing must finish
            logger.warning("chat: disconnect did not finish cleanly (%s); killing the process", type(exc).__name__)
            self._kill()

    def _kill(self) -> None:
        if self.pid is None:
            return
        with contextlib.suppress(OSError, ProcessLookupError):
            os.kill(self.pid, signal.SIGTERM)


# -- the engine ----------------------------------------------------------------------------------


class AgentSdkEngine:
    async def spawn(self, spec: ChatSpec, callbacks: EngineCallbacks) -> ChatProcess:
        spec.validate_for_spawn()

        sdk = load_sdk()
        stderr_lines: deque[str] = deque(maxlen=_STDERR_KEEP)

        def on_stderr(line: str) -> None:
            stderr_lines.append(line)
            callbacks.on_stderr(line)

        client = sdk.ClaudeSDKClient(self._build_options(sdk, spec, callbacks, on_stderr))
        try:
            await asyncio.wait_for(client.connect(), spec.connect_timeout)
        except asyncio.CancelledError:
            await self._abandon(client)
            raise
        except Exception as exc:  # noqa: BLE001 - mapped below
            await self._abandon(client)
            raise self._connect_error(sdk, spec, exc, list(stderr_lines)) from exc
        return SdkProcess(client)

    @staticmethod
    async def _abandon(client: Any) -> None:
        with contextlib.suppress(Exception):
            await asyncio.wait_for(client.disconnect(), CLOSE_TIMEOUT_SECONDS)

    @staticmethod
    def _connect_error(sdk: Any, spec: ChatSpec, exc: Exception, stderr: list[str]) -> Exception:
        tail = " | ".join(stderr)[-300:]
        detail = f"{type(exc).__name__}: {exc}"
        if tail:
            detail += f" ({tail})"
        if spec.resume:
            # The refused `resume` only shows in stderr (G0.6); any failed connect that was
            # asked to pick a conversation up is a failed resume.
            if any(RESUME_REFUSED_MARK in line for line in stderr):
                detail = f"{RESUME_REFUSED_MARK} with session ID {spec.resume}"
            return ResumeFailed(detail)
        if isinstance(exc, asyncio.TimeoutError):
            return SpawnFailed("process_error", f"connect timed out after {spec.connect_timeout:g}s")
        if isinstance(exc, sdk.CLINotFoundError):
            return SpawnFailed("cli_not_found", detail)
        return SpawnFailed("process_error", detail)

    @staticmethod
    def _build_options(sdk: Any, spec: ChatSpec, callbacks: EngineCallbacks, on_stderr) -> Any:
        mechanism = connectors.spawn_options(spec.connector_policy)
        # Ours last: an agent's own env must never switch the connectors back on.
        env = {**spec.env, **mechanism.env}
        # Defensive (G0.12/CT22): harmless where transcripts are written anyway, and it
        # protects a backend started from inside a Claude Code session.
        env.setdefault("CLAUDE_CODE_CHILD_SESSION", "")

        system_prompt: dict[str, Any] = {"type": "preset", "preset": "claude_code"}
        append = _safe_append(spec.system_prompt_append)
        if append:
            system_prompt["append"] = append

        async def can_use_tool(tool_name: str, tool_input: dict, context: Any):
            suggestions = [
                item.to_dict() if hasattr(item, "to_dict") else dict(item)
                for item in getattr(context, "suggestions", None) or []
            ]
            decision = await callbacks.can_use_tool(
                tool_name, tool_input,
                PermissionContext(tool_use_id=getattr(context, "tool_use_id", None),
                                  suggestions=suggestions,
                                  agent_id=getattr(context, "agent_id", None),
                                  decision_reason=getattr(context, "decision_reason", None),
                                  blocked_path=getattr(context, "blocked_path", None)),
            )
            return permission_result(sdk, decision)

        async def stop_hook(input_data: dict, tool_use_id: str | None, context: Any) -> dict:
            await callbacks.on_stop(dict(input_data))
            return {}

        async def connector_gate(input_data: dict, tool_use_id: str | None, context: Any) -> dict:
            verdict = callbacks.connector_gate(str(input_data.get("tool_name", "")))
            if verdict is None:
                return {}
            return {"hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": verdict,
                "permissionDecisionReason": "claude.ai connector tools need an explicit allowlist and approval",
            }}

        def ask(reason: str) -> dict:
            # `reason` is one of `permissions.GATE_REASONS`; the CLI hands it to `can_use_tool` as
            # `decision_reason`, and the runtime turns it into the text of the card.
            return {"hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "ask",
                "permissionDecisionReason": reason,
            }}

        # One gate for every file-editing tool: matchers of the same event run in parallel, so two
        # gates could not agree on which reason wins. A hook that raises or times out blocks the
        # tool (`on_failure="block"`): a gate that fails open would let the edit through silently.
        async def edit_gate(input_data: dict, tool_use_id: str | None, context: Any) -> dict:
            tool_name = str(input_data.get("tool_name", ""))
            # "Allow everything": no opinion (`{}`, not "allow"), so the user's own deny rules still hold; whatever the
            # CLI then asks, `can_use_tool` approves under the same rule. Read before any path is resolved.
            if permissions.full_access_allows(callbacks.current_permission_mode(), tool_name):
                return {}
            # Off the event loop: resolving a path on a share that does not answer blocks for tens of seconds.
            reason = await permissions.edit_gate_reason_off_loop(
                tool_name, input_data.get("tool_input"), spec.cwd, spec.add_dirs
            )
            return {} if reason is None else ask(reason)

        # Two kinds of tool that walk around the edit gate, one gate for both (the matchers of an event run in
        # parallel). The shells: the "accept edits" mode approves some commands that write on its own (proved on the
        # real CLI, see 03b-provas-fase2.md), so in that mode every shell call asks; the stricter of the runtime's mode
        # and the CLI's own wins. The worktree pair, the schedulers, `SendMessage` and `DesignSync`: they act outside
        # the edit gate in every mode, so they ask on every call. "Allow everything" lets all of them through: it reads
        # the runtime's mode alone, first, since the CLI reports "acceptEdits" in that mode.
        async def mode_gate(input_data: dict, tool_use_id: str | None, context: Any) -> dict:
            tool_name = str(input_data.get("tool_name", ""))
            if permissions.full_access_allows(callbacks.current_permission_mode(), tool_name):
                return {}
            if tool_name in permissions.ALWAYS_ASK_TOOLS:
                return ask(permissions.REASON_PROTECTED_TOOL)
            modes = (callbacks.current_permission_mode(), input_data.get("permission_mode"))
            return ask(permissions.REASON_SHELL) if ACCEPT_EDITS in modes else {}

        # Automation chat (ADR-AUT-01): ONE catch-all gate decides every tool call with the runtime's verdict, in
        # place of the gates of a supervised chat (matchers of an event run in parallel, and nobody is there to answer an
        # "ask"). It returns "deny" or no opinion, never "allow" (the user's own deny rules still hold).
        async def unattended_gate(input_data: dict, tool_use_id: str | None, context: Any) -> dict:
            behavior, reason = await callbacks.unattended_gate(
                str(input_data.get("tool_name", "")), input_data.get("tool_input"), input_data.get("agent_id"),
            )
            if behavior == "allow":
                return {}
            return {"hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "deny",
                "permissionDecisionReason": reason or permissions.REASON_UNKNOWN_TOOL,
            }}

        # Every browser tool (card 349). Registered even with `spec.chrome` off, when the verdict is always "deny". Only an
        # exact "pass" is no opinion; the runtime reads the same rule again in `can_use_tool`.
        async def browser_gate(input_data: dict, tool_use_id: str | None, context: Any) -> dict:
            verdict, reason = callbacks.browser_gate(
                str(input_data.get("tool_name", "")), input_data.get("tool_input"), input_data.get("agent_id"),
                input_data.get("permission_mode"), tool_use_id or input_data.get("tool_use_id"),
            )
            if verdict == browser.PASS:
                return {}
            if verdict == browser.ASK:
                return ask(reason or permissions.REASON_BROWSER)
            return {"hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "deny",
                "permissionDecisionReason": reason or "This browser tool is not allowed.",
            }}

        async def browser_result(input_data: dict, tool_use_id: str | None, context: Any) -> dict:
            text = callbacks.browser_result(
                str(input_data.get("tool_name", "")), input_data.get("tool_input"), input_data.get("tool_response"),
            )
            if not text:
                return {}
            return {"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": text}}

        async def browser_failure(input_data: dict, tool_use_id: str | None, context: Any) -> dict:
            callbacks.browser_failure(str(input_data.get("tool_name", "")))
            return {}

        hooks: dict[str, list] = {"Stop": [sdk.HookMatcher(hooks=[stop_hook])]}
        if spec.unattended is not None:
            if callbacks.unattended_gate is None:
                raise SpawnFailed("process_error", "an unattended chat needs its gate")
            hooks["PreToolUse"] = [sdk.HookMatcher(matcher=None, hooks=[unattended_gate], on_failure="block")]
        else:
            hooks["PreToolUse"] = [
                sdk.HookMatcher(matcher=connectors.CLAUDEAI_HOOK_MATCHER, hooks=[connector_gate]),
                sdk.HookMatcher(matcher=EDIT_HOOK_MATCHER, hooks=[edit_gate], on_failure="block"),
                sdk.HookMatcher(matcher=MODE_GATE_HOOK_MATCHER, hooks=[mode_gate], on_failure="block"),
                sdk.HookMatcher(matcher=browser.HOOK_MATCHER, hooks=[browser_gate], on_failure="block"),
            ]
            # One matcher per exact name: the form proved on the real CLI.
            hooks["PostToolUse"] = [
                sdk.HookMatcher(matcher=name, hooks=[browser_result]) for name in (browser.LIST_TOOL, browser.SELECT_TOOL)
            ]
            hooks["PostToolUseFailure"] = [sdk.HookMatcher(matcher=browser.HOOK_MATCHER, hooks=[browser_failure])]

        kwargs: dict[str, Any] = dict(
            cli_path=spec.cli_path,
            cwd=spec.cwd,
            add_dirs=list(spec.add_dirs),
            env=env,
            model=spec.model,
            permission_mode=permissions.cli_permission_mode(spec.permission_mode),
            system_prompt=system_prompt,
            setting_sources=list(spec.setting_sources),
            include_partial_messages=spec.include_partial_messages,
            mcp_servers=dict(spec.mcp_servers),
            can_use_tool=can_use_tool,
            hooks=hooks,
            stderr=on_stderr,
            max_buffer_size=MAX_MESSAGE_BYTES,
        )
        if spec.resume:
            kwargs["resume"] = spec.resume
        if spec.session_id:
            kwargs["session_id"] = spec.session_id
        if mechanism.settings_json:
            kwargs["settings"] = mechanism.settings_json
        if mechanism.disallowed_tools:
            kwargs["disallowed_tools"] = list(mechanism.disallowed_tools)
        extra_args: dict[str, str | None] = {}
        if spec.strict_mcp:
            extra_args["strict-mcp-config"] = None
        if spec.chrome:
            extra_args["chrome"] = None
        elif CHROME_ENV in {**os.environ, **env}:
            extra_args["no-chrome"] = None
        if extra_args:
            kwargs["extra_args"] = extra_args
        return sdk.ClaudeAgentOptions(**kwargs)
