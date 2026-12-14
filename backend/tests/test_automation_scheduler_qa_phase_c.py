"""QA of phase C (the scheduler and the admission of the time triggers): the adversarial cases the dev suites do not
reach. Double fire (zone round trip, DST with an injected zone, a restart in the middle of a pass), the 24 h and the
120 s boundaries, the pending occurrences (cap of 200, deleted/changed card, expiry after a reboot, dropped on
disable), the overlap barrier inside the pass transaction, cancel, retry, `once`, and a due date moved backwards.
Same rig as the dev suites: a real `CardStore`, a real `AutomationStore`, the real runner, one injected clock."""
from __future__ import annotations

import uuid

import pytest
import pytest_asyncio

from app.automation.executors.base import Failed
from app.automation.service import AutomationService
from tests.automation_schedule_rig import NY, SP, local, make_schedule_rig

pytestmark = pytest.mark.asyncio

START = local(SP, 2027, 1, 15, 8, 0)  # a Friday, 08:00 in São Paulo
NINE = local(SP, 2027, 1, 15, 9, 0)
DAY = 86400.0
HOUR = 3600.0
DUE = "2027-01-16"  # "1 day before at 09:00" fires at NINE
DAILY = {"kind": "daily", "at": "09:00"}


def rule(**overrides) -> dict:
    return {"kind": "before_due", "days_before": 1, "at": "09:00", **overrides}


@pytest_asyncio.fixture
async def rig(tmp_path):
    r = await make_schedule_rig(tmp_path, start=START)
    await r.warm_up()
    yield r
    await r.stop()


def service_of(rig) -> AutomationService:
    async def nothing(*args, **kwargs):
        return []

    return AutomationService(
        store=rig.store, runner=rig.runner, deps=rig.deps, list_agents=lambda: [], model_enabled=nothing,
        commands_for=nothing, search_cards=nothing, list_chat_sessions=nothing, scope_of=lambda ref: ref,
        clock=rig.clock, now_local=rig.zone_clock.local_now, zone_clock=rig.zone_clock,
    )


async def time_runs(rig, automation_id, status=None) -> list[dict]:
    return [run for run in await rig.runs(automation_id, status) if run["trigger_source"] == "schedule"]


async def pass_only(rig, at: float) -> None:
    """One pass at `at` and nothing else: what it admits stays `queued` until the test wakes the pump."""
    rig.clock.now = at
    await rig.triggers.run_pass(at)


async def sweep(rig, start: float, end: float, step: float = 60.0) -> None:
    """Passes every `step` seconds (under the 120 s gap), finishing what opened, so a DST crossing is walked."""
    at = start
    while at <= end:
        await rig.tick(at)
        await rig.finish_all()
        at += step


# -- double fire: DST with an injected zone ---------------------------------------------------------------------------


async def test_daily_in_the_spring_forward_gap_fires_once_that_day_and_normally_the_next(tmp_path):
    """New York, 2027-03-14: 02:30 does not exist. The rule fires once on that date (not zero, not twice), and the day
    after at 02:30 again."""
    rig = await make_schedule_rig(tmp_path, zone="America/New_York", start=local(NY, 2027, 3, 14, 0, 30))
    try:
        await rig.warm_up()
        automation = await rig.schedule({"kind": "daily", "at": "02:30"})

        await sweep(rig, local(NY, 2027, 3, 14, 0, 31), local(NY, 2027, 3, 14, 5, 0))

        runs = await time_runs(rig, automation["id"])
        assert len(runs) == 1 and runs[0]["dedupe_key"].endswith(":t:2027-03-14T02:30")
        assert runs[0]["trigger_detail"]["missed"] is False

        await sweep(rig, local(NY, 2027, 3, 15, 2, 28), local(NY, 2027, 3, 15, 2, 33))
        runs = await time_runs(rig, automation["id"])
        assert len(runs) == 2 and runs[1]["trigger_detail"]["occurrence_at"] == local(NY, 2027, 3, 15, 2, 30)
    finally:
        await rig.stop()


async def test_daily_in_the_fall_back_hour_fires_once_though_01_30_happens_twice(tmp_path):
    """New York, 2027-11-07: 01:30 happens twice (EDT then EST). Walking through both: one run, one key."""
    rig = await make_schedule_rig(tmp_path, zone="America/New_York", start=local(NY, 2027, 11, 7, 0, 30))
    try:
        await rig.warm_up()
        automation = await rig.schedule({"kind": "daily", "at": "01:30"})

        await sweep(rig, local(NY, 2027, 11, 7, 0, 31), local(NY, 2027, 11, 7, 0, 31) + 3 * HOUR)

        runs = await time_runs(rig, automation["id"])
        assert len(runs) == 1 and runs[0]["dedupe_key"].endswith(":t:2027-11-07T01:30")
        row = await rig.automation_row(automation["id"])
        assert row["fire_count"] == 1 and row["next_fire_at"] == local(NY, 2027, 11, 8, 1, 30)
    finally:
        await rig.stop()


async def test_fall_back_hour_jumped_over_in_one_pass_still_one_run(tmp_path):
    """A suspend across the ambiguous hour: the window holds both 01:30 instants, the pass fires one."""
    rig = await make_schedule_rig(tmp_path, zone="America/New_York", start=local(NY, 2027, 11, 7, 0, 30))
    try:
        await rig.warm_up()
        automation = await rig.schedule({"kind": "daily", "at": "01:30"})
        await rig.tick(local(NY, 2027, 11, 7, 0, 31))

        rig.clock.now = local(NY, 2027, 11, 7, 0, 31) + 3 * HOUR  # past both 01:30
        await rig.tick()

        runs = await time_runs(rig, automation["id"])
        assert len(runs) == 1 and runs[0]["trigger_detail"]["missed"] is True
        await rig.reboot()
        await rig.tick(rig.clock() + 30)
        assert len(await time_runs(rig, automation["id"])) == 1
    finally:
        await rig.stop()


# -- double fire: the zone there and back -----------------------------------------------------------------------------


async def test_zone_round_trip_before_and_after_the_fire_fires_the_date_once(rig):
    """SP -> NY at 08:00 SP (06:00 NY), the 09:00 NY fire, then back to SP: the local date 2027-01-15 has one run, and
    the 09:00 of São Paulo of that date (the key is the local date and time) never fires it a second time."""
    automation = await rig.schedule(DAILY)
    await rig.tick(START + 60)

    rig.zone_clock.configure("America/New_York")
    await rig.tick(START + 120)
    ny_nine = local(NY, 2027, 1, 15, 9, 0)
    await rig.tick(ny_nine - 10)
    await rig.tick(ny_nine + 1)
    await rig.finish_all()
    assert len(await time_runs(rig, automation["id"])) == 1

    rig.zone_clock.configure("America/Sao_Paulo")  # back at 11:01 SP: the 09:00 SP of the same date already passed
    await rig.tick(ny_nine + 60)
    await rig.tick(ny_nine + HOUR)
    await rig.tick(ny_nine + 3 * HOUR)

    assert len(await time_runs(rig, automation["id"])) == 1
    row = await rig.automation_row(automation["id"])
    assert row["schedule_zone"] == "America/Sao_Paulo" and row["next_fire_at"] == NINE + DAY


async def test_zone_there_and_back_in_one_minute_loses_and_duplicates_nothing(rig):
    automation = await rig.schedule(DAILY)
    await rig.tick(NINE - 30)
    rig.zone_clock.configure("America/New_York")
    await rig.tick(NINE - 20)
    rig.zone_clock.configure("America/Sao_Paulo")
    await rig.tick(NINE - 10)

    await rig.tick(NINE + 1)

    runs = await time_runs(rig, automation["id"])
    assert len(runs) == 1 and runs[0]["trigger_detail"]["occurrence_at"] == NINE


# -- double fire: a restart in the middle of a pass -------------------------------------------------------------------


async def test_crash_in_the_pass_of_five_cards_then_restart_fires_each_card_once(rig, monkeypatch):
    cards = [await rig.card(f"Card {n}", prazo=DUE) for n in range(5)]
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)
    conn = rig.store._conn
    original = conn.execute
    failures: list[str] = []

    def failing_execute(sql, *args, **kwargs):
        if sql.startswith("UPDATE automations SET schedule_checked_at = MAX") and not failures:
            failures.append(sql)
            raise RuntimeError("the process dies before the commit")
        return original(sql, *args, **kwargs)

    monkeypatch.setattr(conn, "execute", failing_execute)
    await rig.triggers.run_pass(NINE + 1)
    assert failures and await rig.runs(automation["id"]) == []

    rig.clock.now = NINE + 20
    await rig.reboot()
    await rig.tick()
    await rig.tick(NINE + 40)

    runs = await time_runs(rig, automation["id"])
    assert sorted(run["card_id"] for run in runs) == sorted(cards)
    assert len({run["dedupe_key"] for run in runs}) == 5


async def test_a_concurrent_time_run_inserted_during_the_pass_makes_a_grouped_overlap_skip_not_a_crash(rig):
    """The overlap barrier inside the transaction: a time run of the same automation lands between the read of the
    overlap and the write (forced here after the real admission). The pass must not raise, must keep one active run and
    must still raise the watermark."""
    automation = await rig.schedule({"kind": "interval", "every_minutes": 10})
    real = rig.triggers._enqueue

    async def racing(automation_row, ctx):
        admission = await real(automation_row, ctx)
        await rig.store.insert_run({
            "id": uuid.uuid4().hex, "automation_id": automation["id"], "automation_name": "x", "automation_snapshot": {},
            "trigger_source": "schedule", "project_ref": "proj", "status": "queued",
        })
        return admission

    rig.triggers._enqueue = racing
    await pass_only(rig, START + 10 * 60 + 1)

    active = [run for run in await time_runs(rig, automation["id"]) if run["status"] in ("queued", "running")]
    assert len(active) == 1
    skipped = await time_runs(rig, automation["id"], "skipped")
    assert [run["failure_kind"] for run in skipped] == ["previous_run_active"]
    assert (await rig.automation_row(automation["id"]))["schedule_checked_at"] == START + 10 * 60 + 1


# -- perdido: the 24 h and the 120 s boundaries -----------------------------------------------------------------------


@pytest.mark.parametrize(("late", "status"), [(DAY, "running"), (DAY + 1, "skipped")])
async def test_boundary_of_exactly_24h_late_still_fires_one_second_more_does_not(rig, late, status):
    automation = await rig.schedule({"kind": "once", "date": "2027-01-15", "at": "09:00"})
    await rig.tick(NINE - HOUR)
    rig.clock.now = NINE + late
    await rig.reboot()
    await rig.tick()

    assert [run["status"] for run in await time_runs(rig, automation["id"])] == [status]


@pytest.mark.parametrize(("gap", "missed"), [(120.0, False), (121.0, True)])
async def test_gap_between_passes_of_exactly_120s_is_not_missed_121s_is(rig, gap, missed):
    automation = await rig.schedule(DAILY)
    await rig.tick(NINE - 60)

    await rig.tick(NINE - 60 + gap)

    runs = await time_runs(rig, automation["id"])
    assert len(runs) == 1 and runs[0]["trigger_detail"]["missed"] is missed


async def test_once_missed_with_skip_missed_is_skipped_and_never_comes_back(rig):
    automation = await rig.schedule({"kind": "once", "date": "2027-01-15", "at": "09:00", "skip_missed": True})
    await rig.tick(NINE - HOUR)
    rig.clock.now = NINE + 3 * HOUR
    await rig.reboot()
    await rig.tick()

    runs = await time_runs(rig, automation["id"])
    assert [(run["status"], run["failure_kind"]) for run in runs] == [("skipped", "schedule_skipped_missed")]
    await rig.reboot()
    await rig.tick(rig.clock() + 5 * DAY)
    assert len(await time_runs(rig, automation["id"])) == 1
    assert (await rig.automation_row(automation["id"]))["next_fire_at"] is None


async def test_weekly_missed_across_a_reboot_fires_once_with_the_latest_week(rig):
    # 2027-01-15 is a Friday: weekly on Fridays at 09:00
    automation = await rig.schedule({"kind": "weekly", "weekdays": [5], "at": "09:00"})
    await rig.tick(NINE - HOUR)

    rig.clock.now = NINE + 15 * DAY  # Fridays 01-15, 01-22 and 01-29 fell in the downtime
    await rig.reboot()
    await rig.tick()

    runs = await time_runs(rig, automation["id"])
    assert len(runs) == 1 and runs[0]["trigger_detail"]["missed_count"] == 2
    assert runs[0]["trigger_detail"]["occurrence_at"] == NINE + 14 * DAY


async def test_interval_one_period_late_after_a_reboot_is_missed_with_count_zero(rig):
    automation = await rig.schedule({"kind": "interval", "every_minutes": 15})
    await rig.tick(START + 60)

    rig.clock.now = START + 900 + 30  # the first occurrence passed while it was down
    await rig.reboot()
    await rig.tick()

    runs = await time_runs(rig, automation["id"])
    assert len(runs) == 1
    assert (runs[0]["trigger_detail"]["missed"], runs[0]["trigger_detail"]["missed_count"]) == (True, 0)
    assert (await rig.automation_row(automation["id"]))["next_fire_at"] == START + 1800


# -- once -> done -----------------------------------------------------------------------------------------------------


async def test_once_fires_one_time_then_stays_done_across_ticks_and_reboots(rig):
    automation = await rig.schedule({"kind": "once", "date": "2027-01-15", "at": "09:00"})
    await rig.tick(NINE + 1)
    await rig.finish_all()

    for _ in range(2):
        await rig.tick(rig.clock() + 10 * DAY)
        await rig.reboot()
    await rig.tick(rig.clock() + 10 * DAY)

    assert len(await time_runs(rig, automation["id"])) == 1
    row = await rig.automation_row(automation["id"])
    assert row["next_fire_at"] is None and row["fire_count"] == 1 and row["enabled"]


# -- cancel and retry of a time run -----------------------------------------------------------------------------------


async def test_cancelling_a_queued_time_run_frees_the_next_occurrence_and_never_refires_the_old_one(rig):
    automation = await rig.schedule({"kind": "interval", "every_minutes": 10})
    await pass_only(rig, START + 10 * 60 + 1)
    queued = (await time_runs(rig, automation["id"], "queued"))[0]

    cancelled = await rig.runner.cancel(queued["id"])
    assert cancelled["status"] == "cancelled"
    await rig.tick(START + 10 * 60 + 30)
    assert len(await time_runs(rig, automation["id"])) == 1  # the same occurrence is not fired again

    await rig.tick(START + 20 * 60 + 1)
    runs = await time_runs(rig, automation["id"])
    assert [run["status"] for run in runs] == ["cancelled", "running"]


async def test_a_failed_time_run_retries_without_a_new_row_and_counts_one_fire(rig):
    automation = await rig.schedule(DAILY, retry_max=1)
    await rig.tick(NINE + 1)
    run = (await time_runs(rig, automation["id"]))[0]
    await rig.finish_with(Failed(kind="nonzero_exit", exit_code=3))
    await rig.until_status(run["id"], "waiting_retry")

    await rig.tick(NINE + HOUR)  # the retry comes due; the pass finds no new occurrence
    await rig.finish_all()

    assert [r["status"] for r in await time_runs(rig, automation["id"])] == ["succeeded"]
    assert len(rig.started()) == 2
    assert (await rig.automation_row(automation["id"]))["fire_count"] == 1


# -- before_due: the card changes -------------------------------------------------------------------------------------


async def test_due_date_moved_earlier_but_still_ahead_fires_at_the_new_time(rig):
    card = await rig.card("Card", prazo="2027-01-20")
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)
    await rig.cards.update(card, ultima_atualizacao_por="bruno", prazo="2027-01-17")
    await rig.tick(START + 75)
    assert (await rig.automation_row(automation["id"]))["next_fire_at"] == NINE + DAY

    await rig.tick(NINE + DAY - 10)
    await rig.tick(NINE + DAY + 1)

    runs = await time_runs(rig, automation["id"])
    assert [(run["card_id"], run["trigger_detail"]["due_date"]) for run in runs] == [(card, "2027-01-17")]


async def test_two_automations_on_the_same_card_each_fire_once(rig):
    card = await rig.card("Card", prazo=DUE)
    first = await rig.schedule(rule())
    second = await rig.schedule(rule())
    await rig.tick(START + 60)

    await rig.tick(NINE + 1)

    assert [r["card_id"] for r in await time_runs(rig, first["id"])] == [card]
    assert [r["card_id"] for r in await time_runs(rig, second["id"])] == [card]


async def test_reenabling_a_before_due_after_its_fire_passed_creates_no_missed(rig):
    await rig.card("Card", prazo=DUE)
    automation = await rig.schedule(rule())
    service = service_of(rig)
    await service.set_enabled(str(automation["id"]), {"enabled": False})
    await rig.tick(NINE + 60)

    rig.clock.now = NINE + 3 * HOUR
    await service.set_enabled(str(automation["id"]), {"enabled": True})
    await rig.tick(NINE + 3 * HOUR + 15)
    await rig.tick(NINE + DAY)

    assert await rig.runs(automation["id"]) == []


async def test_due_date_moved_back_so_that_the_new_fire_is_behind_a_stale_watermark_does_not_fire(rig):
    """RF08: a due date whose new fire already passed "never was armed": no run, not even a late one. The watermark of
    an automation nothing woke for hours is old, so its window holds the new fire. Pass at 08:01, then (idle) the user
    sets the due date at 09:30 so that the fire was at 09:00."""
    card = await rig.card("Card", prazo="2027-01-20")
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)

    rig.clock.now = NINE + 30 * 60
    await rig.cards.update(card, ultima_atualizacao_por="bruno", prazo=DUE)  # fire = 09:00, half an hour ago
    await rig.tick()

    assert await time_runs(rig, automation["id"]) == []


async def test_a_new_card_whose_fire_just_passed_is_not_fired_retroactively(rig):
    """The same hole through a card that appears (the listener wakes the pump after hours of silence)."""
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)

    rig.clock.now = NINE + 30 * 60
    await rig.card("Brand new", prazo=DUE)  # its fire (09:00) was half an hour ago
    await rig.tick()

    assert await time_runs(rig, automation["id"]) == []


# -- before_due: the pending occurrences ------------------------------------------------------------------------------


async def test_real_caps_are_20_in_the_queue_200_pending_and_the_rest_queue_full(rig):
    cards = [await rig.card(f"Card {n}", prazo=DUE) for n in range(232)]
    automation = await rig.schedule(rule())

    await pass_only(rig, NINE + 1)

    assert len(await rig.runs(automation["id"], "queued")) == 20
    assert len(await rig.store.pending_of(automation["id"])) == 200
    skipped = await time_runs(rig, automation["id"], "skipped")
    assert [run["failure_kind"] for run in skipped] == ["queue_full"] * 12
    assert len({run["card_id"] for run in skipped} & set(cards)) == 12


async def test_pending_of_a_card_deleted_or_changed_goes_without_a_row(rig):
    cards = [await rig.card(f"Card {n}", prazo=DUE) for n in range(22)]
    automation = await rig.schedule(rule())
    await pass_only(rig, NINE + 1)
    assert {row["card_id"] for row in await rig.store.pending_of(automation["id"])} == {cards[20], cards[21]}

    await rig.cards.soft_delete(cards[20])
    await rig.cards.update(cards[21], ultima_atualizacao_por="bruno", prazo="2027-01-25")
    await pass_only(rig, NINE + 30)

    assert await rig.store.pending_of(automation["id"]) == []
    assert await time_runs(rig, automation["id"], "skipped") == []
    assert len(await rig.runs(automation["id"])) == 20


async def test_pending_older_than_24h_after_a_reboot_expires_visible_not_fired(rig):
    cards = [await rig.card(f"Card {n}", prazo=DUE) for n in range(21)]
    automation = await rig.schedule(rule())
    await pass_only(rig, NINE + 1)
    assert [row["card_id"] for row in await rig.store.pending_of(automation["id"])] == [cards[20]]

    rig.clock.now = NINE + DAY + 60
    await rig.reboot()
    await rig.tick()

    skipped = await time_runs(rig, automation["id"], "skipped")
    assert [(run["card_id"], run["failure_kind"], run["trigger_detail"]["pending"]) for run in skipped] == [
        (cards[20], "schedule_missed", True),
    ]
    assert await rig.store.pending_of(automation["id"]) == []
    assert all(run["card_id"] != cards[20] or run["status"] == "skipped" for run in await rig.runs(automation["id"]))


async def test_disabling_drops_the_pending_and_turning_back_on_does_not_revive_them(rig):
    for n in range(23):
        await rig.card(f"Card {n}", prazo=DUE)
    automation = await rig.schedule(rule())
    await pass_only(rig, NINE + 1)
    assert len(await rig.store.pending_of(automation["id"])) == 3
    service = service_of(rig)

    await service.set_enabled(str(automation["id"]), {"enabled": False})
    assert await rig.store.pending_of(automation["id"]) == []
    await service.set_enabled(str(automation["id"]), {"enabled": True})
    for _ in range(30):
        await rig.tick(rig.clock() + 15)
        await rig.finish_all()

    assert len(await time_runs(rig, automation["id"])) == 20  # the 20 queued before; the 3 never came back
    assert await rig.store.pending_of(automation["id"]) == []
