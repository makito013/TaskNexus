"""`ChatService`: what `main.py` injects (stores, project/agent resolution, the PTY side) and
what `api.py` calls. The `chat` package never imports `main` (the dependencies come in
through the constructor), and it never imports the SDK (`sdk_engine` does, lazily).
"""
from __future__ import annotations

import asyncio
import logging
import os
import secrets
import time
import uuid
from dataclasses import replace
from pathlib import Path
from typing import Any, Awaitable, Callable, Protocol

from ..background_notice import with_keep_running_instruction
from . import availability, browser, commands, naming, permissions, sdk_engine
from .agents import NOT_CHAT_CAPABLE_MESSAGE, expanded_env, require_chat_capable
from .config import ChatConfig
from .connector_admin import ConnectorAdmin
from .engine import (
    ALLOWED_PERMISSION_MODES,
    CREATION_PERMISSION_MODES,
    ChatEngine,
    ChatSpec,
    ConnectorPolicy,
    EngineUnavailable,
    ResumeFailed,
    SpawnFailed,
    StartCancelled,
    UnattendedPolicy,
    is_valid_model,
    is_valid_session_id,
)
from .engine_switch import EngineSwitcher
from .errors import ChatCommandError, ChatError, public_detail, public_last_error
from .external_session import ExternalSession, ExternalSessionProbe
from .hub import Reader, SessionHub
from .manager import ChatManager, ClosedWhileStarting
from .runtime import MAX_SEND_CHARS, ChatRuntime, InitInfo, RuntimeHooks
from .store import ChatStore

logger = logging.getLogger(__name__)

_BASE36 = "0123456789abcdefghijklmnopqrstuvwxyz"
RESOLVE_TIMEOUT_SECONDS = 15.0
AUTOMATION_ORIGIN = "automation"
# In the environment of the CLI of every automation chat, for as long as the chat exists: whoever looks at the process
# from outside (a hook of the CLI, a tool that resumes stopped conversations) can tell that the product owns it.
AUTOMATION_RUN_ENV = "TASKNEXUS_AUTOMATION_RUN_ID"
# Shown in the chat as the message that resumes the run, so it is in the language of the product.
RESUME_MESSAGE = (
    "Mensagem automática do TaskNexus: esta automação foi interrompida e está sendo retomada neste chat. Antes de agir, "
    "confira o que já foi feito (arquivos, comandos, commits e cards) e não repita. Um comando iniciado antes da "
    "interrupção pode ainda estar rodando, mesmo que apareça como parado: verifique antes de repeti-lo. Leve em conta "
    "o que a pessoa tiver escrito aqui enquanto isso. Depois siga o pedido original até o fim. Se tudo já estiver feito, "
    "apenas resuma o resultado."
)
# Waits between the looks for the title the CLI writes for a new conversation (30 s in all).
AI_TITLE_DELAYS = (1, 2, 3, 5, 9, 10)
# The Stop hook of a terminal never waits longer than this for its transcript.
TERMINAL_TITLE_READ_SECONDS = 2.0


def _automation_fields(row: dict) -> dict:
    """Additive keys of `session.state` and of the lists: the run that opened the chat and, while it is active, the
    mode of its policy (never the list of tools)."""
    policy = row.get("unattended_policy")
    return {
        "automation_run_id": row.get("automation_run_id"),
        "unattended": {"mode": policy.get("mode")} if isinstance(policy, dict) else None,
    }


# The tools that start a sub-agent (`SPAWNING_TOOLS` of the frontend's chatEvents.js).
SPAWNING_TOOLS = frozenset({"Agent", "Task"})


def is_subagent_detail(event: dict, parents: set[str]) -> bool:
    """Whether a logged event is a tool call or a tool result of one of these sub-agents. Closed list (card 423):
    its lifecycle, its approvals and everything else always go in a replay. So does a call that starts another
    sub-agent: that one may still be running, and only the call says its type and that it is in the background when
    its start does not."""
    payload = event["payload"]
    if payload.get("parent_tool_use_id") not in parents:
        return False
    if event["kind"] == "message.assistant":
        return not any(
            block.get("type") == "tool_use" and block.get("name") in SPAWNING_TOOLS
            for block in payload.get("blocks") or []
        )
    return event["kind"] == "tool.result"


class UnattendedObserver(Protocol):
    """Who listens to an automation chat (the runner's executor). Called from the runtime's owner task: each
    method only queues, never waits (contract C2)."""

    def on_settled(self, summary: dict) -> None: ...

    def on_live_event(self, kind: str, payload: dict) -> None: ...

    def on_closed(self, reason: str) -> None: ...


class ChatService:
    def __init__(
        self,
        *,
        store,
        chat_store: ChatStore,
        manager: ChatManager,
        engine_factory: Callable[[], ChatEngine],
        cli_resolver: availability.CliResolver,
        resolve_project: Callable[[str, str], tuple[str, list[str], list[str]]],
        resolve_agent: Callable[[str, str | None], Any],
        agent_exists: Callable[[str], bool],
        escritorio_mcp_servers: Callable[[str], dict],
        session_lock: Callable[[str], Any],
        pty_is_alive: Callable[[str], bool],
        pty_evict: Callable[[str], Awaitable[None]],
        # (key, kind): kind is the attention kind, "finished" | "question" (card 95).
        mark_needs_attention: Callable[[str, str], Awaitable[None]],
        dispatch_push: Callable[[str, str], Awaitable[Any]],
        ack: Callable[[str], Awaitable[None]],
        sdk_status: Callable[[], availability.SdkStatus] = availability.sdk_status,
        config: ChatConfig | None = None,
        history_reader: Callable[[str, str], list] = sdk_engine.read_session_messages,
        command_catalog: commands.CommandCatalog | None = None,
    ):
        self.store = store
        self.chat_store = chat_store
        self.manager = manager
        self.engine_factory = engine_factory
        self.cli_resolver = cli_resolver
        self.resolve_project = resolve_project
        self.resolve_agent = resolve_agent
        self.agent_exists = agent_exists
        self.escritorio_mcp_servers = escritorio_mcp_servers
        self.session_lock = session_lock
        self.pty_is_alive = pty_is_alive
        self.pty_evict = pty_evict
        self.mark_needs_attention = mark_needs_attention
        self.dispatch_push = dispatch_push
        self.ack = ack
        self.sdk_status = sdk_status
        self.config = config or ChatConfig()
        self.history_reader = history_reader
        self.catalog = command_catalog or commands.CommandCatalog(chat_store, Path.home())
        self.external_sessions = ExternalSessionProbe()
        self._hubs: dict[str, SessionHub] = {}
        self._background: set[asyncio.Task] = set()
        # Automatic names (card 413), swappable like `engine_factory`. Their tasks are kept apart: shutdown cancels only them.
        self.transcript_reader = naming.read_transcript
        self.title_delays = AI_TITLE_DELAYS
        self.terminal_read_timeout = TERMINAL_TITLE_READ_SECONDS
        self._naming_tasks: set[asyncio.Task] = set()
        # The listener of each automation chat while its run is active (in memory: a restart ends every run).
        self._observers: dict[str, UnattendedObserver] = {}
        self._hooks = RuntimeHooks(
            on_stop=self.on_stop,
            on_permission_pending=self.on_permission_pending,
            on_all_decided=self.ack,
            on_session_id_changed=self.on_session_id_changed,
            on_closed=self._on_runtime_closed,
            state_payload=self.state_payload,
            on_init=self.on_init,
            on_settled=self._on_settled,
            on_live_event=self._on_live_event,
        )
        # The collaborators read the injected callables when they run, not when they are built:
        # tests and `main.py` swap these attributes on the instance after construction.
        self._connector_admin = ConnectorAdmin(
            chat_store=chat_store, manager=manager, config=self.config,
            agent_exists=lambda agent_id: self.agent_exists(agent_id),
            resolve_agent=lambda ref, agent_id: self.resolve_agent(ref, agent_id),
            engine_factory=lambda: self.engine_factory(),
            resolve_cli=self._resolve_cli, require_sdk=self._require_sdk,
        )
        self._engine_switcher = EngineSwitcher(
            store=store, chat_store=chat_store, manager=manager,
            session_lock=lambda key: self.session_lock(key),
            resolve_agent=lambda ref, agent_id: self.resolve_agent(ref, agent_id),
            resolve_project=lambda ref, agent_id: self.resolve_project(ref, agent_id),
            pty_evict=lambda key: self.pty_evict(key),
            history_reader=lambda claude_id, cwd: self.history_reader(claude_id, cwd),
            hub=self.hub, require_sdk=self._require_sdk,
            refuse_during_run=lambda key: self._refuse_during_run(key),
        )

    # -- small helpers ----------------------------------------------------------------------------

    def hub(self, session_key: str) -> SessionHub:
        hub = self._hubs.get(session_key)
        if hub is None:
            hub = self._hubs[session_key] = SessionHub(session_key, self.chat_store)
        return hub

    def _spawn_task(self, coro) -> asyncio.Task:
        task = asyncio.ensure_future(coro)
        self._background.add(task)
        task.add_done_callback(self._background.discard)
        return task

    def _on_runtime_closed(self, session_key: str, runtime: ChatRuntime) -> None:
        self.manager.forget(session_key, runtime)
        observer = self._observers.get(session_key)
        if observer is not None:
            self._tell(session_key, observer.on_closed, runtime.closing_reason or "process_exit")

    def _on_settled(self, session_key: str, summary: dict) -> None:
        observer = self._observers.get(session_key)
        if observer is not None:
            self._tell(session_key, observer.on_settled, summary)

    def _on_live_event(self, session_key: str, kind: str, payload: dict) -> None:
        observer = self._observers.get(session_key)
        if observer is not None:
            self._tell(session_key, observer.on_live_event, kind, payload)

    @staticmethod
    def _tell(session_key: str, method, *args) -> None:
        try:
            method(*args)
        except Exception:  # noqa: BLE001 - a listener never breaks the conversation
            logger.exception("chat %s: the automation observer failed", session_key)

    def _require_sdk(self) -> None:
        status = self.sdk_status()
        if not status.available:
            raise ChatError("engine_unavailable", public_detail(status.detail) or "the chat engine is not installed")

    async def _resolve_cli(self, agent) -> availability.CliInfo:
        """`resolve` blocks (it runs `--version`): a thread, with a limit of its own."""
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(self.cli_resolver.resolve, agent), RESOLVE_TIMEOUT_SECONDS
            )
        except asyncio.TimeoutError:
            return availability.CliInfo(None, None, False, "cli_invalid", "resolving the binary timed out")

    # -- create / open ------------------------------------------------------------------------------

    async def create(
        self, project_ref: str, agent_id: str, model: str | None = None,
        permission_mode: str | None = None, first_message: str | None = None,
    ) -> dict:
        self._require_sdk()
        mode = permission_mode or "default"
        if mode not in CREATION_PERMISSION_MODES:
            # fullAccess included: it is turned on only by the mode selector of the screen, after the chat exists.
            raise ChatError("mode_not_allowed", "a chat is created in default, acceptEdits or plan")
        if model is not None:
            await self._require_model_for_new_chat(model)
        if first_message is not None and len(first_message) > MAX_SEND_CHARS:
            raise ChatError("first_message_too_long", f"first_message is at most {MAX_SEND_CHARS} characters")
        if first_message is not None:
            await self._reject_ui_command(first_message)
        project, agent = self.resolve_agent(project_ref, agent_id)
        if project is None:
            raise ChatError("project_not_found")
        if agent is None or agent.id != agent_id:
            raise ChatError("agent_not_found")
        require_chat_capable(agent)

        try:
            cwd, add_dirs, _ = self.resolve_project(project_ref, agent_id)
        except SpawnFailed:
            cwd, add_dirs = "", []  # the spawn will report folder_unavailable
        session_uuid = str(uuid.uuid4())
        while True:
            key = f"{project_ref}::{agent_id}::{''.join(secrets.choice(_BASE36) for _ in range(6))}"
            if await self.store.create_if_absent(key, session_uuid, "chat"):
                break
        await self.chat_store.create_chat_session({
            "session_key": key, "project_ref": project_ref, "agent_id": agent_id, "cwd": cwd,
            "add_dirs": add_dirs, "model": model, "permission_mode": mode,
        })
        # Named before the start, so the list is born with a name.
        title_clip = await self._name_new_chat(key, first_message) if first_message else None
        self._spawn_task(self._start_in_background(key, first_message, title_clip))
        return {"session_key": key, "status": "new"}

    async def _start_in_background(self, key: str, first_message: str | None, title_clip: str | None = None) -> None:
        """`title_clip`: the clip of the first message, to be replaced by the title of the CLI once it is accepted."""
        try:
            runtime = await self.ensure_runtime(key)
            if first_message:
                await runtime.submit("send", text=first_message, client_msg_id=None)
                if title_clip:
                    self._schedule_ai_title(key, title_clip)
        except ChatCommandError as exc:
            await self._record_first_message_failure(key, exc)
        except ChatError:
            pass  # a failed start was recorded by ensure_runtime (status event and last_error)
        except Exception:  # noqa: BLE001
            logger.exception("chat %s: background start failed", key)

    async def _record_first_message_failure(self, key: str, exc: ChatCommandError) -> None:
        payload = {"code": "first_message_failed", "reason": exc.code, "detail": public_detail(exc.message)}
        try:
            await self.hub(key).publish("status", payload)
            await self.chat_store.update_chat_session(key, last_error=payload)
        except Exception:  # noqa: BLE001
            logger.exception("chat %s: could not record the failure of the first message", key)

    # -- automatic names (card 413) ---------------------------------------------------------------------------------
    # Naming is best effort: nothing here may fail or undo what the person asked for. Only the key is logged.

    async def _name_new_chat(self, key: str, first_message: str) -> str | None:
        """The clip of the first message as the name. Returns it when the title of the CLI may replace it."""
        try:
            named = naming.first_name([first_message])
            if named is None:
                return None
            name, from_command = named
            if not await self.store.rename_if(key, name) or from_command:
                return None
            return name
        except Exception:  # noqa: BLE001
            logger.exception("chat %s: could not name the conversation", key)
            return None

    async def _name_after_send(self, key: str, text: str) -> None:
        """Name a conversation that has none from its first nameable message, which may not be the one just sent."""
        try:
            row = await self.chat_store.get_chat_session(key)
            if row is None or row.get("origin") == AUTOMATION_ORIGIN:
                return
            if (await self.store.get_display_name(key) or "").strip():
                return
            named = naming.first_name(await self.chat_store.first_user_texts(key) or [text])
            if named is None:
                return
            name, from_command = named
            if await self.store.rename_if(key, name) and not from_command:
                self._schedule_ai_title(key, name)
        except Exception:  # noqa: BLE001
            logger.exception("chat %s: could not name the conversation", key)

    def _schedule_ai_title(self, key: str, clip: str) -> None:
        task = asyncio.ensure_future(self._replace_with_ai_title(key, clip))
        self._naming_tasks.add(task)
        task.add_done_callback(self._naming_tasks.discard)

    async def _replace_with_ai_title(self, key: str, clip: str) -> None:
        try:
            for delay in self.title_delays:
                await asyncio.sleep(delay)
                row = await self.chat_store.get_chat_session(key)
                if row is None:
                    return
                _, agent = self.resolve_agent(row["project_ref"], row["agent_id"])
                # The id is read on every try: a `/clear` or a restart changes it.
                names = await asyncio.to_thread(
                    self.transcript_reader, await self.store.get(key), naming.claude_config_dir(agent)
                )
                title = naming.clean_title(names.ai_title or "", naming.AI_TITLE_MAX)
                if title:
                    await self.store.rename_if(key, title, expected=clip)
                    return
        except Exception:  # noqa: BLE001
            logger.exception("chat %s: could not read the title of the conversation", key)

    async def name_terminal_session(self, key: str, claude_session_id: str, agent) -> None:
        """Name an unnamed claude terminal at the end of a turn, from its transcript."""
        try:
            if agent is None or agent.ia != "claude":
                return
            if (await self.store.get_display_name(key) or "").strip():
                return
            row = await self.chat_store.get_chat_session(key)
            if row is not None and row.get("origin") == AUTOMATION_ORIGIN:
                return
            names = await asyncio.wait_for(
                asyncio.to_thread(self.transcript_reader, claude_session_id, naming.claude_config_dir(agent)),
                self.terminal_read_timeout,
            )
            name = naming.clean_title(names.ai_title or "", naming.AI_TITLE_MAX)
            if not name:
                named = naming.first_name(names.user_texts)
                name = named[0] if named else None
            if name:
                await self.store.rename_if(key, name)
        except Exception:  # noqa: BLE001
            logger.exception("chat %s: could not name the terminal conversation", key)

    async def stop_naming(self) -> None:
        """Shutdown: no naming task may still be running when the stores close."""
        tasks = list(self._naming_tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    # -- automation chats (ADR-AUT-01, contract C2: internal, no route) ---------------------------------------------

    async def create_unattended(
        self, *, project_ref: str, agent_id: str, model: str | None, policy: UnattendedPolicy, run_id: str,
        first_message: str, observer: UnattendedObserver, title: str | None = None,
    ) -> str:
        """Open an automation chat and start its first turn, in line: a failure reaches the caller (a `ChatError`
        with the code, `capacity_exceeded` included) and leaves no policy behind. The CLI mode comes from the
        policy alone. Returns the session key."""
        self._require_sdk()
        cli_mode = await self._check_unattended_request(policy, model, first_message)
        self._require_unattended_agent(project_ref, agent_id)

        try:
            cwd, add_dirs, _ = self.resolve_project(project_ref, agent_id)
        except SpawnFailed:
            cwd, add_dirs = "", []  # the spawn will report folder_unavailable
        session_uuid = str(uuid.uuid4())
        while True:
            key = f"{project_ref}::{agent_id}::{''.join(secrets.choice(_BASE36) for _ in range(6))}"
            if await self.store.create_if_absent(key, session_uuid, "chat"):
                break
        await self.chat_store.create_chat_session({
            "session_key": key, "project_ref": project_ref, "agent_id": agent_id, "cwd": cwd,
            "add_dirs": add_dirs, "model": model, "permission_mode": cli_mode, "origin": AUTOMATION_ORIGIN,
            "automation_run_id": run_id, "unattended_policy": policy.to_json(),
        })
        if title:
            try:
                await self.store.rename_if(key, title)
            except Exception:  # noqa: BLE001 - a name never stops a run
                logger.exception("chat %s: could not name the automation chat", key)
        self._observers[key] = observer  # before the spawn: nothing the process says is missed
        try:
            runtime = await self.ensure_runtime(key)
            await runtime.submit("send", text=first_message, client_msg_id=None)
        except BaseException as exc:
            code = await self._unattended_start_failure(key, exc)
            await self.end_unattended(key, "start_failed")
            if code == "capacity_exceeded":
                # The run goes back to the queue and tries again: no conversation of a try that never started stays
                # in the lists (the retry would add one more every time).
                await self.discard_unattended(key)
            else:
                # The row stays as the record of a failed start; the caller finds its key on the error.
                try:
                    exc.session_key = key
                except Exception:  # noqa: BLE001 - an exception without a `__dict__` carries no key
                    pass
            if code is not None:
                raise ChatError(code, getattr(exc, "message", "") or code) from exc
            raise
        return key

    async def _check_unattended_request(self, policy: UnattendedPolicy, model: str | None, message: str) -> str:
        """What a run must bring to open or resume its chat. Returns the CLI mode of the policy."""
        if not isinstance(policy, UnattendedPolicy):
            raise ChatError("invalid_frame", "an automation chat needs its policy")
        try:
            policy.validate()
            cli_mode = permissions.unattended_cli_mode(policy)
        except ValueError as exc:
            raise ChatError("invalid_frame", str(exc)) from None
        if model is not None:
            await self._require_model_in_catalog(model)
        if not message or len(message) > MAX_SEND_CHARS:
            raise ChatError("first_message_too_long", f"first_message is 1 to {MAX_SEND_CHARS} characters")
        await self._reject_ui_command(message)
        return cli_mode

    def _require_unattended_agent(self, project_ref: str, agent_id: str) -> Any:
        project, agent = self.resolve_agent(project_ref, agent_id)
        if project is None:
            raise ChatError("project_not_found")
        if agent is None or agent.id != agent_id:
            raise ChatError("agent_not_found")
        require_chat_capable(agent)
        return agent

    async def resume_unattended(
        self, key: str, *, model: str | None, policy: UnattendedPolicy, run_id: str, original_message: str,
        last_ended_at: float, observer: UnattendedObserver,
    ) -> str:
        """Go on with a run in the chat it already has (card 443), under its policy again. `last_ended_at` is the end of
        the last attempt that really ran (never an `abandoned` one): an answer given after it is the person's, not work
        of the run. Returns the key; a failure is a `ChatError` and never erases anything of the chat:

        - `resume_unavailable`: this conversation cannot be resumed, only a new one can go on;
        - `resume_failed`: the process did not pick the conversation up this time;
        - `conversation_busy`: somebody is working in it (this app or another process), nothing was sent;
        - `capacity_exceeded`: no slot for a process;
        - the refusals of `create_unattended`, `ensure_runtime` and `ChatRuntime.submit` for the rest. Only a
          `process_error` leaves in doubt whether the message reached the process, which is closed either way."""
        self._require_sdk()
        cli_mode = await self._check_unattended_request(policy, model, original_message)
        armed, was_hidden, given_up = False, True, False

        def listen() -> None:
            # In the task of the runtime, right before the message goes: a turn the CLI opened by itself and ended
            # before it must not end the run, and a message nobody waits for any more must not go.
            if given_up:
                raise ChatCommandError("followup_unavailable", "the resume was given up")
            self._observers[key] = observer

        try:
            async with self.session_lock(key):
                row, claude_id = await self._resumable_conversation(key, run_id)
                self._require_unattended_agent(row["project_ref"], row["agent_id"])
                previous = self.manager.get(key)
                self._refuse_if_working(key, previous)
                ignored_pids = {previous.pid} if previous is not None else set()
                if await self._external_session(row, claude_id, ignored_pids) is not None:
                    raise ChatError("conversation_busy", "another process is working in the conversation")
                if previous is None and not self.manager.can_reserve():
                    raise ChatError("capacity_exceeded", "no free slot for a conversation")
                worked = await self.chat_store.started_since_last_reset(
                    key, ("message.assistant",), until=last_ended_at
                )
                was_hidden = row.get("hidden_at") is not None
                # Again, with nothing awaited before the close: a message of the person may have come in meanwhile.
                self._refuse_if_working(key, previous)
                # Its process has no policy, and what the person allowed "for this conversation" goes with it.
                await self.manager.close(key, "automation_resume")
                armed = True  # before the write: a cancelled write may still have been committed
                await self.chat_store.update_chat_session(
                    key, unattended_policy=policy.to_json(), permission_mode=cli_mode, model=model
                )
            runtime = await self.ensure_runtime(key)
            if runtime.spec.unattended != policy:
                raise ChatError("spawn_failed", "the conversation did not come up under the policy of the run")
            if runtime.spec.resume != claude_id:
                raise ChatError("resume_unavailable", "the conversation was replaced while it was resumed")
            await self._refuse_external_session(row, claude_id, ignored_pids, runtime)
            await self.chat_store.clear_hidden(key)
            await runtime.submit(
                "followup", text=RESUME_MESSAGE if worked else original_message, before_send=listen, resuming=True
            )
        except BaseException as exc:
            given_up = True
            if not armed:
                raise
            code = await self._resume_failure(key, exc)
            await self.end_unattended(key, "start_failed", hide=was_hidden)
            if code is not None:
                raise ChatError(code, getattr(exc, "message", "") or code) from exc
            raise
        return key

    async def _resumable_conversation(self, key: str, run_id: str) -> tuple[dict, str]:
        """The row and the CLI id of the conversation of this run, or `resume_unavailable`."""
        row = await self.chat_store.get_chat_session(key)
        if row is None or row.get("origin") != AUTOMATION_ORIGIN or row.get("automation_run_id") != run_id:
            raise ChatError("resume_unavailable", "the run has no such conversation")
        if await self.store.get_engine(key) != "chat" or self.pty_is_alive(key):
            raise ChatError("resume_unavailable", "the conversation went to the terminal")
        claude_id = await self.store.get(key)
        if not is_valid_session_id(claude_id) or not await self.chat_store.started_since_last_reset(
            key, ("session.started", "session.resumed")
        ):
            raise ChatError("resume_unavailable", "the conversation never started")
        # A reset or a `/clear` of the person, whenever it was: the chat was born for the run, so the conversation there
        # now does not hold its request. Never compared with the end of an attempt: one that did not run in this chat
        # (another agent, a stop of the server) may have ended after the clear.
        if await self.chat_store.has_event(key, ("session.reset", "session.id_changed")):
            raise ChatError("resume_unavailable", "the conversation was cleared")
        return row, claude_id

    def _is_working(self, key: str, runtime: ChatRuntime | None) -> bool:
        """Whether a resume has to wait for this app. A shell marked to keep running does not count (contingency C5):
        a dev server never ends, and the run would wait for it until its deadline."""
        if key in self._observers:
            return True  # an attempt of the run still listens to it
        return runtime is not None and (runtime.working_besides_kept_shells or runtime.spec.unattended is not None)

    def _refuse_if_working(self, key: str, runtime: ChatRuntime | None) -> None:
        if self._is_working(key, runtime):
            raise ChatError("conversation_busy", "the conversation is working")

    async def conversation_busy(self, key: str) -> bool:
        """Whether a resume of this automation chat has to wait: this app or another process is working in it. For the
        runner to ask before it opens an attempt; a question that fails is a "no" (contingency C6), because
        `resume_unattended` looks again."""
        try:
            runtime = self.manager.get(key)
            if self._is_working(key, runtime):
                return True
            row, claude_id = await self.chat_store.get_chat_session(key), await self.store.get(key)
            if row is None or not is_valid_session_id(claude_id):
                return False
            ignored_pids = {runtime.pid} if runtime is not None else set()
            return await self._external_session(row, claude_id, ignored_pids) is not None
        except Exception:  # noqa: BLE001
            logger.exception("chat %s: could not tell whether the conversation is busy", key)
            return False

    async def _external_session(self, row: dict, claude_id: str, ignored_pids: set) -> ExternalSession | None:
        """Another process working in this conversation. Off the event loop; a search that fails finds nobody."""
        try:
            _, agent = self.resolve_agent(row["project_ref"], row["agent_id"])
            return await asyncio.to_thread(
                self.external_sessions.find_busy, claude_id, naming.claude_config_dir(agent), ignored_pids
            )
        except Exception:  # noqa: BLE001
            logger.exception("chat %s: could not look for another process in the conversation", row["session_key"])
            return None

    async def _refuse_external_session(
        self, row: dict, claude_id: str, ignored_pids: set, runtime: ChatRuntime,
    ) -> None:
        """The second look, with our process connected and nothing sent yet: another one may have come up meanwhile."""
        if runtime.pid is None:
            logger.warning("chat %s: the PID of its process is unknown, so another one cannot be told from it",
                           row["session_key"])
            return
        found = await self._external_session(row, claude_id, ignored_pids | {runtime.pid})
        if found is not None:
            logger.warning(
                "chat %s: another process took the conversation while it was resumed (pid=%s, entrypoint=%s, status=%s)",
                row["session_key"], found.pid, found.entrypoint, found.status,
            )
            raise ChatError("conversation_busy", "another process is working in the conversation")

    async def _resume_failure(self, key: str, exc: BaseException) -> str | None:
        """The code a failed resume is told with, when it is not the one of the error itself."""
        if isinstance(exc, ChatError):
            if exc.code == "resume_failed" and sdk_engine.RESUME_REFUSED_MARK in exc.message:
                return "resume_unavailable"  # the CLI does not have this conversation any more
            if exc.code in ("session_not_found", "engine_conflict"):
                return "resume_unavailable"  # erased, or taken to the terminal, at that moment
            if exc.code == "closed_while_starting":
                return "conversation_busy"  # a person reset or ended it at that moment: the next look tells which
        return await self._unattended_start_failure(key, exc)

    async def discard_unattended(self, key: str) -> None:
        """Remove an automation chat that never ran: its events, permissions, row and key mapping."""
        await self.chat_store.delete_session_data(key)
        await self.store.clear(key)
        self._hubs.pop(key, None)

    def detach_observers(self) -> None:
        """The backend is going down: no listener hears the closes of the shutdown, so no run is told it failed (it
        stays `running` and the next boot marks it `interrupted`)."""
        self._observers.clear()

    async def _unattended_start_failure(self, key: str, exc: BaseException) -> str | None:
        """`capacity_exceeded` keeps its own code (the runner puts the run back in the queue); `ensure_runtime`
        reports every failed spawn as `spawn_failed`, with the reason in the row."""
        if not isinstance(exc, ChatError) or exc.code != "spawn_failed":
            return None
        try:
            row = await self.chat_store.get_chat_session(key)
        except Exception:  # noqa: BLE001
            return None
        reason = ((row or {}).get("last_error") or {}).get("reason")
        return "capacity_exceeded" if reason == "capacity_exceeded" else None

    async def end_unattended(self, key: str, reason: str, *, hide: bool = True) -> None:
        """The run is over (any terminal state, and the boot): the observer goes first (it hears no close of its
        own doing), then the process, then the policy, and the row is back in `default`. From here on the chat is an
        ordinary chat, with cards (ADR-44 unchanged). Idempotent; works with no live process. `hide=False` leaves it
        in the lists: a resume that did not happen does not take away a chat the person is using."""
        self._observers.pop(key, None)
        await self.manager.close(key, reason)
        row = await self.chat_store.get_chat_session(key)
        if row is not None:
            await self.chat_store.update_chat_session(key, unattended_policy=None, permission_mode="default")
            if hide and row.get("origin") == AUTOMATION_ORIGIN:
                # Card 415: the chat leaves the lists at the end of the run; it stays readable by its key (the
                # monitor panel, "Abrir chat" of the run) until the retention erases it. The first instant is kept.
                await self.chat_store.mark_hidden([(key, time.time())])

    async def active_run_of(self, session_key: str | None) -> str | None:
        """The automation run a card write from this chat is attributed to (ADR-AUT-12): its `automation_run_id`
        while the run is active (the row still carries the policy), else None. After `end_unattended` the row keeps
        the run id but a person continuing the chat is a person."""
        if not session_key:
            return None
        row = await self.chat_store.get_chat_session(session_key)
        if row is None or row.get("unattended_policy") is None:
            return None
        return row.get("automation_run_id")

    async def _refuse_during_run(self, key: str | None) -> None:
        """While a run is active its chat takes no command from a client (ADR-AUT-01, item 4)."""
        if key is None:
            return
        row = await self.chat_store.get_chat_session(key)
        if row is not None and row.get("unattended_policy"):
            raise ChatCommandError("automation_running", "an automation is running in this conversation")

    @staticmethod
    def _refuse_runtime_of_a_run(runtime: ChatRuntime) -> None:
        """The same refusal for a command that passed the check above and then waited while a run resumed the chat:
        its message must never reach a process that runs with nobody watching (contingency C3)."""
        if runtime.spec.unattended is not None:
            raise ChatCommandError("automation_running", "an automation is running in this conversation")

    async def refuse_during_run(self, key: str) -> None:
        """The same refusal for the V2 routes (`terminate`, `reset`), which check before they touch the terminal."""
        await self._refuse_during_run(key)

    async def ensure_runtime(self, key: str) -> ChatRuntime:
        """The live runtime of a chat, starting (or resuming) it when needed. Under the same
        `session_lock` as the PTY path, so one key never has two engines (ADR-45)."""
        async with self.session_lock(key):
            existing = self.manager.get(key)
            if existing is not None:
                return existing
            row = await self.chat_store.get_chat_session(key)
            if row is None:
                raise ChatError("session_not_found")
            if await self.store.get_engine(key) != "chat" or self.pty_is_alive(key):
                raise ChatError("engine_conflict", "this conversation belongs to the terminal")
            self._require_sdk()
            try:
                return await self.manager.get_or_spawn(key, lambda: self._build_and_start(key))
            except (SpawnFailed, ResumeFailed) as exc:
                await self._record_failure(key, exc)
                raise ChatError(
                    "resume_failed" if isinstance(exc, ResumeFailed) else "spawn_failed",
                    public_detail(getattr(exc, "detail", "")),
                ) from exc
            except EngineUnavailable as exc:
                raise ChatError("engine_unavailable", public_detail(exc.detail)) from exc
            except ClosedWhileStarting as exc:
                raise ChatError(
                    "closed_while_starting", f"the conversation was closed ({exc.reason}) while starting"
                ) from exc

    async def _build_and_start(self, key: str) -> ChatRuntime:
        # Inside the manager's reservation now: a terminate that deleted the row before it was
        # taken is seen here, one that comes later waits for this start.
        row = await self.chat_store.get_chat_session(key)
        if row is None:
            raise ChatError("session_not_found")
        _, agent = self.resolve_agent(row["project_ref"], row["agent_id"])
        if agent is None or agent.id != row["agent_id"]:
            # No fallback to another agent: it would bring another env, prompt and allowlist.
            raise SpawnFailed("agent_unavailable", "the agent is not available for this project")
        if agent.ia != "claude":
            raise SpawnFailed("agent_not_chat_capable", NOT_CHAT_CAPABLE_MESSAGE)
        if len(agent.cmd or []) > 1:
            raise SpawnFailed("agent_cmd_args_unsupported", "the agent command has arguments the chat cannot apply")
        cli = await self._resolve_cli(agent)
        if not cli.ok:
            raise SpawnFailed(cli.reason or "cli_invalid", cli.detail or "")
        cwd, add_dirs, skipped = self.resolve_project(row["project_ref"], agent.id)

        settings = await self.chat_store.get_agent_settings(agent.id)
        policy = ConnectorPolicy(
            allowed=tuple(settings["mcp_allowlist"]), known=tuple(settings["known_connectors"])
        )

        stored_id = await self.store.get(key)
        # A reset gave the conversation a new id no transcript knows yet: only what came after
        # the last reset says whether the CLI has this id (a connect with no message leaves none).
        # A terminal turn read back after the reset proves it too: the terminal created the id. So
        # does a failed read (R7): it does not prove the terminal has no conversation, and a wrong
        # `--resume` ends in `resume_failed` (recoverable), a wrong `--session-id` in a loop.
        was_reset = await self.chat_store.has_event_kind(key, ("session.reset",))
        started_before = (
            (row["origin"] == "imported_from_pty" and not was_reset)
            or await self.chat_store.started_since_last_reset(key, ("session.started", "session.resumed"))
            or await self.chat_store.transcript_seen_since_last_reset(key)
        )
        resume = session_id = None
        if started_before and stored_id:
            if not is_valid_session_id(stored_id):
                raise ResumeFailed("the stored conversation id is not a valid session id")
            resume = stored_id
        else:
            session_id = stored_id if is_valid_session_id(stored_id) else str(uuid.uuid4())
            if session_id != stored_id:
                await self.store.set(key, session_id)

        # An automation chat stays bound to its policy on every start, a resume included; its CLI mode comes from
        # the policy alone, never from the row (ADR-AUT-01, items 3 and 5).
        unattended = UnattendedPolicy.from_json(row["unattended_policy"]) if row.get("unattended_policy") else None
        permission_mode = permissions.unattended_cli_mode(unattended) if unattended else row["permission_mode"]
        if unattended and unattended.mode == "approve_all":
            # "Approve everything" reaches every connector of the account, not only the ones selected on the agent:
            # loaded as in the discovery probe (nothing off, nothing blocked, no audit), so one the last discovery
            # never saw neither stays off nor ends the run as `connector_exposed`. The known names stay in `allowed`
            # so the start still waits for them to load.
            policy = replace(policy, allowed=tuple(entry["name"] for entry in policy.known), probe=True)
        chrome = browser.chrome_requested(agent, unattended, self.config.chrome_enabled)
        env = expanded_env(agent)
        if row["origin"] == AUTOMATION_ORIGIN and row.get("automation_run_id"):
            env[AUTOMATION_RUN_ENV] = row["automation_run_id"]  # by the origin: also while no run is active
        spec = ChatSpec(
            cli_path=cli.path, cwd=cwd, add_dirs=list(add_dirs), env=env, session_id=session_id, resume=resume,
            model=row["model"], permission_mode=permission_mode, unattended=unattended,
            # An automation chat notifies nothing, so it is not taught the keep-running marker (card 95); nor does it
            # have a browser to be told about.
            system_prompt_append=agent.system_prompt if unattended else self._prompt_with_a_person(agent, chrome),
            mcp_servers=self.escritorio_mcp_servers(resume or session_id),
            connector_policy=policy, connect_timeout=self.config.connect_timeout,
            chrome=chrome, chrome_off_reason=None if chrome or unattended else browser.DISABLED,
        )
        spec.validate_for_spawn()
        while True:
            try:
                runtime = await self._start(key, spec, resumed=resume is not None)
                break
            except (SpawnFailed, ResumeFailed) as exc:
                fallback = self._fallback_spec(key, spec, exc, agent)
                if fallback is None:
                    raise
                spec = fallback
        await self.chat_store.update_chat_session(
            key, cli_path=cli.path, cli_version=cli.version, cwd=cwd, add_dirs=list(add_dirs),
            last_error=None,
        )
        if skipped:
            await self.hub(key).publish("system.notice", {
                "kind": "folder_skipped",
                "text": f"{len(skipped)} extra folder(s) of the project are unavailable and were left out.",
            })
        return runtime

    @staticmethod
    def _prompt_with_a_person(agent, chrome: bool) -> str:
        browser_prompt = browser.SYSTEM_PROMPT if chrome else browser.SYSTEM_PROMPT_OFF
        return f"{with_keep_running_instruction(agent.system_prompt)} {browser_prompt}"

    def _fallback_spec(self, key: str, spec: ChatSpec, exc: SpawnFailed | ResumeFailed, agent) -> ChatSpec | None:
        """What to try after a start of `spec` that failed, or None to report the failure. Each step only takes
        something away, so each happens at most once, in whichever order the failures come."""
        reason = exc.reason if isinstance(exc, SpawnFailed) else "resume_failed"
        if reason == "connector_exposed" and not spec.connector_policy.allowed and not spec.strict_mcp:
            # The safety net: only the servers we pass explicitly (G0.1, alternative E).
            return replace(spec, strict_mcp=True)
        # Only a failure the browser may have caused: never a cancelled start nor a conversation the CLI does not have.
        may_be_the_browser = (
            reason == "process_error" and not isinstance(exc, StartCancelled)
            or reason == "resume_failed" and sdk_engine.RESUME_REFUSED_MARK not in exc.detail
        )
        if not spec.chrome or not may_be_the_browser:
            return None
        logger.warning(
            "chat %s: the start with browser access failed (%s: %s); trying without it. If it always fails for agent %s, "
            "set %s=0 in its environment", key, reason, public_detail(exc.detail), agent.id, browser.SWITCH_ENV,
        )
        return replace(
            spec, chrome=False, chrome_off_reason=browser.START_FAILED,
            system_prompt_append=self._prompt_with_a_person(agent, chrome=False),
        )

    async def _start(self, key: str, spec: ChatSpec, *, resumed: bool) -> ChatRuntime:
        runtime = ChatRuntime(
            session_key=key, hub=self.hub(key), engine=self.engine_factory(), spec=spec,
            hooks=self._hooks, resumed=resumed, command_timeout=self.config.command_timeout,
        )
        await runtime.start()
        return runtime

    async def _record_failure(self, key: str, exc: Exception) -> None:
        if isinstance(exc, ResumeFailed):
            payload = {"code": "resume_failed", "detail": public_detail(exc.detail)}
        else:
            payload = {"code": "spawn_failed", "reason": exc.reason, "detail": public_detail(exc.detail)}
        try:
            await self.hub(key).publish("status", payload)
            await self.chat_store.update_chat_session(key, status="failed", last_error=payload)
        except Exception:  # noqa: BLE001
            logger.exception("chat %s: could not record the failure", key)

    async def open(self, key: str) -> dict:
        row = await self.chat_store.get_chat_session(key)
        if row is not None and row.get("unattended_policy"):
            # During a run the screen only reads: no spawn, no resume (a dead process is the runner's business).
            if self.manager.get(key) is None and row["status"] == "failed":
                return {"status": "failed", "last_error": row["last_error"]}
            return {"status": "idle"}
        try:
            await self.ensure_runtime(key)
        except ChatError as exc:
            if exc.code in ("spawn_failed", "resume_failed"):
                row = await self.chat_store.get_chat_session(key)
                return {"status": "failed", "last_error": row["last_error"] if row else None}
            raise
        return {"status": "idle"}

    async def close(self, key: str) -> dict:
        if await self.chat_store.get_chat_session(key) is None:
            raise ChatError("session_not_found")
        await self._refuse_during_run(key)
        await self.manager.close(key, "terminated")
        return {"status": "stopped"}

    # -- commands from the client --------------------------------------------------------------------

    async def send(self, key: str, text: str, client_msg_id: str | None = None) -> None:
        await self._refuse_during_run(key)
        await self._reject_ui_command(text)
        # The same refusal as the runtime, ahead of it: a refused message leaves a hidden chat hidden.
        if not text or len(text) > MAX_SEND_CHARS:
            raise ChatCommandError("invalid_frame", f"text must be 1 to {MAX_SEND_CHARS} characters")
        runtime = await self.ensure_runtime(key)
        self._refuse_runtime_of_a_run(runtime)
        await self._unhide_for_person(key)
        await runtime.submit("send", text=text, client_msg_id=client_msg_id)
        await self._name_after_send(key, text)

    async def _unhide_for_person(self, key: str) -> None:
        """A person writes in a hidden automation chat (card 415): it is their conversation now, back in the lists and
        out of the retention. Called once `ensure_runtime` succeeded, so a chat that cannot take the message stays
        hidden (the live runtime keeps the retention away meanwhile), and before `submit`, which may fail after the
        message is already in the log. Under the session lock, so a retention pass that holds it sees either the hidden
        row before this or the visible row after."""
        async with self.session_lock(key):
            row = await self.chat_store.get_chat_session(key)
            if row is not None and row.get("hidden_at") is not None:
                await self.chat_store.clear_hidden(key)

    async def interrupt(self, key: str) -> None:
        # Interrupting would end the turn and the run would count as finished: only the runner cancels it.
        await self._refuse_during_run(key)
        runtime = self.manager.get(key)
        if runtime is not None:
            await runtime.submit("interrupt")

    async def _require_model_for_new_chat(self, model: str) -> None:
        """The gate of `create`, looser than `_require_model_in_catalog` on purpose: the person may type a model the
        catalog does not have yet, and it counts for that conversation only (it is never written to the catalog, see
        `ChatRuntime._cmd_init_info`). An entry turned off stays refused. The syntax is checked here, and not only by
        `ChatSpec.validate`, so an invalid value is an answer to the request and no conversation is stored."""
        if not is_valid_model(model):
            raise ChatError("invalid_model", "not a model alias or id")
        if await self.chat_store.get_model_enabled(model) is False:
            raise ChatError("model_not_allowed", "this model is turned off in the catalog")

    async def _require_model_in_catalog(self, model: str) -> None:
        """The gate of `set_model` and of the automation chats: only an enabled entry of the catalog. These choose from
        a list, and an automation runs with nobody there to notice a mistyped model. The syntax that may reach the
        command line is `ChatSpec.validate`'s business, further down."""
        if not await self.chat_store.model_enabled(model):
            raise ChatCommandError("model_not_allowed", "not a model of the catalog")

    async def _reject_ui_command(self, text: str) -> None:
        """A `/name` the app handles itself (`handling: ui`, like `/model`) never goes to the model."""
        if text.startswith("/") and await self.chat_store.command_handling(commands.command_name(text)) == "ui":
            raise ChatCommandError("invalid_frame", "this command is handled by the app, not sent to the conversation")

    async def set_model(self, key: str, model: str) -> None:
        await self._refuse_during_run(key)
        # Same race and same answer as `set_permission_mode` below: a start in flight has already read the row, so a
        # model written now would be announced and never reach that process. The lock waits for the start to end.
        async with self.session_lock(key):
            # Inside the lock on purpose: every read ahead of it lets a `send` that arrived later take the lock first,
            # and its message would reach a live process before the switch.
            await self._refuse_during_run(key)  # again: a run may have resumed the chat while this waited (C3)
            await self._require_model_in_catalog(model)
            runtime = self.manager.get(key)
            if runtime is None:
                await self.chat_store.update_chat_session(key, model=model)
                await self.hub(key).publish("model.changed", {"model": model})
                return
        await runtime.submit("set_model", model=model)

    async def set_permission_mode(self, key: str, mode: str) -> None:
        # First: an automation chat never takes a mode from a client, "allow everything" least of all.
        await self._refuse_during_run(key)
        if mode not in ALLOWED_PERMISSION_MODES:
            raise ChatCommandError("mode_not_allowed", "only default, acceptEdits, plan and fullAccess are allowed")
        # The mode the user is told about must be the mode of the process. `manager.get` is None
        # while a start is still in flight (the key holds only a reservation), and that start has
        # already read the row (`_build_and_start`) to build its spec: a row written in that window
        # would be announced and never applied (the process would keep the old mode, in either
        # direction, including leaving "acceptEdits"). `ensure_runtime` holds the session lock for
        # the whole start, so waiting for the same lock settles the question: afterwards either a
        # live runtime exists (the switch goes to the process, which confirms it) or the start
        # failed and the row is read by the next start. Two clients switching at once are
        # serialised here too. Only the check and the row write run under the lock: the command
        # to a live process is awaited outside it, so a slow process cannot hold up a start.
        async with self.session_lock(key):
            await self._refuse_during_run(key)  # again: a run may have resumed the chat while this waited (C3)
            runtime = self.manager.get(key)
            if runtime is None:
                await self.chat_store.update_chat_session(key, permission_mode=mode)
                await self.hub(key).publish("mode.changed", {"permission_mode": mode})
                return
        await runtime.submit("set_permission_mode", mode=mode)

    async def decide(
        self, permission_id: str, *, behavior: str, scope: str = "once", message: str | None = None,
        interrupt: bool = False, answers: dict | None = None, by: str = "rest",
        session_key: str | None = None,
    ) -> dict:
        """`session_key` set (the WS case) means: only approvals of THAT conversation."""
        row = await self.chat_store.get_permission(permission_id, session_key)
        if row is None:
            raise ChatCommandError("permission_not_found")
        await self._refuse_during_run(row["session_key"])
        runtime = self.manager.get(row["session_key"])
        if runtime is None:
            if row["status"] == "pending":
                # Nobody is left to answer (the process is gone): it can only be expired.
                await self.chat_store.close_pending(row["session_key"], "expired")
            raise ChatCommandError("permission_expired" if row["status"] in ("pending", "expired", "cancelled")
                                   else "already_decided")
        status = await runtime.decide(
            permission_id, behavior=behavior, scope=scope, message=message, interrupt=interrupt,
            answers=answers, by=by,
        )
        return {"id": permission_id, "status": status}

    # -- reading ------------------------------------------------------------------------------------

    async def attach(self, key: str) -> tuple[Reader, int]:
        if await self.chat_store.get_chat_session(key) is None:
            raise ChatError("session_not_found")
        return await self.hub(key).add_reader()

    def detach(self, key: str, reader: Reader) -> None:
        self.hub(key).remove_reader(reader)

    async def state_payload(self, key: str) -> dict:
        """The ONE producer of `session.state` (the runtime asks for it too): always the full
        shape of contract 4, from the stored row and the live runtime."""
        row = await self.chat_store.get_chat_session(key)
        if row is None:
            raise ChatError("session_not_found")
        runtime = self.manager.get(key)
        pending = len(runtime.pending) if runtime else await self.chat_store.pending_count(key)
        return {
            "engine": "chat",
            "process": "running" if runtime else "stopped",
            "turn": "running" if runtime and runtime.turn_running else "idle",
            "queued": len(runtime.turn.queue) if runtime else 0,
            # Sub-agents still running in the background (S6): they do not make the turn busy.
            "background_tasks": len(runtime.turn.background_tasks) if runtime else 0,
            # Shells still running in the background (card 339): apart from the sub-agents.
            "background_shells": len(runtime.turn.background_shells) if runtime else 0,
            "model": row["model"], "permission_mode": row["permission_mode"], "cwd": row["cwd"],
            "add_dirs": row["add_dirs"], "pending_permissions": pending, "status": row["status"],
            "last_error": public_last_error(row["last_error"]), "last_seq": row["last_seq"],
            **_automation_fields(row),
        }

    async def list_sessions(self, project_ref: str | None = None) -> list[dict]:
        rows = await self.chat_store.list_chat_sessions(project_ref)
        meta = await self.store.get_all_meta(include_engine=True, include_attention_kind=True)
        result = []
        for row in rows:
            if row.get("hidden_at") is not None:
                continue  # card 415: an automation chat whose run ended is not listed (it opens by its key)
            result.append(await self._session_entry(row, meta))
        return result

    async def list_hidden_sessions(self) -> list[dict]:
        """The chats `list_sessions` leaves out (card 413): a client needs them to recognise an automation chat that
        went to the terminal, which the V2 sources list without its origin."""
        rows = await self.chat_store.list_hidden_chat_sessions()
        meta = await self.store.get_all_meta(include_engine=True, include_attention_kind=True)
        # Polled by every tab and the list only grows: no per-row query for a chat with no live process.
        return [await self._session_entry(row, meta, count_stored_pending=False) for row in rows]

    async def _session_entry(self, row: dict, meta: dict, *, count_stored_pending: bool = True) -> dict:
        key = row["session_key"]
        entry = meta.get(key, {})
        runtime = self.manager.get(key)
        if runtime:
            pending = len(runtime.pending)
        else:
            pending = await self.chat_store.pending_count(key) if count_stored_pending else 0
        return {
            "session_key": key, "project_ref": row["project_ref"], "agent_id": row["agent_id"],
            "display_name": entry.get("display_name"), "engine": entry.get("engine", "chat"),
            "origin": row["origin"], "status": row["status"],
            "live_status": self._live_status(runtime), "pending_permissions": pending,
            "needs_attention": entry.get("needs_attention", False),
            "attention_kind": entry.get("attention_kind"),
            "push_notified": entry.get("push_notified", False), "model": row["model"],
            "permission_mode": row["permission_mode"], "last_error": public_last_error(row["last_error"]),
            "last_seq": row["last_seq"], "created_at": row["created_at"], "updated_at": row["updated_at"],
            **_automation_fields(row),
        }

    @staticmethod
    def _live_status(runtime: ChatRuntime | None) -> str | None:
        if runtime is None:
            return None
        if runtime.pending:
            return "awaiting_permission"
        # Card 334: sub-agents still running in the background keep the conversation active in the lists, even
        # after the main agent's turn ended (`session.state` keeps `turn` and `background_tasks` apart). Card 339: so
        # do the shells still running in the background, except the ones marked to keep running (card 95).
        busy = runtime.turn_running or runtime.turn.background_tasks or runtime.turn.holding_shells
        return "running" if busy else "idle"

    async def active_snapshot(self) -> dict:
        meta = await self.store.get_all_meta(include_attention_kind=True)
        snapshot = {}
        for key, runtime in self.manager.active().items():
            entry = meta.get(key, {})
            snapshot[key] = {
                "status": self._live_status(runtime), "connected": bool(self.hub(key).readers),
                "needs_attention": entry.get("needs_attention", False),
                "attention_kind": entry.get("attention_kind"),
                "display_name": entry.get("display_name"), "engine": "chat",
                "pending_permissions": len(runtime.pending),
            }
        return snapshot

    async def events(self, key: str, since: int, limit: int) -> dict:
        if await self.chat_store.get_chat_session(key) is None:
            raise ChatError("session_not_found")
        events, last_seq, has_more = await self.chat_store.events_since(key, since, limit)
        return {"events": events, "last_seq": last_seq, "has_more": has_more}

    async def subagent_events(self, key: str, parent_tool_use_id: str, since: int) -> dict:
        """What one sub-agent did, for its detail (card 423). An unknown sub-agent has an empty list."""
        if await self.chat_store.get_chat_session(key) is None:
            raise ChatError("session_not_found")
        events, last_seq, has_more = await self.chat_store.subagent_events_since(key, parent_tool_use_id, since)
        return {"events": events, "last_seq": last_seq, "has_more": has_more}

    async def subagents_left_out(self, key: str, cutoff: int, subagent_detail: str | None) -> set[str]:
        """The sub-agents whose detail (`is_subagent_detail`) a replay up to `cutoff` leaves out: the ended ones when
        the client asks for `active` only, none for any other value (card 423)."""
        if subagent_detail != "active":
            return set()
        return await self.chat_store.ended_subagent_parents(key, cutoff)

    async def health(self) -> dict:
        sdk = self.sdk_status()
        cli = await self._resolve_cli(None)
        return {
            "sdk": {"available": sdk.available, "version": sdk.version,
                    **({"detail": public_detail(sdk.detail)} if sdk.detail else {})},
            # The file name only: the full path is a local detail clients do not need.
            "cli": {"path": os.path.basename(cli.path) if cli.path else None, "version": cli.version,
                    "ok": cli.ok, **({"reason": cli.reason} if cli.reason else {})},
            "min_cli_version": self.cli_resolver.min_version,
        }

    # -- hooks from the runtime ---------------------------------------------------------------------

    async def _is_automation_chat(self, key: str, runtime) -> bool:
        """Whether the automation run of this chat is active (CA19): the key is the policy, not the origin, so a
        human follow-up after the run is told like any chat. A live runtime carries the policy of the row in its spec
        (the row loses it only after `end_unattended` closed the process); with none alive, the row says."""
        if runtime is not None:
            return getattr(runtime, "spec", None) is not None and runtime.spec.unattended is not None
        row = await self.chat_store.get_chat_session(key)
        return row is not None and bool(row.get("unattended_policy"))

    async def on_stop(self, key: str, payload: dict) -> None:
        """The Stop hook, in process: once per turn, and only when the main agent REALLY finished (card 95): no
        message queued, no permission waiting, no sub-agent still running in the background, no background shell except
        the ones marked to keep running. Any of those defers the notice without spending it (`stop_pushed_for_turn`
        stays False), so the Stop that ends the work notifies. Never for a chat whose automation run is active (CA19)."""
        runtime = self.manager.get(key)
        if await self._is_automation_chat(key, runtime):
            return
        if runtime is not None:
            if runtime.stop_pushed_for_turn:
                return
            if runtime.turn.queue:
                return  # the next message of the queue starts at once: the push waits for the last turn
            if getattr(runtime, "pending", None):
                return  # still waiting for an answer: that wait notified on its own (`on_permission_pending`)
            if getattr(runtime.turn, "background_tasks", None):
                return  # a sub-agent still works: its end wakes the main agent, whose Stop notifies
            if getattr(runtime.turn, "holding_shells", None):
                return  # a background shell still runs: its end wakes the main agent, whose Stop notifies
            runtime.stop_pushed_for_turn = True
        await self.mark_needs_attention(key, "finished")
        await self.dispatch_push(key, "finished")

    async def on_permission_pending(self, key: str, kind: str = "tool") -> None:
        """The main agent waits for the user (the runtime only tells the first request of the main agent's wait,
        never a sub-agent's). Every such wait blocks the agent, so it is a "question" for the notice, whichever kind
        of card it is (`permissions.classify`: an AskUserQuestion, a plan, or a tool to approve). Never for an
        automation chat (its requests are decided at once and never reach here; checked again on purpose)."""
        if await self._is_automation_chat(key, self.manager.get(key)):
            return
        await self.mark_needs_attention(key, "question")
        await self.dispatch_push(key, "question")

    async def on_session_id_changed(self, key: str, previous: str, current: str) -> None:
        """`/clear` gave the conversation a new id: keep the old one as an alias. A value that
        is not a UUID never reaches `sessions.claude_session_id` (it becomes `--resume <value>`)."""
        if not is_valid_session_id(current):
            logger.warning("chat %s: ignoring a session id that is not a UUID", key)
            return
        await self.store.set_claude_session_id_with_alias(key, current.lower())

    # -- ending a conversation ----------------------------------------------------------------------

    async def terminate(self, key: str) -> bool:
        """Close the process and erase the chat's data for the key. False when the key is not a chat."""
        await self._refuse_during_run(key)
        if await self.chat_store.get_chat_session(key) is None and self.manager.get(key) is None:
            return False
        await self.manager.close(key, "terminated")
        await self.chat_store.delete_session_data(key)
        hub = self._hubs.pop(key, None)
        if hub is not None:
            hub.emit("status", {"code": "closed", "reason": "terminated"})
        return True

    async def purge_session(self, key: str) -> None:
        """Retention (card 415): erase the chat data of an automation chat that ended long ago (events, permissions,
        row) and tell a reader still attached that it is gone. The caller holds the session lock and has checked that
        nothing is alive for the key."""
        await self.chat_store.delete_session_data(key)
        hub = self._hubs.pop(key, None)
        if hub is not None:
            hub.emit("status", {"code": "closed", "reason": "purged"})

    async def is_session_busy(self, key: str) -> bool:
        """Is anything alive or terminal-owned for this key? A runtime or a start in flight, a live terminal, or a key
        that went to the terminal (its engine is not the chat any more, it was opened there, or the row says so)."""
        if self.manager.is_busy(key) or self.pty_is_alive(key):
            return True
        if await self.store.get_engine(key) != "chat" or await self.store.was_chat(key):
            return True
        row = await self.chat_store.get_chat_session(key)
        return row is not None and row.get("status") == "switched_to_pty"

    async def reset(self, key: str) -> bool:
        await self._refuse_during_run(key)
        if await self.chat_store.get_chat_session(key) is None:
            return False
        await self.manager.close(key, "reset")
        await self.hub(key).publish("session.reset", {})
        await self.chat_store.update_chat_session(key, status="new", last_error=None)
        return True

    async def note_terminal_reset(self, key: str) -> None:
        """A reset done in the terminal of a key that has chat data: the chat log gets its
        `session.reset` too, so what came before no longer counts as this conversation. The status
        stays `switched_to_pty` and the manager is not touched. It never raises."""
        try:
            if await self.chat_store.get_chat_session(key) is not None:
                await self.hub(key).publish("session.reset", {})
        except Exception:
            # The terminal reset must go on (it zeroes the stored id); the chat log just misses the mark.
            logger.warning("note_terminal_reset failed for %s", key, exc_info=True)

    async def switch_engine(self, key: str, target: str, confirm: bool = False) -> dict:
        await self._refuse_during_run(key)
        return await self._engine_switcher.switch(key, target, confirm)

    # -- connectors of an agent ---------------------------------------------------------------------

    async def get_connectors(self, agent_id: str) -> dict:
        return await self._connector_admin.get(agent_id)

    async def put_connectors(self, agent_id: str, allowlist: list) -> dict:
        return await self._connector_admin.put(agent_id, allowlist)

    async def refresh_connectors(self, agent_id: str) -> dict:
        return await self._connector_admin.refresh(agent_id)

    # -- commands and models of the catalog --------------------------------------------------------

    async def session_commands(self, key: str) -> list[dict]:
        """What the composer may offer in this conversation: the project's, the user's and the
        plugins' commands, those of the live process and the registry, merged."""
        row = await self.chat_store.get_chat_session(key)
        if row is None:
            raise ChatError("session_not_found")
        runtime = self.manager.get(key)
        return await self.catalog.for_session(
            key, row["cwd"], row["add_dirs"], runtime.init_info if runtime is not None else None
        )

    async def get_commands(self) -> list[dict]:
        return await self.chat_store.list_commands()

    async def put_commands(self, items: object) -> list[dict]:
        """Upsert the registry (the client edits a few entries and sends them; the others stay),
        then tell every conversation that its command list changed."""
        await self.chat_store.put_commands(commands.validate_command_items(items))
        self.catalog.invalidate()
        for hub in list(self._hubs.values()):
            hub.emit("commands.changed", {})
        return await self.chat_store.list_commands()

    async def get_models(self) -> list[dict]:
        return await self.chat_store.list_models()

    async def put_models(self, items: object) -> list[dict]:
        await self.chat_store.put_models(commands.validate_model_items(items))
        return await self.chat_store.list_models()

    async def on_init(self, key: str, info: InitInfo) -> None:
        """From the owner task, after an `init`: the binary's own models join the catalog and
        the conversation's command list is read again."""
        await self.chat_store.seed_models_from_server_info(info.models)
        self.catalog.invalidate(key)
        self.hub(key).emit("commands.changed", {})

    # -- boot ---------------------------------------------------------------------------------------

    async def reconcile_on_boot(self) -> dict:
        """Close what a previous run left open, then start the sweeper of idle conversations."""
        result = await ChatManager.reconcile_on_boot(self.chat_store)
        # No automation run survives a restart either (ADR-AUT-01, item 3): no chat keeps a policy.
        result["unattended_cleared"] = len(await self.chat_store.clear_unattended_policies())
        self.manager.start_sweeper()
        return result
