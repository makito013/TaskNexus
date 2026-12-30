"""Card 424: `AutomationStore.last_runs_by_card`, the rule that picks the one run a card shows. An active run wins
(`running > queued > waiting_retry`); without one, the run that ended last; `skipped` never counts."""
from __future__ import annotations

import pytest
import pytest_asyncio

from app.automation.store import AutomationStore
from tests.test_cards_automation_runs_endpoint import insert_run

CONTRACT_COLUMNS = {
    "card_id", "id", "automation_id", "automation_name", "status", "created_at", "started_at", "ended_at", "triage",
    "attention_at",
}


@pytest_asyncio.fixture
async def store(tmp_path):
    s = AutomationStore(db_path=str(tmp_path / "a.db"))
    await s.initialize()
    yield s
    await s.close()


def add(store, card_id, status="succeeded", *, created_at, **extra):
    if status in ("queued", "running", "waiting_retry"):
        extra.setdefault("ended_at", None)
    return insert_run(store.db_path, card_id, status=status, created_at=created_at, **extra)


async def shown(store, card_id):
    run = (await store.last_runs_by_card([card_id])).get(card_id)
    return run and run["id"]


@pytest.mark.asyncio
async def test_only_the_contract_columns_and_the_card_id_come_back(store):
    run_id = add(store, 1, "succeeded", created_at=100, triage="done", attention_at=150)

    runs = await store.last_runs_by_card([1])

    assert set(runs) == {1}
    assert set(runs[1]) == CONTRACT_COLUMNS
    assert (runs[1]["id"], runs[1]["triage"], runs[1]["attention_at"], runs[1]["ended_at"]) == (run_id, "done", 150, 160)


@pytest.mark.asyncio
async def test_an_old_active_run_beats_a_newer_ended_one(store):
    active = add(store, 1, "running", created_at=100)
    add(store, 1, "succeeded", created_at=500, automation_id=8)

    assert await shown(store, 1) == active


@pytest.mark.asyncio
async def test_the_ended_run_that_ended_last_wins_not_the_one_created_last(store):
    long_one = add(store, 1, "failed", created_at=100, ended_at=900)
    add(store, 1, "succeeded", created_at=500, ended_at=600)

    assert await shown(store, 1) == long_one


@pytest.mark.asyncio
@pytest.mark.parametrize("winner, loser", [
    ("running", "queued"), ("running", "waiting_retry"), ("queued", "waiting_retry"),
])
async def test_between_active_runs_the_status_decides_whatever_the_age(store, winner, loser):
    first = add(store, 1, winner, created_at=100, automation_id=1)
    add(store, 1, loser, created_at=200, automation_id=2)
    second = add(store, 2, winner, created_at=200, automation_id=1)
    add(store, 2, loser, created_at=100, automation_id=2)

    assert (await shown(store, 1), await shown(store, 2)) == (first, second)


@pytest.mark.asyncio
async def test_the_run_shown_as_active_shows_its_own_result_once_it_ends(store):
    add(store, 1, "succeeded", created_at=200, ended_at=300, automation_id=8)
    active = add(store, 1, "running", created_at=100)
    assert await shown(store, 1) == active

    await store.update_run(active, status="failed", ended_at=400)

    assert await shown(store, 1) == active


@pytest.mark.asyncio
async def test_a_new_run_replaces_the_previous_result(store):
    add(store, 1, "failed", created_at=100)
    assert await shown(store, 1) is not None
    newer = add(store, 1, "succeeded", created_at=300)

    assert await shown(store, 1) == newer


@pytest.mark.asyncio
async def test_a_repeated_refusal_is_placed_by_its_creation_not_by_its_last_repeat(store):
    add(store, 1, "failed", created_at=100, ended_at=900, repeat_count=3)
    later = add(store, 1, "succeeded", created_at=200, ended_at=260)

    assert await shown(store, 1) == later


@pytest.mark.asyncio
async def test_skipped_runs_never_count(store):
    add(store, 1, "skipped", created_at=100)
    success = add(store, 2, "succeeded", created_at=100)
    add(store, 2, "skipped", created_at=500)

    runs = await store.last_runs_by_card([1, 2])

    assert 1 not in runs
    assert runs[2]["id"] == success


@pytest.mark.asyncio
async def test_an_ended_run_without_an_end_date_is_ordered_last(store):
    dated = add(store, 1, "succeeded", created_at=100)
    add(store, 1, "failed", created_at=500, ended_at=None)
    alone = add(store, 2, "failed", created_at=500, ended_at=None)

    assert (await shown(store, 1), await shown(store, 2)) == (dated, alone)


@pytest.mark.asyncio
async def test_ties_go_to_the_newest_creation_and_then_to_the_row_inserted_last(store):
    add(store, 1, "succeeded", created_at=100, ended_at=500)
    newer = add(store, 1, "succeeded", created_at=200, ended_at=500)
    add(store, 2, "succeeded", created_at=100, ended_at=500)
    last_ended = add(store, 2, "failed", created_at=100, ended_at=500)
    add(store, 3, "queued", created_at=100, automation_id=1)
    newer_active = add(store, 3, "queued", created_at=200, automation_id=2)
    add(store, 4, "queued", created_at=100, automation_id=1)
    last_active = add(store, 4, "queued", created_at=100, automation_id=2)

    assert [await shown(store, card) for card in (1, 2, 3, 4)] == [newer, last_ended, newer_active, last_active]


@pytest.mark.asyncio
async def test_an_unknown_status_counts_as_ended(store):
    add(store, 1, "succeeded", created_at=100)
    unknown = add(store, 1, "exploded", created_at=300)

    assert await shown(store, 1) == unknown


@pytest.mark.asyncio
async def test_only_the_requested_cards_come_back(store):
    first = add(store, 1, "running", created_at=100)
    second = add(store, 2, "failed", created_at=100)
    add(store, 3, "running", created_at=100, automation_id=8)
    add(store, 4, "succeeded", created_at=100)
    add(store, None, "running", created_at=100, automation_id=9)

    runs = await store.last_runs_by_card([1, 2, 99])

    assert {card: run["id"] for card, run in runs.items()} == {1: first, 2: second}


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["running", "queued", "waiting_retry", "succeeded"])
async def test_a_parent_and_its_children_never_share_runs(store, status):
    parent, child, other_child = 10, 11, 12
    parent_run = add(store, parent, "failed", created_at=100)
    child_run = add(store, child, status, created_at=500, automation_id=8)

    runs = await store.last_runs_by_card([parent, child, other_child])

    assert {card: run["id"] for card, run in runs.items()} == {parent: parent_run, child: child_run}
    assert set(await store.last_runs_by_card([parent])) == {parent}


@pytest.mark.asyncio
@pytest.mark.parametrize("count, queries", [(0, 0), (1, 2), (50, 2)])
async def test_the_number_of_queries_does_not_grow_with_the_cards(store, monkeypatch, count, queries):
    calls = []
    real_query = store._query

    async def spy(query, params=()):
        calls.append(query)
        return await real_query(query, params)

    monkeypatch.setattr(store, "_query", spy)

    assert await store.last_runs_by_card(list(range(1, count + 1))) == {}

    assert len(calls) == queries
