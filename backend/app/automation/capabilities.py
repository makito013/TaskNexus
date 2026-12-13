"""The matrix of section 2.3 of the plan as data: the one source of what each kind of agent can do. The editor reads
it from `GET /capabilities` and the server validates against the very same table (ADR-AUT-02)."""
from __future__ import annotations

from .errors import AutomationError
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


def check_snapshot_for_agent(snapshot: dict, agent_kind: str) -> None:
    """Whether an agent of `agent_kind` can run this automation as it stands, else `capability_unsupported` naming the
    field (decision T7). One check for saving an automation (the snapshot is the automation itself, same kind) and for
    switching the agent of a waiting run (phase C: the frozen snapshot, kind of origin in `snapshot["agent_kind"]`).

    Nothing is dropped to make it fit: dropping a tool list on the way to codex would trade a per-tool allowance for
    the `workspace-write` sandbox, which widens what the run may do. So a claude run with `tool_list` never moves to
    another kind, whatever the length of its list (A2); a terminal never trades places with an agent; a slash command
    the origin would dispatch needs a target that dispatches it; a final custom step needs a target with a second step."""
    caps = CAPABILITIES[agent_kind]
    origin = snapshot.get("agent_kind") or agent_kind
    origin_caps = CAPABILITIES.get(origin, caps)
    if (origin == "terminal") != (agent_kind == "terminal"):
        raise AutomationError("capability_unsupported", "a terminal never trades places with an agent", field="agent_id")
    if snapshot.get("allowed_tools") and not caps.tool_allowlist:
        raise AutomationError("capability_unsupported", "this agent does not support a tool list", field="allowed_tools")
    if origin != agent_kind and origin_caps.tool_allowlist and snapshot.get("permission_mode") == "tool_list":
        raise AutomationError(
            "capability_unsupported", "this agent cannot keep the tool list of the run", field="allowed_tools",
        )
    if snapshot.get("permission_mode") == "approve_all" and not caps.approve_all:
        raise AutomationError("capability_unsupported", "this agent does not support 'approve all'", field="permission_mode")
    command = str(snapshot.get("command") or "").lstrip()
    if command.startswith("/") and origin_caps.slash_commands and not caps.slash_commands:
        raise AutomationError("capability_unsupported", "this agent does not run slash commands", field="command")
    if (snapshot.get("on_finish") or {}).get("custom") and not caps.send_followup:
        raise AutomationError("capability_unsupported", "The terminal has no second step.", field="on_finish.custom")


def serialize(kind: str) -> dict:
    """One capability as the API shows it, with the ranges of the time limits."""
    capability = CAPABILITIES[kind]
    low, high, default = MAX_DURATION_LIMITS[kind]
    limits = {"max_duration_seconds": {"min": low, "max": high, "default": default}}
    if kind in IDLE_END_LIMITS:
        low, high, default = IDLE_END_LIMITS[kind]
        limits["idle_end_seconds"] = {"min": low, "max": high, "default": default}
    return {**capability.__dict__, "limits": limits}
