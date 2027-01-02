"""Contract C13 (ADR-AUT-15): which failed attempt is tried again, cell by cell of the table, and when (CA14, CA15,
CA17). Pure functions: no clock, no store."""
from __future__ import annotations

import pytest

from app.automation.errors import PROMOTING_WARNING_CODES, REASON_CODES, WARNING_CODES
from app.automation.retry_policy import (
    RETRYABLE, WaitDecision, backoff_seconds, decide_failure, decide_postponement, is_limit_wait, is_retryable,
    last_ended_at, limit_waits, restart_reason, resumable_chat_key, tries_used, wait_deadline,
)

NOW = 1_800_000_000.0

# One row per cell of table C13: (agent_kind, failure_kind, api_error_status, retryable).
TABLE = [
    ("claude", "rate_limited", None, True),
    ("claude", "turn_failed", 429, True),
    ("claude", "turn_failed", 500, True),
    ("claude", "turn_failed", 503, True),
    ("claude", "process_exited", None, True),
    ("claude", "spawn_failed", None, True),
    ("claude", "server_restart", None, True),
    ("claude", "turn_failed", None, False),
    ("claude", "turn_failed", 400, False),
    ("claude", "turn_failed", 401, False),
    ("claude", "turn_failed", 404, False),
    ("claude", "timeout", None, False),
    ("claude", "user_cancelled", None, False),
    ("claude", "no_turn_end", None, False),
    ("claude", "nonzero_exit", None, False),
    ("codex", "process_exited", None, True),
    ("codex", "no_turn_end", None, True),
    ("codex", "spawn_failed", None, True),
    ("codex", "server_restart", None, True),
    ("codex", "timeout", None, False),
    ("codex", "user_cancelled", None, False),
    ("codex", "rate_limited", None, False),
    ("codex", "nonzero_exit", None, False),
    ("terminal", "nonzero_exit", None, True),
    ("terminal", "process_exited", None, True),
    ("terminal", "spawn_failed", None, True),
    ("terminal", "server_restart", None, True),
    ("terminal", "timeout", None, False),
    ("terminal", "user_cancelled", None, False),
    ("terminal", "no_turn_end", None, False),
    # Lot 3.5 (contract C23.5): the agy. Code 3 that is not its time limit retries; codes 1/2 and a timeout do not.
    ("gemini", "agent_error", None, True),
    ("gemini", "process_exited", None, True),
    ("gemini", "spawn_failed", None, True),
    ("gemini", "server_restart", None, True),
    ("gemini", "timeout", None, False),
    ("gemini", "nonzero_exit", None, False),
    ("gemini", "user_cancelled", None, False),
    ("gemini", "no_turn_end", None, False),
    ("gemini", "rate_limited", None, False),
    ("claude", "agent_error", None, False),
    ("codex", "agent_error", None, False),
    ("terminal", "agent_error", None, False),
]

PREFLIGHT_CODES = (
    "prompt_too_long", "command_not_found", "command_not_dispatchable", "codex_project_not_trusted",
    "codex_cmd_not_configured", "terminal_shell_unsupported", "folder_unavailable", "model_not_allowed",
    "agent_unavailable", "agent_kind_unsupported", "card_out_of_scope", "variable_missing", "column_not_found",
    "card_gone", "card_left_column",
    "card_folder_unavailable", "card_outside_filter", "card_required",  # lot 3.5 (contract C19)
    "agy_cmd_unsupported", "cursor_not_verified",  # lot 3.5 (contract C23)
)


@pytest.mark.parametrize("kind,failure,status,expected", TABLE)
def test_retryable_table_row_by_row(kind, failure, status, expected):
    assert is_retryable(kind, failure, status) is expected


def test_the_table_has_exactly_the_retryable_codes_of_c13():
    assert RETRYABLE == {
        "claude": {"rate_limited", "turn_failed", "process_exited", "spawn_failed", "server_restart"},
        "codex": {"process_exited", "no_turn_end", "spawn_failed", "server_restart"},
        "terminal": {"nonzero_exit", "process_exited", "spawn_failed", "server_restart"},
        "gemini": {"agent_error", "process_exited", "spawn_failed", "server_restart"},  # lot 3.5 (contract C23.5)
    }


@pytest.mark.parametrize("failure", ["", None, "something_new", "internal_error", "Rate_Limited"])
@pytest.mark.parametrize("kind", ["claude", "codex", "terminal", "gemini", "unknown_kind"])
def test_unknown_code_never_retries(kind, failure):
    assert is_retryable(kind, failure) is False


@pytest.mark.parametrize("code", PREFLIGHT_CODES)
@pytest.mark.parametrize("kind", ["claude", "codex", "terminal", "gemini"])
def test_preflight_codes_never_retry(kind, code):
    assert is_retryable(kind, code) is False


def test_claude_turn_failed_without_status_does_not_retry():
    assert is_retryable("claude", "turn_failed") is False
    assert is_retryable("claude", "turn_failed", None) is False


@pytest.mark.parametrize("status,expected", [(429, True), (500, True), (502, True), (599, True), (428, False), (499, False)])
def test_claude_turn_failed_429_and_5xx_retry(status, expected):
    assert is_retryable("claude", "turn_failed", status) is expected


def test_backoff_sequence_1_5_15_60_60():
    assert [backoff_seconds(n) for n in range(1, 8)] == [60, 300, 900, 3600, 3600, 3600, 3600]
    assert backoff_seconds(0) == 60  # never before the first wait


# -- card 443: decisions taken from the attempts of the run ---------------------------------------------------------

DAY = 24 * 3600


def _attempt(ended_at=NOW, *, kind=None, resets_at=None, key="chat-1", agent="a", agent_kind="claude", status="failed"):
    return {
        "status": status, "agent_kind": agent_kind, "agent_id": agent, "chat_session_key": key, "error_kind": kind,
        "resets_at": resets_at, "started_at": NOW - 30 * DAY if ended_at is None else ended_at - 10, "ended_at": ended_at,
    }


def _limit(ended_at=NOW, resets_in=3600, **fields):
    return _attempt(ended_at, kind="rate_limited", resets_at=ended_at + resets_in, **fields)


def _abandoned(kind=None, ended_at=NOW, key=None, **fields):
    return _attempt(ended_at, kind=kind, key=key, status="abandoned", **fields)


def _decide(attempts, *, retry_max=0, kind="rate_limited", status=None, now=NOW, agent_kind="claude"):
    return decide_failure(agent_kind, attempts, len(attempts), retry_max, kind, status, now)


def test_a_limit_with_a_known_end_waits_even_without_retries():
    assert _decide([_limit()]) == WaitDecision(next_attempt_at=NOW + 3600 + 60)


def test_a_limit_beyond_the_seven_days_of_the_table_still_waits_for_its_end():
    resets_in = 7 * DAY + 3600
    assert _decide([_limit(resets_in=resets_in)]).next_attempt_at == NOW + resets_in + 60


def test_a_limit_without_an_end_is_an_ordinary_failure():
    attempts = [_attempt(kind="rate_limited")]
    assert _decide(attempts) == WaitDecision(failure_kind="rate_limited")
    assert _decide(attempts, retry_max=1) == WaitDecision(next_attempt_at=NOW + 60)
    assert tries_used(1, attempts) == 1


def test_an_end_more_than_thirty_days_away_is_ignored():
    attempts = [_limit(resets_in=30 * DAY + 1)]
    assert not is_limit_wait(attempts[0])
    assert _decide(attempts, retry_max=1).next_attempt_at == NOW + 60
    assert is_limit_wait(_limit(resets_in=30 * DAY))


def test_only_claude_waits_for_a_limit():
    assert not is_limit_wait(_limit(agent_kind="codex"))
    assert _decide([_limit(agent_kind="codex")], agent_kind="codex") == WaitDecision(failure_kind="rate_limited")


def test_waiting_for_a_limit_keeps_the_tries_already_used():
    attempts = [_attempt(kind="turn_failed"), _attempt(kind="turn_failed"), _limit()]
    assert tries_used(3, attempts) == 2 and limit_waits(attempts) == 1
    attempts.append(_attempt(kind="process_exited"))
    # The 3rd try used: it waits what the 3rd try waits, not the 4th.
    assert _decide(attempts, retry_max=3, kind="process_exited").next_attempt_at == NOW + 900
    assert _decide(attempts, retry_max=2, kind="process_exited") == WaitDecision(
        failure_kind="process_exited", retries_exhausted=True)


def test_a_run_that_only_waited_for_limits_used_no_try():
    assert tries_used(2, [_limit(), _limit()]) == 0
    assert tries_used(0, []) == 0


def test_a_failure_after_a_limit_does_not_take_the_wait_of_the_limit():
    """A boot: the failure is the restart, with the limit row still behind it."""
    attempts = [_limit(), _attempt(kind="server_restart", status="interrupted")]
    assert _decide(attempts, kind="server_restart") == WaitDecision(failure_kind="server_restart")
    assert _decide(attempts, kind="server_restart", retry_max=1).next_attempt_at == NOW + 60


def test_the_second_limit_does_not_restart_the_deadline():
    first = NOW - 7 * DAY
    attempts = [_limit(first), _abandoned("conversation_busy"), _limit(NOW, resets_in=2 * DAY)]
    assert wait_deadline(attempts) == first + 8 * DAY
    assert _decide(attempts) == WaitDecision(failure_kind="limit_wait_expired")
    attempts[-1] = _limit(NOW, resets_in=3600)
    assert _decide(attempts).next_attempt_at == NOW + 3660


def test_another_failure_between_two_limits_starts_a_new_sequence():
    attempts = [_limit(NOW - 7 * DAY), _attempt(NOW - DAY, kind="turn_failed"), _limit(NOW, resets_in=2 * DAY)]
    assert _decide(attempts).waits


def test_a_limit_past_the_deadline_ends_at_once_and_never_as_exhausted_retries():
    decision = _decide([_limit(resets_in=8 * DAY)], retry_max=6)
    assert decision == WaitDecision(failure_kind="limit_wait_expired") and not decision.waits


def test_an_end_already_past_waits_the_table_by_the_number_of_limits():
    assert _decide([_limit(resets_in=-5)]).next_attempt_at == NOW + 60
    assert _decide([_limit(resets_in=-5), _limit(resets_in=0)]).next_attempt_at == NOW + 300


def test_a_refusal_is_not_an_exhausted_retry():
    assert _decide([_attempt(kind="turn_failed")], kind="turn_failed", status=400, retry_max=6) == WaitDecision(
        failure_kind="turn_failed")


def test_a_busy_conversation_is_looked_at_again_in_a_minute_until_the_deadline():
    first = NOW - 2 * DAY
    attempts = [_limit(first), _limit(NOW - DAY), _abandoned("conversation_busy")]
    assert decide_postponement(attempts, NOW) == WaitDecision(next_attempt_at=NOW + 60)
    assert decide_postponement(attempts, first + 8 * DAY - 1).waits
    assert decide_postponement(attempts, first + 8 * DAY) == WaitDecision(failure_kind="chat_busy_expired")


def test_outside_a_limit_the_busy_deadline_counts_from_the_last_attempt_that_ran():
    ended = NOW - 3 * DAY
    attempts = [_limit(NOW - 7 * DAY), _attempt(ended, kind="turn_failed"), _abandoned("conversation_busy", NOW)]
    assert wait_deadline(attempts) == ended + 8 * DAY
    assert wait_deadline([_abandoned()]) is None


@pytest.mark.parametrize("attempts,key", [
    ([], None),
    ([_attempt(key="one"), _attempt(key="two")], "two"),
    ([_attempt(key="one"), _abandoned()], "one"),
    ([_attempt(key="one"), _abandoned("conversation_busy", key="one")], "one"),
    ([_attempt(key="one"), _attempt(key=None, kind="spawn_failed")], "one"),
    ([_abandoned(key="never-opened")], None),
    ([_attempt(key="one", agent="b")], None),
    ([_attempt(key="old"), _attempt(key="one", agent="b")], None),  # never an older one of the same agent
    ([_attempt(key="one", agent_kind="codex")], None),
    # A chat whose process never came up holds no conversation: a new one, and never an older chat.
    ([_attempt(key="one", kind="spawn_failed")], None),
    ([_attempt(key="one"), _attempt(key="two", kind="spawn_failed")], None),
    ([_attempt(key="one"), _attempt(key="one", kind="spawn_failed")], "one"),
])
def test_the_conversation_to_resume(attempts, key):
    assert resumable_chat_key(attempts, "a") == key
    assert restart_reason(attempts) is None


@pytest.mark.parametrize("kind", ["resume_unavailable", "resume_rejected"])
def test_a_refused_conversation_is_given_up_at_once(kind):
    attempts = [_attempt(key="one"), _abandoned(kind, key="one"), _abandoned()]
    assert resumable_chat_key(attempts, "a") is None and restart_reason(attempts) == kind
    attempts.append(_attempt(key="two", kind="process_exited"))
    assert resumable_chat_key(attempts, "a") == "two" and restart_reason(attempts) is None


def test_only_the_second_failed_resume_in_a_row_gives_the_conversation_up():
    failed = _abandoned("resume_failed", key="one")
    attempts = [_attempt(key="one"), failed]
    assert resumable_chat_key(attempts, "a") == "one" and restart_reason(attempts) is None
    # A busy conversation or a missing slot in between neither counts nor breaks the sequence.
    attempts += [_abandoned("conversation_busy", key="one"), _abandoned()]
    assert resumable_chat_key(attempts, "a") == "one"
    attempts.append(failed)
    assert resumable_chat_key(attempts, "a") is None and restart_reason(attempts) == "resume_failed"


def test_a_resume_that_worked_breaks_the_sequence_of_failed_ones():
    failed = _abandoned("resume_failed", key="one")
    attempts = [_attempt(key="one"), failed, _attempt(key="one", kind="turn_failed"), failed]
    assert resumable_chat_key(attempts, "a") == "one" and restart_reason(attempts) is None


def test_the_new_codes_are_in_the_contract_and_never_promote():
    assert {"limit_wait_expired", "chat_busy_expired"} <= set(REASON_CODES)
    assert "conversation_restarted" in set(WARNING_CODES) - PROMOTING_WARNING_CODES


def test_the_end_of_the_last_attempt_that_ran_in_the_conversation():
    ran = _attempt(NOW - 500, kind="process_exited")
    # An attempt that did not start did nothing there: an answer to the person before it is not work of the run.
    attempts = [ran, _abandoned("conversation_busy", NOW - 200), _attempt(NOW - 100, kind="spawn_failed")]
    assert last_ended_at(attempts) == NOW - 500
    assert last_ended_at([_attempt(NOW - 100, kind="spawn_failed")]) == NOW - 100
    assert last_ended_at([_abandoned()]) is None


# -- card 465: an attempt that paused for the answers of the card -----------------------------------------------------


def test_a_pause_is_not_a_try():
    paused = _attempt(status="succeeded")
    assert tries_used(2, [paused, _attempt(status="running")]) == 1
    assert tries_used(3, [paused, _abandoned(), paused, _attempt(kind="turn_failed")]) == 1
    assert tries_used(1, [paused]) == 1  # the last one is the end of the run, not a pause


def test_the_time_waiting_for_answers_is_not_time_waiting_for_the_chat():
    attempts = [_attempt(NOW - 9 * DAY, status="succeeded"), _abandoned("conversation_busy", NOW)]
    assert decide_postponement(attempts, NOW) == WaitDecision(failure_kind="chat_busy_expired")
    assert decide_postponement(attempts, NOW, NOW - 60) == WaitDecision(next_attempt_at=NOW + 60)
    assert decide_postponement(attempts, NOW + 8 * DAY, NOW) == WaitDecision(failure_kind="chat_busy_expired")
