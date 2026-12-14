"""Carry-overs of the phase C review, closed at the integration (E0):

1. the memory of the armed "N days before the due date" occurrences (`_armed_due`, QA-C1) starts over when the
   automation is edited, turned back on, restarted on a new zone or deleted, so a fire that falls in the first window
   after it is never dropped in silence;
2. a pass that fails as a whole does not count as a pass: the next good one measures its gap from the last good one;
3. a `trigger_config` that is corrupt in the database stops only its own automation, never the pass of the others.

Same rig as the scheduler suites: a real `CardStore`, a real `AutomationStore`, the real runner, one injected clock."""
from __future__ import annotations

import logging

import pytest
import pytest_asyncio

from app.automation.errors import AutomationError
from app.automation.service import AutomationService
from tests.automation_schedule_rig import SP, local, make_schedule_rig

pytestmark = pytest.mark.asyncio

START = local(SP, 2027, 1, 15, 8, 0)  # a Friday, 08:00 in São Paulo
NINE = local(SP, 2027, 1, 15, 9, 0)
HOUR = 3600.0
DAILY = {"kind": "daily", "at": "09:00"}


def rule(**overrides) -> dict:
    return {"kind": "before_due", "days_before": 1, "at": "09:00", "skip_missed": False, **overrides}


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


async def time_runs(rig, automation_id) -> list[dict]:
    return [run for run in await rig.runs(automation_id) if run["trigger_source"] == "schedule"]


async def write_sql(rig, sql: str, params: tuple = ()) -> None:
    """A hand edit of the database, as the QA suites do it (the code never writes such a row)."""
    await rig.store._conn.execute(sql, params)
    await rig.store._conn.commit()


# -- 1. the armed occurrences start over --------------------------------------------------------------------------


async def test_an_edit_that_brings_a_fire_into_the_next_window_fires_it(rig):
    """The card's fire under the old rule (1 day before) was behind, so it was never armed. Edited at 08:59:50 to
    "0 days before", its fire is 09:00: the first pass after the edit must fire it, not drop it as never armed."""
    card = await rig.card("Card", prazo="2027-01-15")
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)

    rig.clock.now = NINE - 10
    await rig.store.update_automation(
        automation["id"], {"trigger_config": rule(days_before=0)}, {"schedule_checked_at": NINE - 10, "drop_pending": True},
    )
    await rig.tick(NINE + 5)

    assert [run["card_id"] for run in await time_runs(rig, automation["id"])] == [card]


async def test_turning_it_off_and_on_between_two_passes_starts_the_armed_memory_over(rig):
    card = await rig.card("Card", prazo="2027-01-15")
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)

    rig.clock.now = NINE - 10
    await rig.store.update_automation(automation["id"], {"enabled": False}, {"next_fire_at": None, "drop_pending": True})
    await rig.store.update_automation(
        automation["id"], {"enabled": True, "trigger_config": rule(days_before=0)},
        {"schedule_checked_at": NINE - 10, "drop_pending": True},
    )
    await rig.tick(NINE + 5)

    assert [run["card_id"] for run in await time_runs(rig, automation["id"])] == [card]


async def test_a_restart_on_a_new_zone_fires_an_occurrence_the_old_zone_never_armed(rig):
    """A card created at 09:30 in São Paulo with its fire (09:00) already behind is never armed. The zone becomes New
    York: its fire is 09:00 in New York (11:00 in São Paulo), still ahead when the schedule restarts, so it fires."""
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)
    card = await rig.card("Late card", prazo="2027-01-16")
    await rig.tick(NINE + 30 * 60)
    assert await time_runs(rig, automation["id"]) == []

    ny_nine = NINE + 2 * HOUR
    rig.zone_clock.configure("America/New_York")
    rig.clock.now = ny_nine - 10
    await rig.triggers.run_pass(ny_nine - 10)  # only the pass that restarts the schedule on the new zone
    await rig.tick(ny_nine + 5)

    assert [run["card_id"] for run in await time_runs(rig, automation["id"])] == [card]


async def test_a_deleted_automation_leaves_no_armed_memory_behind(rig):
    await rig.card("Card", prazo="2027-01-20")
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)
    assert automation["id"] in rig.triggers._armed_due

    await rig.store.delete_automation(automation["id"])
    await rig.tick(START + 120)

    assert automation["id"] not in rig.triggers._armed_due


async def test_a_pass_without_an_edit_keeps_the_armed_memory_and_still_refuses_a_fire_moved_behind(rig):
    """Counterfactual of the tests above: with no edit, QA-C1 still holds (a due date moved so that the fire is
    already behind is not fired)."""
    card = await rig.card("Card", prazo="2027-01-20")
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)

    rig.clock.now = NINE + 30 * 60
    await rig.cards.update(card, ultima_atualizacao_por="bruno", prazo="2027-01-16")
    await rig.tick()

    assert await time_runs(rig, automation["id"]) == []


# -- 2. a failed pass is not a pass --------------------------------------------------------------------------------


async def _failing_columns(rig):
    async def boom():
        raise RuntimeError("database is locked")

    original = rig.deps.list_columns
    rig.deps.list_columns = boom
    return original


async def test_passes_that_fail_as_a_whole_leave_a_gap_so_the_late_fire_is_missed(rig):
    """The probe of the phase C review (L2): passes fail from 08:59 to 09:09; the first good pass is at 09:11. The last
    good pass ended at 08:58, so 09:00 came due inside a 13 min gap: missed, and `skip_missed` skips it."""
    automation = await rig.schedule({**DAILY, "skip_missed": True})
    await rig.tick(NINE - 120)
    original = await _failing_columns(rig)
    for minute in range(11):
        await rig.tick(NINE - 60 + minute * 60)
    rig.deps.list_columns = original

    await rig.tick(NINE + 11 * 60)

    runs = await time_runs(rig, automation["id"])
    assert [(run["status"], run["failure_kind"], run["trigger_detail"]["missed"]) for run in runs] == [
        ("skipped", "schedule_skipped_missed", True),
    ]


async def test_the_same_passes_without_a_failure_fire_on_time(rig):
    """Counterfactual: the same ticks, all good: 09:00 fires on time (not missed)."""
    automation = await rig.schedule({**DAILY, "skip_missed": True})
    await rig.tick(NINE - 120)
    for minute in range(11):
        await rig.tick(NINE - 60 + minute * 60)

    runs = await time_runs(rig, automation["id"])
    assert [(run["trigger_detail"]["missed"], run["trigger_detail"]["occurrence_at"]) for run in runs] == [(False, NINE)]


async def test_a_failed_first_pass_after_a_boot_is_not_the_first_pass(rig):
    """The first pass of a process fails; the first good one, 10 min later, still sees 09:00 as due before the
    server could evaluate anything: missed."""
    automation = await rig.schedule({**DAILY, "skip_missed": True})
    rig.clock.now = NINE - 300
    original = await _failing_columns(rig)  # before the reboot: the new pump runs a pass of its own at once
    await rig.reboot()
    await rig.tick(NINE - 300)
    rig.deps.list_columns = original

    await rig.tick(NINE + 300)

    runs = await time_runs(rig, automation["id"])
    assert [(run["failure_kind"], run["trigger_detail"]["missed"]) for run in runs] == [("schedule_skipped_missed", True)]


# -- 3. a corrupt trigger_config stops only its own automation ------------------------------------------------------


@pytest.mark.parametrize("stored", ['{"kind": "daily", ', '"daily"', '{"kind": 5, "columns": 7}', "[]"])
async def test_a_corrupt_trigger_config_never_stops_the_pass_of_the_others(rig, stored, caplog):
    healthy = await rig.schedule(DAILY, name="Healthy")
    before_due = await rig.schedule(rule(), name="Due")
    card = await rig.card("Card", prazo="2027-01-16")
    corrupt = await rig.schedule(DAILY, name="Corrupt")
    await write_sql(rig, "UPDATE automations SET trigger_config = ? WHERE id = ?", (stored, corrupt["id"]))

    with caplog.at_level(logging.WARNING, logger="app.automation"):
        await rig.tick(NINE - 30)
        await rig.tick(NINE + 5)
        await rig.tick(NINE + 20)

    assert len(await time_runs(rig, healthy["id"])) == 1
    assert [run["card_id"] for run in await time_runs(rig, before_due["id"])] == [card]
    assert await time_runs(rig, corrupt["id"]) == []
    reports = [record for record in caplog.records if "trigger_config_invalid" in record.getMessage()]
    assert len(reports) == 1 and str(corrupt["id"]) in reports[0].getMessage()  # once, not once per pass
    assert "the pass failed" not in caplog.text


@pytest.mark.parametrize("stored", ['{"kind": "daily", ', '"daily"', '{"kind": 5, "columns": 7}', '{"columns": "abc"}', "[]"])
async def test_a_hand_edited_schedule_is_listed_as_a_problem_that_names_the_config(rig, stored):
    corrupt = await rig.schedule(DAILY, name="Corrupt")
    await write_sql(rig, "UPDATE automations SET trigger_config = ? WHERE id = ?", (stored, corrupt["id"]))

    listed = {item["id"]: item for item in await service_of(rig).list_automations()}[corrupt["id"]]

    assert listed["schedule"]["state"] == "problem"
    assert [problem["code"] for problem in listed["problems"]] == ["trigger_config_invalid"]


# -- QA-E1: any other JSON column that cannot be read also stops only its own automation ---------------------------

NEIGHBOURS = ("params", "on_finish", "allowed_tools")


@pytest.mark.parametrize("column", NEIGHBOURS)
async def test_an_unreadable_neighbour_column_is_reported_once_and_that_automation_never_fires(rig, column, caplog):
    healthy = await rig.schedule(DAILY, name="Healthy")
    corrupt = await rig.schedule(DAILY, name="Corrupt")
    await write_sql(rig, f"UPDATE automations SET {column} = ? WHERE id = ?", ('{"broken": ', corrupt["id"]))

    with caplog.at_level(logging.WARNING, logger="app.automation"):
        await rig.tick(NINE - 30)
        await rig.tick(NINE + 5)
        await rig.tick(NINE + 20)

    assert len(await time_runs(rig, healthy["id"])) == 1
    assert await time_runs(rig, corrupt["id"]) == []
    reports = [record.getMessage() for record in caplog.records if "automation_unreadable" in record.getMessage()]
    assert len(reports) == 1 and column in reports[0] and str(corrupt["id"]) in reports[0]
    assert "the pass failed" not in caplog.text


@pytest.mark.parametrize("column", NEIGHBOURS)
async def test_an_unreadable_neighbour_column_is_listed_as_a_problem_that_names_it(rig, column):
    corrupt = await rig.schedule(DAILY, name="Corrupt")
    healthy = await rig.schedule(DAILY, name="Healthy")
    await write_sql(rig, f"UPDATE automations SET {column} = ? WHERE id = ?", ('{"broken": ', corrupt["id"]))
    service = service_of(rig)

    listed = {item["id"]: item for item in await service.list_automations()}
    one = await service.get_automation(str(corrupt["id"]))

    assert listed[healthy["id"]]["schedule"]["state"] == "armed"
    assert one["schedule"]["state"] == listed[corrupt["id"]]["schedule"]["state"] == "problem"
    assert one["problems"] == [{"code": "automation_unreadable", "field": column}]
    assert isinstance(one["params"], list) and isinstance(one["allowed_tools"], list)
    assert isinstance(one["on_finish"], dict)


@pytest.mark.parametrize("column", NEIGHBOURS)
async def test_a_run_now_of_an_automation_with_an_unreadable_column_is_refused_by_name(rig, column):
    corrupt = await rig.schedule(DAILY, name="Corrupt")
    await write_sql(rig, f"UPDATE automations SET {column} = ? WHERE id = ?", ('{"broken": ', corrupt["id"]))

    with pytest.raises(AutomationError) as refused:
        await service_of(rig).run_now(str(corrupt["id"]), {})

    assert (refused.value.code, refused.value.field, refused.value.status) == ("automation_unreadable", column, 422)
    assert await rig.runs(corrupt["id"]) == []  # refused before a row exists, like any other preflight refusal


# -- the rule of a time run in the API (carry-over 2 of the phase D review) -----------------------------------------


async def test_a_time_run_carries_the_rule_it_fired_under_and_keeps_it_after_an_edit(rig):
    automation = await rig.schedule(DAILY)
    await rig.tick(NINE + 1)
    await rig.finish_all()
    run_id = (await time_runs(rig, automation["id"]))[0]["id"]
    await rig.store.update_automation(automation["id"], {"trigger_config": {**DAILY, "at": "10:00"}})

    out = await service_of(rig).get_run(run_id)

    assert out["trigger_config"] == {"kind": "daily", "at": "09:00", "skip_missed": False}


async def test_a_run_that_is_not_of_a_time_trigger_has_no_trigger_config(rig):
    automation = await rig.schedule(DAILY)
    run = await service_of(rig).run_now(str(automation["id"]), {})

    assert run["trigger_config"] is None
