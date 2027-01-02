"""Which failed attempt is tried again and when (contract C13, ADR-AUT-15). Pure: no I/O, no clock of its own.

The table is the one source of the decision: a code that is not in it never retries, so a new failure kind is safe
until someone decides it is worth a second try. The executor's own `retryable` hint is not read on purpose."""
from __future__ import annotations

from dataclasses import dataclass

from .executors.base import agent_kind_of

RETRYABLE: dict[str, frozenset[str]] = {
    # `turn_failed` only with an API status of 429 or >= 500 (`is_retryable`); without a status it is a refusal.
    "claude": frozenset({"rate_limited", "turn_failed", "process_exited", "spawn_failed", "server_restart"}),
    "codex": frozenset({"process_exited", "no_turn_end", "spawn_failed", "server_restart"}),
    "terminal": frozenset({"nonzero_exit", "process_exited", "spawn_failed", "server_restart"}),
    # Lot 3.5 (contract C23.5): the agy's code 3 that is not its own time limit (a failure of the service, a 429). Codes
    # 1 and 2 (`nonzero_exit`: a value, a flag or an input it refused) are deterministic, and a timeout never retries.
    "gemini": frozenset({"agent_error", "process_exited", "spawn_failed", "server_restart"}),
}

# Seconds before retry n (1-based): 1, 5, 15 and 60 minutes, then 60 minutes for every later one.
BACKOFF_SECONDS = (60, 300, 900, 3600)
# The retry after a limit opens a little after the limit resets, not on the second it does.
RESETS_MARGIN_SECONDS = 60

# Card 443: a usage limit that says when it ends is a wait, not a try. A `resets_at` further away than this when the
# attempt ended is a corrupted value: the attempt counts as an ordinary failure (contingency C10).
LIMIT_RESETS_AHEAD_MAX_SECONDS = 30 * 24 * 3600
# How long a run may stay waiting (for its limit, or for its busy conversation) before it ends.
WAIT_MAX_SECONDS = 8 * 24 * 3600
# The wait before looking again at a conversation that could not be resumed right now.
POSTPONE_SECONDS = 60

# `error_kind` of an attempt that could not go on in the conversation. The first group proves the conversation cannot
# be resumed; `resume_failed` may be a passing failure, so only the second one in a row gives the conversation up (C4).
RESTART_KINDS = frozenset({"resume_unavailable", "resume_rejected"})
RESUME_FAILED = "resume_failed"
RESUME_FAILURES_TO_RESTART = 2
# Somebody was working in the conversation when the attempt would send its message.
CONVERSATION_BUSY = "conversation_busy"
# An attempt that ends with one of these is `abandoned`: the run goes on without using a try.
NO_TRY_KINDS = RESTART_KINDS | {RESUME_FAILED, CONVERSATION_BUSY}


def is_retryable(agent_kind: str, failure_kind: str | None, api_error_status: int | None = None) -> bool:
    if not failure_kind or failure_kind not in RETRYABLE.get(agent_kind_of(agent_kind), frozenset()):
        return False
    if agent_kind == "claude" and failure_kind == "turn_failed":
        return isinstance(api_error_status, int) and (api_error_status == 429 or api_error_status >= 500)
    return True


def backoff_seconds(n: int) -> int:
    """The wait before retry `n` (the 1st retry is n=1)."""
    return BACKOFF_SECONDS[min(max(n, 1), len(BACKOFF_SECONDS)) - 1]


# -- decisions taken from the attempts of a run (card 443) ----------------------------------------------------------
# `attempts` are the rows of `AutomationStore.attempts_of`, oldest first, read AFTER the end of the current attempt was
# written. An `abandoned` attempt never reached the agent: it is not a try, not a limit and never moves a deadline.


@dataclass(frozen=True)
class WaitDecision:
    """What a run does next: it waits until `next_attempt_at`, or it ends with `failure_kind` when that is None."""

    next_attempt_at: float | None = None
    failure_kind: str | None = None
    retries_exhausted: bool = False  # the run ends because every allowed retry was used

    @property
    def waits(self) -> bool:
        return self.next_attempt_at is not None


def _ended_at(attempt: dict) -> float:
    return attempt["ended_at"] if attempt["ended_at"] is not None else attempt["started_at"]


def _counted(attempts: list[dict]) -> list[dict]:
    return [attempt for attempt in attempts if attempt["status"] != "abandoned"]


def is_limit_wait(attempt: dict) -> bool:
    """A refusal by the usage limit that said when the limit ends. Measured against the end of the attempt, never
    against now: the answer for one row must not change with time."""
    return (
        attempt["status"] != "abandoned" and attempt["agent_kind"] == "claude"
        and attempt["error_kind"] == "rate_limited" and attempt["resets_at"] is not None
        and attempt["resets_at"] <= _ended_at(attempt) + LIMIT_RESETS_AHEAD_MAX_SECONDS
    )


def limit_waits(attempts: list[dict]) -> int:
    return sum(1 for attempt in attempts if is_limit_wait(attempt))


def waits_for_limit(attempts: list[dict]) -> bool:
    """Whether what a waiting run is waiting for is the usage limit: its last attempt that reached the agent."""
    counted = _counted(attempts)
    return bool(counted) and is_limit_wait(counted[-1])


def _pauses(attempts: list[dict]) -> int:
    """The successes followed by another attempt: only a pause for answers (card 465) goes on after one."""
    return sum(1 for attempt in _counted(attempts)[:-1] if attempt["status"] in ("succeeded", "succeeded_with_warnings"))


def tries_used(attempt_count: int, attempts: list[dict]) -> int:
    """The tries spent by a run: `attempt_count` (which never goes down) without the waits for a limit and the attempts
    that paused for answers."""
    return max(attempt_count - limit_waits(attempts) - _pauses(attempts), 0)


def wait_deadline(attempts: list[dict]) -> float | None:
    """When a waiting run gives up: 8 days after the first limit of the unbroken sequence of limits it is in, else
    after the end of its last attempt. None when it has no attempt to count from."""
    counted = _counted(attempts)
    if not counted:
        return None
    since = _ended_at(counted[-1])
    for attempt in reversed(counted):
        if not is_limit_wait(attempt):
            break
        since = _ended_at(attempt)
    return since + WAIT_MAX_SECONDS


def decide_failure(
    agent_kind: str, attempts: list[dict], attempt_count: int, retry_max: int, kind: str | None,
    api_error_status: int | None, now: float,
) -> WaitDecision:
    """What follows an attempt that failed with `kind`. A limit with a known end waits for it without using a try, even
    with no retry allowed; any other failure follows the table, counting only the tries really used.

    Not for an attempt that could not enter the conversation (`RESTART_KINDS`, `resume_failed`, a busy conversation):
    see `restart_reason` and `decide_postponement`."""
    counted = _counted(attempts)
    if agent_kind == "claude" and kind == "rate_limited" and counted and is_limit_wait(counted[-1]):
        resets_at = counted[-1]["resets_at"]
        due = resets_at + RESETS_MARGIN_SECONDS if resets_at > now else now + backoff_seconds(limit_waits(attempts))
        if due > wait_deadline(attempts):
            return WaitDecision(failure_kind="limit_wait_expired")
        return WaitDecision(next_attempt_at=due)
    retryable = is_retryable(agent_kind, kind, api_error_status)
    tries = max(tries_used(attempt_count, attempts), 1)  # a run that failed has used at least one
    if retryable and tries - 1 < retry_max:
        return WaitDecision(next_attempt_at=now + backoff_seconds(tries))
    return WaitDecision(failure_kind=kind, retries_exhausted=retryable and retry_max > 0)


def decide_postponement(attempts: list[dict], now: float, resumed_at: float | None = None) -> WaitDecision:
    """The conversation to resume is busy: look again in a minute, without using a try, until the deadline. The time a
    run waited for answers does not count: the deadline starts at `resumed_at`, when that came later."""
    deadline = wait_deadline(attempts)
    if deadline is not None and resumed_at is not None:
        deadline = max(deadline, resumed_at + WAIT_MAX_SECONDS)
    if deadline is not None and now >= deadline:
        return WaitDecision(failure_kind="chat_busy_expired")
    return WaitDecision(next_attempt_at=now + POSTPONE_SECONDS)


def last_ended_at(attempts: list[dict]) -> float | None:
    """The end of the last attempt that ran in its conversation: an answer in the chat after it is the person's.
    One that failed to start is left out, or an answer to the person before it would be taken for work of the run. The
    price: when its message did reach the process before the error, the work it did there is not counted."""
    counted = _counted(attempts)
    ran = [attempt for attempt in counted if attempt["error_kind"] != "spawn_failed"] or counted
    return _ended_at(ran[-1]) if ran else None


def restart_reason(attempts: list[dict]) -> str | None:
    """Why the next attempt must open a new conversation although there was one to resume, or None. A busy
    conversation or a missing slot between two `resume_failed` neither counts nor breaks the sequence (C4)."""
    failures = 0
    for attempt in reversed(attempts):
        kind = attempt["error_kind"]
        if kind in RESTART_KINDS:
            return kind
        if kind == RESUME_FAILED:
            failures += 1
            if failures >= RESUME_FAILURES_TO_RESTART:
                return kind
        elif attempt["status"] != "abandoned" and attempt["chat_session_key"]:
            return None  # a conversation that did open: what came before it is settled
    return None


def resumable_chat_key(attempts: list[dict], agent_id: str) -> str | None:
    """The conversation the next attempt goes on in: the one of the last attempt that opened a chat, when that was
    a claude of the same agent. None opens a new one, also when every attempt in that chat failed to start: there
    is hardly ever a conversation to go on in."""
    if restart_reason(attempts) is not None:
        return None
    counted = _counted(attempts)
    for attempt in reversed(counted):
        key = attempt["chat_session_key"]
        if key and attempt["error_kind"] != RESUME_FAILED:
            same_agent = attempt["agent_kind"] == "claude" and attempt["agent_id"] == agent_id
            came_up = any(row["chat_session_key"] == key and row["error_kind"] != "spawn_failed" for row in counted)
            return key if same_agent and came_up else None
    return None
