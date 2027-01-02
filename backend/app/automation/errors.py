"""Errors of the automation domain and the closed list of reason codes the client maps to text."""
from __future__ import annotations

# The HTTP status of each code; every code not listed is a 422 (a refused input). `api.py` is the only reader. The
# codes of phase 3 (`schedule_invalid`, `schedule_time_invalid`, `schedule_interval_too_short`, `schedule_in_past`,
# `on_finish_requires_card`, `timezone_invalid`, `tzdata_missing`) are all refused inputs: 422 (decision T13).
HTTP_STATUS = {
    "automation_not_found": 404, "run_not_found": 404, "layout_not_found": 404,
    "automation_disabled": 409, "run_already_active": 409, "automation_has_active_run": 409,
    "run_already_finished": 409, "run_not_waiting": 409,
    # Card 465: "continue now" on a run that is not paused, or whose card still has a question without an answer.
    "run_not_paused": 409, "questions_pending": 409,
    # Card 414: a run that cannot be triaged (still active, or skipped).
    "run_not_finished": 409, "run_not_triageable": 409,
    # Phase 4 (contract C24.8). Codes of a refused grid, never of a run: they stay out of the lists of run codes below.
    "layout_conflict": 409, "last_layout": 409, "swap_unavailable": 409,
}

# Why a run failed or could not start; the client keeps one text per code (`runReasons.js`) and tests that the
# list is covered. `turn_failed` (the turn ended with `is_error` and no limit) and `agent_kind_unsupported` are
# additions to the list of C-T13: without them a failed turn and an agent of another kind had no code to show.
REASON_CODES = (
    "rate_limited", "timeout", "no_turn_end", "process_exited", "nonzero_exit", "spawn_failed", "capacity",
    "server_restart", "user_cancelled", "command_not_found", "command_not_dispatchable", "variable_missing",
    "column_not_found", "card_not_found", "card_out_of_scope", "folder_unavailable", "codex_project_not_trusted",
    "codex_cmd_not_configured", "terminal_shell_unsupported", "prompt_too_long", "run_already_active",
    "model_not_allowed", "agent_unavailable", "turn_failed", "agent_kind_unsupported",
    # Phase 2: why an event run was skipped (ADR-AUT-14) or never reached its card again (revalidation).
    "card_gone", "card_left_column", "card_done", "chain_depth_exceeded", "chain_rate_limited", "automation_rate_limited", "queue_full",
    # Phase 3: why a run of a time trigger was skipped (ADR-AUT-21/24/25), and the zone a wall-clock schedule lacks.
    "schedule_missed", "schedule_skipped_missed", "previous_run_active", "due_date_changed", "due_date_removed",
    "timezone_unavailable",
    # A stored JSON column of the automation that cannot be read (a row edited by hand, QA-E1).
    "automation_unreadable",
    # Lot 3.5 (contract C19): the card of a run "in the card's folder" has no usable folder, and a "N days before the due
    # date" run whose card left the legacy filter. `card_out_of_scope` above is no longer emitted (old runs only).
    "card_folder_unavailable", "card_outside_filter",
    # Lot 3.5 (contract C23): the agy's code 3 that is not its time limit; an Antigravity agent whose command is not an
    # `agy.exe`; the cursor-agent kept out until it can be measured (C23.8, a reason of `/capabilities`).
    "agent_error", "agy_cmd_unsupported", "cursor_not_verified",
    # Card 443: a run that waited 8 days, for its usage limit or for its conversation to be free.
    "limit_wait_expired", "chat_busy_expired",
)
# The codes of `automation_runs.warnings` (contract C12). Additive: the client keeps one text per code.
WARNING_CODES = (
    "tools_denied", "retries_exhausted", "move_skipped", "on_finish_failed", "on_finish_interrupted",
    "on_finish_tools_denied", "notify_unavailable", "agent_switched",
    # Lot 3.5 (contract C20): a "/name" no command of the run's folder has went to the agent as plain text.
    "slash_command_unknown",
    # Card 443: a retry that could not go on in its conversation opened a new one (`reason` says why).
    "conversation_restarted",
    # Card 465: the card was not moved when the work began (`reason` says why).
    "start_move_skipped",
)
# What a request can be refused with (card 440): the `code` of an error body, never a list of run codes, though a check made
# before a run refuses "run now" with the code the run would fail with. The client keeps one text per code, in every
# language (`serverCodes.test.js`), and a test of the backend refuses a code that is not here.
REQUEST_CODES = (
    "automation_not_found", "run_not_found", "layout_not_found", "card_not_found", "column_not_found", "folder_not_found",
    "project_not_found",
    "automation_disabled", "automation_has_active_run", "automation_unreadable", "run_already_active",
    "run_already_finished", "run_not_waiting", "run_not_paused", "questions_pending", "run_not_finished",
    "run_not_triageable",
    "validation_error", "internal_error",
    # The agent and what it may do
    "agent_unavailable", "agent_kind_unsupported", "agy_cmd_unsupported", "codex_cmd_not_configured",
    "codex_project_not_trusted", "terminal_shell_unsupported", "approve_all_not_confirmed", "capability_unsupported",
    "model_not_allowed", "tool_not_allowed", "tool_unknown",
    # The command, its variables and its folder
    "command_not_dispatchable", "prompt_too_long", "param_value_required", "variable_missing", "variable_unknown",
    "variable_not_allowed_for_terminal", "variable_not_allowed_in_command_name", "variable_not_available_for_trigger",
    "card_required", "card_folder_unavailable", "folder_required", "folder_unavailable",
    # The limits
    "max_duration_out_of_range", "idle_end_out_of_range", "retry_max_out_of_range", "max_concurrent_runs_out_of_range",
    # The trigger, the start and the end
    "trigger_config_invalid", "field_not_allowed", "schedule_invalid", "schedule_time_invalid",
    "schedule_interval_too_short", "schedule_in_past", "timezone_invalid", "tzdata_missing",
    "start_column_is_done", "on_finish_requires_card", "on_finish_move_conflict", "pause_open_destination_conflict",
    # The grids
    "source_invalid", "layout_conflict", "layout_id_invalid", "layout_name_invalid", "layout_scope_invalid", "last_layout",
    "swap_unavailable", "revision_invalid", "panel_invalid", "too_many_layouts", "too_many_panels",
    "too_many_terminal_panels",
)
# Contract C20 (ADR-AUT-32): the warnings that turn a succeeded run into "succeeded with warnings". The others (a skipped
# move, a switched agent) are told but never change the state. `runner.promote` is the one reader.
PROMOTING_WARNING_CODES = frozenset({"tools_denied", "slash_command_unknown"})
# Phase 4 (contract C25, ADR-AUT-42): the preflight refusals of a time trigger that stay the same at every occurrence
# until the user saves the automation. The scheduler's pass counts a repeat on the open row instead of writing one row
# per occurrence. Not a list of codes the client maps: it stays apart from the tuples above.
GROUPED_SCHEDULE_FAILURES = frozenset({"model_not_allowed"})


class AutomationError(Exception):
    """A refusal of the contract: `code` is stable, `field` names the input at fault, `extra` adds keys to the
    body of the error (the id of the active run in `run_already_active`)."""

    def __init__(self, code: str, message: str = "", field: str | None = None, **extra):
        super().__init__(message or code)
        self.code = code
        self.message = message or code
        self.field = field
        self.extra = extra

    def body(self) -> dict:
        body = {"code": self.code, "detail": self.message}
        if self.field:
            body["field"] = self.field
        body.update(self.extra)
        return body

    @property
    def status(self) -> int:
        return HTTP_STATUS.get(self.code, 422)
