"""`CardStore.move_if_status`: the "move card" step of an automation moves the card only if it is still where the
run found it, decided under the store lock (contract C8, contingency C33)."""
from __future__ import annotations

import pytest
import pytest_asyncio

from app.card_store import CardStore


@pytest_asyncio.fixture
async def store(tmp_path):
    s = CardStore(db_path=str(tmp_path / "cards.db"))
    await s.initialize()
    yield s
    await s.close()


@pytest.fixture
def events(store):
    received = []
    store.add_change_listener(received.append)
    return received


async def _move(store, card_id, *, expected="em_revisao", status="feito", cause="run-1"):
    return await store.move_if_status(
        card_id, expected_status=expected, status=status, ultima_atualizacao_por="automation:run-1", cause=cause,
    )


@pytest.mark.asyncio
async def test_moves_when_in_expected_column(store, events):
    already_done = await store.create(titulo="Done", projeto_id="p", status="feito")
    card_id = await store.create(titulo="T", projeto_id="p", status="em_revisao")
    events.clear()

    assert await _move(store, card_id) == "moved"

    card = await store.get(card_id)
    assert card["status"] == "feito"
    assert card["board_position"] > (await store.get(already_done))["board_position"]  # appended at the end
    assert [(e.kind, e.from_column, e.to_column) for e in events] == [("moved", "em_revisao", "feito")]


@pytest.mark.asyncio
async def test_not_in_column_when_agent_already_moved(store, events):
    card_id = await store.create(titulo="T", projeto_id="p", status="em_revisao")
    await store.update(card_id, status="em_andamento", ultima_atualizacao_por="agente:claude")
    before = await store.get(card_id)
    events.clear()

    assert await _move(store, card_id) == "not_in_column"
    assert await store.get(card_id) == before
    assert events == []


@pytest.mark.asyncio
async def test_gone_when_deleted(store, events):
    card_id = await store.create(titulo="T", projeto_id="p", status="em_revisao")
    await store.soft_delete(card_id)
    events.clear()

    assert await _move(store, card_id) == "gone"
    assert await _move(store, 999) == "gone"
    assert events == []


@pytest.mark.asyncio
async def test_subcard_is_not_in_column(store, events):
    parent = await store.create(titulo="P", projeto_id="p", status="em_revisao")
    sub = await store.create(titulo="S", projeto_id="p", status="em_revisao", parent_id=parent)
    events.clear()

    assert await _move(store, sub) == "not_in_column"
    assert (await store.get(sub))["status"] == "em_revisao"
    assert events == []


@pytest.mark.asyncio
async def test_column_gone_when_destination_deleted(store, events):
    column = await store.create_column("Teste")
    card_id = await store.create(titulo="T", projeto_id="p", status="em_revisao")
    await store.delete_column(column["slug"])
    events.clear()

    assert await _move(store, card_id, status=column["slug"]) == "column_gone"
    assert (await store.get(card_id))["status"] == "em_revisao"
    assert events == []


@pytest.mark.asyncio
async def test_stamps_actor_and_emits_cause(store, events):
    card_id = await store.create(titulo="T", projeto_id="p", status="em_revisao")
    stamped_before = (await store.get(card_id))["atualizado_em"]
    events.clear()

    assert await _move(store, card_id, cause="run-9") == "moved"

    card = await store.get(card_id)
    assert card["ultima_atualizacao_por"] == "automation:run-1"
    assert card["atualizado_em"] >= stamped_before
    [change] = events
    assert (change.cause_run_id, change.actor) == ("run-9", "automation:run-1")


@pytest.mark.asyncio
async def test_same_column_is_a_no_op(store, events):
    card_id = await store.create(titulo="T", projeto_id="p", status="em_revisao")
    before = await store.get(card_id)
    events.clear()

    assert await _move(store, card_id, status="em_revisao") == "moved"
    assert await store.get(card_id) == before
    assert events == []
