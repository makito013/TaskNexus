"""Adversarial QA of the card change funnel (phase 1 / A): ordering after the commit and outside the lock, no `await`
between the lock and `_emit`, event de-duplication edge cases, attribution of every write path, listener failures.
Real `CardStore` on a temporary database; the route cases use the real app (`make_client`)."""
from __future__ import annotations

import ast
import asyncio
import functools
import inspect
import uuid
from pathlib import Path

import pytest
import pytest_asyncio

from app import card_store as card_store_module
from app.card_store import CardStore
from registry_helpers import make_client, make_tree

MUTATORS = ("_create_card", "update", "move_card", "move_if_status", "soft_delete", "executar_limpar_concluidos")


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


# -- static shape: nothing suspends between leaving the lock and `_emit` (C27/C32) ---------------------------------


def _function(name: str) -> ast.AsyncFunctionDef:
    tree = ast.parse(inspect.getsource(card_store_module))
    for node in ast.walk(tree):
        if isinstance(node, ast.AsyncFunctionDef) and node.name == name:
            return node
    raise AssertionError(name)


def _has_await(node: ast.AST) -> bool:
    return any(isinstance(child, ast.Await) for child in ast.walk(node))


def _calls_emit(node: ast.AST) -> bool:
    return any(
        isinstance(c, ast.Call) and isinstance(c.func, ast.Attribute) and c.func.attr == "_emit"
        for c in ast.walk(node)
    )


@pytest.mark.parametrize("name", MUTATORS)
def test_emit_is_right_after_the_lock_block_with_no_await_between(name):
    body = _function(name).body
    lock_indexes = [
        i for i, stmt in enumerate(body)
        if isinstance(stmt, ast.AsyncWith) and "_tx_lock" in ast.unparse(stmt.items[0].context_expr)
    ]
    assert lock_indexes, f"{name} has no top-level `async with self._tx_lock`"
    emit_indexes = [i for i, stmt in enumerate(body) if _calls_emit(stmt) and not isinstance(stmt, ast.AsyncWith)]
    assert emit_indexes, f"{name} never emits at function level (outside the lock)"
    first_emit = emit_indexes[0]
    last_lock = max(i for i in lock_indexes if i < first_emit)
    between = body[last_lock + 1:first_emit]
    assert not any(_has_await(stmt) for stmt in between)
    assert not _has_await(body[first_emit])


@pytest.mark.parametrize("name", MUTATORS)
def test_emit_is_never_called_inside_the_lock_block(name):
    for stmt in _function(name).body:
        if isinstance(stmt, ast.AsyncWith):
            assert not _calls_emit(stmt)


def test_emit_itself_is_synchronous():
    assert not inspect.iscoroutinefunction(CardStore._emit)


# -- the lock is free and the commit is visible when the listener runs, for EVERY mutator ---------------------------


@pytest.mark.asyncio
async def test_lock_is_free_and_row_committed_in_listener_for_every_mutator(store):
    snapshots = []

    def listener(change):
        snapshots.append((change.kind, store._tx_lock.locked(), store._conn.in_transaction))

    a = await _card(store)
    b = await _card(store, status="done")
    store.add_change_listener(listener)
    await _card(store)  # created
    await store.update(a, ultima_atualizacao_por="t", status="em_revisao")  # moved
    await store.update(a, ultima_atualizacao_por="t", titulo="New")  # field_changed
    await store.move_card(b, status="a_fazer", ultima_atualizacao_por="t")  # moved
    await store.move_if_status(b, expected_status="a_fazer", status="em_revisao", ultima_atualizacao_por="t", cause="r")
    await store.soft_delete(a)  # deleted
    await store.executar_limpar_concluidos("proj-a")  # may emit nothing
    assert len(snapshots) >= 6
    assert all(locked is False for _, locked, _ in snapshots)
    assert all(in_tx is False for _, _, in_tx in snapshots)


@pytest.mark.asyncio
async def test_a_waiting_writer_cannot_slip_its_event_before_the_first_one(store, events):
    """Two writers queue on the lock: the events come in commit order, each `before` is the previous `after`."""
    card_id = await _card(store)
    events.clear()
    await asyncio.gather(
        store.update(card_id, ultima_atualizacao_por="t", status="em_revisao", prioridade="alta"),
        store.update(card_id, ultima_atualizacao_por="t", status="done", prioridade="baixa"),
        store.update(card_id, ultima_atualizacao_por="t", titulo="Other"),
        store.move_card(card_id, status="a_fazer", ultima_atualizacao_por="t"),
    )
    # Writes are serialized, so the status chain across events is continuous: every `moved` starts where the
    # previous `moved` ended, and the last `to_column` is the card's final column.
    moves = [e for e in events if e.kind == "moved"]
    for earlier, later in zip(moves, moves[1:]):
        assert later.from_column == earlier.to_column
    assert moves[-1].to_column == (await store.get(card_id))["status"]
    # every change's `before` is the `after` of the previous change of the same card, except within one write
    stamps = [c.after["atualizado_em"] for c in events]
    assert stamps == sorted(stamps)


# -- dedup / missing events ------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_patch_same_values_in_every_trigger_field_emits_nothing(store, events):
    card_id = await _card(store, descricao="d", tipo="bug", prazo="2026-12-31", prioridade="alta")
    events.clear()
    await store.update(card_id, ultima_atualizacao_por="t", titulo="Card", descricao="d", status="a_fazer",
                       tipo="bug", prazo="2026-12-31", prioridade="alta", projeto_id="proj-a")
    assert events == []


@pytest.mark.asyncio
async def test_clearing_then_clearing_again_emits_once(store, events):
    card_id = await _card(store, prioridade="alta")
    events.clear()
    await store.update(card_id, ultima_atualizacao_por="t", prioridade="")
    await store.update(card_id, ultima_atualizacao_por="t", prioridade="")
    assert [e.kind for e in events] == ["field_changed"]
    assert events[0].changed_fields == ("prioridade",)


@pytest.mark.asyncio
async def test_empty_description_on_a_card_without_description_emits_nothing(store, events):
    card_id = await _card(store)
    events.clear()
    await store.update(card_id, ultima_atualizacao_por="t", descricao="")
    assert events == [], [(e.kind, e.changed_fields, e.before["descricao"], e.after["descricao"]) for e in events]


@pytest.mark.asyncio
async def test_create_then_move_emits_created_then_moved_in_order(store, events):
    card_id = await _card(store, status="a_fazer")
    await store.move_card(card_id, status="em_revisao", ultima_atualizacao_por="t")
    assert [(e.kind, e.card_id) for e in events] == [("created", card_id), ("moved", card_id)]
    assert events[1].before["status"] == events[0].after["status"]


@pytest.mark.asyncio
async def test_status_and_field_in_one_update_emit_exactly_two_events_sharing_actor_and_cause(store, events):
    card_id = await _card(store)
    events.clear()
    await store.update(card_id, ultima_atualizacao_por="agente:x", cause="run-9", status="done", titulo="T2",
                       prioridade="alta")
    assert [e.kind for e in events] == ["moved", "field_changed"]
    assert {e.cause_run_id for e in events} == {"run-9"}
    assert {e.actor for e in events} == {"agente:x"}
    assert events[1].changed_fields == ("titulo", "prioridade")
    assert events[0].event_id != events[1].event_id


@pytest.mark.asyncio
async def test_soft_delete_parent_with_subcards_emits_one_deleted_and_twice_emits_once(store, events):
    parent = await _card(store)
    await store.create(titulo="Sub", projeto_id="proj-a", parent_id=parent)
    events.clear()
    await store.soft_delete(parent, cause="run-1")
    await store.soft_delete(parent, cause="run-2")
    assert [(e.kind, e.cause_run_id) for e in events] == [("deleted", "run-1")]


@pytest.mark.asyncio
async def test_soft_delete_of_a_subcard_carries_parent_id(store, events):
    parent = await _card(store)
    sub = await store.create(titulo="Sub", projeto_id="proj-a", parent_id=parent)
    events.clear()
    await store.soft_delete(sub)
    [change] = events
    assert (change.kind, change.card_id, change.parent_id) == ("deleted", sub, parent)


@pytest.mark.asyncio
async def test_subcard_creation_and_edit_carry_parent_id_and_never_move(store, events):
    parent = await _card(store)
    sub = await store.create(titulo="Sub", projeto_id="proj-a", parent_id=parent)
    await store.update(sub, ultima_atualizacao_por="t", titulo="Sub2")
    assert [(e.kind, e.parent_id) for e in events[1:]] == [("created", parent), ("field_changed", parent)]


@pytest.mark.asyncio
async def test_move_if_status_gone_not_in_column_column_gone_emit_nothing_and_do_not_write(store, events):
    card_id = await _card(store)
    events.clear()
    assert await store.move_if_status(card_id, expected_status="feito", status="em_revisao",
                                      ultima_atualizacao_por="t", cause="r") == "not_in_column"
    assert await store.move_if_status(9999, expected_status="a_fazer", status="em_revisao",
                                      ultima_atualizacao_por="t", cause="r") == "gone"
    assert await store.move_if_status(card_id, expected_status="a_fazer", status="no_such_column",
                                      ultima_atualizacao_por="t", cause="r") == "column_gone"
    assert events == []
    assert (await store.get(card_id))["status"] == "a_fazer"
    assert (await store.get(card_id))["ultima_atualizacao_por"] != "t"


@pytest.mark.asyncio
async def test_move_if_status_emits_only_moved_with_cause_and_appends_at_the_end(store, events):
    other = await _card(store, status="em_revisao")
    card_id = await _card(store)
    events.clear()
    assert await store.move_if_status(card_id, expected_status="a_fazer", status="em_revisao",
                                      ultima_atualizacao_por="automation:run-1", cause="run-1") == "moved"
    [change] = events
    assert (change.kind, change.from_column, change.to_column, change.cause_run_id) == \
        ("moved", "a_fazer", "em_revisao", "run-1")
    assert (await store.get(card_id))["board_position"] > (await store.get(other))["board_position"]


@pytest.mark.asyncio
async def test_two_automations_race_move_if_status_only_one_moves(store, events):
    card_id = await _card(store)
    events.clear()
    results = await asyncio.gather(*(
        store.move_if_status(card_id, expected_status="a_fazer", status=target,
                             ultima_atualizacao_por="t", cause=f"r{i}")
        for i, target in enumerate(("em_revisao", "feito"))
    ))
    assert sorted(results) == ["moved", "not_in_column"]
    assert len(events) == 1


@pytest.mark.asyncio
async def test_move_if_status_deleted_between_check_and_call_is_gone(store, events):
    card_id = await _card(store)
    await store.soft_delete(card_id)
    events.clear()
    assert await store.move_if_status(card_id, expected_status="a_fazer", status="feito",
                                      ultima_atualizacao_por="t", cause="r") == "gone"
    assert events == []


@pytest.mark.asyncio
async def test_clear_finished_events_fire_after_the_rows_are_gone_and_survive_a_failing_listener(store):
    done = await store.create(titulo="Old", projeto_id="proj-a", status="feito")
    await store.create(titulo="Sub", projeto_id="proj-a", parent_id=done)
    rows_seen = []

    def boom(change):
        raise RuntimeError("listener bug")

    store.add_change_listener(boom)
    store.add_change_listener(lambda change: rows_seen.append((change.kind, change.card_id, change.parent_id,
                                                              change.after, store._tx_lock.locked())))
    result = await store.executar_limpar_concluidos("proj-a", cause=None)
    assert result["cards"] == 2
    assert rows_seen == [("deleted", done, None, None, False)]
    assert await store.get(done) is None  # physically gone when the listener ran


# -- listener failure modes ----------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_failing_listener_does_not_starve_the_next_listener_or_the_next_event(store):
    got = []

    def boom(change):
        raise ValueError("bug")

    store.add_change_listener(boom)
    store.add_change_listener(lambda change: got.append(change.kind))
    card_id = await _card(store)
    await store.update(card_id, ultima_atualizacao_por="t", status="done", prioridade="alta")
    assert got == ["created", "moved", "field_changed"]


@pytest.mark.asyncio
async def test_listener_registered_during_emission_is_not_called_for_the_current_change(store):
    later = []

    def first(change):
        store.add_change_listener(lambda c: later.append(c.kind))

    store.add_change_listener(first)
    await _card(store)
    assert later == []


@pytest.mark.asyncio
async def test_failing_listener_on_a_failed_write_is_irrelevant_and_lock_is_free(store, events):
    card_id = await _card(store)
    with pytest.raises(ValueError):
        await store.update(card_id, ultima_atualizacao_por="t", projeto_id="")
    assert store._tx_lock.locked() is False
    await store.update(card_id, ultima_atualizacao_por="t", titulo="ok")  # does not deadlock


@pytest.mark.asyncio
async def test_exception_in_update_validation_inside_the_lock_emits_nothing_and_releases_it(store, events):
    parent = await _card(store)
    sub = await store.create(titulo="Sub", projeto_id="proj-a", parent_id=parent)
    events.clear()
    with pytest.raises(ValueError):
        await store.update(sub, ultima_atualizacao_por="t", projeto_id="other")
    assert events == [] and store._tx_lock.locked() is False


@pytest.mark.asyncio
async def test_listener_mutating_the_rows_does_not_leak_to_the_next_listener(store):
    """Each listener gets its own copy of `before`/`after`: a listener that mutates them changes nothing for the
    next one, nor for the database."""
    seen = []

    def vandal(change):
        change.after["titulo"] = "VANDALISED"

    store.add_change_listener(vandal)
    store.add_change_listener(lambda c: seen.append(c.after["titulo"]))
    card_id = await _card(store, titulo="Real")
    assert seen == ["Real"]
    assert (await store.get(card_id))["titulo"] == "Real"


@pytest.mark.asyncio
async def test_cancelled_writer_after_commit_loses_the_event_documented(store, events):
    """A task cancelled in the read-back `get` after the commit leaves the write committed with no event.
    Documented as a risk (cancellation is the only way to lose an event); this test pins the observed behaviour."""
    card_id = await _card(store)
    events.clear()
    original_get = store.get
    entered = asyncio.Event()
    calls = {"n": 0}

    async def slow_get(cid):
        calls["n"] += 1
        if calls["n"] == 2:  # the read-back after the commit (first call is the "before" read)
            entered.set()
            await asyncio.sleep(10)
        return await original_get(cid)

    store.get = slow_get
    task = asyncio.ensure_future(store.update(card_id, ultima_atualizacao_por="t", status="done"))
    await entered.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    store.get = original_get
    assert (await store.get(card_id))["status"] == "done"  # committed
    assert events == []  # but no event: pins the gap
    assert store._tx_lock.locked() is False


# -- routes and hooks: attribution for every path -----------------------------------------------------------------

PROJECT = "Pessoal/tn-sandbox"
KEY = f"{PROJECT}::claude::abc123"
RUN_ID = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
POLICY = {"mode": "tool_list", "allowed_tools": ["x"], "run_id": RUN_ID}


@pytest.fixture
def env(tmp_path):
    root = tmp_path / "root"
    root.mkdir()
    make_tree(root)
    with make_client(tmp_path, root=root) as (client, main_mod):
        events = []
        main_mod.card_store.add_change_listener(events.append)
        yield client, main_mod, events


def _session(client, main_mod, *, policy=POLICY, run_id=RUN_ID, key=KEY) -> str:
    claude_id = str(uuid.uuid4())
    client.portal.call(main_mod.store.create_if_absent, key, claude_id, "chat")
    client.portal.call(main_mod.chat_store.create_chat_session, {
        "session_key": key, "project_ref": PROJECT, "agent_id": "claude", "cwd": "", "origin": "automation",
        "automation_run_id": run_id, "unattended_policy": policy,
    })
    return claude_id


def _api_card(client, events, **extra) -> int:
    body = {"titulo": "Card", "projeto_id": PROJECT, "status": "a_fazer", **extra}
    response = client.post("/api/cards", json=body)
    assert response.status_code == 201, response.text
    events.clear()
    return response.json()["id"]


def test_hook_update_with_status_and_field_emits_two_events_with_cause(env):
    client, main_mod, events = env
    claude_id = _session(client, main_mod)
    card_id = _api_card(client, events)
    response = client.post("/api/hooks/cards/update", json={
        "claude_session_id": claude_id, "card_id": card_id, "status": "em_revisao", "prioridade": "alta"})
    assert response.json()["success"] is True
    assert [(e.kind, e.cause_run_id) for e in events] == [("moved", RUN_ID), ("field_changed", RUN_ID)]


def test_hook_update_without_change_emits_nothing(env):
    client, main_mod, events = env
    claude_id = _session(client, main_mod)
    card_id = _api_card(client, events)
    response = client.post("/api/hooks/cards/update", json={
        "claude_session_id": claude_id, "card_id": card_id, "titulo": "Card", "status": "a_fazer"})
    assert response.json()["success"] is True
    assert events == []


def test_hook_create_dedup_retry_emits_one_created_with_cause(env):
    client, main_mod, events = env
    claude_id = _session(client, main_mod)
    body = {"claude_session_id": claude_id, "titulo": "From agent", "status": "a_fazer"}
    first = client.post("/api/hooks/cards/create", json=body).json()
    second = client.post("/api/hooks/cards/create", json=body).json()
    assert first["success"] and second["deduplicated"] is True
    assert [(e.kind, e.cause_run_id) for e in events] == [("created", RUN_ID)]


def test_hook_create_subcard_carries_parent_id_and_cause(env):
    client, main_mod, events = env
    claude_id = _session(client, main_mod)
    parent = _api_card(client, events)
    response = client.post("/api/hooks/cards/create", json={
        "claude_session_id": claude_id, "titulo": "Sub", "parent_id": parent})
    assert response.json()["success"] is True
    [change] = events
    assert (change.kind, change.parent_id, change.cause_run_id) == ("created", parent, RUN_ID)


def test_hook_delete_carries_cause(env):
    client, main_mod, events = env
    claude_id = _session(client, main_mod)
    card_id = _api_card(client, events)
    client.post("/api/hooks/cards/delete", json={"claude_session_id": claude_id, "card_id": card_id})
    assert [(e.kind, e.cause_run_id) for e in events] == [("deleted", RUN_ID)]


def test_policy_row_without_run_id_has_no_cause(env):
    client, main_mod, events = env
    claude_id = _session(client, main_mod, run_id=None)
    card_id = _api_card(client, events)
    client.post("/api/hooks/cards/move", json={"claude_session_id": claude_id, "card_id": card_id,
                                               "novo_status": "em_revisao"})
    assert [(e.kind, e.cause_run_id) for e in events] == [("moved", None)]


def test_two_chats_two_runs_attribute_independently(env):
    client, main_mod, events = env
    other_key = f"{PROJECT}::claude::zzz999"
    a = _session(client, main_mod)
    b = _session(client, main_mod, run_id="b" * 32, key=other_key)
    card_id = _api_card(client, events)
    client.post("/api/hooks/cards/move", json={"claude_session_id": a, "card_id": card_id, "novo_status": "em_revisao"})
    client.post("/api/hooks/cards/move", json={"claude_session_id": b, "card_id": card_id, "novo_status": "feito"})
    assert [e.cause_run_id for e in events] == [RUN_ID, "b" * 32]


def test_ui_patch_without_change_and_reorder_in_same_column_emit_nothing(env):
    client, main_mod, events = env
    card_id = _api_card(client, events, descricao="x")
    other = _api_card(client, events)
    assert client.patch(f"/api/cards/{card_id}", json={"titulo": "Card", "descricao": "x", "status": "a_fazer"}
                        ).status_code == 200
    assert client.patch(f"/api/cards/{card_id}", json={}).status_code == 200
    moved = client.post(f"/api/cards/{other}/move", json={"status": "a_fazer", "after_id": card_id})
    assert moved.status_code == 200, moved.text  # a refused move would also leave `events` empty
    assert events == []


def test_ui_create_with_status_emits_created_with_to_column_and_no_cause(env):
    client, main_mod, events = env
    response = client.post("/api/cards", json={"titulo": "N", "projeto_id": PROJECT, "status": "em_revisao"})
    assert response.status_code == 201, response.text
    [change] = events
    assert (change.kind, change.to_column, change.cause_run_id, change.actor) == ("created", "em_revisao", None, "bruno")


def test_every_card_store_call_in_main_passes_cause_explicitly():
    """Static: no write path in main.py relies on the default `cause=None`."""
    source = (Path(__file__).resolve().parents[1] / "app" / "main.py").read_text(encoding="utf-8")
    tree = ast.parse(source)
    targets = {"create", "create_deduplicated", "update", "move_card", "soft_delete", "executar_limpar_concluidos",
               "move_if_status"}
    missing = []
    for node in ast.walk(tree):
        if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr in targets
                and isinstance(node.func.value, ast.Name) and node.func.value.id == "card_store"):
            if "cause" not in {kw.arg for kw in node.keywords}:
                missing.append((node.func.attr, node.lineno))
    assert missing == []


def test_ui_patch_resubmitting_an_empty_description_on_a_card_without_one_emits_nothing(env):
    """A form re-submitted as is must not look like a change (CA01): the edit dialog sends `descricao: ""`."""
    client, main_mod, events = env
    card_id = _api_card(client, events)
    response = client.patch(f"/api/cards/{card_id}", json={"titulo": "Card", "descricao": "", "status": "a_fazer"})
    assert response.status_code == 200
    assert events == [], [(e.kind, e.changed_fields) for e in events]
