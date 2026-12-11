"""The matrix of section 2.3 of the plan as data: the one source of what each kind of agent can do. The editor reads
it from `GET /capabilities` and the server validates against the very same table (ADR-AUT-02)."""
from __future__ import annotations

from .executors.base import ExecutorCapabilities

# Seconds. (min, max, default); the maximum duration is optional for claude and required for the PTY kinds.
MAX_DURATION_LIMITS = {
    "claude": (60, 21_600, 7_200),
    "codex": (60, 21_600, 1_800),
    "terminal": (60, 21_600, 1_800),
}
IDLE_END_LIMITS = {"codex": (30, 1_800, 180)}

CAPABILITIES = {
    "claude": ExecutorCapabilities(
        agent_kind="claude", panel="chat", tool_allowlist=True, approve_all=True, slash_commands=True,
        template_mode="inline_data", send_followup=True, structured_rate_limit=True,
        never_waits_for_approval="guaranteed", max_duration_required=False, idle_end=False,
    ),
    "codex": ExecutorCapabilities(
        agent_kind="codex", panel="terminal", tool_allowlist=False, approve_all=False, slash_commands=False,
        template_mode="inline_data", send_followup=True, structured_rate_limit=False,
        never_waits_for_approval="sandbox", max_duration_required=True, idle_end=True,
    ),
    "terminal": ExecutorCapabilities(
        agent_kind="terminal", panel="terminal", tool_allowlist=False, approve_all=False, slash_commands=False,
        template_mode="env", send_followup=False, structured_rate_limit=False,
        never_waits_for_approval="not_guaranteed", max_duration_required=True, idle_end=False,
    ),
}


def capabilities_of(kind: str) -> ExecutorCapabilities | None:
    return CAPABILITIES.get(kind)


def serialize(kind: str) -> dict:
    """One capability as the API shows it, with the ranges of the time limits."""
    capability = CAPABILITIES[kind]
    low, high, default = MAX_DURATION_LIMITS[kind]
    limits = {"max_duration_seconds": {"min": low, "max": high, "default": default}}
    if kind in IDLE_END_LIMITS:
        low, high, default = IDLE_END_LIMITS[kind]
        limits["idle_end_seconds"] = {"min": low, "max": high, "default": default}
    return {**capability.__dict__, "limits": limits}
