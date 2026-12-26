"""EngineMessage -> chat events (ADR-46). Pure: no SDK, no I/O, no clock.

One `Normalizer` per runtime keeps the little state it needs (which session id and model the
process reported last) and turns each message into zero or more events. `persist=False`
events (deltas, rate limits) are live only: they get `seq: null` and never reach the log.
"""
from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field

from ..background_notice import is_keep_running
from .engine import EngineMessage

logger = logging.getLogger(__name__)

TOOL_RESULT_MAX_BYTES = 64 * 1024
_SUMMARY_CHARS = 160
_LOCAL_COMMAND_RE = re.compile(
    r"<local-command-(?:stdout|stderr)>(.*?)</local-command-(?:stdout|stderr)>", re.DOTALL
)
# Terminal colour/cursor escapes some local commands print: the chat shows the output as markdown, not in a terminal.
_ANSI_ESCAPE_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
_INTERRUPT_NOTICES = frozenset({"[Request interrupted by user]", "[Request interrupted by user for tool use]"})
_SYNTHETIC_MODEL = "<synthetic>"
_KEPT_BLOCKS = ("text", "tool_use")


def is_interrupt_notice(text: str) -> bool:
    """The CLI's own "[Request interrupted by user...]" entry: it is not something the user typed.
    Exact match (ignoring surrounding whitespace): a real message that quotes the marker is kept."""
    return text.strip() in _INTERRUPT_NOTICES


@dataclass
class ChatEvent:
    kind: str
    payload: dict
    persist: bool = True


# Sub-agents (fatia 4, ADR-07). Their tools and results are logged with the tool use that spawned
# them, within ceilings per sub-agent; the probe H-C (03b-provas-fase4.md) measured 1 to 5 KB per
# sub-agent, so the ceilings only guard against a runaway one.
SUBAGENT_MAX_EVENTS = 200
SUBAGENT_TOOL_RESULT_MAX_BYTES = 16 * 1024
SUBAGENT_SUMMARY_MAX_BYTES = 2 * 1024
# The `task_type` of the sub-agents of the Agent/Task tool on the real CLI (probe H-C). Other tasks are not
# sub-agents: the shells are logged on their own (`shell.*`, card 339); monitors and workflows are left out.
SUBAGENT_TASK_TYPES = frozenset({"local_agent"})
# A Bash command the CLI runs as a task (`run_in_background`, probe of card 339): it sends no message while it runs.
SHELL_TASK_TYPE = "local_bash"
TERMINAL_TASK_STATUSES = frozenset({"completed", "failed", "stopped", "killed"})
# The end the runtime writes for a background sub-agent it gave up on (no message of its own for too long):
# how it really ended is not known, so it is neither "completed" nor "failed".
UNRESPONSIVE_STATUS = "unresponsive"


def orphan_shell_end(task_id: str) -> ChatEvent:
    """The end of a shell the log still has running but whose process is gone without saying so (card 339): it
    stopped with its process."""
    return ChatEvent("shell.ended", {"task_id": task_id, "status": "stopped"})


def orphan_subagent_end(parent_tool_use_id: str, task_id: str | None) -> ChatEvent:
    """The end of a sub-agent the log still has running but whose process is gone without saying so (a backend
    killed hard, QA phase 4 bug 4): it stopped with its process, how far it got is not known."""
    return ChatEvent("subagent.ended", {
        "parent_tool_use_id": parent_tool_use_id, "task_id": task_id, "status": "stopped", "summary": "",
        "usage": None, "dropped": 0,
    })


def subagent_status(status: str | None) -> str:
    """`killed` (raw, from `task_updated`) is what the notification calls `stopped`."""
    if status == "killed":
        return "stopped"
    return status if status in ("completed", "failed", "stopped") else "failed"


@dataclass
class SubagentTask:
    parent_tool_use_id: str
    background: bool


@dataclass
class SubagentCounter:
    """What one sub-agent (keyed by its parent tool use) has put in the log so far."""

    persisted: int = 0
    dropped: int = 0
    kept_tool_ids: set = field(default_factory=set)
    truncated_announced: bool = False


@dataclass
class NormalizerState:
    claude_session_id: str | None = None
    model: str | None = None
    # True when the process was started with `resume` (the first init is "resumed").
    resuming: bool = False
    started: bool = False
    # Sub-agent tasks of this process by `task_id`: `task_updated` carries only the task id.
    tasks: dict = field(default_factory=dict)
    # `task_id` -> the tool use that first spawned that sub-agent, from the log of the earlier processes (seeded by the
    # runtime, card 423). Not in `tasks`: those are the tasks this process saw start.
    original_parents: dict = field(default_factory=dict)
    subagents: dict = field(default_factory=dict)  # parent_tool_use_id -> SubagentCounter
    ended_tasks: set = field(default_factory=set)
    # Background tasks the runtime gave up on (`give_up_task`): their end is in the log, but a real
    # end that still comes is logged after it.
    unresponsive_tasks: set = field(default_factory=set)
    # Foreground tasks still open when their turn ended in error (an interrupt): the screen shows them stopped and
    # the CLI may never send their end, so a new start of one is a new run, not a repeated start.
    interrupted_tasks: set = field(default_factory=set)
    # A terminal `task_updated` waits here for the notification that follows it with the summary
    # and the usage (observed order on the real CLI); any other message releases it as is.
    pending_ends: dict = field(default_factory=dict)  # task_id -> subagent.ended payload
    # Shells of this process still running (task_id -> tool_use_id) and the ones already ended: the first terminal
    # signal ends a shell (`task_updated` or `task_notification`, whichever comes first); the other is dropped.
    shells: dict = field(default_factory=dict)
    ended_shells: set = field(default_factory=set)
    # The open shells marked to keep running (card 95): they do not hold the "finished" notice.
    released_shells: set = field(default_factory=set)
    # The last `AssistantMessage.error` of the main agent in the turn in course (a code such as "rate_limit"): it goes
    # out with that turn's `turn.ended` and is forgotten.
    assistant_error: str | None = None


def truncate_utf8(text: str, limit: int) -> tuple[str, bool]:
    raw = text.encode("utf-8")
    if len(raw) <= limit:
        return text, False
    return raw[:limit].decode("utf-8", errors="ignore"), True


def content_text(content: object) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text":
                parts.append(str(item.get("text", "")))
            elif isinstance(item, str):
                parts.append(item)
        return "\n".join(parts)
    return "" if content is None else str(content)


def _summary(text: str) -> str:
    line = " ".join(text.split())
    return line if len(line) <= _SUMMARY_CHARS else line[: _SUMMARY_CHARS - 1] + "…"


def tool_result_event(
    tool_use_id: str | None, is_error: bool, content: object, *,
    parent_tool_use_id: str | None = None, max_bytes: int = TOOL_RESULT_MAX_BYTES,
) -> ChatEvent:
    """The one place that shapes a `tool.result` event, for live results and imported history.
    `parent_tool_use_id` is set only for a sub-agent's result (the key is absent otherwise)."""
    text = content_text(content)
    clipped, truncated = truncate_utf8(text, max_bytes)
    payload = {
        "tool_use_id": tool_use_id,
        "is_error": bool(is_error),
        "summary": _summary(text),
        "content": clipped,
        "truncated": truncated,
    }
    if parent_tool_use_id is not None:
        payload["parent_tool_use_id"] = parent_tool_use_id
    return ChatEvent("tool.result", payload)


@dataclass
class Normalizer:
    state: NormalizerState = field(default_factory=NormalizerState)

    def feed(self, message: EngineMessage) -> list[ChatEvent]:
        events: list[ChatEvent] = []
        if self.state.pending_ends and not self._completes_a_pending_end(message):
            events.extend(self.release_pending_ends())
        handler = getattr(self, f"_on_{message.kind}", None)
        if handler is None:
            logger.debug("chat: ignoring engine message kind=%s", message.kind)
            return events
        return events + handler(message)

    def release_pending_ends(self) -> list[ChatEvent]:
        """The ends that came only as `task_updated` (no notification followed): emitted as they
        are. Also called by the runtime when the process goes away."""
        pending, self.state.pending_ends = self.state.pending_ends, {}
        return [self._ended(task_id, payload) for task_id, payload in pending.items()]

    def close_open_tasks(self) -> list[ChatEvent]:
        """The process is gone: every sub-agent it ran has ended. The ends that were waiting go out as
        they are, and the ones still running end as `stopped`, so the log never leaves one running."""
        events = self.release_pending_ends()
        for task_id, task in self.state.tasks.items():
            if task_id not in self.state.ended_tasks and task_id not in self.state.unresponsive_tasks:
                events.append(self._ended(task_id, self._ended_payload(task, {"task_id": task_id, "status": "stopped"})))
        for task_id in list(self.state.shells):
            events.append(self._shell_ended(task_id, "stopped"))
        return events

    def give_up_task(self, task_id: str) -> ChatEvent | None:
        """A background sub-agent that sent nothing for too long ends in the log as `unresponsive`
        (QA phase 4, bug 1). It is not marked ended: a real end that comes afterwards is still logged,
        and the screen takes the last end. None for a task this process never saw start."""
        task = self.state.tasks.get(task_id)
        if task is None or task_id in self.state.ended_tasks or task_id in self.state.unresponsive_tasks:
            return None
        self.state.unresponsive_tasks.add(task_id)
        return ChatEvent("subagent.ended", {
            "parent_tool_use_id": task.parent_tool_use_id,
            "task_id": task_id,
            "status": UNRESPONSIVE_STATUS,
            "summary": "",
            "usage": None,
            "dropped": self._counter(task.parent_tool_use_id).dropped,
        })

    def _completes_a_pending_end(self, message: EngineMessage) -> bool:
        return (
            message.kind == "task" and message.data.get("event") == "notification"
            and message.data.get("task_id") in self.state.pending_ends
        )

    # -- init ---------------------------------------------------------------------------

    def _on_init(self, message: EngineMessage) -> list[ChatEvent]:
        data = message.data
        state = self.state
        events: list[ChatEvent] = []
        if not state.started:
            state.started = True
            requested = state.claude_session_id
            state.claude_session_id = message.session_id
            state.model = message.model
            payload = {
                "claude_session_id": message.session_id,
                "model": message.model,
                "permission_mode": data.get("permission_mode"),
                "cwd": data.get("cwd"),
                "additional_directories": data.get("additional_directories") or [],
                "claude_code_version": data.get("claude_code_version"),
                "api_key_source": data.get("api_key_source"),
                "mcp_servers": [
                    {"name": s.get("name"), "status": s.get("status"),
                     "scope": s.get("scope") or s.get("source")}
                    for s in data.get("mcp_servers") or []
                ],
                "tools_count": len(data.get("tools") or []),
            }
            kind = "session.resumed" if state.resuming else "session.started"
            events.append(ChatEvent(kind, payload))
            if requested and message.session_id and message.session_id != requested:
                # A first message like `/clear` makes the very first `init` carry the new id:
                # the id the product keeps must follow it, or the next open brings the old
                # conversation back.
                events.append(ChatEvent(
                    "session.id_changed", {"previous": requested, "current": message.session_id}
                ))
            return events
        if message.session_id and message.session_id != state.claude_session_id:
            events.append(ChatEvent(
                "session.id_changed",
                {"previous": state.claude_session_id, "current": message.session_id},
            ))
            state.claude_session_id = message.session_id
        if message.model and message.model != state.model:
            events.append(ChatEvent("model.changed", {"model": message.model}))
            state.model = message.model
        return events

    # -- stream and turns ---------------------------------------------------------------

    def _on_text_delta(self, message: EngineMessage) -> list[ChatEvent]:
        if message.parent_tool_use_id is not None:
            return []  # a sub-agent's words are not shown (forward_subagent_text stays off)
        return [ChatEvent(
            "message.delta", {"message_id": message.message_id, "text": message.text or ""},
            persist=False,
        )]

    def _on_assistant(self, message: EngineMessage) -> list[ChatEvent]:
        if message.parent_tool_use_id is not None:
            return self._subagent_assistant(message)
        error = (message.data or {}).get("error")
        if error:
            self.state.assistant_error = str(error)
        blocks = [b for b in message.blocks if b.get("type") in _KEPT_BLOCKS]
        if message.model == _SYNTHETIC_MODEL:
            # The output of /context (and other commands) comes this way: markdown, shown in the thread.
            text = "\n".join(b.get("text", "") for b in blocks if b.get("type") == "text")
            text = _ANSI_ESCAPE_RE.sub("", text).strip()
            return [ChatEvent("system.notice", {"kind": "synthetic", "text": text})] if text else []
        if not blocks:
            return []
        return [ChatEvent("message.assistant", {
            "message_id": message.message_id,
            "model": message.model,
            "blocks": blocks,
            "origin": "live",
        })]

    def _on_user_tool_result(self, message: EngineMessage) -> list[ChatEvent]:
        parent = message.parent_tool_use_id
        if parent is None:
            return [
                tool_result_event(result.get("tool_use_id"), result.get("is_error"), result.get("content"))
                for result in message.results
            ]
        events: list[ChatEvent] = []
        for result in message.results:
            tool_use_id = result.get("tool_use_id")
            # The result of a tool already in the log is always kept, so no action of the detail
            # stays "running" for ever once the ceiling is reached.
            if self._admit(parent, events, exempt=tool_use_id in self._counter(parent).kept_tool_ids):
                events.append(tool_result_event(
                    tool_use_id, result.get("is_error"), result.get("content"),
                    parent_tool_use_id=parent, max_bytes=SUBAGENT_TOOL_RESULT_MAX_BYTES,
                ))
        return events

    def _on_user_text(self, message: EngineMessage) -> list[ChatEvent]:
        if message.parent_tool_use_id is not None:
            return []  # the prompt the main agent gave the sub-agent, not something the user typed
        text = message.text or ""
        if is_interrupt_notice(text):
            return []
        local = _LOCAL_COMMAND_RE.findall(text)
        if local:
            parts = (_ANSI_ESCAPE_RE.sub("", part).strip() for part in local)
            joined = "\n".join(part for part in parts if part)
            return [ChatEvent("system.notice", {"kind": "local_command", "text": joined})] if joined else []
        # The user's own text is persisted by the runtime before the query; an echo of it
        # coming back from the process is not a second message.
        return []

    def _on_result(self, message: EngineMessage) -> list[ChatEvent]:
        data = message.data
        assistant_error, self.state.assistant_error = self.state.assistant_error, None
        if data.get("is_error"):
            self.state.interrupted_tasks.update(
                task_id for task_id, task in self.state.tasks.items()
                if not task.background and task_id not in self.state.ended_tasks
            )
        return [ChatEvent("turn.ended", {
            "subtype": data.get("subtype"),
            "is_error": bool(data.get("is_error")),
            "terminal_reason": data.get("terminal_reason"),
            "cost_usd": data.get("cost_usd"),
            "duration_ms": data.get("duration_ms"),
            "num_turns": data.get("num_turns"),
            "permission_denials": data.get("permission_denials") or [],
            "api_error_status": data.get("api_error_status"),
            "assistant_error": assistant_error,
        })]

    def _on_rate_limit(self, message: EngineMessage) -> list[ChatEvent]:
        return [ChatEvent("rate_limit", {"detail": message.data}, persist=False)]

    # -- sub-agents -----------------------------------------------------------------------

    def _counter(self, parent: str) -> SubagentCounter:
        return self.state.subagents.setdefault(parent, SubagentCounter())

    def _admit(self, parent: str, events: list[ChatEvent], *, exempt: bool = False) -> bool:
        """One more event of this sub-agent in the log, or one more dropped past the ceiling. The
        first drop is logged (`subagent.truncated`); later ones only update the live count."""
        counter = self._counter(parent)
        if counter.persisted < SUBAGENT_MAX_EVENTS or exempt:
            counter.persisted += 1
            return True
        counter.dropped += 1
        payload = {"parent_tool_use_id": parent, "dropped": counter.dropped}
        events.append(ChatEvent("subagent.truncated", payload, persist=not counter.truncated_announced))
        counter.truncated_announced = True
        return False

    def _subagent_assistant(self, message: EngineMessage) -> list[ChatEvent]:
        """Only the tool calls of a sub-agent are kept: its words and thinking stay out (PO, USC02)."""
        parent = message.parent_tool_use_id
        blocks = [b for b in message.blocks if b.get("type") == "tool_use"]
        if not blocks or message.model == _SYNTHETIC_MODEL:
            return []
        events: list[ChatEvent] = []
        if self._admit(parent, events):
            self._counter(parent).kept_tool_ids.update(b.get("id") for b in blocks if b.get("id"))
            events.append(ChatEvent("message.assistant", {
                "message_id": message.message_id,
                "model": message.model,
                "blocks": blocks,
                "origin": "live",
                "parent_tool_use_id": parent,
            }))
        return events

    def _on_task(self, message: EngineMessage) -> list[ChatEvent]:
        data = message.data
        handler = getattr(self, f"_task_{data.get('event')}", None)
        return handler(data) if handler else []

    def _task_started(self, data: dict) -> list[ChatEvent]:
        """A sub-agent starts, or starts again: a finished one that the main agent writes to (`SendMessage`) comes with
        the same `task_id` and the id of the SendMessage as its tool use, while its tools keep coming under the tool
        use that first spawned it (proved on the real CLI, card 423). Every run is logged under that first one."""
        if data.get("task_type") == SHELL_TASK_TYPE:
            return self._shell_started(data)
        task_id = data.get("task_id")
        if data.get("task_type") not in SUBAGENT_TASK_TYPES or not task_id:
            return []
        known = self.state.tasks.get(task_id)
        over = (self.state.ended_tasks, self.state.unresponsive_tasks, self.state.interrupted_tasks)
        if known is not None and not any(task_id in tasks for tasks in over):
            return []  # the same start twice
        if known is not None:
            parent = known.parent_tool_use_id
        else:
            parent = self.state.original_parents.get(task_id) or data.get("tool_use_id")
        if not parent:
            return []
        self.state.ended_tasks.discard(task_id)
        self.state.unresponsive_tasks.discard(task_id)
        self.state.interrupted_tasks.discard(task_id)
        background = self.starts_in_background(data)
        self.state.tasks[task_id] = SubagentTask(parent_tool_use_id=parent, background=background)
        self._counter(parent)
        return [ChatEvent("subagent.started", {
            "parent_tool_use_id": parent,
            "task_id": task_id,
            "description": data.get("description") or "",
            "task_type": data.get("task_type"),
            "subagent_type": data.get("subagent_type"),
            "background": background,
        })]

    def starts_in_background(self, data: dict) -> bool:
        """Whether a start is of a background task. One that does not say it keeps what the task's first start said."""
        backgrounded = data.get("is_backgrounded")
        if backgrounded is None:
            known = self.state.tasks.get(data.get("task_id"))
            return known is not None and known.background
        return bool(backgrounded)

    def _live_task(self, data: dict) -> SubagentTask | None:
        """The sub-agent task a progress or end refers to; None for another kind of task, one this
        process never saw start (it was resumed), or one that already ended."""
        task_id = data.get("task_id")
        task = self.state.tasks.get(task_id)
        if task is None:
            logger.debug("chat: ignoring task %s of an unknown task", data.get("event"))
            return None
        return None if task_id in self.state.ended_tasks else task

    def _task_progress(self, data: dict) -> list[ChatEvent]:
        task = self._live_task(data)
        if task is None:
            return []
        return [ChatEvent("subagent.progress", {
            "parent_tool_use_id": task.parent_tool_use_id,
            "task_id": data.get("task_id"),
            "last_tool_name": data.get("last_tool_name"),
            "usage": data.get("usage"),
        }, persist=False)]

    def _task_updated(self, data: dict) -> list[ChatEvent]:
        if data.get("task_id") in self.state.shells:
            if data.get("status") not in TERMINAL_TASK_STATUSES:
                return []
            return [self._shell_ended(data["task_id"], subagent_status(data.get("status")))]
        task = self._live_task(data)
        if task is None or data.get("status") not in TERMINAL_TASK_STATUSES:
            return []
        self.state.pending_ends[data["task_id"]] = self._ended_payload(task, data)
        return []

    def _task_notification(self, data: dict) -> list[ChatEvent]:
        if data.get("task_id") in self.state.shells:
            return [self._shell_ended(data["task_id"], subagent_status(data.get("status")))]
        task = self._live_task(data)
        if task is None:
            return []
        self.state.pending_ends.pop(data["task_id"], None)
        return [self._ended(data["task_id"], self._ended_payload(task, data))]

    def _shell_started(self, data: dict) -> list[ChatEvent]:
        task_id = data.get("task_id")
        if not task_id or task_id in self.state.shells or task_id in self.state.ended_shells:
            return []
        self.state.shells[task_id] = data.get("tool_use_id")
        if is_keep_running(data.get("description")):
            self.state.released_shells.add(task_id)
        return [ChatEvent("shell.started", {
            "task_id": task_id,
            "tool_use_id": data.get("tool_use_id"),
            "description": data.get("description") or "",
        })]

    def _shell_ended(self, task_id: str, status: str) -> ChatEvent:
        """The one `shell.ended` of a shell: it leaves the open ones, so a later signal finds nothing."""
        self.state.shells.pop(task_id, None)
        self.state.released_shells.discard(task_id)
        self.state.ended_shells.add(task_id)
        return ChatEvent("shell.ended", {"task_id": task_id, "status": status})

    def _ended_payload(self, task: SubagentTask, data: dict) -> dict:
        summary, _ = truncate_utf8(str(data.get("summary") or ""), SUBAGENT_SUMMARY_MAX_BYTES)
        return {
            "parent_tool_use_id": task.parent_tool_use_id,
            "task_id": data.get("task_id"),
            "status": subagent_status(data.get("status")),
            "summary": summary,
            "usage": data.get("usage"),
        }

    def _ended(self, task_id: str, payload: dict) -> ChatEvent:
        """The one `subagent.ended` of a task, with the final count of what the ceiling left out."""
        self.state.ended_tasks.add(task_id)
        payload["dropped"] = self._counter(payload["parent_tool_use_id"]).dropped
        return ChatEvent("subagent.ended", payload)


def rate_limit_rejection(payload: object) -> tuple[bool, float | None]:
    """Whether a `rate_limit` event (`{"detail": asdict(RateLimitEvent)}`) says the limit was hit, and when it
    resets. Only `rate_limit_info.status == "rejected"` counts: an `overage_status` of "rejected" with the plan still
    "allowed" is not a limit of this run."""
    detail = payload.get("detail") if isinstance(payload, dict) else None
    info = detail.get("rate_limit_info") if isinstance(detail, dict) else None
    if not isinstance(info, dict) or info.get("status") != "rejected":
        return False, None
    resets_at = info.get("resets_at")
    return True, float(resets_at) if isinstance(resets_at, (int, float)) and not isinstance(resets_at, bool) else None
