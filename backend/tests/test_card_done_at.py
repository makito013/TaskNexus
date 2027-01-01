"""`cards.done_at`: when a card entered the done column. Kept by triggers, so every path that writes `status` counts."""
from __future__ import annotations

import sqlite3
import time

import pytest
import pytest_asyncio

from app.card_store import CardStore

OLD = 1_000.0


@pytest_asyncio.fixture
async def store(tmp_path):
    card_store = CardStore(db_path=str(tmp_path / "cards.db"))
    await card_store.initialize()
    yield card_store
    await card_store.close()


async def _done_at(store: CardStore, card_id: int) -> float | None:
    async with store._conn.execute("SELECT done_at FROM cards WHERE id = ?", (card_id,)) as cursor:
        (value,) = await cursor.fetchone()
    return value


async def _age(store: CardStore, card_id: int) -> None:
    """Puts the date in the past, so a restarted count is visible without waiting."""
    await store._conn.execute("UPDATE cards SET done_at = ? WHERE id = ?", (OLD, card_id))
    await store._conn.commit()


async def _create(store: CardStore, status: str = "a_fazer", **kwargs) -> int:
    if "parent_id" not in kwargs:
        kwargs["projeto_id"] = "acme/site"
    return await store.create("Card", status=status, **kwargs)


def _assert_now(value: float | None) -> None:
    assert value is not None
    assert abs(value - time.time()) < 60


@pytest.mark.asyncio
async def test_card_created_in_the_done_column_is_dated(store):
    card_id = await _create(store, "feito")
    _assert_now(await _done_at(store, card_id))
    # The trigger must not disturb what `create` reads from its own INSERT.
    assert (await store.get(card_id))["status"] == "feito"
    subcard_id = await _create(store, "feito", parent_id=card_id)
    _assert_now(await _done_at(store, subcard_id))


@pytest.mark.asyncio
async def test_card_created_in_another_column_has_no_date(store):
    assert await _done_at(store, await _create(store)) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["update", "move_card", "move_if_status"])
async def test_every_status_write_dates_and_clears(store, path):
    card_id = await _create(store)

    async def move(origin: str, destination: str) -> None:
        if path == "update":
            await store.update(card_id, ultima_atualizacao_por="bruno", status=destination)
        elif path == "move_card":
            await store.move_card(card_id, status=destination, ultima_atualizacao_por="bruno")
        else:
            result = await store.move_if_status(
                card_id, expected_status=origin, status=destination, ultima_atualizacao_por="automacao", cause=None,
            )
            assert result == "moved"

    await move("a_fazer", "feito")
    _assert_now(await _done_at(store, card_id))
    await _age(store, card_id)

    await move("feito", "em_andamento")
    assert await _done_at(store, card_id) is None

    await move("em_andamento", "feito")
    _assert_now(await _done_at(store, card_id))


@pytest.mark.asyncio
async def test_edits_inside_the_done_column_do_not_restart_the_count(store):
    card_id = await _create(store, "feito")
    neighbour = await _create(store, "feito")
    [question] = await store.add_questions(card_id, ["Pode?"], "agente:claude")
    await _age(store, card_id)

    # The form sends the whole card, `status` included.
    await store.update(card_id, ultima_atualizacao_por="bruno", titulo="Outro", status="feito")
    await store.move_card(card_id, status="feito", after_id=neighbour, ultima_atualizacao_por="bruno")
    await store.answer_question(card_id, question["id"], "Sim")

    assert await _done_at(store, card_id) == OLD


@pytest.mark.asyncio
async def test_restart_does_not_change_the_date(tmp_path):
    db_path = str(tmp_path / "cards.db")
    first = CardStore(db_path=db_path)
    await first.initialize()
    card_id = await _create(first, "feito")
    await _age(first, card_id)
    await first.close()

    second = CardStore(db_path=db_path)
    await second.initialize()
    try:
        assert await _done_at(second, card_id) == OLD
    finally:
        await second.close()


@pytest.mark.asyncio
async def test_changing_the_done_column_dates_its_cards_and_clears_the_others(store):
    was_done = await _create(store, "feito")
    becomes_done = await _create(store, "em_revisao")
    subcard = await _create(store, "em_revisao", parent_id=was_done)
    unrelated = await _create(store)
    await _age(store, was_done)

    await store.set_done_column("em_revisao")

    assert await _done_at(store, was_done) is None
    _assert_now(await _done_at(store, becomes_done))
    _assert_now(await _done_at(store, subcard))
    assert await _done_at(store, unrelated) is None

    # The triggers follow the new column.
    await store.update(unrelated, ultima_atualizacao_por="bruno", status="em_revisao")
    _assert_now(await _done_at(store, unrelated))


@pytest.mark.asyncio
async def test_marking_the_same_done_column_again_keeps_the_dates(store):
    card_id = await _create(store, "feito")
    await _age(store, card_id)

    columns = await store.set_done_column("feito")

    assert [c["slug"] for c in columns if c["is_done"]] == ["feito"]
    assert await _done_at(store, card_id) == OLD
    assert not store._conn.in_transaction


@pytest.mark.asyncio
async def test_done_at_stays_out_of_the_card_and_of_its_events(store):
    changes = []
    store.add_change_listener(changes.append)
    card_id = await _create(store, "feito")
    assert "done_at" not in await store.get(card_id)
    assert "done_at" not in changes[0].after


@pytest.mark.asyncio
async def test_cards_already_done_in_an_old_database_count_from_the_migration(tmp_path):
    db_path = str(tmp_path / "old.db")
    current = CardStore(db_path=db_path)
    await current.initialize()
    done = await _create(current, "feito")
    todo = await _create(current)
    await current.close()
    # Back to the schema of before the feature.
    conn = sqlite3.connect(db_path)
    conn.executescript(
        "DROP TRIGGER trg_cards_done_at_insert; DROP TRIGGER trg_cards_done_at_status;"
        "ALTER TABLE cards DROP COLUMN done_at; UPDATE cards SET atualizado_em = 1000.0;"
    )
    conn.close()

    migrated = CardStore(db_path=db_path)
    await migrated.initialize()
    try:
        _assert_now(await _done_at(migrated, done))
        assert await _done_at(migrated, todo) is None
        assert (await migrated.get(done))["atualizado_em"] == 1000.0
        await migrated.update(todo, ultima_atualizacao_por="bruno", status="feito")
        _assert_now(await _done_at(migrated, todo))
    finally:
        await migrated.close()
