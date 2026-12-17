"""QA probes for the grouped `model_not_allowed` refusal of a time automation (contract C25, CA25-CA27): what must
NOT group (other codes, another automation, a save, a deleted row) and what must keep grouping (a manual run in
between, several days of `before_due`). Same rig and injected clock as `test_automation_schedule_model_off.py`."""
from __future__ import annotations

import pytest
import pytest_asyncio

from app.automation.executors.base import PreflightError
from tests.automation_schedule_rig import SP, local, make_schedule_rig
from tests.test_automation_schedule_model_off import (
    DAY, DUE, EVERY, INTERVAL, MINUTE, NINE, START, blocked, occurrence, service_of, step_to, summary, time_runs,
)

pytestmark = pytest.mark.asyncio


@pytest_asyncio.fixture
async def rig(tmp_path):
    r = await make_schedule_rig(tmp_path, start=START)
    await r.warm_up()
    yield r
    await r.stop()


async def test_each_automation_groups_on_its_own_row(rig):
    first = await rig.schedule(INTERVAL, agent="claude", model="haiku")
    second = await rig.schedule(INTERVAL, agent="claude", model="haiku")
    rig.executor.preflight_error = blocked()
    await step_to(rig, occurrence(3) + 1)

    assert summary(await time_runs(rig, first["id"])) == [("failed", "model_not_allowed", 2)]
    assert summary(await time_runs(rig, second["id"])) == [("failed", "model_not_allowed", 2)]


async def test_another_refusal_between_blocked_occurrences_is_not_absorbed_and_breaks_the_group(rig):
    automation = await rig.schedule(INTERVAL, agent="claude", model="haiku")
    rig.executor.preflight_error = blocked()
    await step_to(rig, occurrence(1) + 1)
    rig.executor.preflight_error = PreflightError("folder_unavailable", "gone")
    await step_to(rig, occurrence(2) + 1)
    rig.executor.preflight_error = blocked()
    await step_to(rig, occurrence(3) + 1)
    await step_to(rig, occurrence(4) + 1)

    assert summary(await time_runs(rig, automation["id"])) == [
        ("failed", "model_not_allowed", 0), ("failed", "folder_unavailable", 0), ("failed", "model_not_allowed", 1),
    ]


async def test_grouped_refusal_does_not_hide_a_new_code_on_the_same_row(rig):
    automation = await rig.schedule(INTERVAL, agent="claude", model="haiku")
    rig.executor.preflight_error = blocked()
    await step_to(rig, occurrence(2) + 1)
    rig.executor.preflight_error = PreflightError("agent_unavailable", "gone")
    await step_to(rig, occurrence(3) + 1)

    runs = await time_runs(rig, automation["id"])
    assert summary(runs) == [("failed", "model_not_allowed", 1), ("failed", "agent_unavailable", 0)]


async def test_deleted_open_row_makes_the_next_refusal_open_a_new_one(rig):
    automation = await rig.schedule(INTERVAL, agent="claude", model="haiku")
    rig.executor.preflight_error = blocked()
    await step_to(rig, occurrence(2) + 1)
    run_id = (await time_runs(rig, automation["id"]))[0]["id"]
    await rig.store._conn.execute("DELETE FROM automation_runs WHERE id = ?", (run_id,))
    await rig.store._conn.commit()
    await step_to(rig, occurrence(3) + 1)

    runs = await time_runs(rig, automation["id"])
    assert summary(runs) == [("failed", "model_not_allowed", 0)]
    assert runs[0]["id"] != run_id


async def test_manual_run_between_blocked_occurrences_does_not_break_the_group(rig):
    """Assumption 2 of the Dev report: the lookup is by `trigger_source = 'schedule'`."""
    automation = await rig.schedule(INTERVAL, agent="claude", model="haiku")
    rig.executor.preflight_error = blocked()
    await step_to(rig, occurrence(1) + 1)
    rig.executor.preflight_error = None
    await service_of(rig).run_now(str(automation["id"]), None)
    await rig.idle()
    await rig.finish_all(rig.executor)
    rig.executor.preflight_error = blocked()
    await step_to(rig, occurrence(3) + 1)

    assert summary(await time_runs(rig, automation["id"])) == [("failed", "model_not_allowed", 2)]


async def test_before_due_across_days_keeps_one_row_for_two_cards(rig):
    first = await rig.card("First", prazo=DUE)
    await rig.card("Second", prazo="2027-01-17")
    automation = await rig.schedule(
        {"kind": "before_due", "days_before": 1, "at": "09:00"}, agent="claude", model="haiku",
    )
    rig.executor.preflight_error = blocked()
    await rig.tick(NINE + 1)
    await rig.tick(NINE + DAY + 1)

    runs = await time_runs(rig, automation["id"])
    assert summary(runs) == [("failed", "model_not_allowed", 1)]
    assert runs[0]["card_id"] == first
    assert (await rig.automation_row(automation["id"]))["fire_count"] == 2


async def test_save_at_the_same_instant_as_the_last_refusal_keeps_grouping(rig):
    """C136 characterisation (a frozen clock): the criterion is `created_at >= saved_at`, so a save in the very same
    instant does not open a row. Real clocks move; the test pins the boundary the Dev chose."""
    automation = await rig.schedule(INTERVAL, agent="claude", model="haiku")
    rig.executor.preflight_error = blocked()
    await step_to(rig, occurrence(1))  # the pass lands exactly on the occurrence: `created_at` == the clock
    row = (await time_runs(rig, automation["id"]))[0]
    assert row["created_at"] == rig.clock.now
    await rig.store.update_automation(automation["id"], {"name": "Same instant"})
    await step_to(rig, occurrence(2) + 1)

    assert summary(await time_runs(rig, automation["id"])) == [("failed", "model_not_allowed", 1)]


async def test_save_changing_the_model_opens_a_new_row_even_when_still_blocked(rig):
    automation = await rig.schedule(INTERVAL, agent="claude", model="haiku")
    rig.executor.preflight_error = blocked()
    await step_to(rig, occurrence(2) + 1)
    rig.clock.advance(1)
    await rig.store.update_automation(automation["id"], {"model": "sonnet"})
    await step_to(rig, occurrence(4) + 1)

    assert summary(await time_runs(rig, automation["id"])) == [
        ("failed", "model_not_allowed", 1), ("failed", "model_not_allowed", 1),
    ]
