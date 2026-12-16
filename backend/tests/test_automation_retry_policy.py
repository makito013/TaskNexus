"""Contract C13 (ADR-AUT-15): which failed attempt is tried again, cell by cell of the table, and when (CA14, CA15,
CA17). Pure functions: no clock, no store."""
from __future__ import annotations

import pytest

from app.automation.retry_policy import RETRYABLE, backoff_seconds, is_retryable, next_attempt_at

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


def test_resets_at_waits_until_plus_one_minute():
    resets = NOW + 2 * 3600
    assert next_attempt_at(NOW, 1, resets) == resets + 60
    assert next_attempt_at(NOW, 5, NOW + 7 * 24 * 3600) == NOW + 7 * 24 * 3600 + 60  # the edge of 7 days still counts


@pytest.mark.parametrize("resets_at", [NOW - 1, NOW, NOW + 7 * 24 * 3600 + 1, None])
def test_resets_at_in_past_or_beyond_seven_days_uses_table(resets_at):
    assert next_attempt_at(NOW, 2, resets_at) == NOW + 300
