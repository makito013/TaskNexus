"""The 5 s wait of an event run and the check when it opens (decision T10, contract C10, CA09): only the state of the
card at the end of the wait counts. Injected clock: nothing here sleeps for the wait."""
from __future__ import annotations

import pytest
import pytest_asyncio

from app.automation.models import TriggerContext
from tests.automation_event_rig import make_rig


@pytest_asyncio.fixture
async def rig(tmp_path):
    r = await make_rig(tmp_path)
    yield r
    await r.stop()


async def queued_by_entering(rig, card_id, column="em_revisao"):
    await rig.move(card_id, column)
    await rig.settle()
    [run] = [r for r in await rig.runs() if r["card_id"] == card_id]
    assert run["status"] == "queued"
    return run


@pytest.mark.asyncio
async def test_no_attempt_opens_before_five_seconds(rig):
    await rig.automation()
    card = await rig.card()
    run = await queued_by_entering(rig, card)
    assert rig.timers and rig.timers[-1] == 5.0  # armed for the moment it becomes due, not the 15 s tick

    await rig.open_due(4.9)
    assert (await rig.store.get_run(run["id"]))["status"] == "queued" and rig.executor.specs == []

    await rig.open_due(0.1)
    opened = await rig.store.get_run(run["id"])
    assert opened["status"] == "running" and opened["started_at"] - opened["queued_at"] >= 5
    assert [spec.run_id for spec in rig.executor.specs] == [run["id"]]


@pytest.mark.asyncio
async def test_card_left_column_skipped(rig):
    await rig.automation()
    card = await rig.card()
    run = await queued_by_entering(rig, card)
    await rig.move(card, "feito")
    await rig.settle()

    await rig.open_due()

    skipped = await rig.store.get_run(run["id"])
    assert (skipped["status"], skipped["failure_kind"]) == ("skipped", "card_left_column")
    assert skipped["ended_at"] is not None and skipped["attempt_count"] == 0
    assert rig.executor.specs == [] and await rig.store.attempts_of(run["id"]) == []
    assert ("run.finished", {"run_id": run["id"], "status": "skipped"}) in rig.published


@pytest.mark.asyncio
async def test_card_deleted_skipped_card_gone(rig):
    await rig.automation()
    card = await rig.card()
    run = await queued_by_entering(rig, card)
    await rig.cards.soft_delete(card)
    await rig.settle()

    await rig.open_due()

    skipped = await rig.store.get_run(run["id"])
    assert (skipped["status"], skipped["failure_kind"]) == ("skipped", "card_gone")
    assert rig.executor.specs == []


@pytest.mark.asyncio
async def test_burst_a_b_a_b_opens_exactly_one_chat(rig):
    automation = await rig.automation()
    card = await rig.card()
    for column in ("em_revisao", "a_fazer", "em_revisao", "a_fazer", "em_revisao"):
        await rig.move(card, column)
    await rig.settle()

    await rig.open_due()

    runs = await rig.runs()
    assert [r["status"] for r in runs] == ["running"]
    assert len(rig.executor.specs) == 1
    assert (await rig.store.get_automation(automation["id"]))["dedup_discarded_count"] == 2


@pytest.mark.asyncio
async def test_left_column_trigger_skipped_if_card_came_back(rig):
    await rig.automation(trigger_config={"event": "left_column", "column": "a_fazer"})
    card = await rig.card()
    run = await queued_by_entering(rig, card, "em_andamento")
    await rig.move(card, "a_fazer")
    await rig.settle()

    await rig.open_due()

    skipped = await rig.store.get_run(run["id"])
    assert (skipped["status"], skipped["failure_kind"]) == ("skipped", "card_left_column")


@pytest.mark.asyncio
async def test_a_left_column_run_opens_when_the_card_went_elsewhere(rig):
    await rig.automation(trigger_config={"event": "left_column", "column": "a_fazer"})
    card = await rig.card()
    run = await queued_by_entering(rig, card, "em_andamento")
    await rig.move(card, "feito")  # still out of a_fazer
    await rig.settle()

    await rig.open_due()

    assert (await rig.store.get_run(run["id"]))["status"] == "running"


@pytest.mark.asyncio
async def test_manual_run_only_checks_existence(rig):
    automation = await rig.automation()  # entered em_revisao, but "Run now" has no column to stay in
    card = await rig.card(status="a_fazer")
    manual = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=card))
    await rig.idle()
    assert (await rig.store.get_run(manual["id"]))["status"] == "running"
    await rig.finish_all()

    rig.executor.capacity = False  # keeps the next one queued while its card is deleted
    gone = await rig.card(title="gone")
    second = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=gone))
    await rig.cards.soft_delete(gone)
    rig.executor.capacity = True
    rig.runner.wake()
    await rig.idle()

    skipped = await rig.store.get_run(second["id"])
    assert (skipped["status"], skipped["failure_kind"]) == ("skipped", "card_gone")


@pytest.mark.asyncio
async def test_skipped_runs_give_their_slot_back(rig):
    """Contingency C39: five runs skipped when they open never hold the three slots; the sixth, valid, opens."""
    await rig.automation()
    cards = [await rig.card(title=f"c{n}") for n in range(6)]
    for card in cards:
        await rig.move(card, "em_revisao")
    await rig.settle()
    for card in cards[:5]:
        await rig.move(card, "feito")
    await rig.settle()

    await rig.open_due()

    by_card = {r["card_id"]: r for r in await rig.runs()}
    assert [by_card[c]["status"] for c in cards[:5]] == ["skipped"] * 5
    assert by_card[cards[5]]["status"] == "running"
    assert [spec.run_id for spec in rig.executor.specs] == [by_card[cards[5]]["id"]]
    assert rig.runner._queues.keys() == {by_card[cards[5]]["id"]}


# -- carry-over of the phase B review: `created` with a column ------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("moved_to,expected", [(None, "running"), ("feito", "skipped")])
async def test_created_in_column_run_checks_the_card_is_still_in_that_column(rig, moved_to, expected):
    """The `created` trigger with a column freezes the column the card was created in (`to_column`): the run opens only
    when the card is still there after the wait; a card created there and moved away is skipped `card_left_column`."""
    automation = await rig.automation(trigger_config={"event": "created", "column": "em_revisao"})
    card = await rig.card(status="em_revisao")
    await rig.settle()
    [run] = await rig.runs(automation["id"])
    assert run["trigger_detail"]["to_column"] == "em_revisao"
    if moved_to:
        await rig.move(card, moved_to)
        await rig.settle()

    await rig.open_due()

    row = await rig.store.get_run(run["id"])
    assert row["status"] == expected
    assert row["failure_kind"] == (None if expected == "running" else "card_left_column")


@pytest.mark.asyncio
async def test_created_without_a_column_opens_wherever_the_card_went(rig):
    automation = await rig.automation(trigger_config={"event": "created"})
    card = await rig.card(status="a_fazer")
    await rig.settle()
    await rig.move(card, "feito")
    await rig.settle()

    await rig.open_due()

    [run] = await rig.runs(automation["id"])
    assert run["status"] == "running"
