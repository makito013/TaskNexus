"""Which failed attempt is tried again and when (contract C13, ADR-AUT-15). Pure: no I/O, no clock of its own.

The table is the one source of the decision: a code that is not in it never retries, so a new failure kind is safe
until someone decides it is worth a second try. The executor's own `retryable` hint is not read on purpose."""
from __future__ import annotations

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
# A `resets_at` (claude) further away than this is not trusted: the table wait applies.
MAX_RESETS_AHEAD_SECONDS = 7 * 24 * 3600
# The retry after a limit opens a little after the limit resets, not on the second it does.
RESETS_MARGIN_SECONDS = 60


def is_retryable(agent_kind: str, failure_kind: str | None, api_error_status: int | None = None) -> bool:
    if not failure_kind or failure_kind not in RETRYABLE.get(agent_kind_of(agent_kind), frozenset()):
        return False
    if agent_kind == "claude" and failure_kind == "turn_failed":
        return isinstance(api_error_status, int) and (api_error_status == 429 or api_error_status >= 500)
    return True


def backoff_seconds(n: int) -> int:
    """The wait before retry `n` (the 1st retry is n=1)."""
    return BACKOFF_SECONDS[min(max(n, 1), len(BACKOFF_SECONDS)) - 1]


def next_attempt_at(now: float, n: int, resets_at: float | None = None) -> float:
    """When retry `n` opens: just after the limit resets when the agent said when (and that is ahead, within 7 days),
    else after the table wait."""
    if resets_at is not None and now < resets_at <= now + MAX_RESETS_AHEAD_SECONDS:
        return resets_at + RESETS_MARGIN_SECONDS
    return now + backoff_seconds(n)
