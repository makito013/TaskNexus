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
        "on_finish": {"notify": True, "move_to_column": "feito"}, "enabled": False,
    }
    response = env.client.post("/api/automations", json=body)

    assert response.status_code == 201, response.text
    saved = response.json()
    assert saved["on_finish"] == {"notify": True, "move_to_column": "feito"}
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


def test_on_finish_move_to_missing_column_rejected(env):
    assert refusal(post(env, on_finish={"move_to_column": "nope"})) == ("column_not_found", "on_finish.move_to_column")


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


# -- the card moves (card 465) --------------------------------------------------------------------------------------

START = {"move_to_column": "em_andamento"}
BY_QUESTIONS = {"move_by_questions": {"open": "em_revisao", "none": "feito"}}
SCHEDULE = {"trigger_type": "schedule", "trigger_config": {"kind": "interval", "every_minutes": 60}}


def put(env, automation, **overrides):
    return env.client.put(f"/api/automations/{automation['id']}", json={**EVENT, **overrides})


def test_the_card_moves_round_trip(env):
    on_finish = {**BY_QUESTIONS, "move_on_failure": "a_fazer"}
    saved = create(env, **{**EVENT, "on_start": START, "on_finish": on_finish})

    read = env.client.get(f"/api/automations/{saved['id']}").json()

    assert read["on_start"] == START and read["on_finish"] == on_finish and read["problems"] == []


def test_an_automation_without_a_start_step_says_so(env):
    assert create(env, **EVENT)["on_start"] == {}


def test_a_put_without_the_start_step_keeps_it_and_an_empty_one_clears_it(env):
    saved = create(env, **{**EVENT, "on_start": START})

    kept = put(env, saved, name="Renamed").json()
    cleared = put(env, saved, on_start={}).json()

    assert kept["name"] == "Renamed" and kept["on_start"] == START and cleared["on_start"] == {}


def test_a_trigger_without_a_card_drops_the_start_step_it_was_not_told_about(env):
    saved = create(env, **{**EVENT, "on_start": START})

    response = put(env, saved, command="go", **SCHEDULE)

    assert response.status_code == 200, response.text
    assert response.json()["on_start"] == {}


def test_the_done_column_is_refused_only_as_a_start(env):
    assert refusal(post(env, on_start={"move_to_column": "feito"})) == ("start_column_is_done", "on_start.move_to_column")
    assert post(env, on_finish={"move_to_column": "feito", "move_on_failure": "feito"}).status_code == 201


def test_a_destination_and_a_choice_by_the_questions_are_refused_together(env):
    assert refusal(post(env, on_finish={"move_to_column": "feito", **BY_QUESTIONS})) == (
        "on_finish_move_conflict", "on_finish.move_by_questions",
    )
    empty = post(env, on_finish={"move_to_column": "feito", "move_by_questions": {"open": None, "none": None}})
    assert empty.status_code == 201 and empty.json()["on_finish"] == {"move_to_column": "feito"}


@pytest.mark.parametrize("override,field", [
    ({"on_finish": {"pause_on_questions": True}}, "on_finish.pause_on_questions"),
    ({"on_start": {"notify": True}}, "on_start.notify"),
])
def test_a_step_that_does_not_exist_is_refused(env, override, field):
    assert refusal(post(env, **override)) == ("validation_error", field)


EVERY_DESTINATION = [
    (lambda column: {"on_start": {"move_to_column": column}}, "on_start.move_to_column"),
    (lambda column: {"on_finish": {"move_to_column": column}}, "on_finish.move_to_column"),
    (lambda column: {"on_finish": {"move_by_questions": {"open": column}}}, "on_finish.move_by_questions.open"),
    (lambda column: {"on_finish": {"move_by_questions": {"none": column}}}, "on_finish.move_by_questions.none"),
    (lambda column: {"on_finish": {"move_on_failure": column}}, "on_finish.move_on_failure"),
]


@pytest.mark.parametrize("step,field", EVERY_DESTINATION)
def test_every_destination_needs_a_column_and_a_card(env, step, field):
    assert refusal(post(env, **step("nowhere"))) == ("column_not_found", field)
    assert refusal(post(env, command="go", **SCHEDULE, **step("em_revisao"))) == ("on_finish_requires_card", field)


@pytest.mark.parametrize("step,field", EVERY_DESTINATION)
def test_a_deleted_destination_is_a_problem_of_the_saved_automation(env, step, field):
    column = env.client.post("/api/board/columns", json={"label": "Temp"}).json()["slug"]
    saved = create(env, **{**EVENT, **step(column)})
    assert saved["problems"] == []

    assert env.client.delete(f"/api/board/columns/{column}").status_code in (200, 204)

    assert env.client.get(f"/api/automations/{saved['id']}").json()["problems"] == [
        {"code": "column_not_found", "field": field},
    ]


def test_a_run_tells_the_column_it_left_its_card_in(env):
    card = make_card(env)
    saved = create(env, command="go", on_start=START, on_finish=BY_QUESTIONS)

    final = wait_status(env, run(env, saved["id"], card_id=card).json()["id"], "succeeded")

    assert final["card_column"] == "feito" and final["warnings"] == []
