"""The scheduler of the time triggers with the store, the runner and its pump (contract C16, ADR-AUT-20/21/22/24):
on time and missed fires, the boot after a downtime, the watermark and the logical key, the zone, the overlap rule and
the queue. A real `AutomationStore` and `CardStore` in `tmp_path`, the real runner with fake executors, one injected
clock: nothing waits for a real hour."""
from __future__ import annotations

import uuid

import pytest
import pytest_asyncio

from app.automation.clock import AutomationClock
from app.automation.executors.base import Failed, PreflightError
from app.automation.models import TriggerContext
from app.automation.service import AutomationService
from tests.automation_schedule_rig import NY, SP, local, make_schedule_rig

pytestmark = pytest.mark.asyncio

START = local(SP, 2027, 1, 15, 8, 0)  # a Friday, 08:00 in São Paulo
NINE = local(SP, 2027, 1, 15, 9, 0)
DAY = 86400.0
HOUR = 3600.0
DAILY = {"kind": "daily", "at": "09:00"}


@pytest_asyncio.fixture
async def rig(tmp_path):
    r = await make_schedule_rig(tmp_path, start=START)
    await r.warm_up()
    yield r
    await r.stop()


def service_of(rig) -> AutomationService:
    """The real service over the rig, for the saves that compute a schedule (enable, disable)."""
    async def nothing(*args, **kwargs):
        return []

    return AutomationService(
        store=rig.store, runner=rig.runner, deps=rig.deps, list_agents=lambda: [], model_enabled=nothing,
        commands_for=nothing, search_cards=nothing, list_chat_sessions=nothing, scope_of=lambda ref: ref,
        clock=rig.clock, now_local=rig.zone_clock.local_now, zone_clock=rig.zone_clock,
    )


async def time_runs(rig, automation_id, status=None) -> list[dict]:
    return [run for run in await rig.runs(automation_id, status) if run["trigger_source"] == "schedule"]


# -- CA05, CA28: on time, through the same admission -----------------------------------------------------------------


async def test_daily_0900_opens_exactly_one_run_and_none_before(rig):
    automation = await rig.schedule(DAILY)

    await rig.tick(NINE - 1)
    assert await time_runs(rig, automation["id"]) == []

    await rig.tick(NINE + 0.4)
    await rig.tick(NINE + 20)
    runs = await time_runs(rig, automation["id"])
    assert len(runs) == 1 and runs[0]["status"] == "running"
    run = runs[0]
    assert run["card_id"] is None and run["dedupe_key"] == f"schedule:{automation['id']}:t:2027-01-15T09:00"
    assert run["trigger_detail"] == {
        "kind": "daily", "occurrence_at": NINE, "occurrence_key": run["dedupe_key"], "missed_count": 0,
        "late_seconds": 0.4, "missed": False, "due_date": None, "pending": False,
    }
    spec = rig.started()[0]
    assert spec.extra_env["TN_TRIGGER_DATE"] == "2027-01-15" and spec.extra_env["TN_RUN_ID"] == run["id"]
    row = await rig.automation_row(automation["id"])
    assert row["fire_count"] == 1 and row["last_fired_at"] == NINE + 0.4
    assert row["next_fire_at"] == NINE + DAY and row["schedule_checked_at"] == NINE + 20


async def test_schedule_run_goes_through_same_prepare_and_failed_counts_as_fire(rig):
    """A preflight refusal at fire time is a visible `failed` row with its code, never retried, and it counts as a
    fire (rule 7 of the events, CA28)."""
    automation = await rig.schedule(DAILY, retry_max=3)
    rig.terminal.preflight_error = PreflightError("folder_unavailable", "the folder is gone")

    await rig.tick(NINE + 1)

    runs = await time_runs(rig, automation["id"])
    assert [(run["status"], run["failure_kind"]) for run in runs] == [("failed", "folder_unavailable")]
    assert runs[0]["ended_at"] is not None and runs[0]["next_attempt_at"] is None
    assert rig.started() == [] and (await rig.automation_row(automation["id"]))["fire_count"] == 1


# -- CA06: one transaction, and the key as the second barrier ------------------------------------------------------


async def test_crash_inside_pass_rolls_back_and_next_pass_creates_one(rig, monkeypatch):
    automation = await rig.schedule(DAILY)
    conn = rig.store._conn
    original = conn.execute
    failures = []

    def failing_execute(sql, *args, **kwargs):
        if sql.startswith("UPDATE automations SET schedule_checked_at = MAX") and not failures:
            failures.append(sql)
            raise RuntimeError("power cut in the middle of the pass")
        return original(sql, *args, **kwargs)

    monkeypatch.setattr(conn, "execute", failing_execute)
    await rig.triggers.run_pass(NINE + 1)

    assert failures and await rig.runs(automation["id"]) == []
    assert (await rig.automation_row(automation["id"]))["schedule_checked_at"] == START  # rolled back with the run

    await rig.tick(NINE + 16)
    runs = await rig.runs(automation["id"])
    assert len(runs) == 1 and runs[0]["trigger_detail"]["occurrence_at"] == NINE


async def test_run_inserted_but_watermark_not_advanced_yields_one_run(rig):
    """CA06, the other side: the run of an occurrence exists but the watermark is still behind it (a write of an older
    build, a hand edit): the logical key bars a second run, and the watermark moves on."""
    automation = await rig.schedule(DAILY)
    await rig.tick(NINE + 1)
    assert len(await rig.runs(automation["id"])) == 1
    await rig.store._conn.execute("UPDATE automations SET schedule_checked_at = ? WHERE id = ?", (START, automation["id"]))
    await rig.store._conn.commit()

    await rig.tick(NINE + 16)

    assert len(await rig.runs(automation["id"])) == 1
    assert (await rig.automation_row(automation["id"]))["schedule_checked_at"] == NINE + 16


async def test_integrity_error_of_an_insert_is_caught_and_the_watermark_still_moves(rig, monkeypatch):
    """C55: the key lands between the check and the insert (forced here by blinding the check): SQLite refuses only that
    statement, the pass still writes its watermark, and the next pass does not try again forever."""
    automation = await rig.schedule(DAILY)
    key = f"schedule:{automation['id']}:t:2027-01-15T09:00"
    await rig.store.insert_run({
        "id": uuid.uuid4().hex, "automation_id": automation["id"], "automation_name": "x", "automation_snapshot": {},
        "trigger_source": "schedule", "project_ref": "proj", "status": "failed", "failure_kind": "x", "dedupe_key": key,
    })

    async def never_exists(*args):
        return False

    async def none_exist(keys):
        return set()

    monkeypatch.setattr(rig.store, "_key_exists", never_exists)
    monkeypatch.setattr(rig.store, "existing_dedupe_keys", none_exist)
    await rig.tick(NINE + 1)

    assert len(await rig.runs(automation["id"])) == 1
    row = await rig.automation_row(automation["id"])
    assert row["schedule_checked_at"] == NINE + 1 and row["fire_count"] == 0


# -- CA08: the clock moves back or forward ---------------------------------------------------------------------------


async def test_clock_back_one_hour_creates_nothing_and_never_lowers_watermark(rig):
    automation = await rig.schedule(DAILY)
    await rig.tick(NINE + 1)

    rig.clock.now = NINE - HOUR + 60  # the system clock is set back an hour
    await rig.triggers.run_pass(rig.clock())
    assert (await rig.automation_row(automation["id"]))["schedule_checked_at"] == NINE + 1
    await rig.tick(NINE + 5)  # 09:00 comes "again"

    assert len(await rig.runs(automation["id"])) == 1
    row = await rig.automation_row(automation["id"])
    assert row["schedule_checked_at"] == NINE + 5 and row["next_fire_at"] == NINE + DAY


async def test_clock_forward_one_hour_fires_once(rig):
    automation = await rig.schedule(DAILY)
    await rig.tick(NINE - 30 * 60)

    await rig.tick(NINE + 30 * 60)  # jumps an hour

    runs = await time_runs(rig, automation["id"])
    assert len(runs) == 1
    assert runs[0]["trigger_detail"]["missed"] is True and runs[0]["trigger_detail"]["late_seconds"] == 1800


# -- CA15, CA16, CA17: the boot after a downtime -------------------------------------------------------------------


async def test_missed_3h_fires_once_on_boot(rig):
    automation = await rig.schedule(DAILY)
    await rig.tick(NINE - HOUR)

    rig.clock.now = NINE + 2 * HOUR  # down from 08:00 to 11:00
    await rig.reboot()
    await rig.tick()

    runs = await time_runs(rig, automation["id"])
    assert len(runs) == 1
    detail = runs[0]["trigger_detail"]
    assert (detail["missed"], detail["missed_count"], detail["late_seconds"]) == (True, 0, 2 * HOUR)
    assert rig.started()[0].extra_env["TN_TRIGGER_DATE"] == "2027-01-15"


@pytest.mark.parametrize(("late", "status", "failure"), [
    (24 * HOUR - 60, "running", None),
    (24 * HOUR + 60, "skipped", "schedule_missed"),
])
async def test_once_missed_23h59m_fires_once_and_24h01m_is_skipped_visible(rig, late, status, failure):
    automation = await rig.schedule({"kind": "once", "date": "2027-01-15", "at": "09:00"})
    await rig.tick(NINE - HOUR)

    rig.clock.now = NINE + late
    await rig.reboot()
    await rig.tick()

    runs = await time_runs(rig, automation["id"])
    assert [(run["status"], run["failure_kind"]) for run in runs] == [(status, failure)]
    assert runs[0]["trigger_detail"]["missed"] is True and runs[0]["trigger_detail"]["late_seconds"] == late
    row = await rig.automation_row(automation["id"])
    assert row["next_fire_at"] is None  # a `once` is done either way
    assert row["fire_count"] == (1 if status == "running" else 0)


async def test_daily_down_25h_fires_latest_occurrence_once_with_missed_count(rig):
    """A `daily` down 25 h fires the most recent occurrence (about 1 h late), counting the one it swallowed: the
    latest occurrence of a daily window is never more than 24 h old."""
    automation = await rig.schedule(DAILY)
    await rig.tick(NINE - HOUR)

    rig.clock.now = NINE - HOUR + 25 * HOUR
    await rig.reboot()
    await rig.tick()

    runs = await time_runs(rig, automation["id"])
    assert len(runs) == 1 and runs[0]["status"] == "running"
    detail = runs[0]["trigger_detail"]
    assert detail["occurrence_at"] == NINE + DAY and detail["missed_count"] == 1 and detail["late_seconds"] == 0
    assert rig.started()[0].extra_env["TN_TRIGGER_DATE"] == "2027-01-16"


async def test_interval_15min_40_missed_one_run_with_missed_count(rig):
    automation = await rig.schedule({"kind": "interval", "every_minutes": 15})
    anchor = START + 900

    rig.clock.now = START + 10 * HOUR + 1  # 40 occurrences while down
    await rig.reboot()
    await rig.tick()

    runs = await time_runs(rig, automation["id"])
    assert len(runs) == 1
    detail = runs[0]["trigger_detail"]
    assert detail["missed_count"] == 39 and detail["occurrence_at"] == anchor + 39 * 900
    assert runs[0]["dedupe_key"] == f"schedule:{automation['id']}:i:{int(anchor + 39 * 900)}"
    assert (await rig.automation_row(automation["id"]))["next_fire_at"] == anchor + 40 * 900


async def test_ten_missed_automations_open_at_most_max_concurrent(rig):
    automations = [await rig.schedule(DAILY) for _ in range(10)]
    await rig.tick(NINE - HOUR)

    rig.clock.now = NINE + 3 * HOUR
    await rig.reboot()
    await rig.tick()

    statuses = [run["status"] for a in automations for run in await time_runs(rig, a["id"])]
    assert len(statuses) == 10
    assert statuses.count("running") == 3 and statuses.count("queued") == 7
    assert len(rig.started()) == 3


async def test_second_boot_right_after_duplicates_nothing(rig):
    automations = [await rig.schedule(DAILY) for _ in range(4)]
    await rig.tick(NINE - HOUR)
    rig.clock.now = NINE + 3 * HOUR
    await rig.reboot()
    await rig.tick()

    rig.clock.now += 30
    await rig.reboot()
    await rig.tick()

    for automation in automations:
        assert len(await time_runs(rig, automation["id"])) == 1


# -- CA18, CA02, CA21: "skip missed", turning on and off ----------------------------------------------------------


async def test_skip_missed_marks_skipped_and_advances(rig):
    automation = await rig.schedule({**DAILY, "skip_missed": True})
    await rig.tick(NINE - HOUR)
    rig.clock.now = NINE + 3 * HOUR
    await rig.reboot()
    await rig.tick()

    runs = await time_runs(rig, automation["id"])
    assert [(run["status"], run["failure_kind"]) for run in runs] == [("skipped", "schedule_skipped_missed")]
    assert (await rig.automation_row(automation["id"]))["next_fire_at"] == NINE + DAY

    await rig.tick(NINE + DAY - 10)
    await rig.tick(NINE + DAY + 1)  # the next day on time: it fires whatever the option
    runs = await time_runs(rig, automation["id"])
    assert [run["status"] for run in runs] == ["skipped", "running"]
    assert runs[1]["trigger_detail"]["missed"] is False


async def test_reenable_after_three_days_creates_no_missed(rig):
    automation = await rig.schedule(DAILY)
    service = service_of(rig)
    await service.set_enabled(str(automation["id"]), {"enabled": False})
    for day in range(3):
        await rig.tick(NINE + day * DAY + 60)

    rig.clock.now = NINE + 3 * DAY + 3600
    await service.set_enabled(str(automation["id"]), {"enabled": True})
    await rig.tick(rig.clock.now + 15)

    assert await rig.runs(automation["id"]) == []
    row = await rig.automation_row(automation["id"])
    assert row["next_fire_at"] == NINE + 4 * DAY and row["schedule_checked_at"] == NINE + 3 * DAY + 3615


async def test_enabled_during_shutdown_has_missed_disabled_has_not(rig):
    on = await rig.schedule(DAILY)
    off = await rig.schedule(DAILY)
    await service_of(rig).set_enabled(str(off["id"]), {"enabled": False})
    await rig.tick(NINE - HOUR)

    rig.clock.now = NINE + 3 * HOUR
    await rig.reboot()
    await rig.tick()

    assert len(await time_runs(rig, on["id"])) == 1
    assert await rig.runs(off["id"]) == []


# -- the zone (ADR-AUT-22, CA13, CA14) -----------------------------------------------------------------------------


async def test_boot_applies_configured_zone_before_first_pass(rig):
    """The risk the boot order guards (T12): the schedule was computed on a configured zone that differs from the
    detected one. A boot that applies it before the first pass fires the missed occurrence; one that does not would
    take the change-of-zone path and lose the downtime."""
    rig.zone_clock.configure("America/New_York")
    automation = await rig.schedule(DAILY)
    ny_nine = local(NY, 2027, 1, 15, 9, 0)
    await rig.tick(ny_nine - HOUR)

    rig.clock.now = ny_nine + 3 * HOUR
    rig.zone_clock = AutomationClock(wall=rig.clock, detect=lambda: ("America/Sao_Paulo", None))  # a new process
    rig.zone_clock.configure("America/New_York", strict=False)  # what the lifespan does before the pump starts
    await rig.reboot()
    await rig.tick()

    runs = await time_runs(rig, automation["id"])
    assert len(runs) == 1 and runs[0]["trigger_detail"]["occurrence_at"] == ny_nine


async def test_without_the_configured_zone_the_boot_would_lose_the_downtime(rig):
    """The same boot without the stored zone applied (the order T12 forbids): documented, so the boot test above is
    known to test something."""
    rig.zone_clock.configure("America/New_York")
    automation = await rig.schedule(DAILY)
    ny_nine = local(NY, 2027, 1, 15, 9, 0)
    await rig.tick(ny_nine - HOUR)

    rig.clock.now = ny_nine + 3 * HOUR
    rig.zone_clock = AutomationClock(wall=rig.clock, detect=lambda: ("America/Sao_Paulo", None))
    await rig.reboot()
    await rig.tick()

    assert await rig.runs(automation["id"]) == []


async def test_zone_problem_leaves_watermark_and_zone_untouched(rig):
    automation = await rig.schedule(DAILY)
    rig.detected = None  # the system zone can no longer be told
    rig.zone_clock.configure(None)

    await rig.tick(NINE + 2 * HOUR)

    row = await rig.automation_row(automation["id"])
    assert (row["schedule_checked_at"], row["schedule_zone"]) == (START, "America/Sao_Paulo")
    assert await rig.runs(automation["id"]) == []

    rig.detected = "America/Sao_Paulo"  # back: the same zone, so no "change of zone"; the window is still there
    rig.zone_clock.configure(None)
    await rig.tick(NINE + 2 * HOUR + 15)
    assert len(await time_runs(rig, automation["id"])) == 1


async def test_zone_switch_sp_to_ny_no_missed_no_repeat_at_most_one_extra(rig):
    """CA13 with the server up: 09:00 fired in São Paulo; the zone becomes New York (07:05 there). The schedule starts
    over without a missed occurrence; 09:00 of the same local date does not fire again (its key exists); the next day
    fires at 09:00 New York."""
    automation = await rig.schedule(DAILY)
    await rig.tick(NINE + 1)
    await rig.finish_all()
    rig.clock.now = NINE + 5 * 60

    rig.zone_clock.configure("America/New_York")
    await rig.tick()
    row = await rig.automation_row(automation["id"])
    assert row["schedule_zone"] == "America/New_York"
    assert row["next_fire_at"] == local(NY, 2027, 1, 16, 9, 0)  # 2027-01-15 09:00 already has its run (C60)

    await rig.tick(local(NY, 2027, 1, 15, 9, 0) + 1)
    assert len(await time_runs(rig, automation["id"])) == 1
    await rig.tick(local(NY, 2027, 1, 16, 9, 0) - 10)
    await rig.tick(local(NY, 2027, 1, 16, 9, 0) + 1)
    runs = await time_runs(rig, automation["id"])
    assert len(runs) == 2 and runs[1]["trigger_detail"]["occurrence_at"] == local(NY, 2027, 1, 16, 9, 0)
    assert runs[1]["dedupe_key"].endswith(":t:2027-01-16T09:00")


async def test_zone_switch_between_two_boots(rig):
    automation = await rig.schedule(DAILY)
    await rig.tick(NINE + 1)
    await rig.finish_all()
    rig.clock.now = NINE + 10 * 60
    rig.detected = "America/New_York"  # the machine's zone changed while the server was down
    rig.zone_clock.configure(None)
    await rig.reboot()
    await rig.tick()

    assert len(await rig.runs(automation["id"])) == 1  # no missed, no repeat of 2027-01-15 09:00
    assert (await rig.automation_row(automation["id"]))["schedule_zone"] == "America/New_York"


async def test_wall_kinds_not_scheduled_without_zone_interval_keeps_running(rig):
    rig.detected = None
    rig.zone_clock.configure(None)
    daily = await rig.schedule(DAILY)
    interval = await rig.schedule({"kind": "interval", "every_minutes": 10})

    await rig.tick(START + 10 * 60 + 1)

    assert await rig.runs(daily["id"]) == []
    assert len(await time_runs(rig, interval["id"])) == 1
    assert (await rig.automation_row(interval["id"]))["schedule_zone"] is None


async def test_interval_never_takes_the_change_of_zone_path(rig):
    """C59: an `interval` has no zone; a change of zone neither restarts its chain nor drops its window."""
    automation = await rig.schedule({"kind": "interval", "every_minutes": 10})
    rig.zone_clock.configure("America/New_York")

    await rig.tick(START + 10 * 60 + 1)

    assert len(await time_runs(rig, automation["id"])) == 1
    row = await rig.automation_row(automation["id"])
    assert row["schedule_zone"] is None and row["next_fire_at"] == START + 20 * 60


# -- CA29, CA30, CA32, CA39: overlap and the queue ------------------------------------------------------------------


async def test_overlap_without_card_skips_previous_run_active_grouped(rig):
    automation = await rig.schedule({"kind": "interval", "every_minutes": 10})
    await rig.tick(START + 10 * 60 + 1)  # the first run starts and keeps running

    await rig.tick(START + 20 * 60 + 1)
    await rig.tick(START + 30 * 60 + 1)

    runs = await time_runs(rig, automation["id"])
    assert [(run["status"], run["failure_kind"]) for run in runs] == [("running", None), ("skipped", "previous_run_active")]
    assert runs[1]["repeat_count"] == 1
    assert (await rig.automation_row(automation["id"]))["fire_count"] == 1


async def test_waiting_retry_blocks_next_occurrence(rig):
    automation = await rig.schedule({"kind": "interval", "every_minutes": 10}, retry_max=2)
    await rig.tick(START + 10 * 60 + 1)
    await rig.finish_with(Failed(kind="nonzero_exit", exit_code=3))
    await rig.until_status((await time_runs(rig, automation["id"]))[0]["id"], "waiting_retry")

    # The pass runs before the drain promotes the due retry: the run still waits, and it bars the next occurrence.
    await rig.tick(START + 20 * 60 + 1)

    skipped = await time_runs(rig, automation["id"], "skipped")
    assert [run["failure_kind"] for run in skipped] == ["previous_run_active"]
    assert (await rig.automation_row(automation["id"]))["fire_count"] == 1


async def test_run_now_neither_blocks_nor_is_blocked_by_overlap(rig):
    automation = await rig.schedule({"kind": "interval", "every_minutes": 10})
    manual = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    await rig.idle()
    assert (await rig.store.get_run(manual["id"]))["status"] == "running"

    await rig.tick(START + 10 * 60 + 1)  # a manual run is running: the time run still fires

    assert len(await time_runs(rig, automation["id"], "running")) == 1
    second = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))  # and "Run now" still works
    assert second["status"] == "queued"


async def test_interval_min_for_three_hours_has_no_rate_limited_rows(rig):
    automation = await rig.schedule({"kind": "interval", "every_minutes": 10})
    for step in range(1, 19):
        await rig.tick(START + step * 600 + 1)
        await rig.finish_all()

    runs = await time_runs(rig, automation["id"])
    assert len(runs) == 18 and {run["status"] for run in runs} == {"succeeded"}
    assert (await rig.automation_row(automation["id"]))["fire_count"] == 18


async def test_stuck_queue_recurrence_rows_stay_bounded(rig):
    """CA32/RNF03: the first run stuck `running` for 24 h of clock; every 15 min the next occurrence is barred by the
    overlap rule, grouped per hour: about one row per hour, never one per occurrence."""
    automation = await rig.schedule({"kind": "interval", "every_minutes": 15})
    await rig.tick(START + 900 + 1)
    for step in range(2, 4 * 24 + 2):
        await rig.tick(START + step * 900 + 1)

    skipped = await time_runs(rig, automation["id"], "skipped")
    assert {run["failure_kind"] for run in skipped} == {"previous_run_active"}
    assert len(skipped) <= 25
    assert sum(run["repeat_count"] + 1 for run in skipped) == 4 * 24


async def test_queue_full_without_card_when_backlog_is_20(rig):
    automation = await rig.schedule({"kind": "interval", "every_minutes": 10})
    for _ in range(20):  # 20 waiting runs of another source, not due yet (they never take the overlap)
        await rig.store.insert_run({
            "id": uuid.uuid4().hex, "automation_id": automation["id"], "automation_name": "x",
            "automation_snapshot": {}, "trigger_source": "manual", "project_ref": "proj",
            "next_attempt_at": START + DAY,
        })

    await rig.tick(START + 10 * 60 + 1)

    runs = await time_runs(rig, automation["id"])
    assert [(run["status"], run["failure_kind"]) for run in runs] == [("skipped", "queue_full")]


async def test_arm_wake_uses_min_of_retry_and_next_fire(rig):
    await rig.schedule(DAILY)
    await rig.tick(START + 10)
    rig.timers.clear()

    await rig.runner._arm_wake()
    assert rig.timers == [NINE - (START + 10)]

    other = await rig.schedule({"kind": "interval", "every_minutes": 10}, retry_max=2)
    await rig.tick(START + 10 * 60 + 11)
    await rig.finish_with(Failed(kind="nonzero_exit", exit_code=3))  # waits 60 s for its retry (BACKOFF_SECONDS)
    await rig.until_status((await time_runs(rig, other["id"]))[0]["id"], "waiting_retry")
    await rig.idle()
    rig.timers.clear()
    await rig.runner._arm_wake()
    assert rig.timers[-1] == 60.0  # the retry, before the next fire of the interval (589 s) and of the daily


# -- the transaction of a pass (T6, T7, C53, C54, C56) ---------------------------------------------------------------


async def test_pass_never_touches_updated_at(rig):
    automation = await rig.schedule(DAILY)
    before = (await rig.automation_row(automation["id"]))["updated_at"]

    await rig.tick(NINE + 1)
    await rig.tick(NINE + 20)

    assert (await rig.automation_row(automation["id"]))["updated_at"] == before


async def test_stale_updated_at_makes_pass_a_noop(rig):
    """C53 with the clock frozen: the edit lands in the same tick as the read, and still the pass sees it."""
    automation = await rig.schedule(DAILY)
    read = await rig.automation_row(automation["id"])
    await rig.store.update_automation(automation["id"], {"enabled": False}, {"next_fire_at": None, "drop_pending": True})

    result = await rig.store.apply_schedule_pass(
        automation["id"], expected_updated_at=read["updated_at"],
        runs=[{"id": "r1", "automation_id": automation["id"], "automation_name": "x", "automation_snapshot": {},
               "trigger_source": "schedule", "project_ref": "proj", "dedupe_key": "k1"}],
        skipped=[], pending_upserts=[], pending_deletes=[], checked_at=rig.clock() + 5, next_fire_at=1.0,
        zone="America/Sao_Paulo", group_window_start=0.0,
    )

    assert result.stale is True
    assert await rig.runs(automation["id"]) == []
    row = await rig.automation_row(automation["id"])
    assert row["schedule_checked_at"] == START and row["next_fire_at"] is None


async def test_a_deleted_automation_is_stale_too(rig):
    automation = await rig.schedule(DAILY)
    read = await rig.automation_row(automation["id"])
    await rig.store.delete_automation(automation["id"])

    result = await rig.store.apply_schedule_pass(
        automation["id"], expected_updated_at=read["updated_at"], runs=[], skipped=[], pending_upserts=[],
        pending_deletes=[], checked_at=rig.clock(), next_fire_at=None, zone=None, group_window_start=0.0,
    )
    assert result.stale is True


async def test_one_failing_automation_does_not_stop_others(rig, monkeypatch):
    """T7 with C56: an unexpected error while admitting one automation's occurrence is logged, keeps THAT automation's
    watermark (the next pass tries again, the key prevents a duplicate) and never stops the others."""
    broken = await rig.schedule(DAILY)
    healthy = await rig.schedule(DAILY)
    original = rig.runner.enqueue_schedule
    calls = []

    async def flaky(automation, ctx):
        calls.append(automation["id"])
        if automation["id"] == broken["id"] and calls.count(broken["id"]) == 1:
            raise RuntimeError("database is locked")
        return await original(automation, ctx)

    rig.triggers._enqueue = flaky
    rig.clock.now = NINE + 1
    await rig.triggers.run_pass(rig.clock())  # one pass only (a wake-up of the pump would run a second one)

    assert await rig.runs(broken["id"]) == [] and len(await rig.runs(healthy["id"])) == 1
    assert (await rig.automation_row(broken["id"]))["schedule_checked_at"] == START

    await rig.tick(NINE + 16)
    assert len(await rig.runs(broken["id"])) == 1 and len(await rig.runs(healthy["id"])) == 1


async def test_a_broken_stored_config_is_isolated(rig, caplog):
    broken = await rig.schedule(DAILY)
    healthy = await rig.schedule(DAILY)
    await rig.store._conn.execute("UPDATE automations SET trigger_config = '{\"kind\": 5}' WHERE id = ?", (broken["id"],))
    await rig.store._conn.commit()

    await rig.tick(NINE + 1)

    assert len(await rig.runs(healthy["id"])) == 1
    # Since the integration (E0) a stored config that is not a schedule is named as such, once per save.
    assert f"automation {broken['id']}: its stored trigger_config is not a schedule (trigger_config_invalid)" in caplog.text


async def test_watermark_advances_on_empty_pass(rig):
    automation = await rig.schedule(DAILY)

    await rig.tick(START + 60)

    row = await rig.automation_row(automation["id"])
    assert row["schedule_checked_at"] == START + 60 and row["next_fire_at"] == NINE


async def test_the_pump_runs_the_pass_before_the_queue(rig):
    """The pass lives in the pump (C64): a wake-up alone fires a due occurrence and opens it in the same wake-up."""
    automation = await rig.schedule(DAILY)
    rig.clock.now = NINE + 1

    rig.runner.wake()
    await rig.idle()
    for _ in range(100):
        if rig.started():
            break
        await rig.idle()

    assert len(await time_runs(rig, automation["id"], "running")) == 1


async def test_a_pass_that_fails_as_a_whole_never_skips_the_drain(rig, monkeypatch):
    automation = await rig.schedule({"kind": "interval", "every_minutes": 10})

    async def locked():
        raise RuntimeError("database is locked")

    monkeypatch.setattr(rig.store, "schedule_automations", locked)
    manual = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    await rig.idle()

    assert (await rig.store.get_run(manual["id"]))["status"] == "running"


async def test_cancel_of_a_running_run_without_a_live_attempt_ends_cancelled(rig):
    """Decision A5: a `running` run with no attempt alive (its final write failed) is cancelled at once, and the overlap
    it held on its time automation is released."""
    automation = await rig.schedule({"kind": "interval", "every_minutes": 10})
    run_id = uuid.uuid4().hex
    await rig.store.insert_run({
        "id": run_id, "automation_id": automation["id"], "automation_name": "x", "automation_snapshot": {},
        "trigger_source": "schedule", "project_ref": "proj",
    })
    await rig.store.update_run(run_id, status="running")

    result = await rig.runner.cancel(run_id)

    assert (result["status"], result["failure_kind"]) == ("cancelled", "user_cancelled")
    await rig.tick(START + 10 * 60 + 1)
    assert len(await time_runs(rig, automation["id"], "running")) == 1


async def test_cancel_of_a_live_running_run_still_waits_for_its_executor(rig):
    automation = await rig.schedule({"kind": "interval", "every_minutes": 10})
    await rig.tick(START + 10 * 60 + 1)
    run = (await time_runs(rig, automation["id"]))[0]

    result = await rig.runner.cancel(run["id"])

    assert result["status"] == "running" and result["cancel_requested_at"] is not None
    await rig.idle()
    for _ in range(50):
        if (await rig.store.get_run(run["id"]))["status"] == "cancelled":
            break
        await rig.idle()
    assert (await rig.store.get_run(run["id"]))["status"] == "cancelled"
    assert rig.terminal.handles[0].cancelled == ["user"]

