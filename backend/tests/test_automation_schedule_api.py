"""Phase 3 B5/B7 through the real app (contract C17): saving a time automation of every kind, its named refusals, the
schedule computed with the save, enable and disable (T3, A1, T11), variables and "on finish" by kind (T9, T10), the
zone (`schedule-info`, `PUT timezone`), the preview and the monitor block. The clock and the zone are fixed after the
boot through `main.automation_clock` (C66), never the machine's."""
from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import pytest

from tests.registry_helpers import insert_card_direct
from tests.test_automation_api import BASE, run, wait_status
from tests.test_chat_endpoints import PROJECT, env  # noqa: F401  (fixture)

SP = ZoneInfo("America/Sao_Paulo")
NY = ZoneInfo("America/New_York")
NOW = datetime(2026, 12, 13, 10, 0, tzinfo=SP).timestamp()  # a Sunday, after 09:00
DAY = 86400.0
REBIND = "rebind.evil.test:8765"

DAILY = {
    **BASE, "name": "Daily report", "command": "Responda OK {{trigger.date}}", "use_card_folder": False,
    "trigger_type": "schedule", "trigger_config": {"kind": "daily", "at": "09:00"},
}
TERMINAL = {
    "name": "Terminal report", "agent_id": "pwsh", "folder_ref": PROJECT, "use_card_folder": False,
    "allowed_tools": [], "command": "Write-Output $env:TN_TRIGGER_DATE", "max_duration_seconds": 300,
    "trigger_type": "schedule", "trigger_config": {"kind": "daily", "at": "09:00", "skip_missed": False},
    "retry_max": 0, "on_finish": {"notify": True}, "enabled": False,
}


class Wall:
    def __init__(self, at: float):
        self.at = at

    def __call__(self) -> float:
        return self.at


def local(zone, *parts) -> float:
    return datetime(*parts, tzinfo=zone).timestamp()


@pytest.fixture
def sched(env):
    env.wall = Wall(NOW)
    env.main.automation_clock.wall = env.wall
    env.main.automation_clock.configure("America/Sao_Paulo")
    env.add_agent(id="pwsh", ia="terminal", cmd=["powershell"])
    return env


def post(env, **overrides):
    return env.client.post("/api/automations", json={**DAILY, **overrides})


def created(env, **overrides) -> dict:
    response = post(env, **overrides)
    assert response.status_code == 201, response.text
    return response.json()


def refusal(response) -> tuple[str, str]:
    assert response.status_code == 422, response.text
    body = response.json()
    assert body["detail"]
    return body["code"], body.get("field")


def write_sql(env, query, params=()):
    conn = sqlite3.connect(env.db)
    try:
        with conn:
            conn.execute(query, params)
    finally:
        conn.close()


def due_card(env, prazo, *, status="a_fazer", projeto_id=PROJECT, title="Card") -> int:
    card = insert_card_direct(str(env.db), titulo=title, status=status, projeto_id=projeto_id)
    write_sql(env, "UPDATE cards SET prazo = ? WHERE id = ?", (prazo, card))
    return card


def get(env, automation_id) -> dict:
    return env.client.get(f"/api/automations/{automation_id}").json()


def patch(env, automation_id, enabled):
    return env.client.patch(f"/api/automations/{automation_id}", json={"enabled": enabled})


# -- CA01: every kind is saved, with its schedule in UTC ----------------------------------------------------------


@pytest.mark.parametrize(("config", "expected_next", "zone"), [
    ({"kind": "daily", "at": "09:00"}, local(SP, 2026, 12, 14, 9, 0), "America/Sao_Paulo"),
    ({"kind": "once", "date": "2026-12-25", "at": "09:00"}, local(SP, 2026, 12, 25, 9, 0), "America/Sao_Paulo"),
    ({"kind": "weekly", "weekdays": [1, 3, 5], "at": "09:00"}, local(SP, 2026, 12, 14, 9, 0), "America/Sao_Paulo"),
    ({"kind": "weekly", "weekdays": [7], "at": "11:00"}, local(SP, 2026, 12, 13, 11, 0), "America/Sao_Paulo"),
    ({"kind": "interval", "every_minutes": 30}, NOW + 1800, None),
])
def test_create_each_kind_returns_schedule_in_utc(sched, config, expected_next, zone):
    body = created(sched, trigger_config=config)

    assert body["trigger_type"] == "schedule" and body["trigger_config"] == {**config, "skip_missed": False}
    schedule = body["schedule"]
    assert schedule == {
        "kind": config["kind"], "state": "armed", "next_fire_at": expected_next,
        "next_fire_local": datetime.fromtimestamp(expected_next, SP).isoformat(), "zone": zone, "checked_at": NOW,
        "pending_count": 0, "skip_missed": False,
    }
    assert body["problems"] == [] and get(sched, body["id"])["schedule"] == schedule


def test_the_frozen_c17_terminal_example_is_accepted_and_born_paused(sched):
    response = sched.client.post("/api/automations", json=TERMINAL)

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["schedule"] == {
        "kind": "daily", "state": "paused", "next_fire_at": None, "next_fire_local": None, "zone": "America/Sao_Paulo",
        "checked_at": None, "pending_count": 0, "skip_missed": False,
    }
    assert body["fire_count"] == 0 and body["last_fired_at"] is None and body["last_run"] is None


def test_schedule_no_longer_trigger_unavailable(sched):
    response = post(sched)

    assert response.status_code == 201, response.text
    assert "trigger_unavailable" not in response.text
    assert refusal(post(sched, trigger_type="hourly")) == ("validation_error", "trigger_type")


def test_a_manual_or_event_automation_has_no_schedule(sched):
    manual = created(sched, trigger_type="manual", trigger_config=None)

    assert manual["schedule"] is None and manual["trigger_config"] == {}


def test_before_due_next_fire_is_the_earliest_watched_card(sched):
    due_card(sched, "2026-12-20")  # fires 2026-12-18 09:00
    due_card(sched, "2026-12-16", status="em_andamento")  # fires 2026-12-14 09:00: the earliest
    due_card(sched, "2026-12-15", status="feito")  # the done column is never watched
    due_card(sched, "2026-12-15", projeto_id="outro/projeto")  # another workspace
    due_card(sched, "2026-12-13")  # fired 2026-12-11: already past
    due_card(sched, "2026-02-30")  # not a date

    body = created(sched, command="Revise {{card.title}}", trigger_config={"kind": "before_due", "days_before": 2})

    assert body["schedule"]["next_fire_at"] == local(SP, 2026, 12, 14, 9, 0)
    assert body["schedule"]["state"] == "armed" and body["trigger_config"] == {"kind": "before_due", "days_before": 2, "skip_missed": False}


def test_before_due_without_any_card_is_armed_with_no_next_fire(sched):
    body = created(sched, command="Revise {{card.title}}", trigger_config={"kind": "before_due", "days_before": 0, "at": "18:30"})

    assert (body["schedule"]["state"], body["schedule"]["next_fire_at"]) == ("armed", None)


# -- CA01, CA31: named refusals -----------------------------------------------------------------------------------


@pytest.mark.parametrize(("trigger_config", "code", "field"), [
    ({"kind": "daily", "at": "25:00"}, "schedule_time_invalid", "trigger_config.at"),
    ({"kind": "daily", "at": "٠٩:٠٠"}, "schedule_time_invalid", "trigger_config.at"),
    ({"kind": "daily", "at": 9}, "schedule_time_invalid", "trigger_config.at"),
    ({"kind": "once", "date": "２０２６-12-25", "at": "09:00"}, "schedule_time_invalid", "trigger_config.date"),
    ({"kind": "once", "date": "2026-02-30", "at": "09:00"}, "schedule_time_invalid", "trigger_config.date"),
    ({"kind": "weekly", "weekdays": [], "at": "09:00"}, "schedule_invalid", "trigger_config.weekdays"),
    ({"kind": "weekly", "weekdays": [True, 2], "at": "09:00"}, "schedule_invalid", "trigger_config.weekdays"),
    ({"kind": "interval", "every_minutes": 9}, "schedule_interval_too_short", "trigger_config.every_minutes"),
    ({"kind": "interval", "every_minutes": "30"}, "schedule_invalid", "trigger_config.every_minutes"),
    ({"kind": "interval", "every_minutes": 10081}, "schedule_invalid", "trigger_config.every_minutes"),
    ({"kind": "before_due"}, "schedule_invalid", "trigger_config.days_before"),
    ({"kind": "before_due", "days_before": 366}, "schedule_invalid", "trigger_config.days_before"),
    ({"kind": "daily", "at": "09:00", "columns": ["a_fazer"]}, "schedule_invalid", "trigger_config.columns"),
    ({"kind": "hourly"}, "schedule_invalid", "trigger_config.kind"),
    ({"kind": 3}, "schedule_invalid", "trigger_config.kind"),
    ({"kind": "daily", "at": "09:00", "x" * 300: 1}, "schedule_invalid", "trigger_config"),
    ("daily", "schedule_invalid", "trigger_config"),
    ([], "schedule_invalid", "trigger_config"),
    (None, "trigger_config_invalid", "trigger_config"),
])
def test_invalid_bodies_return_named_codes_never_422_generic(sched, trigger_config, code, field):
    assert refusal(post(sched, trigger_config=trigger_config)) == (code, field)
    assert sched.client.get("/api/automations").json() == []


def test_a_body_that_is_not_json_is_a_validation_error_never_500(sched):
    response = sched.client.post("/api/automations", content=b"{not json", headers={"Content-Type": "application/json"})

    assert refusal(response)[0] == "validation_error"


def test_interval_margins_9_refused_10_accepted(sched):
    assert refusal(post(sched, trigger_config={"kind": "interval", "every_minutes": 9})) == (
        "schedule_interval_too_short", "trigger_config.every_minutes",
    )
    body = created(sched, trigger_config={"kind": "interval", "every_minutes": 10})
    assert body["schedule"]["next_fire_at"] == NOW + 600
    assert created(sched, trigger_config={"kind": "interval", "every_minutes": 10080})["schedule"]["next_fire_at"] == NOW + 7 * DAY


def test_once_in_past_refused_when_enabled_only(sched):
    past = {"kind": "once", "date": "2026-12-13", "at": "09:59"}

    response = post(sched, trigger_config=past)
    assert refusal(response) == ("schedule_in_past", "trigger_config.date")
    assert response.json()["detail"] == "This instant has already passed."
    off = created(sched, trigger_config=past, enabled=False)
    assert (off["schedule"]["state"], off["schedule"]["next_fire_at"]) == ("paused", None)


def test_reenable_once_in_past_refused(sched):
    body = created(sched, trigger_config={"kind": "once", "date": "2026-12-13", "at": "11:00"})
    assert body["schedule"]["next_fire_at"] == local(SP, 2026, 12, 13, 11, 0)
    sched.wall.at = local(SP, 2026, 12, 13, 12, 0)

    assert patch(sched, body["id"], False).status_code == 200
    assert refusal(patch(sched, body["id"], True)) == ("schedule_in_past", "trigger_config.date")
    assert get(sched, body["id"])["enabled"] is False


def test_a_rename_of_a_handled_once_is_not_refused(sched):
    body = created(sched, trigger_config={"kind": "once", "date": "2026-12-13", "at": "11:00"})
    write_sql(sched, "UPDATE automations SET next_fire_at = NULL WHERE id = ?", (body["id"],))  # what the pass does
    sched.wall.at = local(SP, 2026, 12, 13, 12, 0)

    response = sched.client.put(f"/api/automations/{body['id']}", json={**DAILY, "name": "Renamed",
                                                                         "trigger_config": body["trigger_config"]})

    assert response.status_code == 200, response.text
    assert response.json()["schedule"]["state"] == "done"


# -- CA02, A1: save, enable and disable recompute the schedule ----------------------------------------------------


def test_save_enable_disable_recompute_next_fire_at(sched):
    body = created(sched)
    assert (body["schedule"]["next_fire_at"], body["schedule"]["checked_at"]) == (local(SP, 2026, 12, 14, 9, 0), NOW)

    off = patch(sched, body["id"], False).json()["schedule"]
    assert (off["state"], off["next_fire_at"], off["next_fire_local"], off["checked_at"]) == ("paused", None, None, NOW)

    sched.wall.at = NOW + 3 * DAY  # three days off, then on again: no missed occurrence (the watermark jumps)
    on = patch(sched, body["id"], True).json()["schedule"]
    assert (on["state"], on["next_fire_at"], on["checked_at"]) == ("armed", local(SP, 2026, 12, 17, 9, 0), NOW + 3 * DAY)

    sched.wall.at += 60
    edited = sched.client.put(f"/api/automations/{body['id']}", json={**DAILY, "trigger_config": {"kind": "daily", "at": "08:00"}})
    assert edited.status_code == 200, edited.text
    assert (edited.json()["schedule"]["next_fire_at"], edited.json()["schedule"]["checked_at"]) == (
        local(SP, 2026, 12, 17, 8, 0), NOW + 3 * DAY + 60,
    )


def test_disabled_is_paused_with_null_next_fire_at(sched):
    body = created(sched, enabled=False)

    assert body["schedule"]["state"] == "paused" and body["schedule"]["next_fire_at"] is None
    assert body["schedule"]["checked_at"] is None


def test_put_without_trigger_config_keeps_stored_schedule(sched):
    """C38 and decision A1: a rename keeps the stored schedule and its watermark (an occurrence that falls during the
    edit is still caught by the next pass)."""
    body = created(sched, trigger_config={"kind": "weekly", "weekdays": [2], "at": "07:15", "skip_missed": True})
    sched.wall.at = NOW + 45
    without = {key: value for key, value in DAILY.items() if key != "trigger_config"}

    response = sched.client.put(f"/api/automations/{body['id']}", json={**without, "name": "Renamed"})

    assert response.status_code == 200, response.text
    saved = response.json()
    assert saved["name"] == "Renamed" and saved["trigger_config"] == body["trigger_config"]
    assert saved["schedule"]["checked_at"] == NOW and saved["schedule"]["next_fire_at"] == local(SP, 2026, 12, 15, 7, 15)
    assert saved["schedule"]["skip_missed"] is True


def test_a_rename_keeps_the_interval_anchor_and_a_new_interval_rearms_it(sched):
    body = created(sched, trigger_config={"kind": "interval", "every_minutes": 30})
    sched.wall.at = NOW + 100

    renamed = sched.client.put(f"/api/automations/{body['id']}", json={**DAILY, "name": "Renamed", "trigger_config": body["trigger_config"]})
    assert (renamed.json()["schedule"]["next_fire_at"], renamed.json()["schedule"]["checked_at"]) == (NOW + 1800, NOW)

    changed = sched.client.put(f"/api/automations/{body['id']}", json={**DAILY, "trigger_config": {"kind": "interval", "every_minutes": 60}})
    assert (changed.json()["schedule"]["next_fire_at"], changed.json()["schedule"]["checked_at"]) == (NOW + 100 + 3600, NOW + 100)


def test_an_empty_column_filter_is_the_same_schedule_as_none(sched):
    rule = {"kind": "before_due", "days_before": 1}
    body = created(sched, command="Revise {{card.title}}", trigger_config={**rule, "columns": []})
    assert "columns" not in body["trigger_config"]  # C70
    sched.wall.at = NOW + 30

    again = sched.client.put(f"/api/automations/{body['id']}", json={**DAILY, "command": "Revise {{card.title}}", "trigger_config": rule})

    assert again.json()["schedule"]["checked_at"] == NOW  # not a change of definition: not re-armed


def test_put_switching_trigger_type_requires_trigger_config(sched):
    manual = created(sched, trigger_type="manual", trigger_config=None)
    event = created(sched, trigger_type="card_event", trigger_config={"event": "moved"})
    timed = created(sched)
    without = {key: value for key, value in DAILY.items() if key != "trigger_config"}

    assert refusal(sched.client.put(f"/api/automations/{manual['id']}", json=without)) == ("trigger_config_invalid", "trigger_config")
    assert refusal(sched.client.put(f"/api/automations/{event['id']}", json=without)) == ("trigger_config_invalid", "trigger_config")
    to_event = {**without, "trigger_type": "card_event"}
    assert refusal(sched.client.put(f"/api/automations/{timed['id']}", json=to_event)) == ("trigger_config_invalid", "trigger_config")
    to_manual = sched.client.put(f"/api/automations/{timed['id']}", json={**without, "trigger_type": "manual"})
    assert to_manual.status_code == 200, to_manual.text  # C73: manual needs no config
    assert to_manual.json()["trigger_config"] == {} and to_manual.json()["schedule"] is None
    assert sched.sql("SELECT next_fire_at, schedule_zone FROM automations WHERE id = ?", (timed["id"],)) == [(None, None)]


def test_card_event_validation_codes_unchanged(sched):
    event = {**DAILY, "trigger_type": "card_event", "command": "Revise {{card.title}}"}

    def refused(config):
        return refusal(sched.client.post("/api/automations", json={**event, "trigger_config": config}))

    assert refused({"event": 7}) == ("validation_error", "trigger_config.event")
    assert refused({"event": "moved", "extra": 1}) == ("validation_error", "trigger_config.extra")
    assert refused("entered_column") == ("validation_error", "trigger_config")
    assert refused({"event": "entered_column"}) == ("trigger_config_invalid", "trigger_config.column")
    assert refused({"kind": "daily", "at": "09:00"}) == ("validation_error", "trigger_config.event")


# -- CA33, CA37, CA40: variables and "on finish" by kind ------------------------------------------------------------


def test_daily_with_card_variable_refused(sched):
    response = post(sched, command="Revise {{card.title}}")

    assert refusal(response) == ("variable_not_available_for_trigger", "command")
    assert response.json()["detail"] == "card.title has no value for this trigger."
    for config in ({"kind": "interval", "every_minutes": 30}, {"kind": "once", "date": "2026-12-25", "at": "09:00"}):
        assert refusal(post(sched, command="{{card.id}}", trigger_config=config)) == ("variable_not_available_for_trigger", "command")


def test_before_due_accepts_card_variables_but_previous_column(sched):
    rule = {"kind": "before_due", "days_before": 2}
    ok = post(sched, command="Revise {{card.title}} {{card.description}} {{card.due_date}} {{card.project}} {{trigger.date}}",
              trigger_config=rule)
    refused = post(sched, command="Veio de {{card.previous_column}}", trigger_config=rule)

    assert ok.status_code == 201, ok.text
    assert refusal(refused) == ("variable_not_available_for_trigger", "command")
    assert refused.json()["detail"] == "card.previous_column is only set by move triggers."


def test_daily_accepts_trigger_date_run_id_and_params(sched):
    params = [{"name": "note", "type": "text", "label": "Nota", "value": "semanal"}]

    body = created(sched, command="Data {{trigger.date}} run {{run.id}} nota {{param.note}}", params=params)

    assert body["params"][0]["value"] == "semanal"


def test_param_value_required_for_schedule(sched):
    params = [{"name": "note", "type": "text", "label": "Nota"}]
    claude = post(sched, command="Nota {{param.note}}", params=params)
    terminal = sched.client.post("/api/automations", json={**TERMINAL, "params": params})

    assert refusal(claude) == ("param_value_required", "params.note")
    assert claude.json()["detail"] == "A time automation needs a stored value for every parameter it uses."
    assert refusal(terminal) == ("param_value_required", "params.note")  # a terminal uses every declared one


@pytest.mark.parametrize("config", [
    {"kind": "daily", "at": "09:00"}, {"kind": "interval", "every_minutes": 30},
    {"kind": "once", "date": "2026-12-25", "at": "09:00"}, {"kind": "weekly", "weekdays": [1], "at": "09:00"},
])
def test_move_card_on_finish_refused_without_card(sched, config):
    response = post(sched, trigger_config=config, on_finish={"move_to_column": "feito"})

    assert refusal(response) == ("on_finish_requires_card", "on_finish.move_to_column")
    assert response.json()["detail"] == "This trigger has no card to move."


def test_move_card_on_finish_accepted_on_before_due(sched):
    body = created(sched, command="Revise {{card.title}}", trigger_config={"kind": "before_due", "days_before": 1},
                   on_finish={"move_to_column": "feito", "notify": True})

    assert body["on_finish"] == {"move_to_column": "feito", "notify": True}


def test_notify_and_custom_allowed_without_card(sched):
    body = created(sched, on_finish={"notify": True, "custom": "Responda só FEITO."})

    assert body["on_finish"] == {"notify": True, "custom": "Responda só FEITO."}


def test_terminal_custom_still_refused_on_schedule(sched):
    response = sched.client.post("/api/automations", json={**TERMINAL, "on_finish": {"custom": "next"}})

    assert refusal(response) == ("capability_unsupported", "on_finish.custom")


def test_before_due_filter_rejects_done_and_unknown_columns(sched):
    def with_columns(columns):
        return post(sched, command="Revise {{card.title}}", trigger_config={"kind": "before_due", "days_before": 1, "columns": columns})

    assert refusal(with_columns(["feito"])) == ("schedule_invalid", "trigger_config.columns")
    assert refusal(with_columns(["em_andamento", "nope"])) == ("column_not_found", "trigger_config.columns")
    assert refusal(with_columns([""])) == ("schedule_invalid", "trigger_config.columns")
    assert refusal(with_columns(["x" * 10_000])) == ("schedule_invalid", "trigger_config.columns")
    ok = with_columns(["em_andamento", "em_revisao"])
    assert ok.status_code == 201 and ok.json()["trigger_config"]["columns"] == ["em_andamento", "em_revisao"]


# -- CA04: "Run now" leaves the schedule alone -----------------------------------------------------------------------


@pytest.mark.parametrize("enabled", [True, False])
def test_run_now_on_schedule_automation_keeps_schedule_fields(sched, enabled):
    body = created(sched, enabled=enabled)
    before = sched.sql("SELECT next_fire_at, schedule_checked_at, last_fired_at, fire_count FROM automations WHERE id = ?", (body["id"],))

    started = run(sched, body["id"])
    assert started.status_code == 201, started.text
    wait_status(sched, started.json()["id"], "succeeded")

    after = sched.sql("SELECT next_fire_at, schedule_checked_at, last_fired_at, fire_count FROM automations WHERE id = ?", (body["id"],))
    assert after == before and after[0][2:] == (None, 0)
    automation = get(sched, body["id"])
    assert automation["last_run"]["trigger_source"] == "manual" and automation["last_run"]["trigger_detail"] == {}
    assert automation["last_run"]["attempt_count"] == 1


# -- derived states ---------------------------------------------------------------------------------------------------


def test_an_armed_schedule_overdue_by_more_than_two_minutes_reads_as_a_problem(sched):
    """Decision A4: with no pass for a while (phase B has no scheduler yet), the state shows it instead of "armed"."""
    body = created(sched)
    next_fire = body["schedule"]["next_fire_at"]

    sched.wall.at = next_fire + 120
    assert get(sched, body["id"])["schedule"]["state"] == "armed"
    sched.wall.at = next_fire + 121
    overdue = get(sched, body["id"])
    assert overdue["schedule"]["state"] == "problem"
    assert {"code": "schedule_overdue", "field": "trigger_config"} in overdue["problems"]


def test_a_handled_once_is_done(sched):
    body = created(sched, trigger_config={"kind": "once", "date": "2026-12-25", "at": "09:00"})
    write_sql(sched, "UPDATE automations SET next_fire_at = NULL WHERE id = ?", (body["id"],))

    assert get(sched, body["id"])["schedule"]["state"] == "done"


def test_a_filter_column_deleted_after_saving_is_a_problem(sched):
    body = created(sched, command="Revise {{card.title}}", trigger_config={"kind": "before_due", "days_before": 1, "columns": ["em_revisao"]})
    write_sql(sched, "DELETE FROM board_columns WHERE slug = 'em_revisao'")

    after = get(sched, body["id"])

    assert after["schedule"]["state"] == "problem"
    assert {"code": "column_not_found", "field": "trigger_config.columns"} in after["problems"]


def _break_tzdata(env):
    def missing(name):
        raise ZoneInfoNotFoundError(name)

    env.main.automation_clock._zone_loader = missing
    env.main.automation_clock.configure(None, strict=False)


def test_wall_kinds_problem_without_zone_interval_armed(sched):
    """CA14: without a zone a wall-clock schedule is saved but shown as a problem; `interval` keeps working."""
    _break_tzdata(sched)

    daily = created(sched)
    once_in_past = created(sched, trigger_config={"kind": "once", "date": "2026-12-01", "at": "09:00"})  # T11: no zone, no check
    interval = created(sched, trigger_config={"kind": "interval", "every_minutes": 15})

    for body in (daily, once_in_past):
        assert body["schedule"]["state"] == "problem" and body["schedule"]["next_fire_at"] is None
        assert body["schedule"]["zone"] is None
        assert body["problems"] == [{"code": "timezone_unavailable", "field": "trigger_config"}]
    assert interval["schedule"]["state"] == "armed" and interval["schedule"]["next_fire_at"] == NOW + 900
    assert interval["problems"] == []


# -- the zone --------------------------------------------------------------------------------------------------------


def test_schedule_info_shape_and_server_now(sched):
    body = sched.client.get("/api/automations/schedule-info").json()

    assert body["server_now"] == NOW
    assert set(body["timezone"]) == {"name", "source", "detected_windows_id", "status", "offset_mismatch"}
    assert (body["timezone"]["name"], body["timezone"]["source"], body["timezone"]["status"]) == ("America/Sao_Paulo", "configured", "ok")
    capabilities = sched.client.get("/api/automations/capabilities").json()
    assert body["limits"] == capabilities["limits"]["schedule"]


@pytest.mark.parametrize("raw", [
    {"name": "../../etc"}, {"name": "America/Sao_Paulo\u0000"}, {"name": "x" * 200}, {"name": "america/sao_paulo"},
    {"name": "America/Sao_Paulo "}, {"name": ""}, {"name": 5}, {"name": ["America/Sao_Paulo"]}, {}, {"name": "UTC", "x": 1},
    ["America/Sao_Paulo"], "America/Sao_Paulo",
])
def test_put_timezone_invalid_never_500(sched, raw):
    response = sched.client.put("/api/automations/timezone", json=raw)

    assert refusal(response) == ("timezone_invalid", "name")
    assert sched.sql("SELECT COUNT(*) FROM automation_settings") == [(0,)]


def test_put_timezone_invalid_and_valid(sched):
    assert refusal(sched.client.put("/api/automations/timezone", json={"name": "Mars/Olympus"})) == ("timezone_invalid", "name")
    response = sched.client.put("/api/automations/timezone", json={"name": "America/New_York"})

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["server_now"] == NOW
    assert (body["timezone"]["name"], body["timezone"]["source"], body["timezone"]["status"]) == ("America/New_York", "configured", "ok")
    assert sched.sql("SELECT value FROM automation_settings WHERE key = 'timezone'") == [("America/New_York",)]
    assert sched.client.get("/api/automations/schedule-info").json()["timezone"]["name"] == "America/New_York"

    # Back to automatic: the detected zone (fixed here, never the machine's) is the one in use (carry-over of the
    # phase B review: the name and its origin, not just "some source").
    sched.main.automation_clock._detect = lambda: ("Europe/Lisbon", "GMT Standard Time")
    back = sched.client.put("/api/automations/timezone", json={"name": None}).json()
    assert back["timezone"] == {
        "name": "Europe/Lisbon", "source": "detected", "detected_windows_id": "GMT Standard Time", "status": "ok",
        "offset_mismatch": back["timezone"]["offset_mismatch"],
    }
    assert sched.sql("SELECT COUNT(*) FROM automation_settings") == [(0,)]
    assert sched.client.get("/api/automations/schedule-info").json()["timezone"]["name"] == "Europe/Lisbon"


def test_put_timezone_tzdata_missing(sched):
    _break_tzdata(sched)

    response = sched.client.put("/api/automations/timezone", json={"name": "America/New_York"})

    assert refusal(response)[0] == "tzdata_missing"
    assert sched.sql("SELECT COUNT(*) FROM automation_settings") == [(0,)]
    assert sched.client.get("/api/automations/schedule-info").json()["timezone"]["status"] == "tzdata_missing"


# -- the preview ------------------------------------------------------------------------------------------------------


def preview(env, **body):
    return env.client.post("/api/automations/schedule-preview", json=body)


def test_preview_next_five_marks_gap_and_fold(sched):
    sched.main.automation_clock.configure("America/New_York")
    sched.wall.at = local(NY, 2026, 3, 6, 12, 0)

    gap = preview(sched, trigger_config={"kind": "daily", "at": "02:30"}).json()
    sched.wall.at = local(NY, 2026, 10, 30, 12, 0)
    fold = preview(sched, trigger_config={"kind": "daily", "at": "01:30"}).json()

    assert len(gap["next"]) == 5 and [item["dst"] for item in gap["next"]] == ["normal", "gap", "normal", "normal", "normal"]
    assert gap["next"][1] == {"at": datetime(2026, 3, 8, 7, 0, tzinfo=timezone.utc).timestamp(),
                              "local": "2026-03-08T03:00:00-04:00", "dst": "gap"}
    assert [item["dst"] for item in fold["next"]] == ["normal", "fold", "normal", "normal", "normal"]
    assert fold["next"][1]["local"] == "2026-11-01T01:30:00-04:00"
    assert gap["timezone"]["name"] == "America/New_York" and gap["cards"] is None and gap["problems"] == []
    assert sched.client.get("/api/automations").json() == []  # a preview writes nothing


def test_preview_of_an_interval_and_of_a_past_once(sched):
    interval = preview(sched, trigger_config={"kind": "interval", "every_minutes": 45}).json()
    past = preview(sched, trigger_config={"kind": "once", "date": "2026-12-01", "at": "09:00"}).json()

    assert [item["at"] for item in interval["next"]] == [NOW + 2700 * k for k in range(1, 6)]
    assert interval["server_now"] == NOW
    assert past["next"] == []


def test_preview_before_due_counts_invalid_and_truncates_titles(sched):
    long_title = "Título " + "x" * 120
    card = due_card(sched, "2026-12-16", title=long_title)
    due_card(sched, "2026-13-45")
    due_card(sched, "9999-12-31")
    passed = due_card(sched, "2026-12-10", title="Antigo")

    body = preview(sched, trigger_config={"kind": "before_due", "days_before": 2}, folder_ref=PROJECT).json()

    assert body["cards"]["count"] == 2 and body["cards"]["invalid_due_dates"] == 2
    first, second = body["cards"]["sample"]
    assert first == {"id": card, "title": long_title[:60], "fire_at": local(SP, 2026, 12, 14, 9, 0),
                     "local": "2026-12-14T09:00:00-03:00", "project_ref": PROJECT}  # project_ref: lot 3.5, C19.5
    assert second["id"] == passed and second["fire_at"] < NOW  # already past: listed after the ones to come
    assert [item["at"] for item in body["next"]] == [local(SP, 2026, 12, 14, 9, 0)]
    without_folder = preview(sched, trigger_config={"kind": "before_due", "days_before": 2}).json()
    assert without_folder["cards"] is None and without_folder["next"] == []


def test_preview_never_lists_cards_of_other_workspace(sched):
    mine = due_card(sched, "2026-12-20", title="Meu")
    due_card(sched, "2026-12-20", projeto_id="outro/projeto", title="Segredo de outro workspace")

    body = preview(sched, trigger_config={"kind": "before_due", "days_before": 1}, folder_ref=PROJECT)

    assert body.status_code == 200, body.text
    cards = body.json()["cards"]
    assert cards["count"] == 1 and [item["id"] for item in cards["sample"]] == [mine]
    assert "Segredo" not in body.text


def test_preview_refusals_are_named(sched):
    assert refusal(preview(sched, trigger_config={"kind": "daily", "at": "24:00"})) == ("schedule_time_invalid", "trigger_config.at")
    assert refusal(preview(sched, trigger_config={"kind": "before_due", "days_before": 1}, folder_ref="nope/x")) == ("folder_not_found", "folder_ref")
    assert refusal(preview(sched, trigger_config={"kind": "daily", "at": "09:00"}, automation_id="abc"))[0] == "validation_error"
    assert refusal(preview(sched, folder_ref=PROJECT))[0] == "validation_error"


def test_preview_without_zone_reports_the_problem(sched):
    _break_tzdata(sched)

    body = preview(sched, trigger_config={"kind": "weekly", "weekdays": [1], "at": "09:00"}).json()

    assert body["next"] == [] and body["problems"] == [{"code": "timezone_unavailable", "field": "trigger_config"}]
    assert body["timezone"]["status"] == "tzdata_missing"


# -- the monitor and the capabilities ---------------------------------------------------------------------------------


def test_activity_has_schedules_with_last_run_and_occurrence_at(sched):
    timed = created(sched)
    created(sched, name="Manual", trigger_type="manual", trigger_config=None)
    occurrence = local(SP, 2026, 12, 12, 9, 0)
    detail = {"kind": "daily", "occurrence_at": occurrence, "occurrence_key": f"schedule:{timed['id']}:t:2026-12-12T09:00",
              "missed_count": 2, "late_seconds": 90000.0, "due_date": None, "pending": False, "missed": True}
    sched.client.portal.call(sched.main.automation_store.insert_run, {
        "id": "r-missed", "automation_id": timed["id"], "automation_name": timed["name"],
        "automation_snapshot": {"agent_kind": "claude"}, "trigger_source": "schedule", "project_ref": PROJECT,
        "status": "skipped", "failure_kind": "schedule_missed", "trigger_detail": detail,
        "dedupe_key": detail["occurrence_key"],
    })
    manual_run = run(sched, timed["id"])  # "Run now" never becomes the last run of the schedule
    wait_status(sched, manual_run.json()["id"], "succeeded")

    activity = sched.client.get("/api/monitor/activity?source=automations").json()

    assert activity["schedules"] == [{
        "automation_id": timed["id"], "name": "Daily report", "kind": "daily", "state": "armed",
        "next_fire_at": local(SP, 2026, 12, 14, 9, 0), "pending_count": 0, "last_fired_at": None,
        "last_run": {"status": "skipped", "failure_kind": "schedule_missed", "attempt_count": 0, "occurrence_at": occurrence,
                     "ended_at": NOW, "missed_count": 2},
    }]
    rows = {row["id"]: row for row in activity["rows"]}
    assert (rows["r-missed"]["trigger_source"], rows["r-missed"]["occurrence_at"]) == ("schedule", occurrence)
    assert rows[manual_run.json()["id"]]["trigger_source"] == "manual"
    run_body = sched.client.get("/api/automations/runs/r-missed").json()
    assert run_body["trigger_detail"] == detail and run_body["card_id"] is None
    assert "schedules" not in sched.client.get(f"/api/monitor/activity?source=project&workspace_key={PROJECT}").json()


def test_capabilities_lists_schedule_triggers_kinds_and_limits(sched):
    body = sched.client.get("/api/automations/capabilities").json()

    triggers = {t["event"]: t for t in body["triggers"]}
    assert triggers["schedule"] == {"event": "schedule", "needs": None, "required": False, "variables": ["trigger.date", "run.id"]}
    assert triggers["before_due"]["variables"] == [
        "card.title", "card.description", "card.id", "card.column", "card.type", "card.priority", "card.due_date",
        "card.project", "trigger.date", "run.id",
    ]
    assert body["schedule_kinds"] == ["once", "interval", "daily", "weekly", "before_due"]
    assert body["limits"]["schedule"] == {
        "interval_minutes": {"min": 10, "max": 10080}, "days_before": {"min": 0, "max": 365}, "preview_count": 5,
        "pending_max": 200, "missed_window_seconds": 86400, "default_at": "09:00",
    }
    assert {"schedule_missed", "schedule_skipped_missed", "previous_run_active", "due_date_changed", "due_date_removed",
            "timezone_unavailable"} <= set(body["reason_codes"])
    assert "schedule_overdue" not in body["reason_codes"]  # a state of the automation, not a reason of a run


@pytest.mark.parametrize(("method", "path", "body"), [
    ("GET", "/api/automations/schedule-info", None),
    ("PUT", "/api/automations/timezone", {"name": "America/New_York"}),
    ("POST", "/api/automations/schedule-preview", {"trigger_config": {"kind": "daily", "at": "09:00"}}),
])
def test_new_routes_pass_request_guard(sched, method, path, body):
    for headers in ({"Host": REBIND}, {"Host": "127.0.0.1:8765", "Origin": "https://evil.example"}):
        response = sched.client.request(method, path, json=body, headers=headers)
        assert response.status_code == 403, (headers, response.status_code)
    assert sched.sql("SELECT COUNT(*) FROM automation_settings") == [(0,)]
    assert sched.client.request(method, path, json=body).status_code == 200


# -- carry-over of the phase B review (phase C) ---------------------------------------------------------------------


def test_a_rename_after_a_zone_change_keeps_the_stored_zone_so_the_pass_sees_the_change(sched):
    """Ressalva 1: a PUT that only renames, after the zone changed with no pass in between, keeps `schedule_zone`; the
    next pass then takes the change-of-zone path (no run, no missed, the schedule recomputed on the new zone)."""
    body = created(sched, trigger_config={"kind": "daily", "at": "09:00"})
    assert sched.sql("SELECT schedule_zone FROM automations WHERE id = ?", (body["id"],)) == [("America/Sao_Paulo",)]
    sched.main.automation_clock.configure("America/New_York")
    sched.wall.at = NOW + 30
    without = {key: value for key, value in DAILY.items() if key != "trigger_config"}

    renamed = sched.client.put(f"/api/automations/{body['id']}", json={**without, "name": "Renamed"})

    assert renamed.status_code == 200, renamed.text
    assert sched.sql("SELECT schedule_zone FROM automations WHERE id = ?", (body["id"],)) == [("America/Sao_Paulo",)]
    sched.client.portal.call(sched.main.time_triggers.run_pass, NOW + 30)
    zone, checked, next_fire = sched.sql(
        "SELECT schedule_zone, schedule_checked_at, next_fire_at FROM automations WHERE id = ?", (body["id"],),
    )[0]
    assert (zone, checked, next_fire) == ("America/New_York", NOW + 30, local(NY, 2026, 12, 13, 9, 0))  # 08:00 in NY now
    assert sched.sql("SELECT COUNT(*) FROM automation_runs WHERE automation_id = ?", (body["id"],)) == [(0,)]


def test_a_before_due_rename_recomputes_next_fire_at_from_the_cards_now(sched):
    """Dívida of the phase B review: a PUT without a change of definition recomputes `next_fire_at` of a `before_due`
    from the cards as they are now (a due date moved since the save)."""
    card = due_card(sched, "2026-12-20")  # fires 2026-12-18 09:00
    body = created(sched, command="Revise {{card.title}}", trigger_config={"kind": "before_due", "days_before": 2})
    assert body["schedule"]["next_fire_at"] == local(SP, 2026, 12, 18, 9, 0)
    write_sql(sched, "UPDATE cards SET prazo = ? WHERE id = ?", ("2026-12-17", card))  # now fires 2026-12-15 09:00
    without = {key: value for key, value in DAILY.items() if key != "trigger_config"}

    renamed = sched.client.put(
        f"/api/automations/{body['id']}", json={**without, "name": "Renamed", "command": "Revise {{card.title}}"},
    )

    assert renamed.status_code == 200, renamed.text
    schedule = renamed.json()["schedule"]
    assert schedule["next_fire_at"] == local(SP, 2026, 12, 15, 9, 0) and schedule["checked_at"] == NOW
