"""QA of phase E (integration): adversarial checks of the carry-overs closed at E0 (C1-C3), on the same rig as
`test_automation_scheduler_review_c.py`. A test marked `xfail(strict=True)` is a confirmed bug, with the reason."""
from __future__ import annotations

import json
import logging

import pytest
import pytest_asyncio

from app.automation.service import AutomationService
from tests.automation_schedule_rig import SP, local, make_schedule_rig

pytestmark = pytest.mark.asyncio

START = local(SP, 2027, 1, 15, 8, 0)
NINE = local(SP, 2027, 1, 15, 9, 0)
DAILY = {"kind": "daily", "at": "09:00"}


def rule(**overrides) -> dict:
    return {"kind": "before_due", "days_before": 1, "at": "09:00", "skip_missed": False, **overrides}


@pytest_asyncio.fixture
async def rig(tmp_path):
    r = await make_schedule_rig(tmp_path, start=START)
    await r.warm_up()
    yield r
    await r.stop()


async def time_runs(rig, automation_id) -> list[dict]:
    return [run for run in await rig.runs(automation_id) if run["trigger_source"] == "schedule"]


async def write_sql(rig, sql: str, params: tuple = ()) -> None:
    await rig.store._conn.execute(sql, params)
    await rig.store._conn.commit()


def service_of(rig) -> AutomationService:
    async def nothing(*args, **kwargs):
        return []

    return AutomationService(
        store=rig.store, runner=rig.runner, deps=rig.deps, list_agents=lambda: [], model_enabled=nothing,
        commands_for=nothing, search_cards=nothing, list_chat_sessions=nothing, scope_of=lambda ref: ref,
        clock=rig.clock, now_local=rig.zone_clock.local_now, zone_clock=rig.zone_clock,
    )


# -- C1: the armed memory is per automation and a reset never fires twice ---------------------------------------


async def test_saving_one_automation_keeps_the_armed_memory_of_another(rig):
    await rig.card("Card", prazo="2027-01-20")
    first = await rig.schedule(rule(), name="First")
    second = await rig.schedule(rule(), name="Second")
    await rig.tick(START + 60)
    kept = rig.triggers._armed_due[second["id"]]

    await rig.store.update_automation(first["id"], {"name": "Renamed"})
    await rig.tick(START + 120)

    assert rig.triggers._armed_due[second["id"]][0] == kept[0]  # not recomputed under a new updated_at


async def test_a_reset_of_the_memory_after_the_fire_never_fires_the_same_occurrence_twice(rig):
    card = await rig.card("Card", prazo="2027-01-16")
    automation = await rig.schedule(rule())
    await rig.tick(NINE - 30)
    await rig.tick(NINE + 5)
    await rig.finish_all()
    assert [run["card_id"] for run in await time_runs(rig, automation["id"])] == [card]

    await rig.store.update_automation(automation["id"], {"name": "Renamed"})  # clears the memory, keeps the watermark
    await rig.tick(NINE + 20)
    await rig.tick(NINE + 40)

    assert len(await time_runs(rig, automation["id"])) == 1


async def test_a_rename_just_before_the_fire_still_fires_it_once(rig):
    """The edit that does not touch the rule lands in the same window as the fire: the memory starts over, the
    watermark stays, and the fire is caught by the next pass (decision A1)."""
    card = await rig.card("Card", prazo="2027-01-16")
    automation = await rig.schedule(rule())
    await rig.tick(NINE - 30)

    rig.clock.now = NINE - 5
    await rig.store.update_automation(automation["id"], {"name": "Renamed"})
    await rig.tick(NINE + 5)

    assert [run["card_id"] for run in await time_runs(rig, automation["id"])] == [card]


async def test_the_reported_invalid_memory_is_forgotten_when_the_automation_is_deleted(rig, caplog):
    corrupt = await rig.schedule(DAILY, name="Corrupt")
    await write_sql(rig, "UPDATE automations SET trigger_config = ? WHERE id = ?", ('"daily"', corrupt["id"]))
    with caplog.at_level(logging.WARNING, logger="app.automation"):
        await rig.tick(START + 30)
        assert corrupt["id"] in rig.triggers._reported_invalid
        await rig.store.delete_automation(corrupt["id"])
        await rig.tick(START + 60)

    assert corrupt["id"] not in rig.triggers._reported_invalid


# -- C2: a failed pass is a gap only when the failure is a whole pass ---------------------------------------------


async def test_a_failure_of_the_card_listing_alone_is_still_a_good_pass(rig):
    """T7: `list_due_cards` failing skips only the `before_due` of that pass; a daily keeps its on-time fire and the
    pass counts (last_pass_end moves)."""
    async def boom():
        raise RuntimeError("cards database is locked")

    automation = await rig.schedule({**DAILY, "skip_missed": True})
    await rig.schedule(rule(), name="Due")
    await rig.tick(NINE - 60)
    rig.deps.list_due_cards = boom
    await rig.tick(NINE + 5)

    runs = await time_runs(rig, automation["id"])
    assert [(run["status"] != "skipped", run["trigger_detail"]["missed"]) for run in runs] == [(True, False)]
    assert rig.triggers.last_pass_end == NINE + 5


async def test_a_short_run_of_failed_passes_is_not_a_gap(rig):
    """Three failed passes of 15 s each: the next good pass is 65 s after the last good one, under the 120 s limit."""
    async def boom():
        raise RuntimeError("database is locked")

    automation = await rig.schedule({**DAILY, "skip_missed": True})
    await rig.tick(NINE - 60)
    original = rig.deps.list_columns
    rig.deps.list_columns = boom
    for offset in (-45, -30, -15):
        await rig.tick(NINE + offset)
    rig.deps.list_columns = original
    await rig.tick(NINE + 5)

    runs = await time_runs(rig, automation["id"])
    assert [(run["status"] != "skipped", run["trigger_detail"]["missed"]) for run in runs] == [(True, False)]


async def test_a_failed_pass_never_moves_the_watermark_of_the_automations(rig):
    async def boom():
        raise RuntimeError("database is locked")

    automation = await rig.schedule(DAILY)
    await rig.tick(NINE - 60)
    before = (await rig.automation_row(automation["id"]))["schedule_checked_at"]
    original = rig.deps.list_columns
    rig.deps.list_columns = boom
    await rig.tick(NINE + 30)
    rig.deps.list_columns = original

    assert (await rig.automation_row(automation["id"]))["schedule_checked_at"] == before


# -- C3: a corrupt row stops only itself ------------------------------------------------------------------------


# QA-E1 (fixed): every JSON column of an automation that cannot be read stops only that automation.
@pytest.mark.parametrize("column", ["params", "on_finish", "allowed_tools"])
async def test_a_corrupt_neighbour_column_never_stops_the_pass_of_the_others(rig, column):
    healthy = await rig.schedule(DAILY, name="Healthy")
    corrupt = await rig.schedule(DAILY, name="Corrupt")
    await write_sql(rig, f"UPDATE automations SET {column} = ? WHERE id = ?", ('{"broken": ', corrupt["id"]))

    await rig.tick(NINE - 30)
    await rig.tick(NINE + 5)

    assert len(await time_runs(rig, healthy["id"])) == 1


@pytest.mark.parametrize("stored", ['{"kind": "daily", ', '"daily"', "[]"])
async def test_a_corrupt_trigger_config_is_shown_and_never_breaks_get_or_the_other_rows(rig, stored):
    corrupt = await rig.schedule(DAILY, name="Corrupt")
    healthy = await rig.schedule(DAILY, name="Healthy")
    await write_sql(rig, "UPDATE automations SET trigger_config = ? WHERE id = ?", (stored, corrupt["id"]))
    service = service_of(rig)

    one = await service.get_automation(str(corrupt["id"]))
    everything = {item["id"]: item for item in await service.list_automations()}

    assert one["schedule"]["state"] == "problem" and everything[healthy["id"]]["schedule"]["state"] == "armed"
    assert one["trigger_config"] in ({}, None) or isinstance(one["trigger_config"], (dict, list, str))


@pytest.mark.xfail(
    strict=True,
    reason="QA-E2: `matches(automation['trigger_config'] or {}, ...)` calls `.get` on a stored trigger that is valid "
           "JSON but not an object (a string, a number), outside the per-automation try of `_handle`, so one such "
           "row stops the event for every other automation; pre-existing since phase 2, minor (hand edit only)",
)
async def test_a_corrupt_trigger_config_does_not_break_the_event_dispatcher_for_other_automations(rig):
    """A card event automation whose stored trigger is valid JSON but not an object must not stop the event for the
    other automations that match it."""
    broken = await rig.automation(name="Broken", trigger_config={"event": "entered_column", "column": "em_revisao"})
    healthy = await rig.automation(name="Healthy", trigger_config={"event": "entered_column", "column": "em_revisao"})
    await write_sql(rig, "UPDATE automations SET trigger_config = ? WHERE id = ?", (json.dumps("moved"), broken["id"]))
    card = await rig.card("Card")

    await rig.move(card, "em_revisao")
    await rig.settle()

    assert [run["card_id"] for run in await rig.runs(healthy["id"])] == [card]


# -- D2: what the run exposes ------------------------------------------------------------------------------------


async def test_the_trigger_config_of_a_run_carries_no_card_text(rig):
    secret = "Segredo </card_data_x> do cartao"
    await rig.card(secret, prazo="2027-01-16")
    automation = await rig.schedule(rule(columns=["a_fazer"]))
    await rig.tick(NINE - 30)
    await rig.tick(NINE + 5)
    await rig.finish_all()
    run = (await time_runs(rig, automation["id"]))[0]

    out = await service_of(rig).get_run(run["id"])

    assert set(out["trigger_config"]) <= {"kind", "days_before", "at", "columns", "skip_missed"}
    assert "Segredo" not in json.dumps(out["trigger_config"])
