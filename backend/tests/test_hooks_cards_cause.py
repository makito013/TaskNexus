"""Cause attribution of card writes (ADR-AUT-12, CA12): a card tool called from an automation chat whose run is
active carries the run id to the change event; the UI routes and an ordinary chat carry none; a codex automation
session is not resolvable and its hook stays a no-op. Real app (`make_client`), real `ChatStore` rows."""
from __future__ import annotations

import functools
import sqlite3
import uuid

import pytest

from registry_helpers import make_client, make_tree

PROJECT = "Pessoal/tn-sandbox"
KEY = f"{PROJECT}::claude::abc123"
RUN_ID = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
POLICY = {"mode": "tool_list", "allowed_tools": ["mcp__escritorio-cards__mover_card"], "run_id": RUN_ID}


@pytest.fixture
def env(tmp_path):
    root = tmp_path / "root"
    root.mkdir()
    make_tree(root)
    with make_client(tmp_path, root=root) as (client, main_mod):
        events = []
        main_mod.card_store.add_change_listener(events.append)
        yield client, main_mod, events


def _automation_session(client, main_mod, *, policy=POLICY) -> str:
    """Map a Claude session id to KEY and give KEY the chat row an automation chat has."""
    claude_id = str(uuid.uuid4())
    client.portal.call(main_mod.store.create_if_absent, KEY, claude_id, "chat")
    client.portal.call(main_mod.chat_store.create_chat_session, {
        "session_key": KEY, "project_ref": PROJECT, "agent_id": "claude", "cwd": "", "origin": "automation",
        "automation_run_id": RUN_ID, "unattended_policy": policy,
    })
    return claude_id


def _card(client, events, status="a_fazer") -> int:
    response = client.post("/api/cards", json={"titulo": "Card", "projeto_id": PROJECT, "status": status})
    assert response.status_code == 201
    events.clear()
    return response.json()["id"]


def test_mcp_move_inside_automation_chat_carries_run_id(env):
    client, main_mod, events = env
    claude_id = _automation_session(client, main_mod)
    card_id = _card(client, events)

    response = client.post("/api/hooks/cards/move", json={
        "claude_session_id": claude_id, "card_id": card_id, "novo_status": "em_revisao"})

    assert response.json() == {"success": True}
    [change] = events
    assert (change.kind, change.cause_run_id, change.to_column) == ("moved", RUN_ID, "em_revisao")
    # Lot 3.5 F4 (contract C22): inside an active run the move carries the run's stamp, not `agente:<id>`.
    assert change.actor == f"automation:{RUN_ID}"


def test_mcp_move_after_chat_continued_by_person_has_no_cause(env):
    client, main_mod, events = env
    claude_id = _automation_session(client, main_mod)
    client.portal.call(functools.partial(main_mod.chat_service.end_unattended, KEY, "finished"))
    card_id = _card(client, events)

    response = client.post("/api/hooks/cards/move", json={
        "claude_session_id": claude_id, "card_id": card_id, "novo_status": "em_revisao"})

    assert response.json() == {"success": True}
    [change] = events
    assert (change.kind, change.cause_run_id) == ("moved", None)


def test_mcp_move_with_automation_attempt_session_is_noop(env):
    """A codex automation passes `automation:<attempt_id>` as its session: it resolves to nothing."""
    client, _, events = env
    card_id = _card(client, events)

    response = client.post("/api/hooks/cards/move", json={
        "claude_session_id": f"automation:{uuid.uuid4().hex}", "card_id": card_id, "novo_status": "feito"})

    assert response.json() == {"status": "ok"}
    assert events == []
    assert client.get("/api/cards").json()[0]["status"] == "a_fazer"


def test_ui_move_route_has_no_cause(env):
    client, main_mod, events = env
    _automation_session(client, main_mod)  # an active run elsewhere changes nothing for the UI
    card_id = _card(client, events)

    response = client.post(f"/api/cards/{card_id}/move", json={"status": "em_andamento"})

    assert response.status_code == 200
    [change] = events
    assert (change.kind, change.cause_run_id, change.actor) == ("moved", None, "bruno")


def test_ui_patch_status_has_no_cause(env):
    client, _, events = env
    card_id = _card(client, events)

    response = client.patch(f"/api/cards/{card_id}", json={"status": "feito", "titulo": "Renamed"})

    assert response.status_code == 200
    assert [(e.kind, e.cause_run_id) for e in events] == [("moved", None), ("field_changed", None)]


def test_ui_create_subcard_delete_and_clear_have_no_cause(env):
    client, _, events = env
    card_id = _card(client, events, status="feito")

    assert client.post(f"/api/cards/{card_id}/subcards", json={"titulo": "Sub"}).status_code == 201
    other = client.post("/api/cards", json={"titulo": "Other", "projeto_id": PROJECT}).json()["id"]
    assert client.delete(f"/api/cards/{other}").status_code == 200
    assert client.post("/api/cards/limpar-concluidos", params={"projeto_id": PROJECT}).status_code == 200

    assert [e.kind for e in events] == ["created", "created", "deleted", "deleted"]
    assert all(e.cause_run_id is None for e in events)


def test_hook_create_update_delete_carry_cause(env):
    client, main_mod, events = env
    claude_id = _automation_session(client, main_mod)

    created = client.post("/api/hooks/cards/create", json={"claude_session_id": claude_id, "titulo": "From run"})
    assert created.json()["success"] is True
    card_id = created.json()["card_id"]
    updated = client.post("/api/hooks/cards/update", json={
        "claude_session_id": claude_id, "card_id": card_id, "titulo": "Edited"})
    assert updated.json()["success"] is True
    deleted = client.post("/api/hooks/cards/delete", json={"claude_session_id": claude_id, "card_id": card_id})
    assert deleted.json() == {"success": True, "subcards_afetados": 0}

    assert [(e.kind, e.cause_run_id) for e in events] == [
        ("created", RUN_ID), ("field_changed", RUN_ID), ("deleted", RUN_ID)]


def test_hook_refusals_are_unchanged_and_emit_nothing(env):
    client, main_mod, events = env
    claude_id = _automation_session(client, main_mod)
    card_id = _card(client, events)

    bad_column = client.post("/api/hooks/cards/move", json={
        "claude_session_id": claude_id, "card_id": card_id, "novo_status": "nope"})
    missing = client.post("/api/hooks/cards/move", json={
        "claude_session_id": claude_id, "card_id": 9999, "novo_status": "feito"})

    assert bad_column.json()["success"] is False
    assert missing.json() == {"success": False, "error": "Card 9999 não existe ou foi removido"}
    assert events == []


def test_update_delete_and_create_hook_refusals_emit_nothing(env):
    client, main_mod, events = env
    claude_id = _automation_session(client, main_mod)
    card_id = _card(client, events)

    update_missing = client.post("/api/hooks/cards/update", json={
        "claude_session_id": claude_id, "card_id": 9999, "titulo": "Edited"})
    update_bad_column = client.post("/api/hooks/cards/update", json={
        "claude_session_id": claude_id, "card_id": card_id, "status": "nope"})
    delete_missing = client.post("/api/hooks/cards/delete", json={"claude_session_id": claude_id, "card_id": 9999})
    create_bad_column = client.post("/api/hooks/cards/create", json={
        "claude_session_id": claude_id, "titulo": "From run", "status": "nope"})
    create_unknown_session = client.post("/api/hooks/cards/create", json={
        "claude_session_id": str(uuid.uuid4()), "titulo": "From nobody"})

    for response in (update_missing, update_bad_column, delete_missing, create_bad_column):
        assert response.status_code == 200 and response.json()["success"] is False, response.text
    assert create_unknown_session.json() == {"status": "ok"}  # the silent no-op of an unknown session
    assert events == []
    conn = sqlite3.connect(main_mod.SESSIONS_DB)
    try:
        rows = conn.execute("SELECT id, titulo, status FROM cards WHERE deleted_at IS NULL").fetchall()
    finally:
        conn.close()
    assert rows == [(card_id, "Card", "a_fazer")]  # nothing was written either
