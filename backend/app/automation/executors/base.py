"""Contract C1 (ADR-AUT-02): what the runner asks of an executor, and the events it hears back. The runner knows
nothing of a chat or a PTY; each executor owns the knowledge of its own engine."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Literal, Protocol


@dataclass(frozen=True)
class ExecutorCapabilities:
    agent_kind: Literal["claude", "codex", "terminal"]
    panel: Literal["chat", "terminal"]
    tool_allowlist: bool
    approve_all: bool
    slash_commands: bool
    template_mode: Literal["inline_data", "env"]
    send_followup: bool
    structured_rate_limit: bool
    never_waits_for_approval: Literal["guaranteed", "sandbox", "not_guaranteed"]
    max_duration_required: bool
    idle_end: bool


@dataclass(frozen=True)
class AttemptSpec:
    attempt_id: str
    run_id: str
    attempt_no: int
    agent_id: str
    project_ref: str
    cwd: str
    add_dirs: tuple[str, ...]
    prompt: str | None
    script: str | None
    extra_env: dict[str, str]
    policy: dict | None  # {"mode": "tool_list" | "approve_all", "allowed_tools": [...]} (claude)
    model: str | None
    max_duration_seconds: int
    idle_end_seconds: int | None


# A warning of an attempt that does not stop it (contract C20): `{"code": <one of WARNING_CODES>, ...}`, never text of a
# card. The runner adds the step it belongs to and keeps it on the run.
RunWarning = dict


# -- events of an attempt (a closed union) ------------------------------------------------------------------------
# `generation` is the turn of the attempt an event belongs to: 0 for the main turn, n after the n-th `send` (the custom
# text of "Ao finalizar"). The runner drops an event of an older turn (contract C11).


@dataclass(frozen=True)
class TurnEnded:
    outcome: Literal["ok", "warnings"]
    denials: tuple[str, ...] = ()
    detail: dict = field(default_factory=dict)
    generation: int = 0


@dataclass(frozen=True)
class Failed:
    kind: str
    retryable: bool = False
    detail: str = ""
    resets_at: float | None = None
    exit_code: int | None = None
    api_error_status: int | None = None
    generation: int = 0


@dataclass(frozen=True)
class RateLimited:
    resets_at: float | None
    detail: str = ""
    generation: int = 0


@dataclass(frozen=True)
class Closed:
    exit_code: int | None
    generation: int = 0


ExecutorEvent = TurnEnded | Failed | RateLimited | Closed
# Synchronous and never blocking: the runner's queue takes the event.
Sink = Callable[[ExecutorEvent], None]


# -- errors -----------------------------------------------------------------------------------------------------


class PreflightError(Exception):
    """The attempt cannot run as asked; nothing was created. `code` is one of the reason codes."""

    def __init__(self, code: str, detail: str = ""):
        super().__init__(detail or code)
        self.code = code
        self.detail = detail or code


class StartError(Exception):
    """Opening the attempt failed. `retry_later` (capacity) puts the run back in the queue without using up a try."""

    def __init__(self, code: str, detail: str = "", retry_later: bool = False, session_key: str | None = None):
        super().__init__(detail or code)
        self.code = code
        self.detail = detail or code
        self.retry_later = retry_later
        self.session_key = session_key


class CapabilityUnavailable(Exception):
    """The executor does not have what was asked (a follow-up step on an executor that takes none)."""


class AttemptHandle(Protocol):
    refs: dict

    async def send(self, text: str) -> int:
        """A second turn in the same attempt; returns its generation. `CapabilityUnavailable` when the executor
        takes none (the terminal)."""

    def quiesce(self) -> None:
        """Stop the watchers of the turn before (the PTY's inactivity end). Idempotent."""

    async def cancel(self, reason: str) -> None: ...

    async def close(self) -> None: ...


class RunExecutor(Protocol):
    agent_kind: str

    def capabilities(self) -> ExecutorCapabilities: ...

    def has_capacity(self) -> bool: ...

    async def preflight(self, spec: AttemptSpec) -> tuple[RunWarning, ...]:
        """Nothing is created. Raises `PreflightError` for what refuses the attempt; returns the warnings of what
        goes on anyway (contract C20: a slash command nobody has, for the chat). The runner also takes `None` from an
        executor written before lot 3.5."""

    async def start(self, spec: AttemptSpec, sink: Sink) -> AttemptHandle: ...

    async def reconcile(self, attempt: dict) -> None: ...

    def shutdown(self) -> None: ...


class ExecutorRegistry:
    """One executor per kind of agent (`agent.ia`); a kind with none is `agent_kind_unsupported`."""

    def __init__(self) -> None:
        self._by_kind: dict[str, RunExecutor] = {}

    def register(self, executor: RunExecutor) -> None:
        self._by_kind[executor.agent_kind] = executor

    def kinds(self) -> list[str]:
        return list(self._by_kind)

    def get(self, kind: str) -> RunExecutor | None:
        return self._by_kind.get(kind)

    def for_agent(self, agent) -> RunExecutor:
        executor = self._by_kind.get(getattr(agent, "ia", None))
        if executor is None:
            raise PreflightError("agent_kind_unsupported", f"agents of kind '{getattr(agent, 'ia', '')}' are not supported")
        return executor

    def shutdown(self) -> None:
        for executor in self._by_kind.values():
            executor.shutdown()
