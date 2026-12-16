"""Saving an event automation through the API (CA04, CA06, contract C12): every trigger round-trips, a trigger, a
final step or a stored value that cannot work is refused with `{code, detail, field}`, a malformed body is never a
500, and "Run now" keeps working on an event automation (decisions T3, T4)."""
from __future__ import annotations

import sqlite3

import pytest

from tests.test_automation_api import BASE, create, make_card, run, wait_status
from tests.test_chat_endpoints import PROJECT, env  # noqa: F401  (fixture)

EVENT = {**BASE, "command": "Review {{card.title}}", "trigger_type": "card_event",
         "trigger_config": {"event": "entered_column", "column": "em_revisao"}}


def post(env, **overrides):
    return env.client.post("/api/automations", json={**EVENT, **overrides})


def refusal(response):
    body = response.json()
    assert response.status_code == 422, response.text
    assert body["detail"]
    return body["code"], body["field"]


def write_sql(env, query, params=()):
    conn = sqlite3.connect(env.db)
    try:
        with conn:
            conn.execute(query, params)
    finally:
        conn.close()


@pytest.mark.parametrize("config,stored", [
    ({"event": "created"}, {"event": "created"}),
    ({"event": "created", "column": "em_revisao"}, {"event": "created", "column": "em_revisao"}),
    ({"event": "moved"}, {"event": "moved"}),
    ({"event": "entered_column", "column": "em_revisao"}, {"event": "entered_column", "column": "em_revisao"}),
    ({"event": "left_column", "column": "a_fazer"}, {"event": "left_column", "column": "a_fazer"}),
    ({"event": "field_changed", "field": "prioridade"}, {"event": "field_changed", "field": "prioridade"}),
    ({"event": "moved", "column": "a_fazer", "field": "titulo"}, {"event": "moved"}),  # keys the event does not use
])
def test_each_event_type_round_trips(env, config, stored):
    response = post(env, trigger_config=config)

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["trigger_type"] == "card_event" and body["trigger_config"] == stored
    assert env.client.get(f"/api/automations/{body['id']}").json()["trigger_config"] == stored
    assert (body["fire_count"], body["last_fired_at"], body["dedup_discarded_count"]) == (0, None, 0)
    assert body["problems"] == [] and body["waiting_runs"] == 0 and body["retry_max"] == 6


def test_the_frozen_c12_example_is_accepted(env):
    body = {
        "name": "Revisar ao entrar em Review", "product": "board", "trigger_type": "card_event",
        "trigger_config": {"event": "entered_column", "column": "em_revisao"},
        "command": "Revise {{card.title}} (veio de {{card.previous_column}}) e mova para {{param.target}}",
        "params": [{"name": "target", "type": "column", "label": "Coluna de destino", "value": "feito"}],
        "agent_id": "claude", "folder_ref": PROJECT, "use_card_folder": True,
        "permission_mode": "tool_list", "allowed_tools": ["Read", "Grep"], "model": None,
        "max_duration_seconds": 1800, "idle_end_seconds": None, "retry_max": 1,
        "on_finish": {"notify": True, "move_to_column": "feito", "custom": "Responda só FEITO."}, "enabled": False,
    }
    response = env.client.post("/api/automations", json=body)

    assert response.status_code == 201, response.text
    saved = response.json()
    assert saved["on_finish"] == {"notify": True, "move_to_column": "feito", "custom": "Responda só FEITO."}
    assert saved["retry_max"] == 1 and saved["enabled"] is False and saved["params"][0]["value"] == "feito"


def test_missing_column_rejected_column_not_found(env):
    assert refusal(post(env, trigger_config={"event": "entered_column", "column": "nope"})) == ("column_not_found", "trigger_config.column")
    assert refusal(post(env, trigger_config={"event": "left_column"})) == ("trigger_config_invalid", "trigger_config.column")
    assert refusal(post(env, trigger_config=None)) == ("trigger_config_invalid", "trigger_config")
    assert refusal(post(env, trigger_config={"event": "deleted"})) == ("trigger_config_invalid", "trigger_config.event")


def test_field_outside_list_rejected(env):
    for field in ("status", "ultima_atualizacao_por", None):
        assert refusal(post(env, trigger_config={"event": "field_changed", "field": field})) == ("field_not_allowed", "trigger_config.field")


def test_schedule_takes_its_own_config_since_phase_3(env):
    # Phase 3 changed this on purpose (CA01): `schedule` is no longer `trigger_unavailable`; an event trigger sent with
    # it is a schedule that is not valid (no `kind`).
    assert refusal(post(env, trigger_type="schedule")) == ("schedule_invalid", "trigger_config.kind")


def test_previous_column_on_created_rejected(env):
    for trigger_type, config in (("card_event", {"event": "created"}), ("card_event", {"event": "field_changed", "field": "titulo"}),
                                 ("manual", None)):
        response = post(env, trigger_type=trigger_type, trigger_config=config, command="From {{card.previous_column}}")
        assert refusal(response) == ("variable_not_available_for_trigger", "command")
        assert response.json()["detail"] == "card.previous_column is only set by move triggers."  # C12 text


def test_event_param_without_value_rejected(env):
    params = [{"name": "target", "type": "column", "label": "Destino"}]
    response = post(env, command="Move to {{param.target}}", params=params)

    assert refusal(response) == ("param_value_required", "params.target")
    assert response.json()["detail"] == "An event automation needs a stored value for every parameter it uses."
    unused = post(env, params=params)  # declared but not used by a claude command: nothing to type
    assert unused.status_code == 201
    manual = post(env, trigger_type="manual", trigger_config=None, command="Move to {{param.target}}", params=params)
    assert manual.status_code == 201  # "Run now" asks for it


def test_retry_max_21_rejected(env):
    assert refusal(post(env, retry_max=21)) == ("retry_max_out_of_range", "retry_max")
    assert refusal(post(env, retry_max=-1)) == ("retry_max_out_of_range", "retry_max")
    assert post(env, retry_max=20).status_code == 201


def test_on_finish_custom_on_terminal_rejected(env):
    env.add_agent(id="pwsh", ia="terminal", cmd=["powershell"])
    terminal = {**EVENT, "agent_id": "pwsh", "allowed_tools": [], "command": "Write-Output $env:TN_CARD_TITLE"}

    ok = env.client.post("/api/automations", json=terminal)
    refused = env.client.post("/api/automations", json={**terminal, "name": "two", "on_finish": {"custom": "next"}})

    assert ok.status_code == 201, ok.text
    assert refusal(refused) == ("capability_unsupported", "on_finish.custom")
    # Lot 3.5 (contract C23.2): the text names any agent without a second step (the terminal and the agy).
    assert refused.json()["detail"] == "This agent has no second step."


def test_on_finish_custom_has_a_limit_per_kind(env):
    assert post(env, on_finish={"custom": "x" * 20_000}).status_code == 201
    assert refusal(post(env, name="two", on_finish={"custom": "x" * 20_001})) == ("validation_error", "on_finish.custom")


def test_on_finish_move_to_missing_column_rejected(env):
    assert refusal(post(env, on_finish={"move_to_column": "nope"})) == ("column_not_found", "on_finish.move_to_column")


def test_on_finish_custom_unknown_slash_is_saved_but_a_ui_one_is_rejected(env):
    # Lot 3.5 (contract C19.7): an unknown name is saved (a warning at run time); a command the app does not run
    # is refused in the custom step too.
    unknown = post(env, use_card_folder=False, on_finish={"custom": "/nao-existe now"})
    ui = post(env, use_card_folder=False, on_finish={"custom": "/model opus"})

    assert unknown.status_code == 201, unknown.text
    assert refusal(ui) == ("command_not_dispatchable", "on_finish.custom")


def test_param_value_over_2000_rejected(env):
    params = [{"name": "note", "type": "text", "label": "Nota", "value": "x" * 2001}]
    assert refusal(post(env, params=params, command="Note {{param.note}}")) == ("validation_error", "params.0.value")
    automation = create(env, command="Note {{param.note}}", params=[{"name": "note", "type": "text", "label": "Nota"}])
    typed = run(env, automation["id"], params={"note": "y" * 2001})
    assert typed.status_code == 422 and typed.json()["code"] == "validation_error"


@pytest.mark.parametrize("override", [
    {"trigger_config": "entered_column"},
    {"trigger_config": {"event": 7}},
    {"trigger_config": {"event": "moved", "extra": 1}},
    {"trigger_config": {"event": "entered_column", "column": ["em_revisao"]}},
    {"trigger_config": {"event": "‮\U0001F600" * 30}},
    {"retry_max": "six"},
    {"retry_max": 1.5},
    {"on_finish": "notify"},
    {"on_finish": {"notify": "maybe"}},
    {"on_finish": {"custom": ""}},
    {"on_finish": {"move_to_column": {"slug": "feito"}}},
    {"params": [{"name": "a", "type": "text", "label": "A", "value": 5}]},
])
def test_malformed_bodies_never_500(env, override):
    response = post(env, **override)

    assert response.status_code == 422, response.text
    assert response.json()["code"] in ("validation_error", "trigger_config_invalid") and response.json()["field"]


def test_trigger_config_on_a_manual_automation_is_ignored(env):
    body = post(env, trigger_type="manual").json()

    assert body["trigger_type"] == "manual" and body["trigger_config"] == {}


def test_put_without_phase2_fields_keeps_what_is_stored(env):
    saved = post(env, retry_max=2, on_finish={"notify": True}).json()
    phase1_body = {key: value for key, value in EVENT.items() if key not in ("trigger_config",)}
    response = env.client.put(f"/api/automations/{saved['id']}", json={**phase1_body, "name": "Renamed"})

    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["retry_max"], body["on_finish"], body["trigger_config"]) == (2, {"notify": True}, saved["trigger_config"])


def test_a_trigger_column_deleted_after_saving_shows_as_a_problem(env):
    saved = post(env, on_finish={"move_to_column": "feito"}).json()
    write_sql(env, "DELETE FROM board_columns WHERE slug IN ('em_revisao', 'feito')")

    body = env.client.get(f"/api/automations/{saved['id']}").json()

    assert {"code": "column_not_found", "field": "trigger_config.column"} in body["problems"]
    assert {"code": "column_not_found", "field": "on_finish.move_to_column"} in body["problems"]


def test_disabled_event_automation_accepts_run_now(env):
    automation = post(env, enabled=False).json()
    card = make_card(env)

    started = run(env, automation["id"], card_id=card)

    assert started.status_code == 201, started.text
    assert started.json()["trigger_source"] == "manual"
    wait_status(env, started.json()["id"], "succeeded")


def test_disabled_manual_automation_still_refuses_run_now(env):
    automation = post(env, trigger_type="manual", trigger_config=None, enabled=False).json()

    response = run(env, automation["id"], card_id=make_card(env))

    assert response.status_code == 409 and response.json()["code"] == "automation_disabled"


def test_previous_column_in_run_now_is_variable_missing(env):
    automation = post(env, trigger_config={"event": "moved"}, command="From {{card.previous_column}}").json()

    response = run(env, automation["id"], card_id=make_card(env))

    assert response.status_code == 422 and response.json()["code"] == "variable_missing"
    assert env.client.get("/api/automations/runs").json()["runs"] == []
