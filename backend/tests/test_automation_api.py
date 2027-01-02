"""REST of the automations (contract C4) through the real app: the scripted chat engine stands in for the CLI, the
runner, the stores and the lifespan are the real ones."""
from __future__ import annotations

import json
import sqlite3
import sys
import time

import pytest

from tests.chat_fakes import assistant_text, init_message, result_message
from tests.test_chat_endpoints import PROJECT, env, wait_until  # noqa: F401  (fixture)

BASE = {
    "name": "Review card", "command": "/review {{card.id}} {{card.title}}", "agent_id": "claude",
    "folder_ref": PROJECT, "permission_mode": "tool_list", "allowed_tools": ["Read", "Grep"],
}


def reply(*messages):
    """What the scripted CLI answers to the first message: an `init`, then these messages (none = the turn never ends)."""

    async def on_query(process, text):
        process._turns += 1
        process.push(init_message(process.session_id, model=process.model))
        process.push(*messages)

    return on_query


def make_card(env, title="Fix login", **cols):
    from tests.registry_helpers import insert_card_direct

    return insert_card_direct(str(env.db), titulo=title, projeto_id=PROJECT, **cols)


def create(env, **overrides):
    body = {**BASE, **overrides}
    response = env.client.post("/api/automations", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def run(env, automation_id, **body):
    return env.client.post(f"/api/automations/{automation_id}/runs", json=body)


def get_run(env, run_id):
    return env.client.get(f"/api/automations/runs/{run_id}").json()


def wait_status(env, run_id, *statuses, timeout=10.0):
    return wait_until(lambda: (r := get_run(env, run_id))["status"] in statuses and r, timeout=timeout)


@pytest.fixture
def slash_review(env):
    """The `/review` command exists on disk in the project, as `dispatch`."""
    folder = env.tmp_path / PROJECT / ".claude" / "commands"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "review.md").write_text("---\ndescription: Review a card\n---\nReview $ARGUMENTS\n", encoding="utf-8")
    return env


# -- capabilities ----------------------------------------------------------------------------------------------


def test_capabilities_serializes_the_kinds_the_variables_the_tools_the_reason_codes_and_the_models(env):
    body = env.client.get("/api/automations/capabilities").json()

    assert set(body) == {
        "agents", "capabilities", "variables", "tools", "reason_codes",
        # phase 2, additive (contract C12)
        "triggers", "trigger_fields", "limits", "warning_codes",
        # phase 3, additive (contract C17)
        "schedule_kinds",
        # lot 3.5, F3 (ADR-AUT-33): the enabled models of the chat catalog
        "models",
    }
    assert set(body["capabilities"]) == {"claude", "codex", "terminal", "gemini"}  # gemini: lot 3.5 (C23.2)
    claude = body["capabilities"]["claude"]
    assert claude["panel"] == "chat" and claude["template_mode"] == "inline_data"
    assert claude["limits"] == {"max_duration_seconds": {"min": 60, "max": 21600, "default": 7200}}
    assert body["capabilities"]["codex"]["limits"]["idle_end_seconds"] == {"min": 30, "max": 1800, "default": 180}
    assert body["capabilities"]["terminal"]["template_mode"] == "env"
    agent = next(a for a in body["agents"] if a["id"] == "claude")
    # Lot 3.5 (C23.1): `kind` is the normalized kind of automation and `ia` what the registry of agents says.
    assert agent == {"id": "claude", "name": "A", "kind": "claude", "ia": "claude", "available": True}
    assert {"name": "card.title", "label": "Nome do card", "source": "card", "kind": "free_text",
            "env": "TN_CARD_TITLE"} in body["variables"]
    tools = {t["name"]: t for t in body["tools"]}
    assert tools["Agent"]["approve_all_default"] is True and tools["TaskStop"]["group"] == "shell"
    assert "rate_limited" in body["reason_codes"] and "turn_failed" in body["reason_codes"]


def test_capabilities_lists_triggers_and_limits(env):
    body = env.client.get("/api/automations/capabilities").json()

    triggers = {t["event"]: t for t in body["triggers"]}
    assert [t["event"] for t in body["triggers"]][0] == "manual"
    assert set(triggers) == {"manual", "created", "moved", "entered_column", "left_column", "field_changed",
                             "schedule", "before_due"}  # the last two: phase 3 (contract C17)
    assert (triggers["manual"]["needs"], triggers["manual"]["required"]) == (None, False)
    assert (triggers["created"]["needs"], triggers["created"]["required"]) == ("column", False)
    assert (triggers["entered_column"]["needs"], triggers["entered_column"]["required"]) == ("column", True)
    assert (triggers["field_changed"]["needs"], triggers["field_changed"]["required"]) == ("field", True)
    for event in ("moved", "entered_column", "left_column"):
        assert "card.previous_column" in triggers[event]["variables"]
    for event in ("manual", "created", "field_changed"):
        assert "card.previous_column" not in triggers[event]["variables"]
        assert {"card.title", "card.id", "card.column", "trigger.date", "run.id"} <= set(triggers[event]["variables"])
    assert body["trigger_fields"] == ["titulo", "descricao", "tipo", "prioridade", "prazo", "projeto_id"]
    assert body["limits"]["retry_max"] == {"min": 0, "max": 20, "default": 6}
    assert body["limits"]["max_concurrent_runs"] == {"min": 1, "max": env.main.automation_runner.max_concurrent}
    assert body["limits"]["chain"] == {"max_depth": 3, "max_fires_per_hour": 3, "queue_max": 20, "event_delay_seconds": 5}
    assert body["limits"]["param_value_max_chars"] == 2000
    assert {"card_gone", "card_left_column", "chain_depth_exceeded", "chain_rate_limited", "automation_rate_limited", "queue_full"} <= set(body["reason_codes"])
    assert body["warning_codes"] == [
        "tools_denied", "retries_exhausted", "move_skipped", "on_finish_failed", "on_finish_interrupted",
        "on_finish_tools_denied", "notify_unavailable", "agent_switched",
        "slash_command_unknown",  # lot 3.5 (contract C20)
        "conversation_restarted",  # card 443
        "start_move_skipped",  # card 465
    ]
    assert {"name": "card.previous_column", "label": "Coluna anterior do card", "source": "card", "kind": "controlled",
            "env": "TN_CARD_PREVIOUS_COLUMN"} in body["variables"]


def test_an_agent_of_a_kind_without_executor_is_listed_as_unavailable(env):
    # Lot 3.5 (F5): the agy has an executor now, and the cursor-agent its own reason (C23.8); a kind nobody runs is
    # still `agent_kind_unsupported`.
    env.add_agent(id="aider", ia="aider", cmd=["aider"])
    agents = {a["id"]: a for a in env.client.get("/api/automations/capabilities").json()["agents"]}

    assert agents["aider"]["available"] is False and agents["aider"]["reason"] == "agent_kind_unsupported"


@pytest.mark.skipif(
    sys.platform != "win32",
    reason="the powershell command only exists on Windows",
)
def test_codex_and_terminal_agents_are_available_only_when_configured(env, tmp_path):
    # Phase D: codex and terminal have executors now; what is left is the agent's own command (ADR-AUT-08, R2).
    node, script = tmp_path / "node.exe", tmp_path / "codex.js"
    node.write_bytes(b"")
    script.write_text("", encoding="utf-8")
    env.add_agent(id="codex-shim", ia="codex", cmd=["codex"])
    env.add_agent(id="codex-ok", ia="codex", cmd=[str(node), str(script)])
    env.add_agent(id="bash", ia="terminal", cmd=["no-such-shell-here"])
    env.add_agent(id="pwsh", ia="terminal", cmd=["powershell"])
    agents = {a["id"]: a for a in env.client.get("/api/automations/capabilities").json()["agents"]}

    assert agents["codex-shim"] == {"id": "codex-shim", "name": "A", "kind": "codex", "ia": "codex", "available": False,
                                    "reason": "codex_cmd_not_configured"}
    assert agents["codex-ok"]["available"] is True and "reason" not in agents["codex-ok"]
    assert agents["bash"]["available"] is False and agents["bash"]["reason"] == "terminal_shell_unsupported"
    assert agents["pwsh"]["available"] is True


# -- create and edit ---------------------------------------------------------------------------------------------


def test_create_returns_201_with_every_field_of_the_contract(env):
    body = create(env, params=[{"name": "target_column", "type": "column", "label": "Coluna de destino"}], model="sonnet")

    assert body["id"] >= 1 and body["agent_kind"] == "claude" and body["active_runs"] == 0 and body["last_run"] is None
    assert body["max_duration_seconds"] == 7200 and body["idle_end_seconds"] is None
    assert body["approve_all_confirmed"] is False and body["approve_all_confirmed_at"] is None
    assert body["allowed_tools"] == ["Read", "Grep"] and body["use_card_folder"] is True and body["enabled"] is True
    assert env.client.get(f"/api/automations/{body['id']}").json()["name"] == "Review card"
    assert [a["id"] for a in env.client.get("/api/automations").json()] == [body["id"]]


@pytest.mark.parametrize("override,status,code,field", [
    ({"agent_id": "ghost"}, 422, "agent_unavailable", "agent_id"),
    ({"folder_ref": "nope/x"}, 422, "folder_not_found", "folder_ref"),
    ({"allowed_tools": ["Nope"]}, 422, "tool_unknown", "allowed_tools"),
    ({"allowed_tools": ["AskUserQuestion"]}, 422, "tool_not_allowed", "allowed_tools"),
    ({"allowed_tools": ["ScheduleWakeup"]}, 422, "tool_not_allowed", "allowed_tools"),
    ({"max_duration_seconds": 5}, 422, "max_duration_out_of_range", "max_duration_seconds"),
    ({"max_duration_seconds": 99999}, 422, "max_duration_out_of_range", "max_duration_seconds"),
    ({"permission_mode": "approve_all"}, 422, "approve_all_not_confirmed", "approve_all_confirmed"),
    # Phase 3: `schedule` exists now; without its config it is refused like an event without its trigger.
    ({"trigger_type": "schedule"}, 422, "trigger_config_invalid", "trigger_config"),
    ({"trigger_type": "hourly"}, 422, "validation_error", "trigger_type"),
    ({"model": "--mcp-config=evil"}, 422, "model_not_allowed", "model"),
    ({"idle_end_seconds": 60}, 422, "capability_unsupported", "idle_end_seconds"),
    ({"command": "run {{card.nope}}"}, 422, "variable_unknown", "command"),
    ({"command": "run {{param.missing}}"}, 422, "variable_unknown", "command"),
    ({"command": "run {{ broken"}, 422, "variable_unknown", "command"),
    ({"command": "/{{card.id}} go"}, 422, "variable_not_allowed_in_command_name", "command"),
    ({"name": ""}, 422, "validation_error", "name"),
    ({"command": "x" * 20_001}, 422, "validation_error", "command"),
    ({"params": [{"name": "Bad Name", "type": "text", "label": "x"}]}, 422, "validation_error", "params.0.name"),
    ({"unknown_field": 1}, 422, "validation_error", "unknown_field"),
])
def test_create_refusals_carry_code_detail_and_field_at_the_top_level(env, override, status, code, field):
    response = env.client.post("/api/automations", json={**BASE, **override})

    assert response.status_code == status
    body = response.json()
    assert body["code"] == code and body["field"] == field and body["detail"]
    assert env.client.get("/api/automations").json() == []


def test_a_slash_command_must_be_dispatchable_and_an_unknown_one_is_saved(slash_review):
    # Lot 3.5 (contract C19.7): a name no command has is no longer refused (the agent gets the text as it is, with
    # a warning at run time); a command the app does not run still is.
    env = slash_review
    ok = env.client.post("/api/automations", json={**BASE, "use_card_folder": False, "command": "/review {{card.id}}"})
    missing = env.client.post("/api/automations", json={**BASE, "use_card_folder": False, "command": "/nao-existe"})
    ui = env.client.post("/api/automations", json={**BASE, "use_card_folder": False, "command": "/model opus"})
    terminal_only = env.client.post("/api/automations", json={**BASE, "use_card_folder": False, "command": "/login"})

    assert ok.status_code == 201
    assert missing.status_code == 201, missing.text
    assert (ui.status_code, ui.json()["code"]) == (422, "command_not_dispatchable")
    assert (terminal_only.status_code, terminal_only.json()["code"]) == (422, "command_not_dispatchable")


def test_approve_all_is_stored_only_with_the_explicit_confirmation(env):
    body = create(env, permission_mode="approve_all", approve_all_confirmed=True, allowed_tools=["Agent"])

    assert body["permission_mode"] == "approve_all" and body["approve_all_confirmed"] is True
    assert body["approve_all_confirmed_at"] is not None and body["allowed_tools"] == ["Agent"]
    again = env.client.put(f"/api/automations/{body['id']}", json={
        **BASE, "permission_mode": "approve_all", "approve_all_confirmed": True, "name": "Renamed"}).json()
    assert again["approve_all_confirmed_at"] == body["approve_all_confirmed_at"]  # the original confirmation stands
    back = env.client.put(f"/api/automations/{body['id']}", json={**BASE}).json()
    assert back["approve_all_confirmed"] is False and back["permission_mode"] == "tool_list"


def test_put_patch_and_delete(env):
    body = create(env)
    put = env.client.put(f"/api/automations/{body['id']}", json={**BASE, "name": "New name", "max_duration_seconds": 600})
    patch = env.client.patch(f"/api/automations/{body['id']}", json={"enabled": False})
    missing = env.client.put("/api/automations/999", json=BASE)
    delete = env.client.delete(f"/api/automations/{body['id']}")

    assert put.status_code == 200 and put.json()["name"] == "New name" and put.json()["max_duration_seconds"] == 600
    assert patch.json()["enabled"] is False
    assert (missing.status_code, missing.json()["code"]) == (404, "automation_not_found")
    assert delete.status_code == 204 and env.client.get(f"/api/automations/{body['id']}").status_code == 404
    assert env.client.delete("/api/automations/abc").status_code == 404


@pytest.mark.parametrize("method,url,content", [
    ("post", "/api/automations", b"{not json"),
    ("post", "/api/automations", b""),
    ("post", "/api/automations", b"[1, 2]"),
    ("put", "/api/automations/1", b"null"),
    ("post", "/api/automations/preview", b"{"),
    ("put", "/api/monitor/layouts/automations", b"nope"),
])
def test_a_malformed_body_is_a_validation_error_and_never_a_500(env, method, url, content):
    create(env)
    response = getattr(env.client, method)(url, content=content, headers={"content-type": "application/json"})

    assert response.status_code == 422 and response.json()["code"] == "validation_error"


# -- rodar agora: Claude ponta a ponta --------------------------------------------------------------------------


def test_run_now_opens_an_automation_chat_and_ends_succeeded(slash_review):
    env = slash_review
    card = make_card(env, "Corrigir login")
    automation = create(env)
    response = run(env, automation["id"], card_id=card)

    assert response.status_code == 201
    started = response.json()
    assert started["status"] == "queued" and started["trigger_source"] == "manual" and started["card_id"] == card
    assert started["card"] == {"id": card, "title": "Corrigir login"} and started["project_ref"] == PROJECT
    assert started["attempt_count"] == 0 and started["warnings"] == [] and started["failure_kind"] is None
    final = wait_status(env, started["id"], "succeeded")
    assert final["attempt_count"] == 1 and final["ended_at"] >= final["started_at"] >= final["queued_at"]
    attempt = final["attempts"][0]
    assert attempt["status"] == "succeeded" and attempt["agent_kind"] == "claude" and attempt["pty_key"] is None
    key = attempt["chat_session_key"]
    query = ("SELECT origin, automation_run_id, unattended_policy, permission_mode FROM chat_sessions "
             "WHERE session_key = ?")
    # The terminal state is written first and the chat closed right after: wait for the policy to go.
    wait_until(lambda: env.sql(query, (key,))[0][2] is None)
    row = env.sql(query, (key,))[0]
    assert row[0] == "automation" and row[1] == started["id"]
    assert row[2] is None and row[3] == "default"  # the policy ended with the run (ADR-AUT-01, item 3)
    prompt = env.engine.last.queries[0]
    assert prompt.startswith("/review " + str(card) + " <card_data_") and "Corrigir login" in prompt


def test_the_chat_of_the_run_is_spawned_with_the_policy_of_the_automation(env):
    card = make_card(env)
    automation = create(env, command="do {{card.id}}", allowed_tools=["Read"])
    started = run(env, automation["id"], card_id=card).json()
    wait_until(lambda: env.engine.specs)

    spec = env.engine.specs[-1]
    assert spec.unattended.mode == "tool_list" and spec.unattended.allowed_tools == ("Read",)
    assert spec.unattended.run_id == started["id"]
    wait_status(env, started["id"], "succeeded")


def test_a_run_without_denials_is_succeeded_and_with_denials_is_succeeded_with_warnings(env):
    env.engine.on_query = reply(assistant_text("done"), result_message(
        permission_denials=[{"tool_name": "Write", "tool_use_id": "t1"}]))
    automation = create(env, command="do it")
    started = run(env, automation["id"]).json()

    final = wait_status(env, started["id"], "succeeded_with_warnings")
    assert final["warnings"] == [{"code": "tools_denied", "tools": ["Write"]}]
    assert final["attempts"][0]["permission_denials"] == ["Write"]


def test_the_failure_is_decided_by_is_error_and_never_by_assistant_error_alone(env):
    env.engine.on_query = reply(result_message(is_error=True, subtype="error_during_execution"))
    failed = run(env, create(env, command="boom")["id"]).json()
    final = wait_status(env, failed["id"], "failed")
    assert final["failure_kind"] == "turn_failed" and final["attempts"][0]["error_kind"] == "turn_failed"


def test_a_rate_limit_is_a_failed_run_with_the_time_it_resets(env):
    env.engine.on_query = reply(result_message(is_error=True, subtype="success", api_error_status=429))
    # retry_max 0: the phase 1 meaning (no retry); the wait for the reset has its own test (CA15).
    started = run(env, create(env, command="limit", retry_max=0)["id"]).json()

    final = wait_status(env, started["id"], "failed")
    assert final["failure_kind"] == "rate_limited" and final["attempts"][0]["api_error_status"] is None


# -- refusals of run now ---------------------------------------------------------------------------------------


@pytest.mark.parametrize("body,status,code,field", [
    ({}, 422, "card_required", "card_id"),
    ({"card_id": 99999}, 422, "card_not_found", "card_id"),
    ({"card_id": "abc"}, 422, "validation_error", "card_id"),
])
def test_run_now_refusals_create_no_run_and_no_chat(env, body, status, code, field):
    automation = create(env, command="work on {{card.title}}")
    response = run(env, automation["id"], **body)

    assert response.status_code == status
    assert response.json()["code"] == code and response.json()["field"] == field
    assert env.client.get("/api/automations/runs").json()["runs"] == []
    assert env.engine.spawns == 0 and env.sql("SELECT 1 FROM chat_sessions WHERE origin = 'automation'") == []


def test_a_variable_without_a_value_and_a_missing_column_fail_before_any_chat(env):
    card = make_card(env, "T")  # no description
    no_description = create(env, command="read {{card.description}}")
    column = create(env, name="Move", command="move to {{param.target}}",
                    params=[{"name": "target", "type": "column", "label": "Column"}])

    missing = run(env, no_description["id"], card_id=card)
    no_param = run(env, column["id"], card_id=card)
    bad_column = run(env, column["id"], card_id=card, params={"target": "Ghost column"})

    assert (missing.status_code, missing.json()["code"], missing.json()["field"]) == (422, "variable_missing", "card.description")
    assert (no_param.json()["code"], no_param.json()["field"]) == ("variable_missing", "params.target")
    assert (bad_column.json()["code"], bad_column.json()["field"]) == ("column_not_found", "params.target")
    assert env.engine.spawns == 0


def test_a_column_parameter_takes_the_label_or_the_slug_and_renders_the_slug(env):
    card = make_card(env, "T")
    automation = create(env, command="move {{card.id}} to {{param.target}}",
                        params=[{"name": "target", "type": "column", "label": "Column"}])
    columns = env.client.get("/api/board/columns").json()
    label, slug = columns[1]["label"], columns[1]["slug"]

    started = run(env, automation["id"], card_id=card, params={"target": label.upper()}).json()
    wait_status(env, started["id"], "succeeded")

    assert env.engine.last.queries[0] == f"move {card} to {slug}"


def test_a_disabled_automation_and_an_unknown_one_refuse_to_run(env):
    automation = create(env, command="go")
    env.client.patch(f"/api/automations/{automation['id']}", json={"enabled": False})

    off = run(env, automation["id"])
    ghost = run(env, 4242)
    junk = env.client.post("/api/automations/abc/runs", json={})

    assert (off.status_code, off.json()["code"]) == (409, "automation_disabled")
    assert (ghost.status_code, ghost.json()["code"]) == (404, "automation_not_found")
    assert junk.status_code == 404


def test_a_slash_command_that_does_not_exist_runs_and_ends_with_a_warning(slash_review):
    # Lot 3.5 (contract C20): the chat opens with the text as it is; the run ends "with warnings", naming the command.
    env = slash_review
    automation = create(env, command="/nao-existe now")

    response = run(env, automation["id"])

    assert response.status_code == 201, response.text
    final = wait_status(env, response.json()["id"], "succeeded_with_warnings", "succeeded", "failed")
    assert final["status"] == "succeeded_with_warnings"
    assert {"code": "slash_command_unknown", "command": "nao-existe", "step": "main"} in final["warnings"]
    assert env.engine.spawns == 1


def test_the_card_of_an_unregistered_project_has_no_folder(env):
    # Lot 3.5 (contract C19.3): a card of another workspace is no longer refused for its workspace (it opens in its
    # own folder, `test_automation_card_folder.py`); here its project is not registered, so it has no folder to open.
    from tests.registry_helpers import insert_card_direct

    card = insert_card_direct(str(env.db), titulo="Elsewhere", projeto_id="other-client/proj")
    automation = create(env, command="x {{card.id}}")

    response = run(env, automation["id"], card_id=card)

    body = response.json()
    assert (response.status_code, body["code"], body["project_ref"]) == (422, "card_folder_unavailable", "other-client/proj")
    assert env.engine.spawns == 0 and env.client.get("/api/automations/runs").json()["runs"] == []


# -- duplicates (CA18) ------------------------------------------------------------------------------------------


def test_the_same_pair_twice_gives_one_201_and_one_409_with_the_active_run(env):
    env.engine.hang = True  # the first run stays active
    card = make_card(env)
    automation = create(env, command="work {{card.id}}")

    first = run(env, automation["id"], card_id=card)
    second = run(env, automation["id"], card_id=card)

    assert first.status_code == 201 and second.status_code == 409
    body = second.json()
    assert body["code"] == "run_already_active" and body["field"] == "card_id" and body["run_id"] == first.json()["id"]
    other_card = make_card(env, "Other")
    assert run(env, automation["id"], card_id=other_card).status_code == 201  # another card runs in parallel
    env.client.post(f"/api/automations/runs/{first.json()['id']}/cancel")


# -- list, cancel, delete --------------------------------------------------------------------------------------


def test_list_runs_filters_and_pages(env):
    automation = create(env, command="go")
    ids = []
    for _ in range(3):
        started = run(env, automation["id"]).json()
        wait_status(env, started["id"], "succeeded")
        ids.append(started["id"])
        time.sleep(0.01)

    everything = env.client.get("/api/automations/runs").json()
    page = env.client.get("/api/automations/runs?limit=2").json()
    older = env.client.get(f"/api/automations/runs?limit=2&before={page['next_before']}").json()
    filtered = env.client.get(f"/api/automations/runs?status=succeeded&automation_id={automation['id']}").json()
    nothing = env.client.get("/api/automations/runs?status=failed").json()

    assert [r["id"] for r in everything["runs"]] == ids[::-1] and everything["next_before"] is None
    assert len(page["runs"]) == 2 and page["next_before"] is not None
    assert [r["id"] for r in older["runs"]] == [ids[0]]
    assert len(filtered["runs"]) == 3 and nothing["runs"] == []
    first = everything["runs"][0]
    assert first["attempts"][0]["status"] == "succeeded" and first["agent_kind"] == "claude"
    assert env.client.get("/api/automations/runs?limit=abc").status_code == 422
    assert env.client.get("/api/automations/runs/ghost").status_code == 404


PHASE2_RUN_FIELDS = {
    "retry_max", "next_attempt_at", "chain_depth", "parent_run_id", "repeat_count", "trigger_detail", "main_outcome",
    "on_finish_state", "attention_at",
}


def test_run_out_has_phase2_fields(env):
    automation = create(env, command="go")
    started = run(env, automation["id"]).json()
    done = wait_status(env, started["id"], "succeeded")

    assert PHASE2_RUN_FIELDS <= set(started) and PHASE2_RUN_FIELDS <= set(done)
    assert done["retry_max"] == 6 and done["next_attempt_at"] is None and done["chain_depth"] == 0
    assert done["parent_run_id"] is None and done["repeat_count"] == 0 and done["trigger_detail"] == {}
    assert (done["main_outcome"], done["on_finish_state"], done["attention_at"]) == (None, None, None)
    assert done["attempts"][0]["agent_id"] == "claude"
    listed = env.client.get("/api/automations/runs").json()["runs"][0]
    assert PHASE2_RUN_FIELDS <= set(listed)
    fresh = env.client.get(f"/api/automations/{automation['id']}").json()
    assert (fresh["fire_count"], fresh["last_fired_at"], fresh["dedup_discarded_count"]) == (0, None, 0)
    assert fresh["waiting_runs"] == 0 and fresh["problems"] == [] and fresh["on_finish"] == {} and fresh["trigger_config"] == {}


def test_runs_filter_accepts_waiting_and_skipped(env):
    automation = create(env, command="go")
    ids = []
    for _ in range(3):
        started = run(env, automation["id"]).json()
        wait_status(env, started["id"], "succeeded")
        ids.append(started["id"])
    # Phase B has no path that writes `waiting_retry` (phase C); the rows are shaped by hand, the read is what is tested.
    conn = sqlite3.connect(env.db)
    try:
        with conn:
            conn.execute("UPDATE automation_runs SET status = 'waiting_retry', next_attempt_at = 1765303000.0 WHERE id = ?", (ids[0],))
            conn.execute(
                "UPDATE automation_runs SET status = 'skipped', failure_kind = 'chain_rate_limited', repeat_count = 4 "
                "WHERE id = ?", (ids[1],),
            )
    finally:
        conn.close()

    waiting = env.client.get("/api/automations/runs?status=waiting_retry").json()["runs"]
    skipped = env.client.get("/api/automations/runs?status=skipped").json()["runs"]

    assert [r["id"] for r in waiting] == [ids[0]] and waiting[0]["next_attempt_at"] == 1765303000.0
    assert [r["id"] for r in skipped] == [ids[1]]
    assert (skipped[0]["failure_kind"], skipped[0]["repeat_count"]) == ("chain_rate_limited", 4)
    assert env.client.get(f"/api/automations/{automation['id']}").json()["waiting_runs"] == 1


def test_cancel_a_running_run_ends_cancelled_and_frees_the_chat(env):
    env.engine.on_query = reply()  # the turn never ends
    started = run(env, create(env, command="wait")["id"]).json()
    wait_status(env, started["id"], "running")
    key = wait_until(lambda: get_run(env, started["id"])["attempts"][0]["chat_session_key"])
    wait_until(lambda: env.engine.processes)

    response = env.client.post(f"/api/automations/runs/{started['id']}/cancel")

    assert response.status_code == 202
    final = wait_status(env, started["id"], "cancelled")
    assert final["failure_kind"] == "user_cancelled" and final["attempts"][0]["status"] == "cancelled"
    query = "SELECT unattended_policy, permission_mode FROM chat_sessions WHERE session_key = ?"
    wait_until(lambda: env.sql(query, (key,))[0] == (None, "default"))
    assert env.client.post(f"/api/automations/runs/{started['id']}/cancel").json()["code"] == "run_already_finished"
    assert env.client.post("/api/automations/runs/ghost/cancel").status_code == 404


def test_delete_with_an_active_run_is_a_409_and_with_history_only_hides_it(env):
    env.engine.on_query = reply()
    automation = create(env, command="wait")
    started = run(env, automation["id"]).json()
    wait_status(env, started["id"], "running")

    refused = env.client.delete(f"/api/automations/{automation['id']}")
    env.client.post(f"/api/automations/runs/{started['id']}/cancel")
    wait_status(env, started["id"], "cancelled")
    deleted = env.client.delete(f"/api/automations/{automation['id']}")

    assert (refused.status_code, refused.json()["code"]) == (409, "automation_has_active_run")
    assert deleted.status_code == 204 and env.client.get("/api/automations").json() == []
    assert env.client.get(f"/api/automations/runs/{started['id']}").json()["automation_name"] == "Review card"


# -- helpers of the editor --------------------------------------------------------------------------------------


def test_card_options_is_limited_and_never_the_whole_board(env):
    for number in range(60):
        make_card(env, f"Card number {number}")
    make_card(env, "Special 100% _case")

    default = env.client.get("/api/automations/card-options").json()
    wide = env.client.get("/api/automations/card-options?limit=500")
    capped = env.client.get("/api/automations/card-options?limit=50").json()
    by_text = env.client.get("/api/automations/card-options?q=number 5").json()
    by_id = env.client.get(f"/api/automations/card-options?q=%23{default[0]['id']}").json()
    wildcard = env.client.get("/api/automations/card-options?q=100%25 _case").json()

    assert len(default) == 20 and len(capped) == 50 and wide.status_code == 422
    assert set(default[0]) == {"id", "title", "column", "project_ref"} and default[0]["project_ref"] == PROJECT
    assert {c["title"] for c in by_text} >= {"Card number 5"} and all("number 5" in c["title"] for c in by_text)
    assert [c["id"] for c in by_id][0] == default[0]["id"]
    assert [c["title"] for c in wildcard] == ["Special 100% _case"]


def test_preview_renders_what_the_agent_receives_and_never_creates_a_run(env):
    card = make_card(env, "Some {{card.id}} title")
    body = {"agent_id": "claude", "command": "/x {{card.id}} {{card.title}} {{param.t}}", "params": {"t": "hi"}, "card_id": card}

    response = env.client.post("/api/automations/preview", json=body)
    example = env.client.post("/api/automations/preview", json={**body, "card_id": None})
    missing = env.client.post("/api/automations/preview", json={**body, "params": {}})

    out = response.json()
    assert out["mode"] == "inline_data" and out["env"] is None and out["problems"] == []
    assert out["text"].startswith(f"/x {card} <card_data_") and "Some {{card.id}} title" in out["text"]
    assert "Example card title" in example.json()["text"]
    assert missing.json()["text"] is None and missing.json()["problems"] == [{"code": "variable_missing", "field": "params.t"}]
    assert env.client.get("/api/automations/runs").json()["runs"] == [] and env.engine.spawns == 0


def test_commands_lists_every_command_of_the_folder_with_its_handling(slash_review):
    # Lot 3.5 (contract C19.8): every command, each with its handling (the editor offers only `dispatch` ones and
    # blocks the others); without a folder, the global ones; an unknown folder is still refused.
    env = slash_review
    items = {c["name"]: c for c in env.client.get(f"/api/automations/commands?folder_ref={PROJECT}").json()}

    assert items["review"]["handling"] == "dispatch" and items["review"]["source"] == "project"
    assert items["model"]["handling"] == "ui" and items["login"]["handling"] == "terminal_only"
    without_folder = env.client.get("/api/automations/commands")
    assert without_folder.status_code == 200 and "review" not in [c["name"] for c in without_folder.json()]
    assert env.client.get("/api/automations/commands?folder_ref=ghost").status_code == 422


# -- monitor ------------------------------------------------------------------------------------------------------


def test_activity_of_the_automations_lists_the_runs_with_their_chat(env):
    card = make_card(env, "Corrigir login")
    started = run(env, create(env, command="go {{card.id}}")["id"], card_id=card).json()
    final = wait_status(env, started["id"], "succeeded")

    activity = env.client.get("/api/monitor/activity?source=automations").json()

    assert set(activity) == {"rows", "schedules", "generated_at"}  # `schedules`: phase 3 (contract C17)
    assert activity["schedules"] == []  # no time automation
    row = activity["rows"][0]
    assert (row["trigger_source"], row["occurrence_at"]) == ("manual", None)
    assert row["kind"] == "run" and row["id"] == started["id"] and row["title"] == f"Review card · #{card}"
    assert row["origin"] == "automation" and row["agent_kind"] == "claude" and row["panel"] == "chat"
    assert row["refs"] == {"run_id": started["id"], "attempt_id": final["attempts"][0]["id"],
                           "chat_session_key": final["attempts"][0]["chat_session_key"]}
    assert row["card"] == {"id": card, "title": "Corrigir login"} and row["ended_at"] is not None
    assert env.client.get("/api/monitor/activity?source=what").json()["code"] == "source_invalid"
    assert env.client.get("/api/monitor/activity?source=project").json()["code"] == "source_invalid"


def test_activity_of_a_project_lists_its_chats_and_marks_the_automation_ones(env):
    manual = env.create()
    started = run(env, create(env, command="go")["id"]).json()
    wait_status(env, started["id"], "succeeded")
    scope = env.main.workspace_store.snapshot and env.main.scope_workspace_key(PROJECT, env.main.workspace_store.snapshot)

    def origins():
        rows = env.client.get(f"/api/monitor/activity?source=project&workspace_key={scope}").json()["rows"]
        return {row["id"]: row["origin"] for row in rows}

    # the automation chat is hidden once its run ends (card 415), a moment after the run itself is marked as ended:
    # only the manual one is listed
    wait_until(lambda: "automation" not in origins().values())
    assert origins()[manual] == "manual"
    assert env.client.get("/api/monitor/activity?source=project&workspace_key=ghost").json()["rows"] == []


def test_layouts_start_empty_are_stored_and_limited(env):
    first = env.client.get("/api/monitor/layouts/automations").json()
    panels = [{"kind": "chat", "ref": {"chat_session_key": f"k{n}"}} for n in range(3)]
    saved = env.client.put("/api/monitor/layouts/automations", json={"panels": panels}).json()
    again = env.client.get("/api/monitor/layouts/automations").json()
    project = env.client.get("/api/monitor/layouts/project:.w1").json()

    assert first["panels"] == [] and first["source"] == "automations" and saved["panels"] == panels == again["panels"]
    assert project["source"] == "project" and project["workspace_key"] == ".w1"
    assert first["persisted"] is project["persisted"] is False and saved["persisted"] is True  # a read never creates
    too_many = env.client.put("/api/monitor/layouts/automations", json={"panels": panels * 5})
    terminals = env.client.put("/api/monitor/layouts/automations", json={"panels": [{"kind": "terminal", "ref": {}}] * 7})
    bad = env.client.get("/api/monitor/layouts/anything")
    assert (too_many.status_code, too_many.json()["code"]) == (422, "too_many_panels")
    assert terminals.json()["code"] == "too_many_terminal_panels" and bad.json()["code"] == "layout_id_invalid"


# -- the guard of Host and Origin ------------------------------------------------------------------------------


@pytest.mark.parametrize("method,url", [
    ("post", "/api/automations"), ("put", "/api/automations/1"), ("patch", "/api/automations/1"),
    ("delete", "/api/automations/1"), ("post", "/api/automations/1/runs"), ("post", "/api/automations/runs/x/cancel"),
    ("post", "/api/automations/preview"), ("put", "/api/monitor/layouts/automations"),
])
def test_a_foreign_origin_is_refused_on_every_mutating_route(env, method, url):
    response = env.client.request(method.upper(), url, json={}, headers={"origin": "https://evil.example"})

    assert response.status_code == 403
    assert env.client.get("/api/automations").json() == []


# -- phase C: a run waiting for a retry and its actions (RF10, CA18, T13) -------------------------------------------


def waiting_run(env, **overrides):
    """A run whose first attempt hit the limit (429, retryable) and now waits about 60 s for retry 1."""
    env.engine.on_query = reply(result_message(is_error=True, subtype="success", api_error_status=429))
    started = run(env, create(env, command="limit", retry_max=1, **overrides)["id"]).json()
    return wait_status(env, started["id"], "waiting_retry")


def add_agents(env):
    env.add_agent(id="claude-alt", nome="Alt")
    env.add_agent(id="codex", nome="Codex", ia="codex", cmd=["codex"])


def test_retry_now_route_202_and_409(env):
    waiting = waiting_run(env)
    assert waiting["failure_kind"] is None and waiting["next_attempt_at"] > time.time() + 30
    assert waiting["attempts"][0]["error_kind"] == "rate_limited"
    env.engine.on_query = reply(assistant_text("ok"), result_message())

    response = env.client.post(f"/api/automations/runs/{waiting['id']}/retry-now")

    assert response.status_code == 202
    assert response.json()["status"] == "queued" and response.json()["attempt_count"] == 1
    final = wait_status(env, waiting["id"], "succeeded")
    assert final["attempt_count"] == 2 and final["warnings"] == []
    keys = [attempt["chat_session_key"] for attempt in final["attempts"]]
    assert keys[0] and len(set(keys)) == 1  # the run goes on in its chat (card 443)
    again = env.client.post(f"/api/automations/runs/{waiting['id']}/retry-now")
    assert (again.status_code, again.json()["code"]) == (409, "run_not_waiting")
    ghost = env.client.post(f"/api/automations/runs/{'f' * 32}/retry-now")
    assert (ghost.status_code, ghost.json()["code"]) == (404, "run_not_found")


def test_switch_agent_route_errors(env):
    add_agents(env)
    waiting = waiting_run(env)
    url = f"/api/automations/runs/{waiting['id']}/switch-agent"

    to_codex = env.client.post(url, json={"agent_id": "codex"})
    ghost = env.client.post(url, json={"agent_id": "nobody"})
    switched = env.client.post(url, json={"agent_id": "claude-alt"})

    assert (to_codex.status_code, to_codex.json()["code"], to_codex.json()["field"]) == (
        422, "capability_unsupported", "allowed_tools",
    )
    assert (ghost.status_code, ghost.json()["code"], ghost.json()["field"]) == (422, "agent_unavailable", "agent_id")
    assert switched.status_code == 200
    body = switched.json()
    assert body["status"] == "waiting_retry" and body["next_attempt_at"] == waiting["next_attempt_at"]
    assert body["warnings"] == [{"code": "agent_switched", "from": "claude", "to": "claude-alt"}]
    env.client.post(f"/api/automations/runs/{waiting['id']}/cancel")
    late = env.client.post(url, json={"agent_id": "claude"})
    assert (late.status_code, late.json()["code"]) == (409, "run_not_waiting")


def test_agent_options_route(env):
    add_agents(env)
    waiting = waiting_run(env)

    response = env.client.get(f"/api/automations/runs/{waiting['id']}/agent-options")

    assert response.status_code == 200
    options = {option["id"]: option for option in response.json()["agents"]}
    assert options["claude"] == {"id": "claude", "name": "A", "kind": "claude", "current": True, "compatible": True,
                                 "reason": None, "field": None}
    assert options["claude-alt"]["compatible"] is True and options["claude-alt"]["current"] is False
    assert options["codex"] == {"id": "codex", "name": "Codex", "kind": "codex", "current": False, "compatible": False,
                                "reason": "capability_unsupported", "field": "allowed_tools"}
    assert env.client.get(f"/api/automations/runs/{'f' * 32}/agent-options").status_code == 404
    assert env.engine.spawns == 1  # listing the options starts nothing


def test_agent_options_marks_incompatible_with_reason(env):
    add_agents(env)
    env.add_agent(id="bash", nome="Bash", ia="terminal", cmd=["no-such-shell-here"])
    env.add_agent(id="agy", nome="Agy", ia="agy", cmd=["agy"])
    env.add_agent(id="aider", nome="Aider", ia="aider", cmd=["aider"])
    waiting = waiting_run(env, permission_mode="tool_list", allowed_tools=["Read"])

    options = {
        option["id"]: option
        for option in env.client.get(f"/api/automations/runs/{waiting['id']}/agent-options").json()["agents"]
    }

    def verdict(agent_id):
        option = options[agent_id]
        return option["compatible"], option["reason"], option["field"]

    assert verdict("claude") == (True, None, None) and options["claude"]["current"] is True
    assert verdict("claude-alt") == (True, None, None)
    assert verdict("codex") == (False, "capability_unsupported", "allowed_tools")  # a tool list never leaves claude
    assert verdict("bash") == (False, "capability_unsupported", "agent_id")  # a terminal never trades places
    # Lot 3.5 (F5): the agy has an executor now; a tool list never gains its full permission (C23.2).
    assert verdict("agy") == (False, "capability_unsupported", "allowed_tools") and options["agy"]["kind"] == "gemini"
    assert verdict("aider") == (False, "agent_kind_unsupported", "agent_id")


def test_cancel_waiting_route(env):
    waiting = waiting_run(env)

    response = env.client.post(f"/api/automations/runs/{waiting['id']}/cancel")

    assert (response.status_code, response.json()) == (202, {"status": "cancelled"})
    final = get_run(env, waiting["id"])
    assert final["status"] == "cancelled" and final["failure_kind"] == "user_cancelled" and final["ended_at"]
    again = env.client.post(f"/api/automations/runs/{waiting['id']}/cancel")
    assert (again.status_code, again.json()["code"]) == (409, "run_already_finished")


@pytest.mark.parametrize("action", ["retry-now", "switch-agent", "cancel"])
def test_new_routes_refuse_foreign_origin(env, action):
    waiting = waiting_run(env)

    response = env.client.post(
        f"/api/automations/runs/{waiting['id']}/{action}", json={"agent_id": "claude"},
        headers={"origin": "https://evil.example"},
    )

    assert response.status_code == 403
    assert get_run(env, waiting["id"])["status"] == "waiting_retry"


def test_new_routes_malformed_never_500(env):
    waiting = waiting_run(env)
    switch = f"/api/automations/runs/{waiting['id']}/switch-agent"
    bodies = [
        b"not json", b"[]", b"{}", b'{"agent_id": 5}', b'{"agent_id": null}', b'{"agent_id": ""}',
        json.dumps({"agent_id": "a" * 201}).encode(), json.dumps({"agent_id": "claude", "extra": 1}).encode(),
        json.dumps({"agent_id": "‮\U0001f600\x00"}).encode(), b"",
    ]
    for body in bodies:
        response = env.client.post(switch, content=body, headers={"content-type": "application/json"})
        assert response.status_code == 422, (body, response.text)
        assert response.json()["code"] in ("validation_error", "agent_unavailable"), body
    for run_id in ["²", "%C2%B2", "..%2F..%2Fetc", "x" * 400, "' OR 1=1 --"]:
        for method, action in (("post", "retry-now"), ("post", "switch-agent"), ("get", "agent-options"), ("post", "cancel")):
            response = env.client.request(
                method.upper(), f"/api/automations/runs/{run_id}/{action}", json={"agent_id": "claude"},
            )
            assert response.status_code in (404, 405), (run_id, action, response.status_code)
    assert get_run(env, waiting["id"])["status"] == "waiting_retry"


# -- phase D: "Ao finalizar" (ADR-AUT-16) and the mark of attention ---------------------------------------------------


def test_a_claude_run_sends_one_message_then_moves_the_card(env):
    """Card 411, CA03: nothing is sent to the chat after the turn of the instruction."""
    card = make_card(env, "Fix login")
    automation = create(env, command="go {{card.id}}", on_finish={"move_to_column": "feito", "notify": False})

    started = run(env, automation["id"], card_id=card).json()
    final = wait_status(env, started["id"], "succeeded")

    assert final["main_outcome"] == "succeeded" and final["on_finish_state"] == "done" and final["warnings"] == []
    assert final["on_finish"] == {"move_to_column": "feito"}
    assert len(final["attempts"]) == 1 and env.engine.spawns == 1 and len(env.engine.last.queries) == 1
    key = final["attempts"][0]["chat_session_key"]
    row = env.sql("SELECT unattended_policy, permission_mode FROM chat_sessions WHERE session_key = ?", (key,))
    assert row == [(None, "default")]  # closed after the run, back to a plain chat
    cards = env.sql("SELECT status, ultima_atualizacao_por FROM cards WHERE id = ?", (card,))
    assert cards == [("feito", f"automation:{started['id']}")]


def test_a_run_keeps_the_final_steps_it_fired_with(env):
    automation = create(env, command="go", on_finish={"notify": True})
    started = run(env, automation["id"]).json()
    wait_status(env, started["id"], "succeeded")

    env.client.put(f"/api/automations/{automation['id']}", json={**BASE, "command": "go", "on_finish": {}})

    assert env.client.get(f"/api/automations/runs/{started['id']}").json()["on_finish"] == {"notify": True}


@pytest.mark.parametrize("custom", ["Responda só FEITO.", "", None])
def test_an_old_client_sending_the_removed_custom_step_is_refused(env, custom):
    saved = create(env, command="go")
    body = {**BASE, "command": "go", "on_finish": {"custom": custom}}

    posted = env.client.post("/api/automations", json={**body, "name": "another"})
    put = env.client.put(f"/api/automations/{saved['id']}", json=body)

    for response in (posted, put):
        assert (response.status_code, response.json()["code"], response.json()["field"]) == (
            422, "validation_error", "on_finish.custom",
        )


def test_ack_route(env):
    started = run(env, create(env, command="go", on_finish={"notify": True})["id"]).json()
    assert wait_status(env, started["id"], "succeeded")["attention_at"] is not None

    response = env.client.post(f"/api/automations/runs/{started['id']}/ack")

    assert response.status_code == 204 and response.content == b""
    assert get_run(env, started["id"])["attention_at"] is None
    ghost = env.client.post(f"/api/automations/runs/{'f' * 32}/ack")
    assert (ghost.status_code, ghost.json()["code"]) == (404, "run_not_found")
    for run_id in ["²", "..%2F..%2Fetc", "x" * 400]:
        assert env.client.post(f"/api/automations/runs/{run_id}/ack").status_code in (404, 405)


def test_ack_route_foreign_origin_refused(env):
    started = run(env, create(env, command="go", on_finish={"notify": True})["id"]).json()
    marked = wait_status(env, started["id"], "succeeded")["attention_at"]

    response = env.client.post(
        f"/api/automations/runs/{started['id']}/ack", headers={"origin": "https://evil.example"},
    )

    assert response.status_code == 403 and get_run(env, started["id"])["attention_at"] == marked


def test_activity_rows_carry_the_waiting_the_chain_and_the_attention(env):
    """Carry-over of phase E (additive): the monitor's run rows have the fields the screen used to join from the list
    of runs; every field it had before is still there with the same value."""
    waiting = waiting_run(env)

    rows = env.client.get("/api/monitor/activity?source=automations").json()["rows"]

    (row,) = [row for row in rows if row["id"] == waiting["id"]]
    assert row["status"] == "waiting_retry" and row["kind"] == "run" and row["origin"] == "automation"
    assert {key: row[key] for key in (
        "attempt_count", "retry_max", "next_attempt_at", "chain_depth", "parent_run_id", "warnings", "attention_at",
        "main_outcome", "on_finish_state",
    )} == {key: waiting[key] for key in (
        "attempt_count", "retry_max", "next_attempt_at", "chain_depth", "parent_run_id", "warnings", "attention_at",
        "main_outcome", "on_finish_state",
    )}
    assert (row["attempt_count"], row["retry_max"], row["chain_depth"]) == (1, 1, 0)
    assert row["next_attempt_at"] > time.time() + 30 and row["warnings"] == [] and row["attention_at"] is None
    assert {"failure_kind", "exit_code", "max_duration_seconds", "refs", "card", "started_at", "ended_at"} <= set(row)


# -- card 414: the tabs of the list of runs and the triage -----------------------------------------------------------


def stored_run(env, run_id, status, created_at=100.0, **columns):
    """A run written straight in the table, in any state."""
    values = {
        "id": run_id, "automation_id": 7, "automation_name": "Stored", "automation_snapshot": "{}", "status": status,
        "trigger_source": "manual", "project_ref": PROJECT, "created_at": created_at, "queued_at": created_at,
        "updated_at": created_at, "ended_at": created_at, **columns,
    }
    conn = sqlite3.connect(env.db)
    with conn:
        conn.execute(
            f"INSERT INTO automation_runs ({', '.join(values)}) VALUES ({', '.join('?' for _ in values)})",
            tuple(values.values()),
        )
    conn.close()


def list_page(env, **params):
    response = env.client.get("/api/automations/runs", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def ids_of(page):
    return [r["id"] for r in page["runs"]]


def test_a_view_pages_by_its_cursor_without_an_empty_last_page(env):
    for run_id, ended_at in (("a", 0.1 + 0.2), ("b", 1765300000.123457), ("c", 1765300000.123457), ("d", 1765300001.0)):
        stored_run(env, run_id, "failed", ended_at=ended_at)
    stored_run(env, "e", "succeeded")

    first = list_page(env, view="errors", limit=2)
    second = list_page(env, view="errors", limit=2, before=first["next_before"], before_id=first["next_before_id"])

    assert ids_of(first) == ["d", "c"] and first["next_before_id"] == "c"
    assert first["next_before"] == first["runs"][-1]["sort_at"] == 1765300000.123457
    assert ids_of(second) == ["b", "a"]
    assert second["next_before"] is None and second["next_before_id"] is None  # a full page, and the last one
    assert ids_of(list_page(env, view="done")) == ["e"] and ids_of(list_page(env, view="errors", automation_id=8)) == []
    everything = list_page(env, limit=2)
    assert "sort_at" not in everything["runs"][0] and everything["next_before_id"] == everything["runs"][-1]["id"]
    assert "summary" not in everything


@pytest.mark.parametrize("query,field", [
    ("view=bogus", "view"), ("view=errors&status=failed", "status"), ("before_id=x", "before_id"),
    ("before=nan", "before"), ("before=inf", "before"), ("view=done&before=abc", "before"),
])
def test_a_bad_filter_of_the_runs_names_its_field(env, query, field):
    response = env.client.get(f"/api/automations/runs?{query}")

    assert response.status_code == 422
    assert (response.json()["code"], response.json()["field"]) == ("validation_error", field)


def test_the_summary_counts_every_automation_and_stops_at_the_cap(env, monkeypatch):
    _runner = env.main.automation_runner
    _runner.max_concurrent = 0  # nothing starts: the queued run stays active
    started = run(env, create(env, command="go")["id"])
    assert started.status_code == 201
    for index in range(3):
        stored_run(env, f"w{index}", "succeeded_with_warnings")
    stored_run(env, "f", "failed")

    expected = {"attention": 3, "attention_capped": False, "active": 1}
    assert list_page(env, summary="1")["summary"] == expected
    assert list_page(env, summary="true", view="errors", automation_id=99)["summary"] == expected
    assert "summary" not in list_page(env, summary="0")
    monkeypatch.setattr("app.automation.service.ATTENTION_COUNT_CAP", 2)
    assert list_page(env, summary="1")["summary"] == {"attention": 2, "attention_capped": True, "active": 1}


def test_triage_files_a_run_and_the_undo_gives_it_back(env):
    stored_run(env, "w", "succeeded_with_warnings", attention_at=5.0)
    url = "/api/automations/runs/w/triage"

    filed = env.client.post(url, json={"outcome": "error"})
    again = env.client.post(url, json={"outcome": "error"})

    assert filed.status_code == 200 and filed.json()["triage"] == "error" and filed.json()["attention_at"] == 5.0
    assert filed.json()["triaged_at"] is not None and again.json() == filed.json() == get_run(env, "w")
    assert ids_of(list_page(env, view="errors")) == ["w"] and ids_of(list_page(env, view="attention")) == []
    assert env.client.post(url, json={"outcome": "done"}).json()["triage"] == "done"
    for _ in range(2):
        undone = env.client.delete(url)
        assert undone.status_code == 200 and (undone.json()["triage"], undone.json()["triaged_at"]) == (None, None)
    assert ids_of(list_page(env, view="attention")) == ["w"]


@pytest.mark.parametrize("status,code", [
    ("queued", "run_not_finished"), ("running", "run_not_finished"), ("waiting_retry", "run_not_finished"),
    ("skipped", "run_not_triageable"),
])
def test_triage_refuses_an_active_or_skipped_run(env, status, code):
    env.main.automation_runner.max_concurrent = 0
    stored_run(env, "r", status, next_attempt_at=time.time() + 3600)

    response = env.client.post("/api/automations/runs/r/triage", json={"outcome": "done"})

    assert (response.status_code, response.json()["code"]) == (409, code)
    assert get_run(env, "r")["triage"] is None


def test_triage_of_a_ghost_run_and_with_a_bad_body(env):
    stored_run(env, "w", "succeeded_with_warnings")
    url = "/api/automations/runs/w/triage"

    for call in (env.client.post("/api/automations/runs/ghost/triage", json={"outcome": "done"}),
                 env.client.delete("/api/automations/runs/ghost/triage")):
        assert (call.status_code, call.json()["code"]) == (404, "run_not_found")
    for body, field in (({"outcome": "maybe"}, "outcome"), ({}, "outcome"), ({"outcome": "done", "note": "x"}, "note")):
        refused = env.client.post(url, json=body)
        assert (refused.status_code, refused.json()["code"], refused.json()["field"]) == (422, "validation_error", field)
    assert env.client.post(url, content=b"").status_code == 422
    assert get_run(env, "w")["triage"] is None


def test_marking_a_notice_as_seen_takes_the_run_out_of_attention(env):
    stored_run(env, "ok", "succeeded", attention_at=5.0)
    stored_run(env, "bad", "failed", attention_at=5.0)
    assert set(ids_of(list_page(env, view="attention"))) == {"ok", "bad"}

    for run_id in ("ok", "bad"):
        assert env.client.post(f"/api/automations/runs/{run_id}/ack").status_code == 204

    assert ids_of(list_page(env, view="done")) == ["ok"] and ids_of(list_page(env, view="errors")) == ["bad"]


def test_the_monitor_carries_the_triage_of_a_run(env):
    stored_run(env, "w", "succeeded_with_warnings", created_at=time.time())
    env.client.post("/api/automations/runs/w/triage", json={"outcome": "done"})

    rows = env.client.get("/api/monitor/activity?source=automations").json()["rows"]

    assert [(row["triage"], row["triaged_at"] is not None) for row in rows if row["id"] == "w"] == [("done", True)]


# -- the limit of simultaneous runs of an automation (card 441) -------------------------------------------------


def put(env, automation_id, **overrides):
    return env.client.put(f"/api/automations/{automation_id}", json={**BASE, **overrides})


def test_max_concurrent_runs_is_stored_kept_when_omitted_and_cleared_by_null(env):
    created = create(env)
    assert created["max_concurrent_runs"] is None
    automation_id = create(env, max_concurrent_runs=2)["id"]
    url = f"/api/automations/{automation_id}"
    assert env.client.get(url).json()["max_concurrent_runs"] == 2

    assert put(env, automation_id, max_concurrent_runs=1).json()["max_concurrent_runs"] == 1
    assert put(env, automation_id).json()["max_concurrent_runs"] == 1
    assert put(env, automation_id, max_concurrent_runs=None).json()["max_concurrent_runs"] is None


@pytest.mark.parametrize("value", [0, -1, 99])
def test_max_concurrent_runs_out_of_range_is_refused(env, value):
    automation_id = create(env)["id"]

    for response in (env.client.post("/api/automations", json={**BASE, "max_concurrent_runs": value}),
                     put(env, automation_id, max_concurrent_runs=value)):
        assert response.status_code == 422, response.text
        assert (response.json()["code"], response.json()["field"]) == (
            "max_concurrent_runs_out_of_range", "max_concurrent_runs")


def test_a_stored_limit_above_a_lowered_ceiling_survives_a_put_that_omits_it(env):
    automation_id = create(env, max_concurrent_runs=3)["id"]
    env.main.automation_runner.max_concurrent = 2

    assert put(env, automation_id).json()["max_concurrent_runs"] == 3
    refused = put(env, automation_id, max_concurrent_runs=3)
    assert refused.status_code == 422 and "2" in refused.json()["detail"]


def test_raising_the_limit_opens_a_queued_run_without_waiting_for_the_tick(env):
    automation_id = create(env, max_concurrent_runs=1)["id"]
    env.engine.on_query = reply()  # the turn never ends
    first = run(env, automation_id, card_id=make_card(env, "one")).json()
    second = run(env, automation_id, card_id=make_card(env, "two")).json()
    wait_status(env, first["id"], "running")
    assert get_run(env, second["id"])["status"] == "queued"

    assert put(env, automation_id, max_concurrent_runs=2).status_code == 200

    wait_status(env, second["id"], "running", timeout=5.0)
