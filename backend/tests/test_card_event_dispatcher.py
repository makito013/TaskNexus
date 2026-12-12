"""The trigger dispatcher (contract C9, ADR-AUT-14): which card event fires which automation (CA05), the active pair
(CA08), the own event (CA11), the chain limits (CA10), the queue limit (CA13), the visible refusal (rule 7) and the
inbox. Real `CardStore` and `AutomationStore`, the real runner with a fake executor, an injected clock."""
from __future__ import annotations

import uuid

import pytest
import pytest_asyncio

from app.automation.errors import AutomationError
from app.automation.executors.base import PreflightError
from app.automation.models import TriggerContext
from app.automation.triggers import TriggerDispatcher
from tests.automation_event_rig import START, make_rig


@pytest_asyncio.fixture
async def rig(tmp_path):
    r = await make_rig(tmp_path)
    yield r
    await r.stop()


async def fire_and_finish(rig, card_id, into="em_revisao", back="a_fazer"):
    """One fire of an `entered_column` automation that runs to the end, then the card leaves again."""
    await rig.move(card_id, into)
    await rig.settle()
    await rig.open_due()
    await rig.finish_all()
    await rig.move(card_id, back)
    await rig.settle()


async def parent_run(rig, automation, card_id, depth):
    """A finished run of another automation, as the cause of the next card write."""
    return await rig.store.insert_run({
        "id": uuid.uuid4().hex, "automation_id": automation["id"], "automation_name": automation["name"],
        "automation_snapshot": {}, "trigger_source": "card_event", "project_ref": "proj", "status": "failed",
        "failure_kind": "turn_failed", "chain_depth": depth, "card_id": card_id,
    })


# -- CA05: which event fires which automation ---------------------------------------------------------------------


@pytest.mark.asyncio
async def test_created_fires_created_automation(rig):
    automation = await rig.automation(trigger_config={"event": "created"})
    card = await rig.card()
    await rig.settle()

    [run] = await rig.runs()
    assert (run["automation_id"], run["card_id"], run["status"], run["trigger_source"]) == (automation["id"], card, "queued", "card_event")
    assert run["next_attempt_at"] == START + 5 and 5.0 in rig.timers
    assert run["trigger_detail"] == {"event": "created", "from_column": None, "to_column": "a_fazer", "field": None, "cause_run_id": None}
    assert run["chain_depth"] == 0 and run["parent_run_id"] is None and run["dedupe_key"].endswith(f":{automation['id']}")


@pytest.mark.asyncio
async def test_created_in_column_only_matches_that_column(rig):
    await rig.automation(trigger_config={"event": "created", "column": "em_revisao"})
    await rig.card(status="a_fazer")
    await rig.settle()
    assert await rig.runs() == []

    card = await rig.card(status="em_revisao")
    await rig.settle()
    assert [r["card_id"] for r in await rig.runs()] == [card]


@pytest.mark.asyncio
async def test_entered_column_x_not_y(rig):
    await rig.automation(trigger_config={"event": "entered_column", "column": "em_revisao"})
    card = await rig.card()
    await rig.move(card, "em_andamento")
    await rig.settle()
    assert await rig.runs() == []

    await rig.move(card, "em_revisao")
    await rig.settle()
    [run] = await rig.runs()
    assert (run["trigger_detail"]["from_column"], run["trigger_detail"]["to_column"]) == ("em_andamento", "em_revisao")


@pytest.mark.asyncio
async def test_left_column_x(rig):
    await rig.automation(trigger_config={"event": "left_column", "column": "a_fazer"})
    card = await rig.card(status="em_andamento")
    await rig.move(card, "em_revisao")  # left em_andamento, not a_fazer
    await rig.settle()
    assert await rig.runs() == []

    other = await rig.card(status="a_fazer")
    await rig.move(other, "em_andamento")
    await rig.settle()
    assert [r["card_id"] for r in await rig.runs()] == [other]


@pytest.mark.asyncio
async def test_field_changed_priority_not_deadline(rig):
    await rig.automation(trigger_config={"event": "field_changed", "field": "prioridade"})
    card = await rig.card()
    await rig.cards.update(card, prazo="2027-01-31", ultima_atualizacao_por="bruno")
    await rig.settle()
    assert await rig.runs() == []

    await rig.cards.update(card, prioridade="alta", ultima_atualizacao_por="bruno")
    await rig.settle()
    [run] = await rig.runs()
    assert run["trigger_detail"]["event"] == "field_changed" and run["trigger_detail"]["field"] == "prioridade"


@pytest.mark.asyncio
async def test_reorder_same_column_fires_nothing(rig):
    await rig.automation(trigger_config={"event": "moved"})
    first = await rig.card(title="first")
    second = await rig.card(title="second")
    await rig.settle()

    await rig.cards.move_card(first, status="a_fazer", after_id=second, before_id=None, ultima_atualizacao_por="bruno")
    await rig.settle()
    assert await rig.runs() == []


@pytest.mark.asyncio
async def test_disabled_automation_ignored(rig):
    await rig.automation(enabled=False)
    card = await rig.card()
    await rig.move(card, "em_revisao")
    await rig.settle()

    assert await rig.runs() == []


@pytest.mark.asyncio
async def test_other_workspace_card_ignored_without_row(rig):
    automation = await rig.automation()
    card = await rig.card(project="another-workspace/app")
    await rig.move(card, "em_revisao")
    await rig.settle()

    assert await rig.runs() == []
    fresh = await rig.store.get_automation(automation["id"])
    assert (fresh["fire_count"], fresh["dedup_discarded_count"]) == (0, 0)


@pytest.mark.asyncio
async def test_project_moved_to_another_workspace_is_judged_by_the_row_after_the_write(rig):
    await rig.automation(trigger_config={"event": "field_changed", "field": "projeto_id"})
    card = await rig.card()
    await rig.cards.update(card, projeto_id="another-workspace", ultima_atualizacao_por="bruno")
    await rig.settle()

    assert await rig.runs() == []


@pytest.mark.asyncio
async def test_subcard_ignored(rig):
    await rig.automation(trigger_config={"event": "created"})
    parent = await rig.card(title="parent")
    await rig.cards.create(titulo="child", parent_id=parent)
    await rig.settle()

    assert [r["card_id"] for r in await rig.runs()] == [parent]


@pytest.mark.asyncio
async def test_created_directly_in_column_does_not_fire_entered(rig):
    await rig.automation(trigger_config={"event": "entered_column", "column": "em_revisao"})
    await rig.card(status="em_revisao")
    await rig.settle()

    assert await rig.runs() == []


@pytest.mark.asyncio
async def test_a_trigger_column_deleted_after_saving_matches_nothing(rig):
    await rig.automation(trigger_config={"event": "entered_column", "column": "gone"})
    card = await rig.card()
    await rig.move(card, "em_revisao")
    await rig.settle()

    assert await rig.runs() == []


# -- CA08: one active run per (automation, card) --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_active_pair_discards_and_counts(rig):
    automation = await rig.automation()
    card = await rig.card()
    await rig.move(card, "em_revisao")
    await rig.settle()
    await rig.move(card, "a_fazer")
    await rig.move(card, "em_revisao")  # the first run is still queued
    await rig.settle()

    [run] = await rig.runs()
    assert run["status"] == "queued"
    assert (await rig.store.get_automation(automation["id"]))["dedup_discarded_count"] == 1
    # "Run now" on the same pair meets the same index from the other side.
    with pytest.raises(AutomationError) as refused:
        await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=card))
    assert refused.value.code == "run_already_active"


@pytest.mark.asyncio
async def test_an_active_manual_run_makes_the_event_a_discarded_duplicate(rig):
    automation = await rig.automation()
    card = await rig.card()
    manual = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=card))
    await rig.move(card, "em_revisao")
    await rig.settle()

    assert [r["id"] for r in await rig.runs()] == [manual["id"]]
    fresh = await rig.store.get_automation(automation["id"])
    assert (fresh["dedup_discarded_count"], fresh["fire_count"]) == (1, 0)


@pytest.mark.asyncio
async def test_same_event_twice_creates_one_run(rig):
    automation = await rig.automation()
    seen = []
    rig.cards.add_change_listener(seen.append)
    card = await rig.card()
    await rig.move(card, "em_revisao")
    await rig.settle()
    moved = next(change for change in seen if change.kind == "moved")

    rig.dispatcher.on_card_change(moved)  # delivered again
    await rig.settle()

    assert len(await rig.runs()) == 1
    fresh = await rig.store.get_automation(automation["id"])
    assert (fresh["dedup_discarded_count"], fresh["fire_count"]) == (0, 1)


@pytest.mark.asyncio
async def test_other_card_runs_in_parallel(rig):
    await rig.automation()
    first, second = await rig.card(title="a"), await rig.card(title="b")
    await rig.move(first, "em_revisao")
    await rig.move(second, "em_revisao")
    await rig.settle()
    await rig.open_due()

    assert sorted(r["status"] for r in await rig.runs()) == ["running", "running"]
    assert len(rig.executor.specs) == 2


# -- CA11: never fired by its own write ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_own_event_ignored(rig):
    automation = await rig.automation()
    card = await rig.card()
    await rig.move(card, "em_revisao")
    await rig.settle()
    await rig.open_due()
    await rig.finish_all()
    [own] = await rig.runs()

    await rig.move(card, "a_fazer", cause=own["id"])
    await rig.move(card, "em_revisao", cause=own["id"])
    await rig.settle()

    assert [r["id"] for r in await rig.runs()] == [own["id"]]
    assert rig.dispatcher.own_events == 1
    assert (await rig.store.get_automation(automation["id"]))["dedup_discarded_count"] == 0


# -- CA10: chains -------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_depth_counts_parent_plus_one(rig):
    first = await rig.automation(name="first", trigger_config={"event": "entered_column", "column": "em_andamento"})
    second = await rig.automation(name="second")
    card = await rig.card()
    await rig.move(card, "em_andamento")
    await rig.settle()
    [parent] = await rig.runs(first["id"])

    await rig.move(card, "em_revisao", cause=parent["id"])  # the write of the first run
    await rig.settle()

    [child] = await rig.runs(second["id"])
    assert (child["chain_depth"], child["parent_run_id"]) == (1, parent["id"])
    assert child["trigger_detail"]["cause_run_id"] == parent["id"]


@pytest.mark.asyncio
async def test_fourth_link_skipped_chain_depth_exceeded(rig):
    other = await rig.automation(name="other", trigger_config={"event": "created", "column": "feito"})
    automation = await rig.automation()
    third_link, fourth_link = await rig.card(title="3"), await rig.card(title="4")
    depth_one = await parent_run(rig, other, third_link, 1)
    depth_two = await parent_run(rig, other, fourth_link, 2)

    await rig.move(third_link, "em_revisao", cause=depth_one["id"])
    await rig.move(fourth_link, "em_revisao", cause=depth_two["id"])
    await rig.settle()

    by_card = {r["card_id"]: r for r in await rig.runs(automation["id"])}
    assert (by_card[third_link]["status"], by_card[third_link]["chain_depth"]) == ("queued", 2)
    assert (by_card[fourth_link]["status"], by_card[fourth_link]["failure_kind"]) == ("skipped", "chain_depth_exceeded")
    assert by_card[fourth_link]["ended_at"] is not None
    assert (await rig.store.get_automation(automation["id"]))["fire_count"] == 1  # a skip is not a fire


@pytest.mark.asyncio
async def test_fourth_fire_in_hour_skipped_chain_rate_limited(rig):
    automation = await rig.automation()
    card = await rig.card()
    for _ in range(3):
        await fire_and_finish(rig, card)

    await rig.move(card, "em_revisao")
    await rig.settle()

    runs = await rig.runs()
    assert [r["status"] for r in runs] == ["succeeded", "succeeded", "succeeded", "skipped"]
    assert runs[-1]["failure_kind"] == "chain_rate_limited"
    assert (await rig.store.get_automation(automation["id"]))["fire_count"] == 3


@pytest.mark.asyncio
async def test_repeated_skip_is_grouped_with_repeat_count(rig):
    await rig.automation()
    card = await rig.card()
    for _ in range(3):
        await fire_and_finish(rig, card)

    for _ in range(3):
        await rig.move(card, "em_revisao")
        await rig.move(card, "a_fazer")
    await rig.settle()

    skipped = await rig.runs(status="skipped")
    assert len(skipped) == 1 and skipped[0]["repeat_count"] == 2


@pytest.mark.asyncio
async def test_rate_window_reopens_after_an_hour(rig):
    await rig.automation()
    card = await rig.card()
    for _ in range(3):
        await fire_and_finish(rig, card)
    await rig.move(card, "em_revisao")
    await rig.settle()
    await rig.move(card, "a_fazer")
    await rig.settle()

    rig.clock.advance(3601)
    await rig.move(card, "em_revisao")
    await rig.settle()

    assert (await rig.runs())[-1]["status"] == "queued"


@pytest.mark.asyncio
async def test_run_now_does_not_count_in_rate(rig):
    automation = await rig.automation()
    card = await rig.card()
    for _ in range(3):
        await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=card))
        await rig.idle()
        await rig.finish_all()
        rig.clock.advance(1)

    await rig.move(card, "em_revisao")
    await rig.settle()

    runs = await rig.runs()
    assert [r["trigger_source"] for r in runs] == ["manual", "manual", "manual", "card_event"]
    assert runs[-1]["status"] == "queued"


# -- CA13: the queue limit ----------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_burst_of_30_cards_caps_fires_at_20_per_hour(rig):
    automation = await rig.automation()
    cards = [await rig.card(title=f"c{n}") for n in range(30)]
    for card in cards:
        await rig.move(card, "em_revisao")
    await rig.settle()

    runs = await rig.runs(automation["id"])
    queued = [r for r in runs if r["status"] == "queued"]
    skipped = [r for r in runs if r["status"] == "skipped"]
    assert len(queued) == 20 and sorted(r["card_id"] for r in queued) == cards[:20]
    assert len(skipped) == 10 and {r["failure_kind"] for r in skipped} == {"automation_rate_limited"}
    assert sorted(r["card_id"] for r in skipped) == cards[20:]
    assert (await rig.store.get_automation(automation["id"]))["fire_count"] == 20


@pytest.mark.asyncio
async def test_backlog_older_than_an_hour_still_hits_queue_full(rig):
    automation = await rig.automation()
    cards = [await rig.card(title=f"c{n}") for n in range(22)]
    for card in cards[:20]:
        await rig.move(card, "em_revisao")
    await rig.settle()
    rig.clock.advance(3601)  # the 20 queued runs leave the hourly window but still wait
    for card in cards[20:]:
        await rig.move(card, "em_revisao")
    await rig.settle()

    skipped = [r for r in await rig.runs(automation["id"]) if r["status"] == "skipped"]
    assert len(skipped) == 2 and {r["failure_kind"] for r in skipped} == {"queue_full"}


@pytest.mark.asyncio
async def test_21st_distinct_card_in_an_hour_is_automation_rate_limited(rig):
    automation = await rig.automation()
    for n in range(20):
        card = await rig.card(title=f"c{n}")
        await fire_and_finish(rig, card)
    last = await rig.card(title="last")
    await rig.move(last, "em_revisao")
    await rig.settle()

    runs = await rig.runs(automation["id"])
    assert sum(r["status"] == "succeeded" for r in runs) == 20
    [skipped] = [r for r in runs if r["status"] == "skipped"]
    assert (skipped["card_id"], skipped["failure_kind"]) == (last, "automation_rate_limited")
    assert (await rig.store.get_automation(automation["id"]))["fire_count"] == 20


@pytest.mark.asyncio
async def test_fires_outside_the_hour_window_do_not_count_for_the_automation_cap(rig):
    automation = await rig.automation()
    for n in range(20):
        await fire_and_finish(rig, await rig.card(title=f"c{n}"))
    rig.clock.advance(3601)
    fresh = await rig.card(title="fresh")
    await rig.move(fresh, "em_revisao")
    await rig.settle()

    runs = await rig.runs(automation["id"])
    assert not any(r["status"] == "skipped" for r in runs) and runs[-1]["card_id"] == fresh


@pytest.mark.asyncio
async def test_skipped_runs_do_not_count_for_the_automation_cap(rig):
    automation = await rig.automation()
    busy = await rig.card(title="busy")
    for _ in range(3):
        await fire_and_finish(rig, busy)
    await rig.move(busy, "em_revisao")  # the 4th fire of the pair: skipped chain_rate_limited
    await rig.settle()
    for n in range(17):
        await fire_and_finish(rig, await rig.card(title=f"c{n}"))
    await rig.move(busy, "a_fazer")
    await rig.settle()
    last = await rig.card(title="last")
    await rig.move(last, "em_revisao")  # 3 + 17 = 20 real fires; the skip does not count, so this one is the 21st
    await rig.settle()

    runs = await rig.runs(automation["id"])
    assert sum(r["status"] == "succeeded" for r in runs) == 20
    assert {r["failure_kind"] for r in runs if r["status"] == "skipped"} == {"chain_rate_limited", "automation_rate_limited"}
    assert await rig.store.count_automation_event_fires(automation["id"], rig.clock() - 3600) == 20

# -- rule 7: a fire that cannot run is visible ----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_preflight_failure_on_event_is_visible_failed_row(rig):
    automation = await rig.automation()
    rig.executor.preflight_error = PreflightError("cli_not_found", "the CLI is missing")
    card = await rig.card()
    await rig.move(card, "em_revisao")
    await rig.settle()

    [run] = await rig.runs()
    assert (run["status"], run["failure_kind"], run["trigger_source"]) == ("failed", "cli_not_found", "card_event")
    assert run["ended_at"] is not None and await rig.store.attempts_of(run["id"]) == []
    assert ("run.finished", {"run_id": run["id"], "status": "failed"}) in rig.published
    assert (await rig.store.get_automation(automation["id"]))["fire_count"] == 1


@pytest.mark.asyncio
async def test_fire_count_and_last_fired_at_increment(rig):
    automation = await rig.automation()
    first, second = await rig.card(title="a"), await rig.card(title="b")
    await rig.move(first, "em_revisao")
    await rig.settle()
    rig.clock.advance(10)
    await rig.move(second, "em_revisao")
    await rig.settle()

    fresh = await rig.store.get_automation(automation["id"])
    assert (fresh["fire_count"], fresh["last_fired_at"]) == (2, START + 10)


# -- the inbox ----------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_inbox_full_drops_with_counter(rig):
    seen = []
    rig.cards.add_change_listener(seen.append)
    card = await rig.card()
    await rig.move(card, "em_revisao")
    change = seen[-1]
    dispatcher = TriggerDispatcher(store=rig.store, runner=rig.runner, deps=rig.deps, clock=rig.clock, inbox_max=1)

    dispatcher.on_card_change(change)  # not started: nobody would ever take it
    assert dispatcher.dropped == 1
    dispatcher.start()
    for _ in range(3):  # synchronous: the task cannot take one in between
        dispatcher.on_card_change(change)
    assert dispatcher.dropped == 3
    await dispatcher.shutdown()


@pytest.mark.asyncio
async def test_listener_never_raises_into_card_store(rig, monkeypatch):
    await rig.automation()
    original = rig.store.event_automations

    async def broken():
        raise RuntimeError("store down")

    monkeypatch.setattr(rig.store, "event_automations", broken)
    card = await rig.card()
    moved = await rig.cards.update(card, status="em_revisao", ultima_atualizacao_por="bruno")
    await rig.settle()
    assert moved["status"] == "em_revisao" and await rig.runs() == []

    async def exploding(automation, ctx):
        raise RuntimeError("unexpected")

    monkeypatch.setattr(rig.store, "event_automations", original)
    monkeypatch.setattr(rig.runner, "_enqueue_event", exploding)
    other = await rig.card(title="other")
    await rig.move(other, "em_revisao")
    await rig.settle()
    assert await rig.runs() == []

    monkeypatch.undo()
    third = await rig.card(title="third")
    await rig.move(third, "em_revisao")
    await rig.settle()
    assert [r["card_id"] for r in await rig.runs()] == [third]  # the task is still alive
