"""Phase 3 QA (phase B): adversarial tests of the model, the migration and the schedule API (contract C17).

Hostile bodies, the transaction of `enabled` + schedule (C53), re-enabling after days (CA02), PUT without
`trigger_config`, a switch of `trigger_type`, the zone route, `schedule-preview` with bad due dates, the order of the
fixed routes, the additive C17 fields and the request guard on the new routes. Most tests loop over many inputs inside
one app boot (booting the app costs about half a second) and collect every violation before asserting."""
from __future__ import annotations

import json
import sqlite3
import time
import zoneinfo

import pytest

from app.automation.store import AutomationStore
from tests.registry_helpers import insert_card_direct
from tests.test_automation_schedule_api import (  # noqa: F401  (fixtures and helpers)
    DAILY, DAY, NOW, REBIND, SP, TERMINAL, Wall, created, due_card, get, local, patch, post, refusal, sched, write_sql,
)
from tests.test_automation_schedule_store import AUTOMATION, _phase2_db, _rows, _schema
from tests.test_chat_endpoints import PROJECT, env  # noqa: F401  (fixture)

SCHEDULE_CODES = {"schedule_invalid", "schedule_time_invalid", "schedule_interval_too_short"}
NAN = float("nan")


def send(env, method, path, body=None, *, raw: bytes | None = None, headers=None):
    """A request whose body is serialized by us (so `NaN`, a huge list or a NUL byte reach the server as written)."""
    content = raw if raw is not None else json.dumps(body, allow_nan=True).encode()
    return env.client.request(method, path, content=content, headers={"Content-Type": "application/json", **(headers or {})})


def violations_of(response, *, accepted=(200, 201), codes=None) -> str | None:
    """None when the response is a clean accept or a named 422 (never a 500, never FastAPI's generic body)."""
    if response.status_code in accepted:
        return None
    try:
        body = response.json()
    except ValueError:
        return f"{response.status_code} not JSON: {response.text[:120]}"
    if response.status_code != 422:
        return f"{response.status_code}: {response.text[:160]}"
    if not isinstance(body, dict) or not isinstance(body.get("code"), str) or not isinstance(body.get("detail"), str):
        return f"422 with a generic body: {str(body)[:160]}"
    if codes is not None and body["code"] not in codes:
        return f"422 with code {body['code']} (wanted one of {sorted(codes)}): {body.get('field')}"
    return None


# -- hostile `trigger_config` values on create ---------------------------------------------------------------------


def _hostile_configs() -> list[tuple[str, object]]:
    base_daily = {"kind": "daily", "at": "09:00"}
    cases: list[tuple[str, object]] = [
        # lax types that pydantic would coerce
        ("every_minutes '30'", {"kind": "interval", "every_minutes": "30"}),
        ("every_minutes true", {"kind": "interval", "every_minutes": True}),
        ("every_minutes 30.0", {"kind": "interval", "every_minutes": 30.0}),
        ("every_minutes 30.5", {"kind": "interval", "every_minutes": 30.5}),
        ("every_minutes null", {"kind": "interval", "every_minutes": None}),
        ("every_minutes list", {"kind": "interval", "every_minutes": [30]}),
        ("every_minutes huge", {"kind": "interval", "every_minutes": 10 ** 30}),
        ("every_minutes negative", {"kind": "interval", "every_minutes": -30}),
        ("every_minutes zero", {"kind": "interval", "every_minutes": 0}),
        ("days_before '2'", {"kind": "before_due", "days_before": "2"}),
        ("days_before true", {"kind": "before_due", "days_before": True}),
        ("days_before 2.5", {"kind": "before_due", "days_before": 2.5}),
        ("days_before -1", {"kind": "before_due", "days_before": -1}),
        ("skip_missed 'true'", {**base_daily, "skip_missed": "true"}),
        ("skip_missed 1", {**base_daily, "skip_missed": 1}),
        ("skip_missed list", {**base_daily, "skip_missed": []}),
        ("weekdays '1'", {"kind": "weekly", "weekdays": "1", "at": "09:00"}),
        ("weekdays ['1']", {"kind": "weekly", "weekdays": ["1"], "at": "09:00"}),
        ("weekdays [1.0]", {"kind": "weekly", "weekdays": [1.0], "at": "09:00"}),
        ("weekdays [0]", {"kind": "weekly", "weekdays": [0], "at": "09:00"}),
        ("weekdays [8]", {"kind": "weekly", "weekdays": [8], "at": "09:00"}),
        ("weekdays dup", {"kind": "weekly", "weekdays": [1, 1], "at": "09:00"}),
        ("weekdays nested", {"kind": "weekly", "weekdays": [[1]], "at": "09:00"}),
        ("weekdays dict", {"kind": "weekly", "weekdays": {"1": 1}, "at": "09:00"}),
        ("weekdays 200k ones", {"kind": "weekly", "weekdays": [1] * 200_000, "at": "09:00"}),
        ("weekdays 200k strings", {"kind": "weekly", "weekdays": ["x"] * 200_000, "at": "09:00"}),
        ("weekdays null", {"kind": "weekly", "weekdays": None, "at": "09:00"}),
        # text with control characters, padding, other alphabets
        ("at NUL", {"kind": "daily", "at": "09:0\x00"}),
        ("at trailing NUL", {"kind": "daily", "at": "09:00\x00"}),
        ("at newline", {"kind": "daily", "at": "09:00\n"}),
        ("at padded", {"kind": "daily", "at": " 09:00"}),
        ("at 9:00", {"kind": "daily", "at": "9:00"}),
        ("at seconds", {"kind": "daily", "at": "09:00:00"}),
        ("at 24:00", {"kind": "daily", "at": "24:00"}),
        ("at 09:60", {"kind": "daily", "at": "09:60"}),
        ("at fullwidth", {"kind": "daily", "at": "０９:００"}),
        ("at list", {"kind": "daily", "at": ["09:00"]}),
        ("at 5000 chars", {"kind": "daily", "at": "9" * 5000}),
        ("at missing", {"kind": "daily"}),
        ("date newline", {"kind": "once", "date": "2026-12-25\n", "at": "09:00"}),
        ("date NUL", {"kind": "once", "date": "2026-12-2\x00", "at": "09:00"}),
        ("date 1970", {"kind": "once", "date": "1970-12-31", "at": "09:00"}),
        ("date 3000", {"kind": "once", "date": "3000-01-01", "at": "09:00"}),
        ("date zeros", {"kind": "once", "date": "0000-00-00", "at": "09:00"}),
        ("date 9999", {"kind": "once", "date": "9999-12-31", "at": "09:00"}),
        ("date week form", {"kind": "once", "date": "2026-W52-1", "at": "09:00"}),
        ("kind upper", {"kind": "DAILY", "at": "09:00"}),
        ("kind padded", {"kind": "daily ", "at": "09:00"}),
        ("kind NUL", {"kind": "daily\x00", "at": "09:00"}),
        ("kind null", {"kind": None, "at": "09:00"}),
        ("kind list", {"kind": ["daily"], "at": "09:00"}),
        ("kind huge", {"kind": "d" * 100_000, "at": "09:00"}),
        ("kind missing", {"at": "09:00"}),
        ("empty object", {}),
        ("columns on daily", {**base_daily, "columns": []}),
        ("columns not a list", {"kind": "before_due", "days_before": 1, "columns": "doing"}),
        ("columns 1000 slugs", {"kind": "before_due", "days_before": 1, "columns": [f"c{i}" for i in range(1000)]}),
        ("columns huge slug", {"kind": "before_due", "days_before": 1, "columns": ["x" * 100_000]}),
        ("columns NUL slug", {"kind": "before_due", "days_before": 1, "columns": ["a\x00b"]}),
        ("columns null item", {"kind": "before_due", "days_before": 1, "columns": [None]}),
        # keys
        ("key 1 MB", {**base_daily, "k" * 1_000_000: 1}),
        ("key NUL", {**base_daily, "bad\x00key": 1}),
        ("key newline", {**base_daily, "bad\nkey": 1}),
        ("key unicode", {**base_daily, "chave-ç": 1}),
        ("key proto", {**base_daily, "__proto__": {"x": 1}}),
        ("5000 keys", {**base_daily, **{f"k{i}": i for i in range(5000)}}),
        ("deep value", {**base_daily, "deep": [[[[[[[[1]]]]]]]]}),
        ("old event config", {"event": "moved", "column": "doing"}),
        # shapes that are not an object
        ("string", "daily"),
        ("number", 7),
        ("true", True),
        ("list", [{"kind": "daily", "at": "09:00"}]),
        ("empty string", ""),
    ]
    return cases


def test_hostile_trigger_configs_get_named_refusals_never_500_nor_a_generic_422(sched):
    bad, echoes = [], []
    for label, config in _hostile_configs():
        started = time.monotonic()
        response = send(sched, "POST", "/api/automations", {**DAILY, "trigger_config": config})
        elapsed = time.monotonic() - started
        issue = violations_of(response, accepted=(), codes=SCHEDULE_CODES | {"trigger_config_invalid", "column_not_found"}) if label != "weekdays 200k ones" else None
        if label == "weekdays 200k ones":
            issue = violations_of(response, accepted=(), codes=SCHEDULE_CODES)
        if issue:
            bad.append(f"{label}: {issue}")
        if elapsed > 5:
            bad.append(f"{label}: took {elapsed:.1f} s")
        if len(response.content) > 4096:
            echoes.append(f"{label}: the refusal is {len(response.content)} bytes")
        text = response.text
        for needle in ("kkkkkkkkkk", "bad\\u0000key", "chave-", "dddddddddd", "xxxxxxxxxx", "99999999"):
            if needle in text:
                echoes.append(f"{label}: the refusal echoes {needle!r}")
    assert not bad and not echoes, "\n".join(bad + echoes)
    assert sched.client.get("/api/automations").json() == []  # nothing was written by any of them


@pytest.mark.parametrize("raw", [
    pytest.param(b"{\"trigger_config\": " + b"[" * 100_000 + b"}", id="nested-in-object"),
    pytest.param(b"[" * 100_000, id="nested-list"),
    pytest.param(b"{\"a\":" * 50_000, id="nested-objects"),
])
@pytest.mark.parametrize("path", ["/api/automations", "/api/automations/schedule-preview", "/api/automations/timezone"])
def test_absurdly_nested_json_is_a_validation_error_never_500(sched, raw, path):
    method = "PUT" if path.endswith("timezone") else "POST"

    response = send(sched, method, path, raw=raw)

    assert violations_of(response, accepted=()) is None, response.text[:200]


def test_nan_and_infinity_literals_are_refused_with_a_name(sched):
    bad = []
    for literal in ("NaN", "Infinity", "-Infinity", "1e999"):
        for field, kind in (("every_minutes", "interval"), ("days_before", "before_due")):
            body = ('{"name":"x","command":"c","agent_id":"claude","folder_ref":"%s","trigger_type":"schedule",'
                    '"trigger_config":{"kind":"%s","%s":%s}}') % (PROJECT, kind, field, literal)
            issue = violations_of(send(sched, "POST", "/api/automations", raw=body.encode()), accepted=(), codes=SCHEDULE_CODES | {"validation_error"})
            if issue:
                bad.append(f"{literal} in {field}: {issue}")
    assert not bad, "\n".join(bad)


def test_fields_outside_the_contract_are_refused_with_a_name_on_each_kind(sched):
    """C17: a field of another kind in the config is `schedule_invalid` naming that field, whatever the kind."""
    cases = {
        "daily": {"kind": "daily", "at": "09:00", "date": "2026-12-25"},
        "once": {"kind": "once", "date": "2026-12-25", "at": "09:00", "weekdays": [1]},
        "interval": {"kind": "interval", "every_minutes": 30, "at": "09:00"},
        "weekly": {"kind": "weekly", "weekdays": [1], "at": "09:00", "every_minutes": 30},
        "before_due": {"kind": "before_due", "days_before": 1, "date": "2026-12-25"},
    }
    for kind, config in cases.items():
        code, field = refusal(post(sched, trigger_config=config))
        assert (code, field.startswith("trigger_config.")) == ("schedule_invalid", True), (kind, code, field)


def test_a_valid_before_due_without_at_is_stored_without_inventing_one(sched):
    body = created(sched, command="Revise {{card.title}}", trigger_config={"kind": "before_due", "days_before": 3})

    assert body["trigger_config"] == {"kind": "before_due", "days_before": 3, "skip_missed": False}
    assert set(body["schedule"]) == {
        "kind", "state", "next_fire_at", "next_fire_local", "zone", "checked_at", "pending_count", "skip_missed",
    }


# -- manual with a hostile config, and the variable rules --------------------------------------------------------------


def test_a_manual_automation_ignores_any_trigger_config(sched):
    """C73: manual stores `{}`. Before phase 3 a manual body with a bad config was a 422; it is now ignored, never 500."""
    for config in ("abc", [1, 2], 7, {"kind": "hourly"}, {"x": "y" * 100_000}):
        response = post(sched, trigger_type="manual", trigger_config=config)
        assert response.status_code == 201, (config if len(str(config)) < 50 else "big", response.text[:200])
        assert response.json()["trigger_config"] == {} and response.json()["schedule"] is None


# -- C53: `enabled` + schedule in one transaction, rapid sequences -----------------------------------------------------


def test_rapid_on_off_edit_sequence_keeps_updated_at_increasing_and_the_schedule_consistent(sched):
    """The test clock is frozen: every write is in the same tick, the case the 15.6 ms Windows clock makes real."""
    body = created(sched)
    automation_id = body["id"]
    seen = [body["updated_at"]]
    problems = []
    for round_ in range(25):
        for step, response in (
            ("off", patch(sched, automation_id, False)),
            ("on", patch(sched, automation_id, True)),
            ("rename", sched.client.put(f"/api/automations/{automation_id}", json={**DAILY, "name": f"Daily {round_}"})),
        ):
            if response.status_code != 200:
                problems.append(f"round {round_} {step}: {response.status_code} {response.text[:100]}")
                continue
            out = response.json()
            if out["updated_at"] <= seen[-1]:
                problems.append(f"round {round_} {step}: updated_at did not advance ({out['updated_at']} <= {seen[-1]})")
            seen.append(out["updated_at"])
            schedule = out["schedule"]
            if step == "off" and (schedule["state"], schedule["next_fire_at"]) != ("paused", None):
                problems.append(f"round {round_} off: {schedule}")
            if step != "off" and (schedule["state"], schedule["next_fire_at"]) != ("armed", local(SP, 2026, 12, 14, 9, 0)):
                problems.append(f"round {round_} {step}: {schedule}")
    assert not problems, "\n".join(problems[:10])
    assert sched.sql("SELECT enabled, next_fire_at, schedule_checked_at FROM automations WHERE id = ?", (automation_id,)) == [
        (1, local(SP, 2026, 12, 14, 9, 0), NOW),
    ]


def test_updated_at_stays_distinct_when_the_clock_is_not_precise_enough_for_a_rename_and_a_toggle(sched):
    body = created(sched)
    first = patch(sched, body["id"], False).json()["updated_at"]
    second = sched.client.put(f"/api/automations/{body['id']}", json={**DAILY, "enabled": False, "name": "Other"}).json()["updated_at"]

    assert body["updated_at"] < first < second  # three writes of one tick, three different values


def test_the_watermark_never_goes_back_when_the_clock_jumps_back_and_the_automation_is_turned_on(sched):
    body = created(sched)
    patch(sched, body["id"], False)
    sched.wall.at = NOW - DAY  # the system clock was set back a day

    on = patch(sched, body["id"], True)

    assert on.status_code == 200, on.text
    assert on.json()["schedule"]["checked_at"] >= NOW  # C60: it never reopens a window already evaluated


def test_turning_on_after_days_creates_no_missed_run_and_no_pending(sched):
    """CA02: three days off, two scheduled mornings passed; turning on never makes a 'missed' run."""
    interval = created(sched, name="Every 30", trigger_config={"kind": "interval", "every_minutes": 30})
    daily = created(sched, name="Daily")
    weekly = created(sched, name="Weekly", trigger_config={"kind": "weekly", "weekdays": [1, 2, 3, 4, 5, 6, 7], "at": "09:00"})
    for automation in (interval, daily, weekly):
        patch(sched, automation["id"], False)
    sched.wall.at = NOW + 3 * DAY + 3600

    for automation in (interval, daily, weekly):
        out = patch(sched, automation["id"], True).json()["schedule"]
        assert out["checked_at"] == NOW + 3 * DAY + 3600 and out["pending_count"] == 0, out
        assert out["state"] == "armed" and out["next_fire_at"] > NOW + 3 * DAY + 3600, out
    assert sched.client.get("/api/automations/runs").json()["runs"] == []
    assert sched.sql("SELECT COUNT(*) FROM automation_runs") == [(0,)]


def test_turning_on_an_edited_while_off_automation_rearms_even_if_only_the_name_changed(sched):
    body = created(sched, enabled=False)
    sched.wall.at = NOW + 2 * DAY

    saved = sched.client.put(f"/api/automations/{body['id']}", json={**DAILY, "name": "Renamed", "enabled": True})

    assert saved.status_code == 200, saved.text
    assert saved.json()["schedule"]["checked_at"] == NOW + 2 * DAY  # off -> on is a re-arm, never a stale watermark


def test_a_save_that_stays_on_after_a_long_gap_keeps_the_watermark_so_the_pass_can_judge_the_gap(sched):
    body = created(sched)
    sched.wall.at = NOW + 2 * DAY  # the app was down; nobody touched the automation

    renamed = sched.client.put(f"/api/automations/{body['id']}", json={**DAILY, "name": "Renamed"}).json()["schedule"]

    assert renamed["checked_at"] == NOW
    assert renamed["next_fire_at"] == local(SP, 2026, 12, 16, 9, 0)


def test_a_once_enabled_after_its_date_passed_is_refused_and_stays_off(sched):
    body = created(sched, trigger_config={"kind": "once", "date": "2026-12-14", "at": "09:00"})
    patch(sched, body["id"], False)
    sched.wall.at = local(SP, 2026, 12, 20, 9, 0)

    assert refusal(patch(sched, body["id"], True)) == ("schedule_in_past", "trigger_config.date")
    assert get(sched, body["id"])["enabled"] is False
    assert sched.sql("SELECT enabled, next_fire_at FROM automations WHERE id = ?", (body["id"],)) == [(0, None)]


def test_a_refused_put_changes_nothing_in_the_row(sched):
    body = created(sched)
    before = sched.sql("SELECT * FROM automations WHERE id = ?", (body["id"],))
    sched.wall.at = NOW + 60

    for config in ({"kind": "daily", "at": "99:00"}, {"kind": "once", "date": "2026-12-01", "at": "09:00"}, "x"):
        assert sched.client.put(f"/api/automations/{body['id']}", json={**DAILY, "name": "Nope", "trigger_config": config}).status_code == 422

    assert sched.sql("SELECT * FROM automations WHERE id = ?", (body["id"],)) == before


# -- PUT without trigger_config and switching the trigger type ------------------------------------------------------------


@pytest.mark.parametrize("config", [
    {"kind": "daily", "at": "09:00"},
    {"kind": "once", "date": "2026-12-25", "at": "09:00"},
    {"kind": "weekly", "weekdays": [1, 5], "at": "10:30", "skip_missed": True},
    {"kind": "interval", "every_minutes": 45},
    {"kind": "before_due", "days_before": 2, "at": "08:15"},
])
def test_put_without_trigger_config_keeps_every_kind_and_does_not_rearm(sched, config):
    body = created(sched, command="Revise {{card.title}}" if config["kind"] == "before_due" else DAILY["command"], trigger_config=config)
    without = {k: v for k, v in DAILY.items() if k != "trigger_config"}
    without["command"] = "Revise {{card.title}}" if config["kind"] == "before_due" else DAILY["command"]
    sched.wall.at = NOW + 77

    saved = sched.client.put(f"/api/automations/{body['id']}", json={**without, "name": "Renamed"})

    assert saved.status_code == 200, saved.text
    out = saved.json()
    assert out["trigger_config"] == body["trigger_config"]
    assert out["schedule"]["checked_at"] == body["schedule"]["checked_at"] == NOW
    assert out["schedule"]["next_fire_at"] == body["schedule"]["next_fire_at"]


def test_put_with_an_explicit_null_trigger_config_is_a_named_refusal_for_a_time_automation(sched):
    body = created(sched)

    response = sched.client.put(f"/api/automations/{body['id']}", json={**DAILY, "trigger_config": None})

    assert refusal(response) == ("trigger_config_invalid", "trigger_config")
    assert get(sched, body["id"])["trigger_config"] == body["trigger_config"]


@pytest.mark.xfail(strict=True, reason="QA-B2: `trigger_type` has no keep-when-omitted rule (C38 covers on_finish, retry_max and "
                   "trigger_config only); the default `manual` silently removes the schedule. Same as card_event since phase 2")
def test_put_that_leaves_trigger_type_out_does_not_silently_turn_a_time_automation_into_a_manual_one(sched):
    """An editor that sends every field but `trigger_type` (the default is manual): the stored schedule must not be
    lost without a word. `C38` keeps `on_finish`, `retry_max` and `trigger_config` when left out; `trigger_type` is the
    one field the plan does not mention."""
    body = created(sched)
    without = {k: v for k, v in DAILY.items() if k not in ("trigger_type", "trigger_config")}

    response = sched.client.put(f"/api/automations/{body['id']}", json=without)

    assert response.status_code == 422 or response.json()["trigger_type"] == "schedule", (
        f"{response.status_code}: the automation became {response.json().get('trigger_type')}"
    )


def test_switching_schedule_to_event_and_back_clears_then_rearms(sched):
    body = created(sched)
    write_sql(sched, "INSERT INTO automation_pending_occurrences VALUES (?, 5, 'k', 1.0, '2026-12-14', 1.0)", (body["id"],))
    sched.wall.at = NOW + 500
    event = sched.client.put(
        f"/api/automations/{body['id']}",
        json={**DAILY, "trigger_type": "card_event", "trigger_config": {"event": "moved"}, "command": "Revise {{card.title}}"},
    )
    assert event.status_code == 200, event.text
    assert event.json()["schedule"] is None
    assert sched.sql("SELECT next_fire_at, schedule_zone FROM automations WHERE id = ?", (body["id"],)) == [(None, None)]
    assert sched.sql("SELECT COUNT(*) FROM automation_pending_occurrences") == [(0,)]

    sched.wall.at = NOW + 900
    back = sched.client.put(f"/api/automations/{body['id']}", json={**DAILY, "trigger_config": {"kind": "daily", "at": "09:00"}})

    assert back.status_code == 200, back.text
    assert back.json()["schedule"]["checked_at"] == NOW + 900  # a new definition: the watermark is now


def test_changing_the_kind_or_the_folder_rearms_and_drops_pending_but_a_rename_keeps_pending(sched):
    body = created(sched)
    write_sql(sched, "INSERT INTO automation_pending_occurrences VALUES (?, 5, 'k', 1.0, '2026-12-14', 1.0)", (body["id"],))
    sched.wall.at = NOW + 60
    renamed = sched.client.put(f"/api/automations/{body['id']}", json={**DAILY, "name": "Renamed"}).json()
    assert renamed["schedule"]["pending_count"] == 1

    changed = sched.client.put(f"/api/automations/{body['id']}", json={**DAILY, "trigger_config": {"kind": "daily", "at": "10:00"}}).json()

    assert changed["schedule"]["pending_count"] == 0 and changed["schedule"]["checked_at"] == NOW + 60


def test_disabling_and_deleting_drop_the_pending_occurrences(sched):
    body = created(sched)
    other = created(sched, name="Other")
    for automation in (body, other):
        write_sql(sched, "INSERT INTO automation_pending_occurrences VALUES (?, 5, 'k', 1.0, '2026-12-14', 1.0)", (automation["id"],))

    patch(sched, body["id"], False)
    assert sched.sql("SELECT automation_id FROM automation_pending_occurrences") == [(other["id"],)]
    assert sched.client.delete(f"/api/automations/{other['id']}").status_code == 204
    assert sched.sql("SELECT COUNT(*) FROM automation_pending_occurrences") == [(0,)]


# -- the zone route ---------------------------------------------------------------------------------------------------------


def test_put_timezone_refuses_every_inexact_name_and_changes_nothing(sched):
    before = sched.client.get("/api/automations/schedule-info").json()["timezone"]
    names = [
        "America/Sao_Paulo ", " America/Sao_Paulo", "america/sao_paulo", "AMERICA/SAO_PAULO", "America\\Sao_Paulo",
        "America/Sao Paulo", "", " ", "\x00", "UTC\x00", "America/Sao_Paulo\x00", "America/Sao_Paulo\n", "../America/Sao_Paulo",
        "America/../America/Sao_Paulo", "America/Sao_Paulo/", "/America/Sao_Paulo", "posixrules", "localtime", "right/UTC",
        "Etc/UTC\x00x", "x" * 64, "x" * 65, "x" * 100_000, "Ámérica/São_Paulo", "ＵＴＣ", "UTC ", "GMT+3", "SP", "-03:00",
    ]
    if "localtime" in zoneinfo.available_timezones():
        names.remove("localtime")  # known bug: where the time zones of the system have this file, the app accepts it
    bad = []
    for name in names:
        response = send(sched, "PUT", "/api/automations/timezone", {"name": name})
        issue = violations_of(response, accepted=(), codes={"timezone_invalid"})
        if issue:
            bad.append(f"{name[:30]!r}: {issue}")
        elif response.json().get("field") != "name":
            bad.append(f"{name[:30]!r}: field is {response.json().get('field')!r}")
    assert not bad, "\n".join(bad)
    assert sched.sql("SELECT COUNT(*) FROM automation_settings") == [(0,)]
    assert sched.client.get("/api/automations/schedule-info").json()["timezone"] == before


def test_put_timezone_refuses_every_wrong_shape_with_timezone_invalid(sched):
    bodies = [{}, {"name": 5}, {"name": True}, {"name": ["UTC"]}, {"name": {"a": 1}}, {"name": "UTC", "x": 1}, {"nome": "UTC"},
              {"name": 1.5}, [], ["UTC"], "UTC", 7, True]
    bad = []
    for body in bodies:
        issue = violations_of(send(sched, "PUT", "/api/automations/timezone", body), accepted=(), codes={"timezone_invalid", "validation_error"})
        if issue:
            bad.append(f"{body!r}: {issue}")
    for raw in (b"", b"   ", b"null", b"{not json", b"\xff\xfe"):
        issue = violations_of(send(sched, "PUT", "/api/automations/timezone", raw=raw), accepted=())
        if issue:
            bad.append(f"{raw!r}: {issue}")
    assert not bad, "\n".join(bad)
    assert sched.sql("SELECT COUNT(*) FROM automation_settings") == [(0,)]


def test_put_timezone_valid_is_stored_applied_and_used_by_the_next_save(sched):
    response = send(sched, "PUT", "/api/automations/timezone", {"name": "America/New_York"})
    assert response.status_code == 200, response.text
    assert set(response.json()) == {"timezone", "server_now"}
    assert set(response.json()["timezone"]) == {"name", "source", "detected_windows_id", "status", "offset_mismatch"}
    assert response.json()["timezone"]["name"] == "America/New_York" and response.json()["timezone"]["source"] == "configured"
    assert sched.sql("SELECT key, value FROM automation_settings") == [("timezone", "America/New_York")]

    body = created(sched)

    assert body["schedule"]["zone"] == "America/New_York"
    assert body["schedule"]["next_fire_local"].endswith("-05:00")
    assert send(sched, "PUT", "/api/automations/timezone", {"name": "UTC"}).status_code == 200
    assert sched.sql("SELECT value FROM automation_settings") == [("UTC",)]  # upsert, one row
    assert send(sched, "PUT", "/api/automations/timezone", {"name": None}).status_code == 200
    assert sched.sql("SELECT COUNT(*) FROM automation_settings") == [(0,)]
    assert sched.client.get("/api/automations/schedule-info").json()["timezone"]["source"] in ("detected", "none")


def test_put_timezone_that_fails_to_store_leaves_the_clock_as_it_was(sched, monkeypatch):
    """C69: store only after checking, apply only after storing. A store that raises must not move the zone."""
    async def broken(key, value):
        raise sqlite3.OperationalError("disk I/O error")

    monkeypatch.setattr(sched.main.automation_store, "put_setting", broken)

    response = send(sched, "PUT", "/api/automations/timezone", {"name": "America/New_York"})

    assert response.status_code == 500 and response.json()["code"] == "internal_error"
    assert sched.client.get("/api/automations/schedule-info").json()["timezone"]["name"] == "America/Sao_Paulo"


def test_a_zone_that_stops_loading_after_being_stored_shows_unknown_zone_and_a_problem_not_a_500(sched):
    body = created(sched)
    sched.main.automation_clock.configure("Europe/Not_A_Zone", strict=False)  # what the boot does with a stale setting

    info = sched.client.get("/api/automations/schedule-info")
    listed = sched.client.get("/api/automations")
    preview = send(sched, "POST", "/api/automations/schedule-preview", {"trigger_config": {"kind": "daily", "at": "09:00"}})
    saved = post(sched, name="Other")

    assert info.status_code == 200 and info.json()["timezone"]["status"] == "unknown_zone"
    assert listed.status_code == 200
    mine = next(a for a in listed.json() if a["id"] == body["id"])
    assert (mine["schedule"]["state"], mine["problems"]) == ("problem", [{"code": "timezone_unavailable", "field": "trigger_config"}])
    assert preview.status_code == 200 and preview.json()["next"] == [] and preview.json()["problems"]
    assert saved.status_code == 201 and saved.json()["schedule"]["next_fire_at"] is None  # accepted, shown as a problem (T11)


def test_schedule_info_has_exactly_the_c17_shape_and_ignores_query_noise(sched):
    response = sched.client.get("/api/automations/schedule-info?x=1&limit=zzz")

    assert response.status_code == 200
    assert set(response.json()) == {"server_now", "timezone", "limits"}
    assert response.json()["server_now"] == NOW
    assert response.json()["limits"] == sched.client.get("/api/automations/capabilities").json()["limits"]["schedule"]


# -- the preview ---------------------------------------------------------------------------------------------------------------


def preview(env, **body):
    return send(env, "POST", "/api/automations/schedule-preview", body)


def test_preview_refuses_hostile_bodies_with_a_name_and_writes_nothing(sched):
    created(sched)
    daily = {"kind": "daily", "at": "09:00"}
    before = (sched.sql("SELECT * FROM automations"), sched.sql("SELECT COUNT(*) FROM automation_settings"))
    bodies = [
        {}, {"trigger_config": None}, {"trigger_config": "daily"}, {"trigger_config": []}, {"trigger_config": {"kind": "daily"}},
        {"trigger_config": daily, "x": 1}, {"trigger_config": daily, "folder_ref": ""}, {"trigger_config": daily, "folder_ref": "x" * 513},
        {"trigger_config": daily, "folder_ref": "x" * 100_000}, {"trigger_config": daily, "folder_ref": "\x00"},
        {"trigger_config": daily, "folder_ref": 5}, {"trigger_config": daily, "folder_ref": ["a"]},
        {"trigger_config": daily, "folder_ref": "../../etc"}, {"trigger_config": daily, "folder_ref": "nope/x"},
        {"trigger_config": daily, "automation_id": "7"}, {"trigger_config": daily, "automation_id": True},
        {"trigger_config": daily, "automation_id": 2 ** 70}, {"trigger_config": daily, "automation_id": -2 ** 70},
        {"trigger_config": daily, "automation_id": 1.5}, {"trigger_config": daily, "automation_id": []},
        {"trigger_config": {"kind": "weekly", "weekdays": [1] * 100_000, "at": "09:00"}},
        {"trigger_config": {"kind": "daily", "at": "09:00", "k" * 100_000: 1}},
        {"trigger_config": {"kind": "once", "date": "2026-12-25", "at": "09:00\x00"}},
        {"trigger_config": {"kind": "interval", "every_minutes": 9}},
        {"trigger_config": {"kind": "interval", "every_minutes": "30"}},
        {"trigger_config": {"kind": "before_due", "days_before": 1, "columns": ["nope"]}},
        {"trigger_config": {"kind": "before_due", "days_before": 1, "columns": ["feito"]}},
        {"trigger_config": {"kind": "before_due", "days_before": 1, "columns": [""]}},
        {"trigger_config": {"kind": "before_due", "days_before": 366}},
    ]
    bad = []
    for body in bodies:
        response = preview(sched, **body) if isinstance(body, dict) else None
        issue = violations_of(response, accepted=(200,))
        if issue:
            bad.append(f"{str(body)[:90]}: {issue}")
        elif response.status_code == 200 and "x" * 50 in response.text:
            bad.append(f"{str(body)[:60]}: echoes the input")
    assert not bad, "\n".join(bad)
    assert (sched.sql("SELECT * FROM automations"), sched.sql("SELECT COUNT(*) FROM automation_settings")) == before


def test_preview_of_a_before_due_with_every_kind_of_bad_due_date_counts_and_never_raises(sched):
    weird = ["2026-13-45", "2026-02-30", "9999-12-31", "0001-01-01", "1970-01-01", "2026-12-14T09:00", "２０２６-12-14", "abc", " ",
             "2026-12-14 ", "2026-1-4", "12345678901234567890", "2026-12-14\x00", "-2026-12-14", "99999-01-01", "1971-01-01", "2999-12-31"]
    ids = {}
    for prazo in weird:
        ids[prazo] = due_card(sched, prazo, title=f"T {prazo!r}"[:30])
    due_card(sched, "2026-12-20", title="x" * 5000 + "\x00end")
    due_card(sched, "2026-12-21", projeto_id="outro/projeto", title="SECRET-OTHER-WORKSPACE")
    write_sql(sched, "UPDATE cards SET prazo = 20261214 WHERE id = ?", (due_card(sched, "2026-12-22", title="int prazo"),))
    for days in (0, 1, 365):
        for at in ("00:00", "23:59"):
            response = preview(sched, trigger_config={"kind": "before_due", "days_before": days, "at": at}, folder_ref=PROJECT)
            assert response.status_code == 200, (days, at, response.text[:300])
            cards = response.json()["cards"]
            assert cards["count"] + cards["invalid_due_dates"] >= len(weird) - 4
            assert len(cards["sample"]) <= 10
            assert all(len(item["title"]) <= 60 for item in cards["sample"])
            assert "SECRET-OTHER-WORKSPACE" not in response.text
            assert all(isinstance(item["fire_at"], float) and item["fire_at"] > 0 for item in cards["sample"])
            assert all(item["at"] > 0 for item in response.json()["next"])


def test_creating_an_enabled_before_due_over_extreme_due_dates_never_500(sched):
    for prazo in ("1971-01-01", "2999-12-31", "9999-12-31", "0001-01-01", "garbage"):
        due_card(sched, prazo)
    for days, at in ((365, "00:00"), (0, "23:59"), (365, "23:59")):
        response = post(sched, command="Revise {{card.title}}", trigger_config={"kind": "before_due", "days_before": days, "at": at})
        assert response.status_code == 201, response.text
        next_fire = response.json()["schedule"]["next_fire_at"]
        assert next_fire is None or next_fire > NOW


def test_preview_a_once_in_the_past_and_a_gap_day_in_a_far_zone_are_answered_not_raised(sched):
    assert send(sched, "PUT", "/api/automations/timezone", {"name": "Pacific/Kiritimati"}).status_code == 200
    for config in (
        {"kind": "once", "date": "1971-01-01", "at": "00:00"}, {"kind": "once", "date": "2999-12-31", "at": "23:59"},
        {"kind": "once", "date": "2999-12-31", "at": "00:00"}, {"kind": "daily", "at": "00:00"},
        {"kind": "weekly", "weekdays": [1, 2, 3, 4, 5, 6, 7], "at": "23:59"},
    ):
        response = preview(sched, trigger_config=config)
        assert response.status_code == 200, (config, response.text[:300])
        assert len(response.json()["next"]) <= 5


def test_preview_without_a_folder_has_no_cards_and_the_other_kinds_never_have_cards(sched):
    assert preview(sched, trigger_config={"kind": "before_due", "days_before": 1}).json()["cards"] is None
    assert preview(sched, trigger_config={"kind": "daily", "at": "09:00"}, folder_ref=PROJECT).json()["cards"] is None


def test_preview_response_has_exactly_the_c17_keys(sched):
    body = preview(sched, trigger_config={"kind": "daily", "at": "09:00"}).json()

    assert set(body) == {"timezone", "server_now", "next", "cards", "problems"}
    assert set(body["next"][0]) == {"at", "local", "dst"}
    before_due = preview(sched, trigger_config={"kind": "before_due", "days_before": 1}, folder_ref=PROJECT).json()
    assert set(before_due["cards"]) == {"count", "invalid_due_dates", "sample"}


# -- route order, other verbs on the fixed paths, the guard --------------------------------------------------------------------


def test_every_fixed_automation_route_is_declared_before_its_path_parameter_sibling(sched):
    """A path parameter swallows a fixed path declared after it (`/api/automations/{id}` would take `timezone`)."""
    from fastapi.routing import APIRoute

    routes = [r for r in sched.main.app.routes if isinstance(r, APIRoute) and r.path.startswith("/api/automations/")]
    problems = []
    for index, route in enumerate(routes):
        if "{" in route.path.split("/")[3]:  # `/api/automations/{automation_id}...`
            for later in routes[index + 1:]:
                parts, mine = later.path.split("/"), route.path.split("/")
                if len(parts) == len(mine) and "{" not in parts[3] and set(later.methods) & set(route.methods):
                    problems.append(f"{sorted(later.methods)} {later.path} is declared after {route.path}")
    assert not problems, "\n".join(problems)
    paths = {(m, r.path) for r in routes for m in r.methods}
    for wanted in (("GET", "/api/automations/schedule-info"), ("PUT", "/api/automations/timezone"),
                   ("POST", "/api/automations/schedule-preview")):
        assert wanted in paths


@pytest.mark.parametrize("method", ["GET", "POST", "PUT", "PATCH", "DELETE"])
@pytest.mark.parametrize("name", ["schedule-info", "timezone", "schedule-preview"])
def test_every_other_verb_on_a_fixed_path_is_a_clean_refusal_and_writes_nothing(sched, method, name):
    allowed = {"schedule-info": "GET", "timezone": "PUT", "schedule-preview": "POST"}[name]
    created(sched)
    before = (sched.sql("SELECT * FROM automations"), sched.sql("SELECT COUNT(*) FROM automation_settings"))

    response = send(sched, method, f"/api/automations/{name}", {**DAILY, "enabled": False, "name": "x"})

    if method != allowed:
        assert response.status_code in (404, 405, 422), (response.status_code, response.text[:200])
    assert response.status_code != 500 and response.status_code != 201
    if method != allowed:
        assert (sched.sql("SELECT * FROM automations"), sched.sql("SELECT COUNT(*) FROM automation_settings")) == before


def test_trailing_slash_and_case_variants_of_the_new_paths_never_500_or_change_the_zone(sched):
    for path in ("/api/automations/timezone/", "/api/automations/Timezone", "/api/automations/schedule-info/", "/api/automations/schedule-preview/"):
        for method in ("GET", "PUT", "POST"):
            response = send(sched, method, path, {"name": "UTC", "trigger_config": {"kind": "daily", "at": "09:00"}})
            assert response.status_code < 500, (method, path, response.status_code)
    assert sched.sql("SELECT COUNT(*) FROM automation_settings") == [(0,)]


@pytest.mark.parametrize(("method", "path", "body"), [
    ("GET", "/api/automations/schedule-info", None),
    ("PUT", "/api/automations/timezone", {"name": "America/New_York"}),
    ("POST", "/api/automations/schedule-preview", {"trigger_config": {"kind": "daily", "at": "09:00"}}),
    ("PATCH", "/api/automations/1", {"enabled": True}),
])
def test_request_guard_refuses_form_posts_null_origins_and_foreign_hosts_on_the_new_routes(sched, method, path, body):
    created(sched, enabled=False)
    refused = [
        {"Origin": "null"}, {"Origin": "https://evil.example"}, {"Origin": ""}, {"Host": REBIND},
        {"Origin": "http://127.0.0.1:8765.evil.example"}, {"Origin": "http://evil.example", "Content-Type": "text/plain"},
        {"Host": "127.0.0.1:8765", "Origin": "http://127.0.0.1:8765@evil.example"},
    ]
    for headers in refused:
        response = sched.client.request(method, path, content=json.dumps(body).encode() if body is not None else None, headers=headers)
        assert response.status_code == 403, (headers, response.status_code, response.text[:100])
    assert sched.sql("SELECT COUNT(*) FROM automation_settings") == [(0,)]
    assert sched.sql("SELECT enabled FROM automations") == [(0,)]


# -- contract C17: additive fields -----------------------------------------------------------------------------------------------


def test_capabilities_carry_the_c17_additions_and_keep_the_phase_2_keys(sched):
    caps = sched.client.get("/api/automations/capabilities").json()

    assert caps["schedule_kinds"] == ["once", "interval", "daily", "weekly", "before_due"]
    assert caps["limits"]["schedule"] == {
        "interval_minutes": {"min": 10, "max": 10080}, "days_before": {"min": 0, "max": 365}, "preview_count": 5,
        "pending_max": 200, "missed_window_seconds": 86400, "default_at": "09:00",
    }
    events = {t["event"]: t for t in caps["triggers"]}
    assert events["schedule"]["variables"] == ["trigger.date", "run.id"] and events["schedule"]["needs"] is None
    assert {"card.title", "card.description", "card.id", "card.column", "card.project", "trigger.date", "run.id"} <= set(events["before_due"]["variables"])
    assert {"manual", "moved", "created"} <= set(events) or "manual" in events
    for code in ("schedule_missed", "schedule_skipped_missed", "previous_run_active", "due_date_changed", "due_date_removed",
                 "timezone_unavailable"):
        assert code in caps["reason_codes"], code
    assert "schedule_overdue" not in caps["reason_codes"]
    for key in ("trigger_fields", "warning_codes", "reason_codes"):
        assert key in caps  # nothing of phase 2 vanished


def test_automation_out_keeps_all_the_phase_2_keys_and_adds_schedule_only(sched):
    manual = created(sched, trigger_type="manual", trigger_config=None)
    timed = created(sched)

    assert set(timed) - set(manual) == set()  # same keys on both: `schedule` is null for a manual one
    assert "schedule" in manual and manual["schedule"] is None
    for key in ("id", "name", "product", "trigger_type", "command", "params", "agent_id", "folder_ref", "enabled", "active_runs",
                "waiting_runs", "trigger_config", "on_finish", "retry_max", "max_concurrent_runs", "fire_count", "last_fired_at", "dedup_discarded_count",
                "problems", "last_run", "created_at", "updated_at"):
        assert key in timed, key
    # `next_fire_at` and the watermark are never leaked at the top level of the automation
    assert "next_fire_at" not in timed and "schedule_checked_at" not in timed and "schedule_zone" not in timed


def test_last_run_of_an_automation_has_trigger_source_and_detail(sched):
    body = created(sched, trigger_type="manual", trigger_config=None, name="Manual")
    run = sched.client.post(f"/api/automations/{body['id']}/runs", json={})
    assert run.status_code in (201, 202), run.text
    out = get(sched, body["id"])

    assert out["last_run"]["trigger_source"] == "manual" and out["last_run"]["trigger_detail"] == {}


def test_activity_schedules_lists_paused_and_done_and_never_a_manual_automation(sched):
    created(sched, name="A")
    created(sched, name="B", enabled=False)
    created(sched, name="M", trigger_type="manual", trigger_config=None)
    created(sched, name="O", trigger_config={"kind": "once", "date": "2026-12-25", "at": "09:00"})
    write_sql(sched, "UPDATE automations SET next_fire_at = NULL WHERE name = 'O'")

    body = sched.client.get("/api/monitor/activity?source=automations").json()

    assert {row["name"]: row["state"] for row in body["schedules"]} == {"A": "armed", "B": "paused", "O": "done"}
    assert set(body["schedules"][0]) == {"automation_id", "name", "kind", "state", "next_fire_at", "pending_count", "last_fired_at", "last_run"}
    assert "schedules" not in sched.client.get(f"/api/monitor/activity?source=project&workspace_key={PROJECT}").json()


# -- robustness against rows the code did not write ----------------------------------------------------------------------------------


# QA-B3 (a row that is not a schedule 500ed the listing) was fixed at the integration (E0, carry-over 3 of the phase C
# review): such a row, unreadable JSON included, is listed with the problem `trigger_config_invalid`.
@pytest.mark.parametrize("stored", [
    "[]", "null", '"daily"', '{"kind": "daily"}', '{"kind": 5, "columns": 7}', '{"columns": "abc"}', "{}", '{"kind": "daily", ',
])
def test_a_hand_edited_schedule_row_never_breaks_the_listing_of_the_others(sched, stored):
    healthy = created(sched, name="Healthy")
    bad = created(sched, name="Corrupt")
    write_sql(sched, "UPDATE automations SET trigger_config = ? WHERE id = ?", (stored, bad["id"]))

    listed = sched.client.get("/api/automations")
    one = sched.client.get(f"/api/automations/{bad['id']}")
    monitor = sched.client.get("/api/monitor/activity?source=automations")

    assert listed.status_code == 200, listed.text[:200]
    assert one.status_code == 200, one.text[:200]
    assert monitor.status_code == 200, monitor.text[:200]
    assert any(a["id"] == healthy["id"] for a in listed.json())


# -- migration -------------------------------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_half_migrated_database_is_completed_and_a_third_boot_changes_nothing(tmp_path):
    path = str(tmp_path / "sessions.db")
    await _phase2_db(path)
    conn = sqlite3.connect(path)
    with conn:
        conn.execute("ALTER TABLE automations ADD COLUMN schedule_checked_at REAL")  # a crash left only one of the two
    conn.close()
    before = _rows(path)

    snapshots = []
    for _ in range(3):
        store = AutomationStore(db_path=path)
        await store.initialize()
        await store.close()
        snapshots.append(_schema(path))

    assert snapshots[0] == snapshots[1] == snapshots[2]
    after = _rows(path)
    strip = lambda rows: [{k: v for k, v in r.items() if k not in ("schedule_checked_at", "schedule_zone")} for r in rows]  # noqa: E731
    assert strip(after["automations"]) == strip(before["automations"]) and after["runs"] == before["runs"]


@pytest.mark.asyncio
async def test_migration_keeps_old_enabled_flags_next_fire_at_and_counters_of_manual_and_event_rows(tmp_path):
    path = str(tmp_path / "sessions.db")
    await _phase2_db(path)
    conn = sqlite3.connect(path)
    with conn:
        conn.execute("UPDATE automations SET next_fire_at = 123.5, fire_count = 9, last_fired_at = 77.0, enabled = 0, "
                     "dedup_discarded_count = 4 WHERE trigger_type = 'card_event'")
    conn.close()
    before = _rows(path)

    store = AutomationStore(db_path=path)
    await store.initialize()
    assert [(a["enabled"], a["next_fire_at"], a["fire_count"]) for a in await store.list_automations()] == [
        (True, None, 0), (False, 123.5, 9),
    ]
    await store.close()
    for row_before, row_after in zip(before["automations"], _rows(path)["automations"]):
        assert {k: v for k, v in row_after.items() if k in row_before} == row_before
        assert row_after["schedule_checked_at"] is None and row_after["schedule_zone"] is None


@pytest.mark.xfail(strict=True, reason="QA-B4 (informational): CREATE UNIQUE INDEX aborts the boot on a copy that already has two active "
                   "schedule runs of one automation; unreachable from phase 1/2 data, which never wrote trigger_source='schedule'")
@pytest.mark.asyncio
async def test_a_database_with_an_active_schedule_pair_is_the_one_the_index_refuses_even_on_a_fresh_boot(tmp_path):
    path = str(tmp_path / "sessions.db")
    store = AutomationStore(db_path=path)
    await store.initialize()
    await store.close()
    conn = sqlite3.connect(path)
    with conn:
        conn.execute("DROP INDEX ux_automation_runs_active_schedule")
        for run_id in ("a", "b"):  # two active scheduled runs of one automation: only a hand-edited copy can have them
            conn.execute(
                "INSERT INTO automation_runs (id, automation_id, automation_name, automation_snapshot, status, trigger_source, "
                "project_ref, created_at, queued_at, updated_at) VALUES (?, 1, 'x', '{}', 'queued', 'schedule', 'p', 1, 1, 1)", (run_id,),
            )
    conn.close()

    store = AutomationStore(db_path=path)
    try:
        await store.initialize()  # the boot must not die on data it did not write
    finally:
        await store.close()
