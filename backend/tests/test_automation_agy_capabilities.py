"""The agy in the matrix of section 2.3 (lot 3.5, contract C23.1-C23.3/C23.6/C23.8, ADR-AUT-35/36): the normalized kind,
its row and limits in `/capabilities`, what saving an agy automation demands, which runs may switch to it and back, its
retry table, and the cursor-agent kept out with a reason of its own. The app is the real one (scripted chat engine)."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.automation import capabilities as caps_module
from app.automation import retry_policy
from app.automation.capabilities import agent_kind_of, check_snapshot_for_agent
from app.automation.errors import REASON_CODES, AutomationError
from app.automation.executors.base import ExecutorRegistry, PreflightError
from app.automation.runner import AutomationRunner
from tests.test_automation_api import BASE, create, waiting_run
from tests.test_chat_endpoints import PROJECT, env  # noqa: F401  (fixture)


@pytest.fixture
def agy_exe(tmp_path):
    exe = tmp_path / "bin" / "agy.exe"
    exe.parent.mkdir()
    exe.write_bytes(b"")
    return exe


def agy_body(**overrides):
    return {
        **BASE, "name": "Agy", "agent_id": "agy", "command": "Responda só OK.", "allowed_tools": [],
        "permission_mode": "approve_all", "approve_all_confirmed": True, "max_duration_seconds": 300, **overrides,
    }


# -- the kind ---------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("ia,kind", [
    ("gemini", "gemini"), ("antigravity", "gemini"), ("Antigravity", "gemini"), ("agy", "gemini"), ("AGY", "gemini"),
    ("claude", "claude"), ("codex", "codex"), ("terminal", "terminal"), ("cursor", "cursor"), (None, ""), ("", ""),
])
def test_agent_kind_of_aliases(ia, kind):
    assert agent_kind_of(ia) == kind


def test_registry_resolves_gemini_antigravity_agy():
    registry = ExecutorRegistry()
    agy = SimpleNamespace(agent_kind="gemini")
    registry.register(agy)
    for ia in ("gemini", "antigravity", "agy", "Antigravity"):
        assert registry.get(ia) is agy and registry.for_agent(SimpleNamespace(ia=ia)) is agy
    with pytest.raises(PreflightError) as caught:
        registry.for_agent(SimpleNamespace(ia="cursor"))
    assert caught.value.code == "agent_kind_unsupported"


# -- /capabilities ------------------------------------------------------------------------------------------------


def test_capabilities_row_and_limits(env):
    body = env.client.get("/api/automations/capabilities").json()

    gemini = body["capabilities"]["gemini"]
    assert {key: gemini[key] for key in (
        "agent_kind", "panel", "tool_allowlist", "approve_all", "approve_all_required", "slash_commands", "template_mode",
        "send_followup", "structured_rate_limit", "never_waits_for_approval", "max_duration_required", "idle_end",
    )} == {
        "agent_kind": "gemini", "panel": "terminal", "tool_allowlist": False, "approve_all": True,
        "approve_all_required": True, "slash_commands": False, "template_mode": "inline_data", "send_followup": False,
        "structured_rate_limit": False, "never_waits_for_approval": "guaranteed", "max_duration_required": True,
        "idle_end": False,
    }
    assert gemini["limits"] == {"max_duration_seconds": {"min": 60, "max": 21600, "default": 1800}}
    assert all(body["capabilities"][kind]["approve_all_required"] is False for kind in ("claude", "codex", "terminal"))
    assert {"agent_error", "agy_cmd_unsupported", "cursor_not_verified"} <= set(body["reason_codes"])


def test_agy_agents_are_listed_with_the_normalized_kind_and_the_raw_ia(env, agy_exe):
    env.add_agent(id="agy", nome="Antigravity", ia="gemini", cmd=[str(agy_exe)])
    env.add_agent(id="agy-alias", nome="Agy", ia="antigravity", cmd=[str(agy_exe)])
    agents = {a["id"]: a for a in env.client.get("/api/automations/capabilities").json()["agents"]}

    assert agents["agy"] == {"id": "agy", "name": "Antigravity", "kind": "gemini", "ia": "gemini", "available": True}
    assert agents["agy-alias"]["kind"] == "gemini" and agents["agy-alias"]["ia"] == "antigravity"
    assert agents["agy-alias"]["available"] is True


def test_agy_cmd_unsupported_reason_in_capabilities(env, tmp_path):
    shim = tmp_path / "agy.cmd"
    shim.write_bytes(b"")
    env.add_agent(id="agy-shim", ia="gemini", cmd=[str(shim)])
    env.add_agent(id="agy-gone", ia="agy", cmd=[str(tmp_path / "missing" / "agy.exe")])
    agents = {a["id"]: a for a in env.client.get("/api/automations/capabilities").json()["agents"]}

    for agent_id in ("agy-shim", "agy-gone"):
        assert (agents[agent_id]["available"], agents[agent_id]["reason"]) == (False, "agy_cmd_unsupported")


def test_cursor_is_unavailable_with_cursor_not_verified(env):
    env.add_agent(id="cursor-agent", ia="cursor", cmd=["C:/x/cursor-agent.cmd"])
    env.add_agent(id="other", ia="aider", cmd=["aider"])
    agents = {a["id"]: a for a in env.client.get("/api/automations/capabilities").json()["agents"]}

    assert (agents["cursor-agent"]["available"], agents["cursor-agent"]["reason"]) == (False, "cursor_not_verified")
    assert (agents["other"]["available"], agents["other"]["reason"]) == (False, "agent_kind_unsupported")
    # Saving or running with it is still refused as a kind without an executor (C23.8).
    response = env.client.post("/api/automations", json={**BASE, "agent_id": "cursor-agent", "allowed_tools": []})
    assert (response.status_code, response.json()["code"]) == (422, "agent_kind_unsupported")
    assert "cursor_not_verified" in REASON_CODES


# -- saving ---------------------------------------------------------------------------------------------------------


def test_save_requires_confirmed_approve_all(env, agy_exe):
    env.add_agent(id="agy", ia="gemini", cmd=[str(agy_exe)])

    for override in ({"permission_mode": "tool_list"}, {"approve_all_confirmed": False}):
        response = env.client.post("/api/automations", json=agy_body(**override))
        assert response.status_code == 422, response.text
        assert (response.json()["code"], response.json()["field"]) == ("approve_all_not_confirmed", "approve_all_confirmed")
    saved = create(env, **agy_body())
    assert saved["agent_kind"] == "gemini" and saved["permission_mode"] == "approve_all"
    assert saved["approve_all_confirmed"] is True and saved["max_duration_seconds"] == 300


def test_save_takes_the_default_and_the_range_of_the_maximum_duration(env, agy_exe):
    env.add_agent(id="agy", ia="agy", cmd=[str(agy_exe)])

    assert create(env, **agy_body(max_duration_seconds=None))["max_duration_seconds"] == 1800
    assert create(env, **agy_body(max_duration_seconds=60))["max_duration_seconds"] == 60
    response = env.client.post("/api/automations", json=agy_body(max_duration_seconds=59))
    assert response.json()["code"] == "max_duration_out_of_range"


@pytest.mark.parametrize("override,field", [
    ({"allowed_tools": ["Read"]}, "allowed_tools"),
    ({"on_finish": {"custom": "Responda só FEITO."}}, "on_finish.custom"),
    ({"model": "haiku"}, "model"),
    ({"idle_end_seconds": 60}, "idle_end_seconds"),
])
def test_save_refuses_tool_list_and_custom_step(env, agy_exe, override, field):
    env.add_agent(id="agy", ia="gemini", cmd=[str(agy_exe)])

    response = env.client.post("/api/automations", json=agy_body(**override))

    assert response.status_code == 422, response.text
    assert (response.json()["code"], response.json()["field"]) == ("capability_unsupported", field)
    if field == "on_finish.custom":
        assert response.json()["detail"] == "This agent has no second step."


def test_on_finish_notify_and_move_card_allowed_for_agy(env, agy_exe):
    env.add_agent(id="agy", ia="gemini", cmd=[str(agy_exe)])

    saved = create(env, **agy_body(on_finish={"notify": True, "move_to_column": "feito"}))

    assert saved["on_finish"] == {"notify": True, "move_to_column": "feito"}


# -- switching the agent of a waiting run (C23.2, CA5.3) ---------------------------------------------------------------


def test_switch_claude_tool_list_to_agy_is_refused(env, agy_exe):
    env.add_agent(id="agy", ia="gemini", cmd=[str(agy_exe)])
    waiting = waiting_run(env, permission_mode="tool_list", allowed_tools=["Read"])

    options = {o["id"]: o for o in env.client.get(f"/api/automations/runs/{waiting['id']}/agent-options").json()["agents"]}
    response = env.client.post(f"/api/automations/runs/{waiting['id']}/switch-agent", json={"agent_id": "agy"})

    assert options["agy"]["kind"] == "gemini" and options["agy"]["compatible"] is False
    assert options["agy"]["reason"] == "capability_unsupported"
    assert (response.status_code, response.json()["code"]) == (422, "capability_unsupported")


def test_switch_claude_approve_all_to_agy_is_allowed(env, agy_exe):
    env.add_agent(id="agy", ia="antigravity", cmd=[str(agy_exe)])
    waiting = waiting_run(env, permission_mode="approve_all", approve_all_confirmed=True, allowed_tools=[])

    options = {o["id"]: o for o in env.client.get(f"/api/automations/runs/{waiting['id']}/agent-options").json()["agents"]}
    response = env.client.post(f"/api/automations/runs/{waiting['id']}/switch-agent", json={"agent_id": "agy"})

    assert options["agy"]["compatible"] is True
    assert response.status_code == 200, response.text
    switched = env.client.get(f"/api/automations/runs/{waiting['id']}").json()
    assert switched["agent_kind"] == "gemini" and switched["status"] == "waiting_retry"
    assert {"code": "agent_switched", "from": "claude", "to": "agy"} in switched["warnings"]


def _snapshot(kind, **fields):
    return {"agent_kind": kind, "permission_mode": "tool_list", "allowed_tools": [], "command": "Responda só OK.",
            "on_finish": {}, **fields}


@pytest.mark.parametrize("snapshot,field", [
    (_snapshot("codex"), "permission_mode"),  # the sandbox never becomes full permission in silence
    (_snapshot("claude", allowed_tools=["Read"]), "allowed_tools"),
    (_snapshot("claude", permission_mode="approve_all", on_finish={"custom": "x"}), "on_finish.custom"),
])
def test_switch_codex_to_agy_is_refused(snapshot, field):
    with pytest.raises(AutomationError) as caught:
        check_snapshot_for_agent(snapshot, "gemini")
    assert (caught.value.code, caught.value.field) == ("capability_unsupported", field)


def test_switch_agy_to_claude_is_allowed_and_to_codex_is_refused():
    agy_run = _snapshot("gemini", permission_mode="approve_all")
    check_snapshot_for_agent(agy_run, "claude")  # "approve all" confirmed stays what it was
    check_snapshot_for_agent(_snapshot("antigravity", permission_mode="approve_all"), "claude")
    with pytest.raises(AutomationError) as caught:
        check_snapshot_for_agent(agy_run, "codex")
    assert (caught.value.code, caught.value.field) == ("capability_unsupported", "permission_mode")


def test_terminal_never_switches_with_agy():
    for snapshot, target in ((_snapshot("terminal"), "gemini"), (_snapshot("gemini", permission_mode="approve_all"), "terminal")):
        with pytest.raises(AutomationError) as caught:
            check_snapshot_for_agent(snapshot, target)
        assert (caught.value.code, caught.value.field) == ("capability_unsupported", "agent_id")


def test_switch_refusal_reads_the_aliases_of_the_target():
    """`runner.switch_refusal` finds the executor and the row of an `antigravity`/`agy` agent (C23.1)."""
    registry = ExecutorRegistry()
    registry.register(SimpleNamespace(agent_kind="gemini"))
    host = SimpleNamespace(registry=registry)
    approve_all = _snapshot("claude", permission_mode="approve_all")

    assert AutomationRunner.switch_refusal(host, approve_all, SimpleNamespace(ia="agy")) is None
    refusal = AutomationRunner.switch_refusal(host, _snapshot("claude", allowed_tools=["Read"]), SimpleNamespace(ia="Antigravity"))
    assert refusal is not None and refusal.code == "capability_unsupported"
    assert AutomationRunner.switch_refusal(host, approve_all, SimpleNamespace(ia="cursor")).code == "agent_kind_unsupported"


# -- retries --------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("failure,retries", [
    ("agent_error", True), ("process_exited", True), ("spawn_failed", True), ("server_restart", True),
    ("timeout", False), ("nonzero_exit", False), ("prompt_too_long", False), ("agy_cmd_unsupported", False),
    ("card_folder_unavailable", False), ("rate_limited", False),
])
def test_retry_policy_gemini(failure, retries):
    assert retry_policy.is_retryable("gemini", failure) is retries
    assert retry_policy.is_retryable("antigravity", failure) is retries


def test_agent_error_retries_only_for_the_agy():
    assert [kind for kind in caps_module.CAPABILITIES if retry_policy.is_retryable(kind, "agent_error")] == ["gemini"]
