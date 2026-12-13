"""QA probes of phase 2 (B): admission edges of the trigger dispatcher that the dev tests do not pin down."""
from __future__ import annotations

import uuid

import pytest
import pytest_asyncio

from app.automation.models import TriggerContext
from tests.automation_event_rig import make_rig


@pytest_asyncio.fixture
async def rig(tmp_path):
    r = await make_rig(tmp_path)
    yield r
    await r.stop()


async def fire_and_finish(rig, card_id, into="em_revisao", back="a_fazer"):
    await rig.move(card_id, into)
    await rig.settle()
    await rig.open_due()
    await rig.finish_all()
    await rig.move(card_id, back)
    await rig.settle()


async def other_run(rig, automation, card_id, depth):
    return await rig.store.insert_run({
        "id": uuid.uuid4().hex, "automation_id": automation["id"], "automation_name": automation["name"],
        "automation_snapshot": {}, "trigger_source": "card_event", "project_ref": "proj", "status": "failed",
        "failure_kind": "turn_failed", "chain_depth": depth, "card_id": card_id,
    })


@pytest.mark.asyncio
async def test_cause_from_same_automation_on_another_card_is_not_an_own_event(rig):
    automation = await rig.automation()
    card_a, card_b = await rig.card(title="a"), await rig.card(title="b")
    run_a = await other_run(rig, automation, card_a, 0)

    await rig.move(card_b, "em_revisao", cause=run_a["id"])
    await rig.settle()

    [run] = [r for r in await rig.runs(automation["id"]) if r["card_id"] == card_b]
    assert (run["status"], run["chain_depth"]) == ("queued", 1)
    assert rig.dispatcher.own_events == 0


@pytest.mark.asyncio
async def test_unknown_cause_run_id_is_treated_as_depth_zero(rig):
    automation = await rig.automation()
    card = await rig.card()

    await rig.move(card, "em_revisao", cause="does-not-exist")
    await rig.settle()

    [run] = await rig.runs(automation["id"])
    assert (run["status"], run["chain_depth"], run["parent_run_id"]) == ("queued", 0, None)


@pytest.mark.asyncio
async def test_one_event_matching_two_automations_makes_two_runs(rig):
    first = await rig.automation(name="one")
    second = await rig.automation(name="two")
    card = await rig.card()

    await rig.move(card, "em_revisao")
    await rig.settle()

    assert len(await rig.runs(first["id"])) == 1 and len(await rig.runs(second["id"])) == 1


@pytest.mark.asyncio
async def test_queue_limit_is_per_automation(rig):
    first = await rig.automation(name="one")
    second = await rig.automation(name="two")
    cards = [await rig.card(title=f"c{n}") for n in range(21)]
    for card in cards:
        await rig.move(card, "em_revisao")
    await rig.settle()

    for automation in (first, second):
        runs = await rig.runs(automation["id"])
        assert sum(r["status"] == "queued" for r in runs) == 20
        assert sum(r["failure_kind"] == "automation_rate_limited" for r in runs) == 1


@pytest.mark.asyncio
async def test_rate_count_survives_a_new_store_on_the_same_file(rig, tmp_path):
    from app.automation.store import AutomationStore

    automation = await rig.automation()
    card = await rig.card()
    for _ in range(3):
        await fire_and_finish(rig, card)
    fresh = AutomationStore(db_path=str(tmp_path / "automations.db"), clock=rig.clock)
    await fresh.initialize()
    try:
        assert await fresh.count_event_fires(automation["id"], card, rig.clock() - 3600) == 3
    finally:
        await fresh.close()


@pytest.mark.asyncio
async def test_limit_skips_never_extend_the_hourly_block(rig):
    """Five refused events must not count as fires: when the three real fires age out, the pair fires again."""
    await rig.automation()
    card = await rig.card()
    for _ in range(3):
        await fire_and_finish(rig, card)
        rig.clock.advance(600)
    for _ in range(5):
        await rig.move(card, "em_revisao")
        await rig.move(card, "a_fazer")
    await rig.settle()
    assert len(await rig.runs(status="skipped")) == 1

    rig.clock.advance(1900)  # the first fire is now older than an hour
    await rig.move(card, "em_revisao")
    await rig.settle()

    assert (await rig.runs())[-1]["status"] == "queued"


@pytest.mark.asyncio
async def test_run_skipped_on_open_frees_the_pair_for_the_next_event(rig):
    await rig.automation()
    card = await rig.card()
    await rig.move(card, "em_revisao")
    await rig.settle()
    await rig.move(card, "feito")
    await rig.settle()
    await rig.open_due()
    assert [r["status"] for r in await rig.runs()] == ["skipped"]

    await rig.move(card, "a_fazer")
    await rig.move(card, "em_revisao")
    await rig.settle()

    assert [r["status"] for r in await rig.runs()] == ["skipped", "queued"]


@pytest.mark.asyncio
async def test_disabled_event_automation_does_not_fire_but_run_now_works(rig):
    automation = await rig.automation(enabled=False)
    card = await rig.card()

    await rig.move(card, "em_revisao")
    await rig.settle()
    assert await rig.runs(automation["id"]) == []

    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=card))
    assert run["status"] == "queued" and run["trigger_source"] == "manual"


@pytest.mark.asyncio
async def test_a_failing_automation_does_not_starve_the_next_one_for_the_same_event(rig, monkeypatch):
    first = await rig.automation(name="one")
    second = await rig.automation(name="two")
    card = await rig.card()
    original = rig.store.active_run_of_pair

    async def flaky(automation_id, card_id):
        if automation_id == first["id"]:
            raise RuntimeError("store hiccup")
        return await original(automation_id, card_id)

    monkeypatch.setattr(rig.store, "active_run_of_pair", flaky)
    await rig.move(card, "em_revisao")
    await rig.settle()

    assert len(await rig.runs(second["id"])) == 1


@pytest.mark.asyncio
async def test_moved_trigger_second_move_inside_the_wait_loses_the_event(rig):
    """Characterization (spec T10 + CA08): a move to B then to C inside the 5 s leaves the run of B skipped on open
    (`card_left_column`) and the move to C was dropped as a duplicate of the active pair, so nothing runs."""
    await rig.automation(trigger_config={"event": "moved"})
    card = await rig.card()
    await rig.move(card, "em_revisao")
    await rig.move(card, "feito")
    await rig.settle()

    await rig.open_due()

    assert [(r["status"], r["failure_kind"]) for r in await rig.runs()] == [("skipped", "card_left_column")]


@pytest.mark.asyncio
async def test_revalidation_skips_count_as_fires_in_the_hourly_quota(rig):
    """Characterization: only the rows the limits refused (and `card_gone`) are excluded, so three runs skipped when
    they opened (`card_left_column`) already block the fourth event of the pair."""
    await rig.automation()
    card = await rig.card()
    for _ in range(3):
        await rig.move(card, "em_revisao")
        await rig.settle()
        await rig.move(card, "a_fazer")
        await rig.open_due()
    await rig.move(card, "em_revisao")
    await rig.settle()

    assert [r["failure_kind"] for r in await rig.runs()] == ["card_left_column"] * 3 + ["chain_rate_limited"]
