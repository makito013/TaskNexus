"""The card change funnel inside `CardStore` (contract C8, CA01–CA03): every mutator reports what it changed, after
the commit and after the lock is released, with the before/after rows read under the lock, and a listener can never
change what the mutator returns or commits. Real `CardStore` on a temporary database."""
from __future__ import annotations

import asyncio
import logging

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


async def _card(store, **kwargs) -> int:
    values = {"titulo": "Card", "projeto_id": "proj-a", "status": "a_fazer"}
    values.update(kwargs)
    return await store.create(**values)


# -- created --------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_create_emits_created_after_commit(store):
    seen = []

    def listener(change):
        # The lock is already released and the row committed: a read scheduled from here finds it.
        seen.append((change, store._tx_lock.locked(), asyncio.ensure_future(store.get(change.card_id))))

    store.add_change_listener(listener)
    card_id = await _card(store, status="em_revisao", ultima_atualizacao_por="agente:claude", cause="run-1")

    [(change, locked, read)] = seen
    assert locked is False
    assert (await read)["id"] == card_id
    assert (change.kind, change.card_id, change.to_column, change.before) == ("created", card_id, "em_revisao", None)
    assert change.after["titulo"] == "Card"
    assert (change.actor, change.cause_run_id) == ("agente:claude", "run-1")


@pytest.mark.asyncio
async def test_create_deduplicated_existing_emits_nothing(store, events):
    first, deduplicated = await store.create_deduplicated(titulo="T", projeto_id="proj-a", session_key="k")
    assert deduplicated is False and [e.kind for e in events] == ["created"]

    again, deduplicated = await store.create_deduplicated(titulo="T", projeto_id="proj-a", session_key="k")
    assert (again, deduplicated) == (first, True)
    assert len(events) == 1


@pytest.mark.asyncio
async def test_failed_create_emits_nothing(store, events):
    with pytest.raises(ValueError):
        await store.create(titulo="T")
    assert events == []


# -- update -----------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_update_status_emits_moved_with_from_and_to(store, events):
    card_id = await _card(store)
    events.clear()

    updated = await store.update(card_id, status="em_revisao", ultima_atualizacao_por="agente:claude")

    [change] = events
    assert (change.kind, change.from_column, change.to_column) == ("moved", "a_fazer", "em_revisao")
    assert change.before["status"] == "a_fazer" and change.after == updated
    assert (change.actor, change.cause_run_id, change.parent_id) == ("agente:claude", None, None)


@pytest.mark.asyncio
async def test_update_other_field_emits_field_changed(store, events):
    card_id = await _card(store)
    events.clear()

    await store.update(card_id, titulo="New", ultima_atualizacao_por="bruno")

    [change] = events
    assert (change.kind, change.changed_fields) == ("field_changed", ("titulo",))


@pytest.mark.asyncio
async def test_update_status_and_priority_emits_two_events_moved_first(store, events):
    card_id = await _card(store)
    events.clear()

    await store.update(card_id, status="feito", prioridade="alta", ultima_atualizacao_por="bruno")

    assert [(e.kind, e.changed_fields) for e in events] == [("moved", ()), ("field_changed", ("prioridade",))]


@pytest.mark.asyncio
async def test_update_resubmitted_form_emits_nothing(store, events):
    card_id = await _card(store, descricao="d", tipo="bug")
    events.clear()

    updated = await store.update(
        card_id, titulo="Card", descricao="d", status="a_fazer", tipo="bug", prioridade="", prazo="",
        ultima_atualizacao_por="bruno",
    )

    assert updated is not None and events == []


@pytest.mark.asyncio
async def test_update_missing_card_returns_none_and_emits_nothing(store, events):
    assert await store.update(999, titulo="x", ultima_atualizacao_por="bruno") is None
    card_id = await _card(store)
    await store.soft_delete(card_id)
    events.clear()
    assert await store.update(card_id, titulo="x", ultima_atualizacao_por="bruno") is None
    assert events == []


@pytest.mark.asyncio
async def test_update_empty_projeto_id_still_raises_the_same_error(store, events):
    card_id = await _card(store)
    events.clear()
    with pytest.raises(ValueError, match="projeto_id não pode ser vazio"):
        await store.update(card_id, projeto_id="  ", ultima_atualizacao_por="bruno")
    assert events == [] and not store._tx_lock.locked()


@pytest.mark.asyncio
async def test_projeto_id_change_on_parent_emits_field_changed(store, events):
    parent = await _card(store)
    await _card(store, parent_id=parent)
    events.clear()

    await store.update(parent, projeto_id="proj-b", ultima_atualizacao_por="bruno")

    [change] = events
    assert (change.kind, change.card_id, change.changed_fields) == ("field_changed", parent, ("projeto_id",))


@pytest.mark.asyncio
async def test_subcard_event_carries_parent_id(store, events):
    parent = await _card(store)
    sub = await _card(store, parent_id=parent)
    await store.update(sub, status="feito", ultima_atualizacao_por="bruno")

    created, moved = events[-2:]
    assert (created.kind, created.card_id, created.parent_id) == ("created", sub, parent)
    assert (moved.kind, moved.card_id, moved.parent_id) == ("moved", sub, parent)


@pytest.mark.asyncio
async def test_subcard_projeto_id_change_still_refused(store, events):
    parent = await _card(store)
    sub = await _card(store, parent_id=parent)
    events.clear()
    with pytest.raises(ValueError, match="Subtarefas seguem o projeto do card pai"):
        await store.update(sub, projeto_id="proj-b", ultima_atualizacao_por="bruno")
    assert events == []


# -- move_card -------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_move_card_to_other_column_emits_moved(store, events):
    card_id = await _card(store)
    events.clear()

    moved = await store.move_card(card_id, status="em_andamento", ultima_atualizacao_por="bruno", cause=None)

    [change] = events
    assert (change.kind, change.from_column, change.to_column, change.after) == (
        "moved", "a_fazer", "em_andamento", moved)


@pytest.mark.asyncio
async def test_move_card_reorder_same_column_emits_nothing(store, events):
    first = await _card(store)
    second = await _card(store)
    events.clear()

    moved = await store.move_card(second, status="a_fazer", before_id=first, ultima_atualizacao_por="bruno")

    assert moved["board_position"] < (await store.get(first))["board_position"]
    assert events == []


# -- delete ------------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_soft_delete_emits_deleted(store, events):
    parent = await _card(store)
    await _card(store, parent_id=parent)
    events.clear()

    result = await store.soft_delete(parent, cause="run-3")

    assert result == {"card_id": parent, "subcards_afetados": 1}
    [change] = events  # one per card deleted on purpose, not per cascaded subcard
    assert (change.kind, change.card_id, change.cause_run_id) == ("deleted", parent, "run-3")
    assert change.before["deleted_at"] is None and change.after["deleted_at"] is not None


@pytest.mark.asyncio
async def test_soft_delete_unknown_or_already_deleted_emits_nothing(store, events):
    assert await store.soft_delete(999) == {"card_id": 999, "subcards_afetados": 0}
    card_id = await _card(store)
    await store.soft_delete(card_id)
    events.clear()
    assert await store.soft_delete(card_id) == {"card_id": card_id, "subcards_afetados": 0}
    assert events == []


@pytest.mark.asyncio
async def test_clear_finished_emits_deleted_for_top_level_only(store, events):
    done_a = await _card(store, status="feito")
    done_b = await _card(store, status="feito")
    await _card(store, parent_id=done_a, status="feito")
    await _card(store, status="a_fazer")
    await _card(store, status="feito", projeto_id="proj-b")
    events.clear()

    result = await store.executar_limpar_concluidos("proj-a")

    assert result["cards"] == 3
    assert sorted(e.card_id for e in events) == [done_a, done_b]
    assert {(e.kind, e.after, e.cause_run_id, e.parent_id) for e in events} == {("deleted", None, None, None)}


# -- cause and listener isolation ----------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_cause_is_carried_to_event(store, events):
    card_id = await _card(store, cause="run-a")
    await store.update(card_id, status="feito", ultima_atualizacao_por="agente:x", cause="run-b")
    await store.move_card(card_id, status="a_fazer", ultima_atualizacao_por="bruno", cause="run-c")
    await store.soft_delete(card_id, cause="run-d")

    assert [(e.kind, e.cause_run_id) for e in events] == [
        ("created", "run-a"), ("moved", "run-b"), ("moved", "run-c"), ("deleted", "run-d")]


@pytest.mark.asyncio
async def test_failing_listener_keeps_return_and_commit(store, events, caplog):
    def broken(change):
        raise RuntimeError("listener bug")

    store.add_change_listener(broken)
    card_id = await _card(store)
    with caplog.at_level(logging.ERROR, logger="app.card_store"):
        updated = await store.update(card_id, status="feito", titulo="Secret title", ultima_atualizacao_por="bruno")

    assert updated["status"] == "feito" and (await store.get(card_id))["status"] == "feito"
    assert [e.kind for e in events] == ["created", "moved", "field_changed"]  # the next listener still hears all
    assert caplog.records and all("Secret title" not in r.getMessage() for r in caplog.records)
    assert f"card_id={card_id}" in caplog.records[-1].getMessage()


@pytest.mark.asyncio
async def test_slow_listener_does_not_delay_mutator(store):
    """No wall clock (robust under load): the listener's work waits on an event only the test sets, so the mutator
    can only return while that work is still pending if it never waits for it."""
    release, finished = asyncio.Event(), asyncio.Event()

    async def slow_work():
        await release.wait()
        finished.set()

    card_id = await _card(store)
    store.add_change_listener(lambda change: asyncio.ensure_future(slow_work()))

    updated = await store.update(card_id, titulo="x", ultima_atualizacao_por="bruno")

    assert updated["titulo"] == "x" and not finished.is_set()
    release.set()
    await asyncio.wait_for(finished.wait(), 5)


@pytest.mark.asyncio
async def test_a_listener_never_changes_the_number_of_commits(tmp_path):
    """CA02: the same writes commit the same number of times with and without listeners (one failing)."""

    async def commits_of(path, listeners) -> int:
        s = CardStore(db_path=str(path))
        await s.initialize()
        try:
            for listener in listeners:
                s.add_change_listener(listener)
            count = 0
            original = s._conn.commit

            async def counting_commit():
                nonlocal count
                count += 1
                await original()

            s._conn.commit = counting_commit
            card_id = await s.create(titulo="Card", projeto_id="proj-a", status="a_fazer")
            await s.update(card_id, status="feito", titulo="y", ultima_atualizacao_por="bruno")
            await s.move_card(card_id, status="a_fazer", ultima_atualizacao_por="bruno", cause=None)
            await s.soft_delete(card_id)
            return count
        finally:
            await s.close()

    def broken(change):
        raise RuntimeError("listener bug")

    without = await commits_of(tmp_path / "without.db", [])
    with_listeners = await commits_of(tmp_path / "with.db", [lambda change: None, broken])

    assert without == with_listeners and without >= 4


@pytest.mark.asyncio
async def test_async_listener_is_refused(store):
    async def listener(change):
        return None

    with pytest.raises(TypeError):
        store.add_change_listener(listener)


@pytest.mark.asyncio
async def test_listener_can_unsubscribe_inside_its_callback(store, events):
    calls = []

    def once(change):
        calls.append(change.kind)
        unsubscribe()

    unsubscribe = store.add_change_listener(once)
    card_id = await _card(store)
    await store.update(card_id, status="feito", titulo="x", ultima_atualizacao_por="bruno")

    assert calls == ["created"]
    assert [e.kind for e in events] == ["created", "moved", "field_changed"]
    unsubscribe()  # idempotent


@pytest.mark.asyncio
async def test_concurrent_moves_report_consistent_from_column(store, events):
    card_id = await _card(store)
    events.clear()

    await asyncio.gather(
        store.update(card_id, status="em_andamento", ultima_atualizacao_por="bruno"),
        store.update(card_id, status="feito", ultima_atualizacao_por="bruno"),
    )

    first, second = events
    assert (first.from_column, first.to_column) == ("a_fazer", "em_andamento")
    assert second.from_column == first.to_column == "em_andamento"
    assert second.to_column == "feito"


@pytest.mark.asyncio
async def test_without_listener_nothing_changes(tmp_path):
    store = CardStore(db_path=str(tmp_path / "plain.db"))
    await store.initialize()
    try:
        card_id = await store.create(titulo="T", projeto_id="proj-a")
        updated = await store.update(card_id, status="feito", ultima_atualizacao_por="bruno")
        assert updated["status"] == "feito"
        assert (await store.move_card(card_id, status="a_fazer", ultima_atualizacao_por="bruno"))["status"] == "a_fazer"
        assert await store.soft_delete(card_id) == {"card_id": card_id, "subcards_afetados": 0}
    finally:
        await store.close()
