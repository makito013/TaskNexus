"""One live conversation (ADR-39): an owner task that connects the process, reads its
messages and executes the commands the rest of the backend queues, then disconnects.

Nothing outside this module touches the process: WS and REST put a `Command` in the inbox
and wait for its future. The owner task is also the task that spawned the process, which is
what the SDK's cancel scopes require.

`hub.SessionHub` is the part that outlives a process (event lock, readers, `publish`).
"""
from __future__ import annotations

import asyncio
import logging
import os
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

from . import browser, connectors, permissions
from .config import DEFAULT_COMMAND_TIMEOUT
from .engine import (
    ALLOWED_PERMISSION_MODES,
    FULL_ACCESS,
    ArgvValueError,
    ChatEngine,
    ChatProcess,
    ChatSpec,
    EngineCallbacks,
    EngineMessage,
    EngineUnavailable,
    PermissionContext,
    PermissionDecision,
    ResumeFailed,
    SpawnFailed,
    StartCancelled,
    validate_model,
)
from .errors import ChatCommandError
from .hub import SessionHub
from .normalizer import (
    SUBAGENT_TASK_TYPES, TERMINAL_TASK_STATUSES, ChatEvent, Normalizer, NormalizerState, orphan_shell_end,
    orphan_subagent_end,
)

logger = logging.getLogger(__name__)

MAX_SEND_CHARS = 100_000
# Messages the user may have waiting while a turn runs (ADR-06); the 11th is refused.
MAX_QUEUED = 10
# `client_msg_id`s remembered in memory to drop a frame that reaches the runtime twice (FIFO).
SEEN_CLIENT_IDS_MAX = 512
# A turn the CLI started by itself (`TurnState.injected`) that says nothing for this long is let go
# (F3.6): the process may never send its `result`, and a chat "processing" for ever keeps the queue
# shut and the process from ever being evicted. Never applied to a turn the user began: a long silent
# command of the user's turn is legitimate and only they (or its `result`) end it.
INJECTED_TURN_STALE_SECONDS = 120.0
# A top-level `text_delta` this close after a `result` is the tail of the turn that just ended, not the
# start of a new one: marking it would invent a turn that nothing ends. A real injected turn also
# brings an `assistant` message, which marks it regardless of this window.
LATE_DELTA_GRACE_SECONDS = 2.0
# The live-only `subagent.progress` of one task reaches the screen at most once per this many seconds
# (S2): the CLI sends one per tool call, and five sub-agents in parallel would flood the readers.
SUBAGENT_PROGRESS_MIN_INTERVAL = 1.0
# A sub-agent in the background that sends nothing at all for this long (no task message, no tool call or
# result of its own or of a sub-agent it spawned) is given up (QA phase 4, bug 1): without a terminal signal
# it would keep the runtime from ever being idle and hold a slot of `max_processes` until the process dies.
# Above the 10 minutes a single Bash command may take, so a sub-agent waiting on its slowest tool survives.
# Its end is logged as `unresponsive`, never as completed; an approval still pending holds every release.
BACKGROUND_TASK_STALE_SECONDS = 900.0
# A terminal `task_updated` waits for its notification (it carries the summary), which the real CLI sends right
# after it. With the process silent for this long, none is coming: the housekeeping pass lets the end go as is.
PENDING_END_GRACE_SECONDS = 5.0
# Automation chat (ADR-AUT-01): when the last task or shell in the background ends after the turn did, the CLI usually
# wakes the agent with a turn of its own; the chat counts as settled only if none started within this long.
UNATTENDED_SETTLE_GRACE_SECONDS = 30.0


# -- the runtime ----------------------------------------------------------------------------------


async def _ignore_init(key: str, info: "InitInfo") -> None:
    return None


def _ignore_settled(key: str, summary: dict) -> None:
    return None


def _ignore_live_event(key: str, kind: str, payload: dict) -> None:
    return None


@dataclass
class InitInfo:
    """What the process told about itself at an `init`: the names it accepts as slash commands
    and, from `get_server_info()`, only the keys the product reads (`commands`, `models`)."""

    slash_commands: list[str] = field(default_factory=list)
    commands: list[dict] = field(default_factory=list)
    models: list[dict] = field(default_factory=list)


@dataclass
class RuntimeHooks:
    """What the service wants to hear about (each may be a no-op)."""

    on_stop: Callable[[str, dict], Awaitable[None]]
    # (key, kind): kind is `permissions.classify` of the tool ("tool" | "question" | "plan"). Told only for a
    # request of the MAIN agent, and only for the first of the main agent's requests open at a time (card 95).
    on_permission_pending: Callable[[str, str], Awaitable[None]]
    on_all_decided: Callable[[str], Awaitable[None]]
    on_session_id_changed: Callable[[str, str, str], Awaitable[None]]
    on_closed: Callable[[str, "ChatRuntime"], None]
    # The ONE producer of `session.state` (contract 4): the service, which reads the row.
    state_payload: Callable[[str], Awaitable[dict]]
    # Told, from the owner task, after every `init` (the process was asked for its server info).
    on_init: Callable[[str, "InitInfo"], Awaitable[None]] = _ignore_init
    # Automation chat only, synchronous (the listener only queues): once per run, when the chat is settled (a turn
    # ended, nothing queued, nothing left in the background), with a summary of names and codes, never content.
    on_settled: Callable[[str, dict], None] = _ignore_settled
    # Live-only signals the runner reads (today `rate_limit`, with the payload of the event).
    on_live_event: Callable[[str, str, dict], None] = _ignore_live_event


@dataclass
class QueuedMessage:
    """A message the user sent during a turn: logged at once, written to the process only when
    the turn in course ends."""

    message_id: str
    client_msg_id: str | None
    text: str
    queued_at: float


@dataclass
class TurnState:
    """What the runtime knows of the turns of its process (replaces the old `turn_running` flag)."""

    active: bool = False  # a turn is in course in the process (ours, or one the CLI started by itself)
    injected: bool = False  # `active` was set by an assistant message we did not ask for
    interrupting: bool = False  # "Interrupt" was asked and the turn has not ended yet
    queue: deque = field(default_factory=deque)  # of QueuedMessage, at most MAX_QUEUED
    background_tasks: set = field(default_factory=set)  # task ids alive in the background
    # Shells the CLI still runs (card 339). Apart from the sub-agents: a shell sends nothing while it runs, so it
    # is never given up for silence.
    background_shells: set = field(default_factory=set)
    # Of those, the ones marked to keep running (card 95). They still protect the process from eviction.
    released_shells: set = field(default_factory=set)

    @property
    def holding_shells(self) -> set:
        """The shells whose end the user still waits for: they hold the notice and show the chat as running."""
        return self.background_shells - self.released_shells

    @property
    def busy(self) -> bool:
        """A turn runs or a message waits for the next one: the chat is not at rest."""
        return self.active or bool(self.queue)


@dataclass
class _Command:
    kind: str
    args: dict
    future: asyncio.Future = field(default_factory=lambda: asyncio.get_running_loop().create_future())


@dataclass
class _Pending:
    future: asyncio.Future
    tool_name: str
    tool_input: dict
    suggestions: list[dict]
    connector: str | None
    created: float
    # `BrowserState.generation` when the card of a browser tool was opened; None for any other tool.
    browser_generation: int | None = None
    # The CLI itself was in plan mode when it made this browser call.
    cli_planning: bool = False


class ChatRuntime:
    # With an allowlist the allowed connectors load in the background after connect(): wait
    # (bounded) for them to leave `pending` before the first query, or the first turn would
    # start without their tools.
    connector_settle_seconds = 15.0
    connector_poll_seconds = 0.5
    # `/chrome` (card 349): how long the state of the browser server may take, the whole query included. Well under
    # `command_timeout`, which also covers the message that follows.
    chrome_status_seconds = 5.0
    chrome_poll_seconds = 0.5

    def __init__(
        self,
        *,
        session_key: str,
        hub: SessionHub,
        engine: ChatEngine,
        spec: ChatSpec,
        hooks: RuntimeHooks,
        resumed: bool,
        clock: Callable[[], float] = time.monotonic,
        command_timeout: float = DEFAULT_COMMAND_TIMEOUT,
    ):
        self.session_key = session_key
        self.hub = hub
        self.store = hub.store
        self.engine = engine
        self.spec = spec
        self.hooks = hooks
        self.clock = clock
        self.command_timeout = command_timeout
        self.normalizer = Normalizer(NormalizerState(
            claude_session_id=spec.resume or spec.session_id, model=spec.model, resuming=resumed,
        ))
        self.inbox: asyncio.Queue[_Command] = asyncio.Queue()
        self.pending: dict[str, _Pending] = {}
        self.process: ChatProcess | None = None
        self.turn = TurnState()
        self._seen_client_ids: dict[str, None] = {}
        # The PRODUCT mode the gates of the product read (the shell gate, and "allow everything"). While a
        # switch is in flight they read the stricter side (`permissions.gate_mode_during_switch`): it turns to
        # "acceptEdits" BEFORE the process does and leaves it only AFTER the process confirms, and it becomes
        # "allow everything" only once the process and the row have it, so the window of a switch always has
        # the gates on.
        self.permission_mode = spec.permission_mode
        # The browser this conversation acts on (card 349), for as long as this process lives.
        self.browser = browser.BrowserState()
        # Browser calls (tool_use_id) the hook turned into a card while the CLI was in plan mode: `can_use_tool` is not
        # told the mode of the CLI, and must not let such a call through on the grant of the conversation.
        self._browser_calls_in_plan: set[str | None] = set()
        self.last_activity = clock()
        self._last_process_message = clock()  # the last time the PROCESS said anything (not the user)
        self._last_turn_end: float | None = None
        self.closing_reason: str | None = None
        self.stop_pushed_for_turn = False
        # Card 95: the main agent's permission requests still open that were told to `on_permission_pending` as a
        # batch: while any is open, a new one of the main agent is not told again (one notice per wait).
        self._attention_permission_ids: set[str] = set()
        self.init_info: InitInfo | None = None
        self._owner: asyncio.Task | None = None
        self._ready: asyncio.Future | None = None
        self._background: set[asyncio.Task] = set()
        self.alive = False
        # tool_use_id of a sub-agent's tool -> the tool use that spawned that sub-agent (S4): tells the
        # permission card which sub-agent asks. Entries of a sub-agent go when it ends.
        self.agent_tool_parent: dict[str, str] = {}
        self._progress_sent_at: dict[str, float] = {}  # task_id -> clock of its last live progress
        self._task_signal_at: dict[str, float] = {}  # background task_id -> clock of its last message
        # Automation chat: the run is over once the chat is settled (`_settle_if_ready`), told once.
        self._unattended_turn_ended = False
        self._settled_told = False
        self._last_turn: dict = {}
        self._run_denials: list[str] = []  # tool names denied during the run, every turn, in order
        self._settle_timer: asyncio.Task | None = None
        # Whether the agent did anything (an answer, a tool) since the last message handed to the process.
        self._worked = False
        # The message that resumes a run was sent and its real end did not come yet (`_ends_without_answer`).
        self._resuming = False
        self._end_held = False  # a turn ended without answering that message: the settle waits for its turn

    # -- lifecycle ------------------------------------------------------------------------------

    async def start(self) -> None:
        """Spawn and connect inside the owner task; returns when the process is up. Raises
        what the engine raises (SpawnFailed, ResumeFailed, EngineUnavailable)."""
        loop = asyncio.get_running_loop()
        self._ready = loop.create_future()
        self._owner = loop.create_task(self._owner_main(), name=f"chat-owner:{self.session_key}")
        try:
            await asyncio.shield(self._ready)
        except BaseException:
            # The starter was cancelled or the spawn failed: nothing may be left running.
            if not self._owner.done():
                self._owner.cancel()
            raise

    async def close(self, reason: str, timeout: float = 15.0) -> None:
        """Ask the owner task to finish and wait for it (cancelling it after `timeout`)."""
        owner = self._owner
        if owner is None or owner.done():
            return
        self.closing_reason = self.closing_reason or reason
        self.inbox.put_nowait(_Command("close", {"reason": reason}))
        done, _ = await asyncio.wait({owner}, timeout=timeout)
        if not done:
            owner.cancel()
            await asyncio.wait({owner}, timeout=5.0)

    @property
    def turn_running(self) -> bool:
        """Read only: a turn runs or a message waits for the next one."""
        return self.turn.busy

    @property
    def idle(self) -> bool:
        """Nobody reading, no turn, nothing waiting, nothing to approve: safe to evict (ADR-39, SA10)."""
        return not self.hub.readers and not self.working

    @property
    def working(self) -> bool:
        """Closing the process now would cut something short: `idle` without the readers (a screen left open cuts
        nothing). The shells marked to keep running count: the agent loses them with the process."""
        return bool(self.working_besides_kept_shells or self.turn.background_shells)

    @property
    def working_besides_kept_shells(self) -> bool:
        """`working` without the shells marked to keep running: what the resume of a run waits for."""
        return bool(
            self.turn.busy or self.pending or self.turn.background_tasks or self.turn.holding_shells
        )

    @property
    def pid(self) -> int | None:
        return getattr(self.process, "pid", None)

    def snapshot(self) -> dict:
        return {
            "process": "running" if self.alive else "stopped",
            "turn": "running" if self.turn.busy else "idle",
            "queued": len(self.turn.queue),
            "pending_permissions": len(self.pending),
            "background_tasks": len(self.turn.background_tasks),
            "background_shells": len(self.turn.background_shells),
        }

    # -- commands (the only way in) -------------------------------------------------------------

    async def submit(self, kind: str, **args: Any) -> Any:
        if not self.alive:
            raise ChatCommandError("engine_unavailable", "the conversation process is not running")
        command = _Command(kind, args)
        self.inbox.put_nowait(command)
        try:
            return await asyncio.wait_for(asyncio.shield(command.future), self.command_timeout)
        except asyncio.TimeoutError:
            raise ChatCommandError("process_error", f"{kind} did not finish in {self.command_timeout:g}s") from None

    async def _execute(self, command: _Command) -> bool:
        """Run one command in the owner task. Returns False to stop the loop."""
        try:
            if command.kind == "close":
                self.closing_reason = self.closing_reason or command.args.get("reason", "terminated")
                if not command.future.done():
                    command.future.set_result(None)
                return False
            result = await getattr(self, f"_cmd_{command.kind}")(**command.args)
            if not command.future.done():
                command.future.set_result(result)
        except ChatCommandError as exc:
            if not command.future.done():
                command.future.set_exception(exc)
        except Exception as exc:  # noqa: BLE001 - the process misbehaved; tell the caller, keep the loop
            logger.warning("chat %s: command %s failed (%s)", self.session_key, command.kind, type(exc).__name__)
            if not command.future.done():
                command.future.set_exception(ChatCommandError("process_error", f"{type(exc).__name__}"))
        return True

    async def _cmd_send(self, text: str, client_msg_id: str | None = None) -> None:
        if not text or len(text) > MAX_SEND_CHARS:
            raise ChatCommandError("invalid_frame", "text must be 1 to 100000 characters")
        if await self._already_taken(client_msg_id):
            return  # the same frame reached us twice: one message
        message_id = uuid.uuid4().hex
        self.last_activity = self.clock()
        if self.turn.busy:
            # No await between this check and the append: a `turn.ended` of the reader can only
            # see the queue after the message is in it, and then it dispatches it.
            if len(self.turn.queue) >= MAX_QUEUED:
                raise ChatCommandError("queue_full", "the queue holds at most %d messages" % MAX_QUEUED)
            self._remember_client_id(client_msg_id)
            item = QueuedMessage(message_id, client_msg_id, text, self.last_activity)
            self.turn.queue.append(item)
            try:
                await self.hub.publish("message.user", self._user_payload(message_id, client_msg_id, text, "queued"))
            except BaseException:
                # Not written: the client is told it failed, so it must be able to send it again.
                if item in self.turn.queue:
                    self.turn.queue.remove(item)
                    self._forget_client_id(client_msg_id)
                raise
            await self._emit_state()
            return
        self._remember_client_id(client_msg_id)
        self.turn.active = True
        self.stop_pushed_for_turn = False
        try:
            # Persisted BEFORE the query: a crash between the two leaves the user's words in the log.
            try:
                await self.hub.publish("message.user", self._user_payload(message_id, client_msg_id, text, "sent"))
            except BaseException:
                self._forget_client_id(client_msg_id)  # not written: a resend must not be taken as a duplicate
                raise
            await self._emit_state()
            self._worked = False
            await self._query(text)
        except BaseException as exc:
            # A turn that never started must not hold the chat "running" (and the queue shut) for ever.
            self.turn.active = False
            if isinstance(exc, Exception):
                await self._settle_idle()
            raise

    async def _query(self, text: str) -> None:
        """Hand a message, already logged as it was typed, to the process. `/chrome` goes as the state of browser access
        plus the text after it (card 349); in an automation chat nobody typed it, so it goes as it is."""
        request = browser.chrome_command_request(text) if self.spec.unattended is None else None
        if request is not None:
            reading = await self._browser_reading() if self.spec.chrome else None
            status = browser.chrome_status(self.spec.chrome, self.spec.chrome_off_reason, reading)
            text = browser.chrome_command_prompt(status, request)
            # A turn the CLI started by itself may have come and gone during that wait: this one is ours.
            self.turn.active, self.turn.injected = True, False
        await self.process.query(text)

    async def _browser_reading(self) -> str | None:
        """The last reading of the browser server completed within `chrome_status_seconds`; None when there was none or
        the query failed. One deadline around it all: a single status call may take a minute. Runs in the owner task."""
        reading: str | None = None

        async def poll() -> None:
            nonlocal reading
            while True:
                reading = browser.server_reading(await self.process.get_mcp_status())
                if browser.reading_is_final(reading):
                    return
                await asyncio.sleep(self.chrome_poll_seconds)

        try:
            await asyncio.wait_for(poll(), self.chrome_status_seconds)
        except asyncio.TimeoutError:
            pass
        except Exception as exc:  # noqa: BLE001 - only information: the message goes out all the same
            logger.warning("chat %s: could not read the browser status (%s)", self.session_key, type(exc).__name__)
            return None
        return reading

    @staticmethod
    def _user_payload(message_id: str, client_msg_id: str | None, text: str, delivery: str) -> dict:
        return {"client_msg_id": client_msg_id, "message_id": message_id, "text": text, "origin": "ui",
                "delivery": delivery}

    async def _already_taken(self, client_msg_id: str | None) -> bool:
        if not client_msg_id:
            return False
        return client_msg_id in self._seen_client_ids or await self.store.find_user_message(
            self.session_key, client_msg_id
        )

    def _remember_client_id(self, client_msg_id: str | None) -> None:
        if not client_msg_id:
            return
        self._seen_client_ids[client_msg_id] = None
        while len(self._seen_client_ids) > SEEN_CLIENT_IDS_MAX:
            del self._seen_client_ids[next(iter(self._seen_client_ids))]

    def _forget_client_id(self, client_msg_id: str | None) -> None:
        if client_msg_id:
            self._seen_client_ids.pop(client_msg_id, None)

    async def _cmd_dispatch_next(self) -> None:
        """Write the first waiting message to the process (the turn before it just ended). Runs in
        the owner task, put there by the reader, and never raises: nobody waits for its future."""
        try:
            if self.turn.active:
                return  # the CLI began a turn of its own meanwhile: its `turn.ended` dispatches
            if not self.turn.queue:
                await self._settle_idle()  # an interrupt emptied the queue in the meantime
                return
            item = self.turn.queue.popleft()
            self.stop_pushed_for_turn = False
            self.turn.active = True
            self.last_activity = self.clock()
            try:
                await self.hub.publish("message.dequeued", {"message_id": item.message_id})
                await self._emit_state()
                self._worked = False
                await self._query(item.text)
            except Exception:  # noqa: BLE001 - the turn did not start: tell the user, free the chat
                logger.warning("chat %s: could not hand a queued message to the process", self.session_key,
                               exc_info=True)
                self.turn.active = False
                if self.spec.unattended is not None:
                    # Nobody is there to send it again, and the run would wait for an answer that never comes: the
                    # process closes and the attempt fails. Asked before the writes below, which may fail as well.
                    self.inbox.put_nowait(_Command("close", {"reason": "dispatch_failed"}))
                # The process is alive: not "closed". The end-of-turn notice was held back for this
                # message (`service.on_stop` skips it while the queue is not empty), so it is owed now.
                await self._discard_queue("dispatch_failed", first=[item])
                await self._settle_idle()
                await self._notify_turn_over()
        except Exception:  # noqa: BLE001
            logger.exception("chat %s: dispatching the queue failed", self.session_key)

    async def _notify_turn_over(self) -> None:
        try:
            await self._on_stop({})
        except Exception:  # noqa: BLE001 - a notification never breaks the dispatch
            logger.warning("chat %s: could not notify the end of the turn", self.session_key, exc_info=True)

    async def _discard_queue(self, reason: str, first: list | None = None) -> bool:
        """Empty the queue with ONE `message.discarded` (nothing when there is nothing to discard).
        `first` are messages already taken out of it that go in the same event, ahead of the rest."""
        items = [*(first or []), *self.turn.queue]
        self.turn.queue.clear()
        if not items:
            return False
        await self.hub.publish("message.discarded", {
            "message_ids": [item.message_id for item in items], "reason": reason,
        })
        return True

    async def _settle_idle(self) -> None:
        """The one place that declares the chat at rest: the row says `idle` and the screen hears it."""
        await self.store.update_chat_session(self.session_key, status="idle")
        await self._emit_state()

    def request_stale_turn_release(self) -> None:
        """Called by the housekeeping pass: ask the owner task to let go of an injected turn that has
        been silent for too long (it re-checks, the state may have moved on by the time it runs)."""
        if self.alive and self._injected_turn_is_stale():
            self.inbox.put_nowait(_Command("release_stale_turn", {}))

    def _injected_turn_is_stale(self) -> bool:
        return (
            self.turn.active and self.turn.injected and not self.pending
            and self.clock() - self._last_process_message > INJECTED_TURN_STALE_SECONDS
        )

    async def _cmd_release_stale_turn(self) -> None:
        if not self._injected_turn_is_stale():
            return
        logger.warning("chat %s: an injected turn sent no message for %gs, letting it go", self.session_key,
                       INJECTED_TURN_STALE_SECONDS)
        self.turn.active = self.turn.injected = self.turn.interrupting = False
        # If its `result` comes after all it is an ordinary `turn.ended`: the flags are already down,
        # and a dispatch that found a turn running does nothing (`_cmd_dispatch_next`).
        if self.turn.queue:
            await self._cmd_dispatch_next()
        else:
            await self._settle_idle()

    async def _cmd_interrupt(self) -> None:
        # What waited is discarded first, so no turn picks it up when the interrupted one ends.
        if await self._discard_queue("interrupted"):
            await self._emit_state()
        if self.turn.active:
            self.turn.interrupting = True
        # Pending approvals end first (database, then the waiting futures), then the process.
        await self._cancel_pending("cancelled")
        await self.process.interrupt()

    async def _cmd_set_model(self, model: str) -> None:
        try:
            validate_model(model)
        except ArgvValueError:
            raise ChatCommandError("model_not_allowed", "not a model alias or id") from None
        # The CLI answers the control request (a refusal raises): that answer is the confirmation.
        # It still names the model only in the `init` of the NEXT turn, which then adds nothing
        # when it carries the same name (the normalizer was told).
        await self.process.set_model(model)
        self.normalizer.state.model = model
        await self.hub.publish("model.changed", {"model": model})
        await self.store.update_chat_session(self.session_key, model=model)
        await self._emit_state()

    async def _cmd_set_permission_mode(self, mode: str) -> None:
        if mode not in ALLOWED_PERMISSION_MODES:
            raise ChatCommandError("mode_not_allowed", "only default, acceptEdits, plan and fullAccess are allowed")
        previous = self.permission_mode
        self.permission_mode = permissions.gate_mode_during_switch(previous, mode)
        try:
            await self.process.set_permission_mode(mode)
        except BaseException:
            self.permission_mode = previous  # the CLI refused (or the call was cut): nothing changed
            raise
        try:
            await self.store.update_chat_session(self.session_key, permission_mode=mode)
        except Exception:
            # The CLI already applied `mode` but the row cannot say so: the process, the row and the
            # screen would disagree with nobody told. The one defined outcome: nothing is confirmed
            # (the caller gets `process_error`, the screen keeps the mode it shows) and the
            # conversation closes, so the next start reads the row, which is what the user last saw
            # confirmed. Until it closes the gate keeps the stricter reading of the two modes.
            logger.exception("chat %s: could not store the new permission mode", self.session_key)
            self.permission_mode = permissions.gate_mode_during_switch(previous, mode, applied=True)
            self.closing_reason = self.closing_reason or "mode_not_saved"
            self.inbox.put_nowait(_Command("close", {"reason": "mode_not_saved"}))
            raise ChatCommandError("process_error", "the new mode could not be saved; the conversation was closed") from None
        # A stricter mode counts at once; "allow everything" only once the screen was told (`mode.changed` written and
        # fanned out): if that event fails, the gates stay on the stricter side of the switch.
        if mode != FULL_ACCESS:
            self.permission_mode = mode
        await self.hub.publish("mode.changed", {"permission_mode": mode})
        self.permission_mode = mode
        await self._emit_state()

    async def _cmd_init_info(self, slash_commands: list[str]) -> None:
        """After an `init`: ask the process for its commands and models (only `commands` and
        `models` are read, A13) and tell the service. Never fails the loop: a catalog that could
        not be refreshed is not a broken conversation.

        The CLI adds the model it was started with to its own list, spelled as it was given, even one that does not
        exist (observed on 2.1.358). That entry is what the person typed, not news from the binary, so it is left out:
        a typed model never joins the catalog (one already there is not affected)."""
        try:
            server_info = await self.process.get_server_info()
            info = InitInfo(
                slash_commands=slash_commands,
                commands=[item for item in server_info.get("commands") or [] if isinstance(item, dict)],
                models=[
                    item for item in server_info.get("models") or []
                    if isinstance(item, dict) and (self.spec.model is None or item.get("value") != self.spec.model)
                ],
            )
            changed = info != self.init_info
            self.init_info = info
            if changed:  # every turn brings an `init`; the service hears only about news
                await self.hooks.on_init(self.session_key, info)
        except Exception:  # noqa: BLE001
            logger.warning("chat %s: could not refresh the catalog from the process", self.session_key, exc_info=True)

    # -- the owner task -------------------------------------------------------------------------

    def _callbacks(self) -> EngineCallbacks:
        return EngineCallbacks(
            can_use_tool=self._can_use_tool,
            on_stop=self._on_stop,
            connector_gate=lambda tool_name: connectors.gate_pre_tool_use(tool_name, self.spec.connector_policy),
            current_permission_mode=lambda: self.permission_mode,
            unattended_gate=self._unattended_verdict if self.spec.unattended is not None else None,
            browser_gate=self._browser_hook,
            browser_result=self._browser_result,
            browser_failure=self.browser.on_failure,
        )

    async def _owner_main(self) -> None:
        reader_task: asyncio.Task | None = None
        try:
            await self._end_subagents_of_gone_processes()
            await self._load_original_parents()
            try:
                self.process = await asyncio.wait_for(
                    self.engine.spawn(self.spec, self._callbacks()), self.spec.connect_timeout + 5
                )
            except asyncio.TimeoutError:
                if self.spec.resume:
                    raise ResumeFailed("connect timed out") from None
                raise SpawnFailed("process_error", "connect timed out") from None
            if self.spec.connector_policy.allowed:
                await self._settle_connectors()
            exposed = connectors.audit(
                await self.process.get_mcp_status(), None, self.spec.connector_policy
            )
            if exposed:
                raise SpawnFailed("connector_exposed", "connectors still loaded: " + ", ".join(exposed))
            await self.store.update_chat_session(
                self.session_key, status="idle", runtime_owner_pid=os.getpid(), last_error=None
            )
            self.alive = True
            if not self._ready.done():
                self._ready.set_result(None)
        except asyncio.CancelledError:
            await self._finish()
            if not self._ready.done():
                self._ready.set_exception(StartCancelled())
            raise
        except BaseException as exc:  # noqa: BLE001 - reported to the starter, after the cleanup
            await self._finish()
            if not isinstance(exc, (SpawnFailed, ResumeFailed, EngineUnavailable)):
                # Anything else between connect() and "ready" (a status call, the database) is a
                # failed start the service can record, not an unhandled error.
                logger.warning("chat %s: start failed (%s)", self.session_key, type(exc).__name__)
                exc = SpawnFailed("process_error", type(exc).__name__)
            if not self._ready.done():
                self._ready.set_exception(exc)
            return

        try:
            reader_task = asyncio.create_task(self._read_loop(), name=f"chat-reader:{self.session_key}")
            while True:
                getter = asyncio.ensure_future(self.inbox.get())
                await asyncio.wait({getter, reader_task}, return_when=asyncio.FIRST_COMPLETED)
                if not getter.done():
                    getter.cancel()
                    self.closing_reason = self.closing_reason or "process_exit"
                    break
                if not await self._execute(getter.result()):
                    break
        finally:
            if reader_task is not None:
                reader_task.cancel()
                await asyncio.gather(reader_task, return_exceptions=True)
            await self._finish()

    async def _end_subagents_of_gone_processes(self) -> None:
        """Before this process starts, a sub-agent the log still has running belongs to a process that is gone
        without closing it (QA phase 4, bug 4): its end goes in the log, so no screen keeps it running. The boot
        does the same; this also covers a close that could not be written. Never stops the start."""
        try:
            for open_subagent in await self.store.open_subagents(self.session_key):
                end = orphan_subagent_end(open_subagent["parent_tool_use_id"], open_subagent["task_id"])
                await self.hub.publish(end.kind, end.payload)
            for task_id in await self.store.open_shells(self.session_key):
                end = orphan_shell_end(task_id)
                await self.hub.publish(end.kind, end.payload)
        except Exception:  # noqa: BLE001 - a log that cannot be tidied is not a conversation that cannot start
            logger.exception("chat %s: could not end the sub-agents of an earlier process", self.session_key)

    async def _load_original_parents(self) -> None:
        """A sub-agent of an earlier process can be resumed in this one: its new run is logged under the tool use that
        first spawned it (card 423). Never stops the start: without the map it is logged as a new sub-agent."""
        try:
            self.normalizer.state.original_parents = await self.store.first_task_parents(self.session_key)
        except Exception:  # noqa: BLE001
            logger.exception("chat %s: could not read the sub-agents of the earlier processes", self.session_key)

    async def _settle_connectors(self) -> None:
        loop = asyncio.get_running_loop()
        deadline = loop.time() + self.connector_settle_seconds
        while loop.time() < deadline:
            status = await self.process.get_mcp_status()
            servers = [s for s in (status or {}).get("mcpServers") or [] if connectors.is_claudeai(s)]
            if servers and all(s.get("status") != "pending" for s in servers):
                return
            await asyncio.sleep(self.connector_poll_seconds)

    async def _finish(self) -> None:
        """Close in a fixed order: approvals in the database, then their futures, then the
        process, then the row. Runs on every exit, cancellation included."""
        self.alive = False
        if self._settle_timer is not None:
            self._settle_timer.cancel()
        self.turn.active = self.turn.injected = self.turn.interrupting = False  # a dead process runs no turn
        self.turn.background_tasks.clear()  # nor any task in the background
        self.turn.background_shells.clear()
        self.turn.released_shells.clear()
        self._task_signal_at.clear()
        self.agent_tool_parent.clear()
        self._progress_sent_at.clear()
        reason = self.closing_reason or "shutdown"
        pending_status = "expired" if reason in ("idle", "expired") else "cancelled"
        try:
            await self._cancel_pending(pending_status)
        except Exception:  # noqa: BLE001
            logger.exception("chat %s: could not close pending approvals", self.session_key)
        if self.process is not None:
            try:
                await self.process.close()
            except Exception:  # noqa: BLE001
                logger.exception("chat %s: process close failed", self.session_key)
        for entry in list(self.pending.values()):
            if not entry.future.done():
                entry.future.set_result(
                    PermissionDecision(behavior="deny", message="cancelled", interrupt=True)
                )
        self.pending.clear()
        try:
            if self.process is not None:
                await self.store.update_chat_session(
                    self.session_key,
                    status="failed" if reason == "connector_exposed" else "stopped",
                    runtime_owner_pid=None,
                )
                # What was still waiting will never be sent: the log says so before it says "closed".
                await self._discard_queue("closed")
                # Nor will a sub-agent of this process run on: none stays "running" in the log.
                for event in self.normalizer.close_open_tasks():
                    await self.hub.publish(event.kind, event.payload)
                await self.hub.publish("status", {"code": "closed", "reason": reason})
                await self._emit_state()
            else:
                # Never came up: the service records why; here only the owner mark goes.
                await self.store.update_chat_session(self.session_key, runtime_owner_pid=None)
        except Exception:  # noqa: BLE001
            logger.exception("chat %s: could not record the close", self.session_key)
        if self._background:
            # Announcements and withdrawals still in flight: let them land before the key is forgotten.
            await asyncio.wait(set(self._background), timeout=5.0)
        self.hooks.on_closed(self.session_key, self)

    async def _emit_state(self) -> None:
        """Live `session.state` frame, built by the service from the stored row and the live
        runtime (never from this runtime's own idea of the spec: `set_model` and
        `set_permission_mode` change the row)."""
        try:
            self.hub.emit("session.state", await self.hooks.state_payload(self.session_key))
        except Exception:  # noqa: BLE001 - a state frame must never break a command
            logger.exception("chat %s: could not build the session state", self.session_key)

    # -- reading --------------------------------------------------------------------------------

    async def _read_loop(self) -> None:
        async for message in self.process.messages():
            try:
                await self._handle_message(message)
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - one bad message must not end the conversation
                logger.exception("chat %s: could not handle a %s message", self.session_key, message.kind)

    async def _handle_message(self, message: EngineMessage) -> None:
        self.last_activity = self._last_process_message = self.clock()
        self._note_resumed_turn(message)
        self._note_injected_turn(message)
        self._note_work(message)
        background_changed = message.kind == "task" and self._track_background_task(message.data)
        if background_changed:
            await self._emit_state()
        self._note_background_signal(message)
        if message.kind == "init":
            exposed = connectors.audit(
                {"mcpServers": message.data.get("mcp_servers")}, message.data.get("tools"), self.spec.connector_policy
            )
            if exposed:
                await self._connector_exposed(exposed)
                return
        for event in self.normalizer.feed(message):
            await self._handle_event(event)
        if message.kind == "task" and self._sync_background_shells():
            background_changed = True
            await self._emit_state()
        if background_changed:
            self._schedule_settle_check()
        if message.kind == "init":
            # The process may only be asked from the owner task (ADR-39): leave it a note.
            slash_commands = [name for name in message.data.get("slash_commands") or [] if isinstance(name, str)]
            self.inbox.put_nowait(_Command("init_info", {"slash_commands": slash_commands}))

    def _note_injected_turn(self, message: EngineMessage) -> None:
        """The CLI can start a turn by itself (a background task finished). The first top-level words
        of the main agent with no turn of ours mark the chat busy, so a message sent now waits for
        that turn's `result` instead of being swallowed by it. A sub-agent's words (it has a
        `parent_tool_use_id`) and the synthetic messages of the CLI never mark a turn."""
        if (
            message.kind in ("assistant", "text_delta")
            and message.parent_tool_use_id is None
            and message.model != "<synthetic>"
            and not self.turn.active
            and not self._is_late_delta(message)
        ):
            self.turn.active = True
            self.turn.injected = True

    def _note_resumed_turn(self, message: EngineMessage) -> None:
        """After a turn that did not answer the message that resumes the run, the `init` is the first sign of the turn
        that does (the model may take longer than the grace to say anything). It is a turn of ours, not an injected
        one: a long silence of it is legitimate."""
        if self._end_held and message.kind == "init" and not self.turn.active:
            self._end_held = False
            self._cancel_settle_check()
            self.turn.active = True

    def _note_work(self, message: EngineMessage) -> None:
        """An answer or a tool result since the last message is work done; the CLI's own words for a refused call
        (synthetic, or carrying the error) are not."""
        if message.kind == "user_tool_result" or (
            message.kind == "assistant" and message.model != "<synthetic>" and not (message.data or {}).get("error")
        ):
            self._worked = True

    def _track_background_task(self, data: dict) -> bool:
        """Sub-agents in the background keep the process from being evicted (S6). One enters on its
        start (`is_backgrounded`, probe H-C) and leaves on its FIRST terminal signal, whichever of
        `task_updated` and `task_notification` comes first. True when the set changed."""
        task_id, tasks = data.get("task_id"), self.turn.background_tasks
        if (
            data.get("event") == "started" and data.get("task_type") in SUBAGENT_TASK_TYPES
            and task_id not in tasks and self.normalizer.starts_in_background(data)
        ):
            tasks.add(task_id)
            self._task_signal_at[task_id] = self.clock()
            return True
        if data.get("status") in TERMINAL_TASK_STATUSES and task_id in tasks:
            tasks.discard(task_id)
            self._task_signal_at.pop(task_id, None)
            return True
        return False

    def _sync_background_shells(self) -> bool:
        """The shells still running (card 339) are the ones the normalizer has open: one rule for the log and for
        the live state, so neither can keep a shell the other ended. True when the set changed."""
        self.turn.released_shells = set(self.normalizer.state.released_shells)
        open_shells = set(self.normalizer.state.shells)
        if open_shells == self.turn.background_shells:
            return False
        self.turn.background_shells = open_shells
        return True

    def _note_background_signal(self, message: EngineMessage) -> None:
        """Any raw message of a background sub-agent restarts its silence clock, the throttled progress and
        what the ceiling drops included: a task message names its task, anything else its parent tool use.
        A sub-agent it spawned counts for it too (walked up through the tool that spawned each one)."""
        tasks = self.turn.background_tasks
        if not tasks:
            return
        known = self.normalizer.state.tasks
        if message.kind == "task":
            task = known.get(message.data.get("task_id"))
            parent = task.parent_tool_use_id if task is not None else None
        else:
            parent = message.parent_tool_use_id
        now, seen = self.clock(), set()
        while parent and parent not in seen:
            seen.add(parent)
            for task_id in tasks:
                task = known.get(task_id)
                if task is not None and task.parent_tool_use_id == parent:
                    self._task_signal_at[task_id] = now
            parent = self.agent_tool_parent.get(parent)

    def request_stale_task_release(self) -> None:
        """Called by the housekeeping pass: ask the owner task to give up the background sub-agents that
        have been silent for too long (it re-checks, the state may have moved on by the time it runs)."""
        if self.alive and self._stale_background_tasks():
            self.inbox.put_nowait(_Command("release_stale_tasks", {}))

    def _stale_background_tasks(self) -> list[str]:
        if self.pending:
            return []  # an approval waits: whoever asked is legitimately silent, nothing is given up
        now = self.clock()
        return [
            task_id for task_id in self.turn.background_tasks
            if now - self._task_signal_at.get(task_id, self._last_process_message) > BACKGROUND_TASK_STALE_SECONDS
        ]

    async def _cmd_release_stale_tasks(self) -> None:
        stale = self._stale_background_tasks()
        if not stale:
            return
        for task_id in stale:
            logger.warning("chat %s: background task %s sent no message for %gs, giving it up", self.session_key,
                           task_id, BACKGROUND_TASK_STALE_SECONDS)
            self.turn.background_tasks.discard(task_id)
            self._task_signal_at.pop(task_id, None)
            event = self.normalizer.give_up_task(task_id)
            if event is not None:
                await self._handle_event(event)
        await self._emit_state()
        self._schedule_settle_check()

    def request_pending_ends_release(self) -> None:
        """Called by the housekeeping pass: an end that came only as `task_updated` waits for the notification
        that normally follows it at once; with the process quiet since, none is coming, and the end goes out as
        it is (else a quiet chat would keep the sub-agent "running")."""
        if self.alive and self._pending_ends_are_stale():
            self.inbox.put_nowait(_Command("release_pending_ends", {}))

    def _pending_ends_are_stale(self) -> bool:
        return bool(self.normalizer.state.pending_ends) and (
            self.clock() - self._last_process_message > PENDING_END_GRACE_SECONDS
        )

    async def _cmd_release_pending_ends(self) -> None:
        if not self._pending_ends_are_stale():
            return
        for event in self.normalizer.release_pending_ends():
            await self._handle_event(event)

    def _is_late_delta(self, message: EngineMessage) -> bool:
        return (
            message.kind == "text_delta" and self._last_turn_end is not None
            and self.clock() - self._last_turn_end < LATE_DELTA_GRACE_SECONDS
        )

    async def _handle_event(self, event: ChatEvent) -> None:
        if not event.persist:
            if event.kind != "subagent.progress" or self._progress_due(event.payload.get("task_id")):
                self.hub.emit(event.kind, event.payload)
            if event.kind == "rate_limit":
                self._tell_live_event(event.kind, event.payload)
            return
        if event.kind == "session.id_changed":
            # `/clear`: before anything that waits or can fail, so no grant reaches the new conversation.
            self.browser.clear()
        if event.kind in ("session.started", "session.resumed") and "permission_mode" in event.payload:
            # The CLI reports the mode IT runs in ("acceptEdits" for "allow everything"); the screen shows the product's.
            event.payload["permission_mode"] = permissions.product_mode_for_screen(
                event.payload["permission_mode"], self.permission_mode
            )
        await self.hub.publish(event.kind, event.payload)
        if event.kind == "message.assistant" and event.payload.get("parent_tool_use_id"):
            self._note_subagent_tools(event.payload)
        elif event.kind == "subagent.ended":
            self._forget_subagent(event.payload)
        if event.kind in ("session.started", "session.resumed"):
            await self.store.update_chat_session(self.session_key, status="running")
        elif event.kind == "session.id_changed":
            await self.hooks.on_session_id_changed(
                self.session_key, event.payload["previous"], event.payload["current"]
            )
        elif event.kind == "model.changed":
            await self.store.update_chat_session(self.session_key, model=event.payload["model"])
        elif event.kind == "turn.ended":
            # After the event is logged: a chat that says it is not running has already told so.
            self.turn.active = self.turn.injected = self.turn.interrupting = False
            self._last_turn_end = self.clock()
            if self.turn.queue:
                # The next message goes out from the owner task (ADR-39); until then the chat is
                # busy, so it never shows "idle" between two turns of the queue.
                self.inbox.put_nowait(_Command("dispatch_next", {}))
            else:
                await self._settle_idle()
            if self.spec.unattended is not None:
                self._note_unattended_turn_end(event.payload)
                if self._ends_without_answer(event.payload):
                    self._end_held = True
                    self._cancel_settle_check()  # the grace counts from this end, not from an earlier one
                    self._schedule_settle_check()
                else:
                    self._settle_if_ready()

    def _progress_due(self, task_id: str | None) -> bool:
        now = self.clock()
        last = self._progress_sent_at.get(task_id)
        if last is not None and now - last < SUBAGENT_PROGRESS_MIN_INTERVAL:
            return False
        self._progress_sent_at[task_id] = now
        return True

    def _note_subagent_tools(self, payload: dict) -> None:
        parent = payload["parent_tool_use_id"]
        for block in payload.get("blocks") or []:
            if block.get("type") == "tool_use" and block.get("id"):
                self.agent_tool_parent[block["id"]] = parent

    def _forget_subagent(self, payload: dict) -> None:
        parent = payload.get("parent_tool_use_id")
        for tool_use_id in [key for key, value in self.agent_tool_parent.items() if value == parent]:
            del self.agent_tool_parent[tool_use_id]
        self._progress_sent_at.pop(payload.get("task_id"), None)

    def _subagent_of(self, context: PermissionContext) -> str | None:
        """The tool use that spawned the sub-agent asking (S4): by the tool's own id when its call is
        already in the log, else by the asking agent (its `agent_id` is the task id, probe H-C)."""
        parent = self.agent_tool_parent.get(context.tool_use_id)
        if parent is None and context.agent_id:
            task = self.normalizer.state.tasks.get(context.agent_id)
            parent = task.parent_tool_use_id if task is not None else None
        return parent

    async def _connector_exposed(self, names: list[str]) -> None:
        detail = "connectors loaded outside the allowlist: " + ", ".join(names)
        await self.hub.publish("status", {"code": "spawn_failed", "reason": "connector_exposed", "detail": detail})
        await self.store.update_chat_session(
            self.session_key, status="failed",
            last_error={"code": "spawn_failed", "reason": "connector_exposed", "detail": detail},
        )
        self.closing_reason = "connector_exposed"
        self.inbox.put_nowait(_Command("close", {"reason": "connector_exposed"}))

    # -- the automation chat (ADR-AUT-01) --------------------------------------------------------

    def _note_unattended_turn_end(self, payload: dict) -> None:
        self._unattended_turn_ended = True
        self._last_turn = payload
        for denial in payload.get("permission_denials") or []:
            name = denial.get("tool_name") if isinstance(denial, dict) else None
            if isinstance(name, str):
                self._note_denial(name)

    def _ends_without_answer(self, payload: dict) -> bool:
        """Card 443 (contingency C1): a CLI that resumes a conversation cut with a shell in the background first
        handles the notice that the shell stopped, as a turn of its own whose successful and empty `result` arrives
        right after our message. Taken for the answer, it would end the run as a success with nothing done. An error is
        never held."""
        status = payload.get("api_error_status")
        failed = bool(payload.get("is_error")) or (isinstance(status, int) and status >= 400)
        return self._resuming and not self._worked and not failed

    def _cancel_settle_check(self) -> None:
        if self._settle_timer is not None and not self._settle_timer.done():
            self._settle_timer.cancel()
        self._settle_timer = None

    async def _cmd_followup(
        self, text: str, before_send: Callable[[], None] | None = None, resuming: bool = False,
    ) -> None:
        """A new turn of the automation chat: the message that resumes the run (card 443). In the owner task, BEFORE
        the text goes: the settled of the turn before is forgotten (so this turn's end tells the observer once more),
        with its summary and its denials, and a settle check still pending from it is dropped. Then the same path as a
        message; the policy and its gate are untouched.

        `resuming`: the text is the message that resumes the run (`_ends_without_answer`).
        `before_send` runs once all that is forgotten, with no `await` in between: whoever starts to listen there
        hears of no turn that ended before this message. What it raises stops the message."""
        if self.spec.unattended is None:
            raise ChatCommandError("followup_unavailable", "this conversation is not an automation chat")
        self._cancel_settle_check()
        self._settled_told = False
        self._unattended_turn_ended = False
        self._last_turn = {}
        self._run_denials = []
        self._resuming = resuming
        self._end_held = False
        if before_send is not None:
            before_send()
        await self._cmd_send(text)

    def _note_denial(self, tool_name: str) -> None:
        tool_name = "Agent" if tool_name == "Task" else tool_name  # the hook says `Agent`, the result says `Task`
        if tool_name not in self._run_denials:
            self._run_denials.append(tool_name)

    def _settle_ready(self) -> bool:
        return (
            self.spec.unattended is not None and not self._settled_told and self._unattended_turn_ended
            and not self.turn.busy and not self.turn.background_tasks and not self.turn.background_shells
            and not self.pending
        )

    def _settle_if_ready(self) -> None:
        """Tell the observer, once per run, that the chat is settled: the summary of the last turn (codes and
        numbers) and the names of every tool denied during the run."""
        if not self._settle_ready():
            return
        self._settled_told = True
        self._resuming = self._end_held = False
        last = self._last_turn
        summary = {
            "is_error": bool(last.get("is_error")), "subtype": last.get("subtype"),
            "terminal_reason": last.get("terminal_reason"), "api_error_status": last.get("api_error_status"),
            "assistant_error": last.get("assistant_error"), "permission_denials": list(self._run_denials),
            "num_turns": last.get("num_turns"), "cost_usd": last.get("cost_usd"), "worked": self._worked,
        }
        try:
            self.hooks.on_settled(self.session_key, summary)
        except Exception:  # noqa: BLE001 - a listener never breaks the reader
            logger.exception("chat %s: the settled listener failed", self.session_key)

    def _schedule_settle_check(self) -> None:
        """The background emptied after the turn ended: give the CLI `UNATTENDED_SETTLE_GRACE_SECONDS` to wake the
        agent with a turn of its own (its end settles the chat); with none, the check settles it."""
        if not self._settle_ready() or (self._settle_timer is not None and not self._settle_timer.done()):
            return

        async def check_later() -> None:
            await asyncio.sleep(UNATTENDED_SETTLE_GRACE_SECONDS)
            if self.alive:
                self.inbox.put_nowait(_Command("check_settled", {}))

        self._settle_timer = asyncio.ensure_future(check_later())

    async def _cmd_check_settled(self) -> None:
        self._settle_if_ready()

    def _tell_live_event(self, kind: str, payload: dict) -> None:
        try:
            self.hooks.on_live_event(self.session_key, kind, payload)
        except Exception:  # noqa: BLE001
            logger.exception("chat %s: the live event listener failed", self.session_key)

    async def _unattended_verdict(
        self, tool_name: str, tool_input: object, agent_id: str | None,
    ) -> tuple[str, str | None]:
        """The one verdict of an automation chat, for the catch-all hook and for `can_use_tool` alike. Each
        denial goes to the log as `permission.auto_denied` (names and codes, never the input); a log that cannot
        be written never turns a denial into an approval."""
        behavior, reason = await permissions.unattended_verdict_off_loop(
            self.spec.unattended, tool_name, tool_input, self.spec.cwd, self.spec.add_dirs,
            self.spec.connector_policy, permissions.product_tool_prefixes(self.spec.mcp_servers),
        )
        if behavior != "allow":
            behavior = "deny"
            self._note_denial(tool_name)
            try:
                await self.hub.publish("permission.auto_denied", {
                    "tool_name": tool_name, "reason": reason, "agent_id": agent_id,
                })
            except Exception:  # noqa: BLE001
                logger.warning("chat %s: could not log an automatic denial", self.session_key, exc_info=True)
        return behavior, reason

    # -- permissions ----------------------------------------------------------------------------

    async def _on_stop(self, payload: dict) -> None:
        await self.hooks.on_stop(self.session_key, payload)

    def _browser_mode(self, cli_planning: bool) -> str:
        """The mode the rules of the browser read. The CLI may enter plan mode on its own, with the mode of the product
        unchanged; "allow everything" does not rest on the grant, so it stays as it is (like the other gates)."""
        return browser.PLAN if cli_planning and self.permission_mode != FULL_ACCESS else self.permission_mode

    def _browser_hook(
        self, tool_name: str, tool_input: object, agent_id: str | None, cli_mode: str | None = None,
        tool_use_id: str | None = None,
    ) -> tuple[str, str | None]:
        """The PreToolUse hook of a browser tool; `cli_mode` is the mode the CLI reports for this call."""
        cli_planning = cli_mode == browser.PLAN
        verdict, reason = self._browser_gate(tool_name, tool_input, agent_id, cli_planning)
        if cli_planning and verdict == browser.ASK:
            self._browser_calls_in_plan.add(tool_use_id)
        return verdict, reason

    def _browser_gate(
        self, tool_name: str, tool_input: object, agent_id: str | None, cli_planning: bool,
    ) -> tuple[str, str | None]:
        """The verdict of a browser tool (card 349), for the PreToolUse hook and for `can_use_tool` alike."""
        verdict, reason = browser.browser_verdict(
            self.browser, tool_name, tool_input, chrome=self.spec.chrome, mode=self._browser_mode(cli_planning),
            agent_id=agent_id,
        )
        if verdict == browser.PASS and tool_name == browser.SELECT_TOOL:
            self.browser.begin_selection(browser.selected_device(tool_input), by_card=False)
        return verdict, reason

    def _browser_result(self, tool_name: str, tool_input: object, response: object) -> str | None:
        """A listing or a selection ran; the text returned goes to the model."""
        try:
            if tool_name == browser.SELECT_TOOL:
                self.browser.on_selection_result(tool_input, response)
                return None
            self.browser.on_listing(response)
            return self.browser.listing_context()
        except Exception:  # noqa: BLE001 - what the tool said is unknown: nothing acts until a new listing
            logger.exception("chat %s: could not read the answer of a browser tool", self.session_key)
            self.browser.on_failure(tool_name)
            return None

    async def _gate_reason(self, tool_name: str, tool_input: dict, context: PermissionContext) -> str | None:
        """Why a gate of the product turned this request into an ask (one of `GATE_REASONS`), or
        None. For a file edit the runtime recomputes it from the input, so the card never depends
        on which layer asked first; for a shell it is what the hook said or, with a CLI that does not forward the
        reason, what the mode implies; a tool that writes under `.git` or `.claude` on its own always has its reason."""
        if tool_name in permissions.EDIT_GATED_TOOLS:
            return await permissions.edit_gate_reason_off_loop(tool_name, tool_input, self.spec.cwd, self.spec.add_dirs)
        if tool_name in permissions.ALWAYS_ASK_TOOLS:
            return permissions.REASON_PROTECTED_TOOL
        if tool_name in permissions.ACCEPT_EDITS_ASK_TOOLS:
            if context.decision_reason in permissions.GATE_REASONS:
                return context.decision_reason
            if self.permission_mode == "acceptEdits":
                return permissions.REASON_SHELL
        return None

    async def _can_use_tool(
        self, tool_name: str, tool_input: dict, context: PermissionContext
    ) -> PermissionDecision:
        """Runs in the SDK's own task and may wait for as long as the user takes."""
        if self.spec.unattended is not None:
            # Nobody is there: decided at once, with no card, no request and no push (ADR-AUT-01).
            behavior, reason = await self._unattended_verdict(tool_name, tool_input, context.agent_id)
            if behavior == "allow":
                return PermissionDecision(behavior="allow")
            return PermissionDecision(behavior="deny", message=permissions.unattended_deny_message(reason))
        browser_call, browser_generation, browser_fields = browser.is_browser_tool(tool_name), None, {}
        cli_planning = browser_call and context.tool_use_id in self._browser_calls_in_plan
        if browser_call:
            self._browser_calls_in_plan.discard(context.tool_use_id)
            # Before "allow everything": with two or more browsers, the selection asks in every mode.
            verdict, denial = self._browser_gate(tool_name, tool_input, context.agent_id, cli_planning)
            if verdict == browser.PASS:
                return PermissionDecision(behavior="allow")
            if verdict != browser.ASK:
                return PermissionDecision(behavior="deny", message=denial or "")
            # Read with the verdict, before anything awaits: a change from here on makes this card an old one.
            browser_generation = self.browser.generation
            name, others = self.browser.card_names(tool_name, tool_input)
            browser_fields = {"browser_name": name, "other_browser_names": others}
        elif permissions.full_access_allows(self.permission_mode, tool_name):
            # "Allow everything": approved here, with no request, no card and no rule remembered.
            return PermissionDecision(behavior="allow")
        kind = permissions.classify(tool_name)
        # A rule remembered by the CLI would walk around the gate of the browser: none is ever kept for it.
        suggestions = [] if browser_call else permissions.sanitize_suggestions(context.suggestions)
        connector = connectors.connector_of_tool(tool_name, self.spec.connector_policy)
        reason = browser.ASK_REASON if browser_call else await self._gate_reason(tool_name, tool_input, context)
        # "Allow for this conversation" never covers a protected path, nor a shell in the mode that
        # asks for every shell call, nor a tool that writes there on its own; `decide` recomputes the first from the stored input.
        restricted = reason in (permissions.REASON_PROTECTED, permissions.REASON_SHELL, permissions.REASON_PROTECTED_TOOL)
        allow_session = (
            browser.session_grant_possible(tool_name, tool_input, self._browser_mode(cli_planning)) if browser_call
            else permissions.allow_session_possible(tool_name, suggestions, connector, restricted=restricted)
        )
        permission_id = uuid.uuid4().hex
        await self.store.create_permission({
            "id": permission_id, "session_key": self.session_key, "tool_use_id": context.tool_use_id,
            "kind": kind, "tool_name": tool_name, "input": tool_input,
            "suggestions": suggestions, "connector": connector,
        })
        future: asyncio.Future = asyncio.get_running_loop().create_future()
        self.pending[permission_id] = _Pending(
            future, tool_name, tool_input, suggestions, connector, self.clock(), browser_generation, cli_planning
        )
        await self.hub.publish("permission.request", {
            "id": permission_id, "kind": kind, "tool_name": tool_name,
            "tool_use_id": context.tool_use_id, "input": tool_input,
            "suggestions_available": bool(suggestions),
            "allow_session": allow_session,
            "connector": connector,
            "reason": reason,
            "agent_id": context.agent_id,
            "parent_tool_use_id": self._subagent_of(context),
            **browser_fields,
        })
        await self._emit_state()
        # Card 95: only the main agent's wait notifies (a sub-agent's request does not block the main agent's
        # turn), and once per wait: parallel requests of the same wait are one notice.
        subagent_parent = self._subagent_of(context)
        if context.agent_id is None and subagent_parent is None:
            first_of_wait = not self._attention_permission_ids
            self._attention_permission_ids.add(permission_id)
            if first_of_wait:
                await self.hooks.on_permission_pending(self.session_key, kind)
        try:
            decision = await future
        finally:
            self._attention_permission_ids.discard(permission_id)
            self.pending.pop(permission_id, None)
            self._restart_silence_clocks()
            if not future.done() or future.cancelled():
                # The CLI withdrew the request (for example it cancelled the other parallel tool
                # calls after an interrupt) and this task is being cancelled: the card must not
                # stay `pending`. Done in a task of our own, because the awaits of a task under
                # the SDK's cancel scope are cancelled again.
                self._spawn_background(self._withdraw(permission_id))
        if browser_call and decision.behavior == "allow":
            return self._approved_browser_call(tool_name, tool_input, context.agent_id, browser_generation, decision)
        return decision

    def _approved_browser_call(
        self, tool_name: str, tool_input: dict, agent_id: str | None, generation: int, decision: PermissionDecision,
    ) -> PermissionDecision:
        """A browser card was approved, maybe long after it was opened: the approval stands only if the browser is still
        the one it named. Synchronous, so nothing changes between this check and the answer."""
        denial = browser.recheck_approved_card(
            self.browser, tool_name, tool_input, generation=generation, chrome=self.spec.chrome,
            mode=self.permission_mode, agent_id=agent_id,
        )
        if denial is not None:
            return PermissionDecision(behavior="deny", message=denial)
        if tool_name == browser.SELECT_TOOL:
            self.browser.begin_selection(browser.selected_device(tool_input), by_card=True)
        return decision

    def _restart_silence_clocks(self) -> None:
        """An approval was resolved (decided, cancelled, expired or withdrawn): whoever waited on it may now run
        the tool, so the silence of the background sub-agents and the idle time count from here, not from the
        last message before the wait (which may be hours old)."""
        now = self.clock()
        self.last_activity = now
        for task_id in self.turn.background_tasks:
            self._task_signal_at[task_id] = now

    def _spawn_background(self, coro) -> None:
        task = asyncio.ensure_future(coro)
        self._background.add(task)
        task.add_done_callback(self._background.discard)

    async def _withdraw(self, permission_id: str) -> None:
        """Close one request the CLI no longer waits for, announce it, and ack if it was the last."""
        try:
            row = await self.store.cancel_permission(permission_id, "cancelled")
            if row is None:
                return  # somebody decided first
            await self.hub.publish("permission.resolved", {
                "id": permission_id, "status": "cancelled", "scope": "once", "by": "system",
            })
            await self._emit_state()
            if await self.store.pending_count(self.session_key) == 0:
                await self.hooks.on_all_decided(self.session_key)
        except Exception:  # noqa: BLE001
            logger.exception("chat %s: could not close a withdrawn approval", self.session_key)

    async def decide(
        self, permission_id: str, *, behavior: str, scope: str = "once", message: str | None = None,
        interrupt: bool = False, answers: dict | None = None, by: str = "rest",
    ) -> str:
        """First decision wins. Returns the final status; raises ChatCommandError
        (permission_not_found / already_decided / permission_expired / scope_not_allowed)."""
        if behavior not in ("allow", "deny"):
            raise ChatCommandError("invalid_frame", "behavior must be allow or deny")
        row = await self.store.get_permission(permission_id, self.session_key)
        if row is None:
            raise ChatCommandError("permission_not_found")
        if row["status"] in ("expired", "cancelled"):
            raise ChatCommandError("permission_expired")
        if row["status"] != "pending":
            raise ChatCommandError("already_decided")
        # "Allow the browser in this conversation" is a grant of this runtime, never a rule handed to the CLI.
        browser_grant = behavior == "allow" and scope == "session" and browser.is_browser_tool(row["tool_name"])
        if browser_grant:
            waiting = self.pending.get(permission_id)
            mode = self._browser_mode(waiting is not None and waiting.cli_planning)
            if not browser.session_grant_possible(row["tool_name"], row["input"], mode):
                raise ChatCommandError("scope_not_allowed", "this browser call can only be allowed once")
        try:
            decision = await permissions.build_decision_off_loop(
                tool_name=row["tool_name"], tool_input=row["input"], suggestions=row["suggestions"],
                connector=row["connector"], behavior=behavior, scope="once" if browser_grant else scope, message=message,
                interrupt=interrupt, answers=answers, cwd=self.spec.cwd, add_dirs=self.spec.add_dirs,
            )
        except permissions.ScopeNotAllowed as exc:
            raise ChatCommandError("scope_not_allowed", str(exc)) from None

        status = "allowed" if behavior == "allow" else "denied"
        announce: list[asyncio.Task] = []

        def on_won() -> None:
            # Runs right after the commit, even if this caller was cancelled meanwhile: a
            # decision on disk always resolves the waiting future and gets announced.
            entry = self.pending.get(permission_id)
            if entry is not None and not entry.future.done():
                if browser_grant:
                    self.browser.grant(entry.browser_generation)
                entry.future.set_result(decision)
            task = asyncio.ensure_future(self._announce_decision(permission_id, status, scope, by, message))
            self._background.add(task)
            task.add_done_callback(self._background.discard)
            announce.append(task)

        won = await self.store.decide_permission(
            permission_id, status,
            {"behavior": behavior, "scope": scope, "message": message, "interrupt": bool(interrupt),
             "answered": answers is not None},
            by, on_committed=on_won, session_key=self.session_key,
        )
        if not won:
            # Lost the race. Whoever won may be a close (cancelled/expired), which the contract
            # reports as 410, not as "someone already decided".
            current = await self.store.get_permission(permission_id, self.session_key)
            if current is not None and current["status"] in ("expired", "cancelled"):
                raise ChatCommandError("permission_expired")
            raise ChatCommandError("already_decided")
        await announce[0]
        return status

    async def _announce_decision(
        self, permission_id: str, status: str, scope: str, by: str, message: str | None
    ) -> None:
        payload = {"id": permission_id, "status": status, "scope": scope, "by": by}
        if message:
            payload["message"] = message
        await self.hub.publish("permission.resolved", payload)
        await self._emit_state()
        if await self.store.pending_count(self.session_key) == 0:
            await self.hooks.on_all_decided(self.session_key)

    async def _cancel_pending(self, status: str) -> None:
        """Database first (cancelled/expired), then the futures, so nothing can be decided
        between the two and the log never disagrees with what the process was told."""
        rows = await self.store.close_pending(self.session_key, status)
        for row in rows:
            await self.hub.publish("permission.resolved", {
                "id": row["id"], "status": status, "scope": "once", "by": "system",
            })
        for row in rows:
            entry = self.pending.get(row["id"])
            if entry is not None and not entry.future.done():
                entry.future.set_result(
                    PermissionDecision(behavior="deny", message="cancelled", interrupt=True)
                )
        if rows:
            await self._emit_state()
