"""Card 441: the limit of simultaneous runs of one automation (`max_concurrent_runs`), on top of the global one."""
from __future__ import annotations

import asyncio

import pytest

from app.automation import runner as runner_module
from app.automation.executors.base import Failed, StartError, TurnEnded
from app.automation.models import TriggerContext
from app.automation.runner import AutomationRunner
from tests.test_automation_runner import CARDS, enqueue, make_deps, reaches, rig, status_of, until  # noqa: F401

# Below the 15 s tick: a run that opens within it was woken by the runner, not found by the clock.
SOON = 3.0


async def limit(rig, value, automation_id=None):
    await rig.store.update_automation(automation_id or rig.automation["id"], {"max_concurrent_runs": value})


async def other_automation(rig):
    values = {key: value for key, value in rig.automation.items() if key != "id"}
    return await rig.store.create_automation({**values, "name": "Other", "max_concurrent_runs": None})


async def statuses(rig, *runs):
    return [await status_of(rig, run["id"]) for run in runs]


async def settled(rig, handles):
    await until(lambda: len(rig.executor.handles) == handles, timeout=SOON)
    await asyncio.sleep(0.1)
    assert len(rig.executor.handles) == handles


@pytest.mark.asyncio
async def test_a_full_automation_does_not_hold_the_queue_of_the_others(rig):
    await limit(rig, 1)
    other = await other_automation(rig)
    rig.executor.capacity = False
    a1, a2 = await enqueue(rig, 1), await enqueue(rig, 2)
    b1 = await rig.runner.enqueue(other["id"], TriggerContext(card_id=3))
    rig.executor.capacity = True
    rig.runner.wake()

    await settled(rig, 2)
    assert await statuses(rig, a1, a2, b1) == ["running", "queued", "running"]

    rig.executor.sinks[0](TurnEnded("ok"))
    await reaches(rig, a1["id"], "succeeded")
    await settled(rig, 3)
    assert await status_of(rig, a2["id"]) == "running"


@pytest.mark.asyncio
async def test_without_a_limit_of_its_own_only_the_global_one_applies(rig):
    runs = [await enqueue(rig, n) for n in (1, 2, 3, 4)]

    await settled(rig, 3)
    assert await statuses(rig, *runs) == ["running", "running", "running", "queued"]


@pytest.mark.asyncio
async def test_a_limit_above_the_global_one_is_capped_by_the_global_one(rig):
    await limit(rig, 10)
    runs = [await enqueue(rig, n) for n in (1, 2, 3, 4)]

    await settled(rig, 3)
    assert await statuses(rig, *runs) == ["running", "running", "running", "queued"]


@pytest.mark.asyncio
async def test_changing_the_limit_applies_to_runs_already_queued(rig):
    await limit(rig, 1)
    runs = [await enqueue(rig, n) for n in (1, 2, 3)]
    await settled(rig, 1)

    await limit(rig, 2)
    rig.runner.wake()
    await settled(rig, 2)
    assert await statuses(rig, *runs) == ["running", "running", "queued"]

    await limit(rig, None)
    rig.runner.wake()
    await settled(rig, 3)


@pytest.mark.asyncio
async def test_a_run_waiting_for_a_retry_frees_the_slot_and_retry_now_respects_the_limit(rig):
    await rig.store.update_automation(rig.automation["id"], {"retry_max": 1, "max_concurrent_runs": 1})
    a1, a2 = await enqueue(rig, 1), await enqueue(rig, 2)
    await settled(rig, 1)

    rig.executor.sinks[0](Failed("turn_failed", detail="boom", api_error_status=500))
    await reaches(rig, a1["id"], "waiting_retry")
    await settled(rig, 2)
    assert await status_of(rig, a2["id"]) == "running"

    await rig.runner.retry_now(a1["id"])
    await asyncio.sleep(0.2)
    assert await status_of(rig, a1["id"]) == "queued"

    rig.executor.sinks[1](TurnEnded("ok"))
    await reaches(rig, a2["id"], "succeeded")
    await settled(rig, 3)
    assert await status_of(rig, a1["id"]) == "running"


@pytest.mark.asyncio
async def test_a_run_skipped_when_it_opens_releases_the_slot(rig, monkeypatch):
    await limit(rig, 1)
    rig.executor.capacity = False
    a1, a2 = await enqueue(rig, 1), await enqueue(rig, 2)
    monkeypatch.delitem(CARDS, 1)
    rig.executor.capacity = True
    rig.runner.wake()

    await reaches(rig, a1["id"], "skipped")
    await settled(rig, 1)
    assert await status_of(rig, a2["id"]) == "running"


@pytest.mark.asyncio
async def test_a_run_requeued_for_capacity_releases_the_slot(rig, monkeypatch):
    monkeypatch.setattr(runner_module, "CAPACITY_RETRY_SECONDS", 0.05)
    await limit(rig, 1)
    rig.executor.start_errors = [StartError("capacity", "no slot", retry_later=True)]
    a1 = await enqueue(rig, 1)

    await settled(rig, 1)
    assert await status_of(rig, a1["id"]) == "running"


@pytest.mark.asyncio
async def test_a_running_row_with_no_live_attempt_does_not_hold_the_slot(rig):
    await limit(rig, 1)
    fresh = AutomationRunner(store=rig.store, registry=rig.registry, deps=make_deps(), max_concurrent=0)
    orphan = await fresh.enqueue(rig.automation["id"], TriggerContext(card_id=1))
    await rig.store.update_run(orphan["id"], status="running")

    a2 = await enqueue(rig, 2)

    await settled(rig, 1)
    assert await status_of(rig, a2["id"]) == "running"
