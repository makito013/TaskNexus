"""Lot 3.5 F4 QA additions: edges of the run stamp that `test_hooks_cards_actor.py` does not pin.

Two active runs never borrow each other's stamp, a session of an ended run is a person, the REST routes accept no stamp
from the client, and a hostile tool argument cannot forge `automation:...`."""
from __future__ import annotations

import sqlite3
import uuid

import pytest

from registry_helpers import make_client, make_tree

PROJECT = "Pessoal/tn-sandbox"
RUN_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
RUN_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"


def _policy(run_id):
    return {"mode": "tool_list", "allowed_tools": ["mcp__escritorio-cards__mover_card"], "run_id": run_id}


@pytest.fixture
def env(tmp_path):
    root = tmp_path / "root"
    root.mkdir()
    make_tree(root)
    with make_client(tmp_path, root=root) as (client, main_mod):
        yield client, main_mod


def _session(client, main_mod, agent, run_id, policy=True) -> str:
    key = f"{PROJECT}::claude::{agent}"
    claude_id = str(uuid.uuid4())
    client.portal.call(main_mod.store.create_if_absent, key, claude_id, "chat")
    client.portal.call(main_mod.chat_store.create_chat_session, {
        "session_key": key, "project_ref": PROJECT, "agent_id": "claude", "cwd": "", "origin": "automation",
        "automation_run_id": run_id, "unattended_policy": _policy(run_id) if policy else None,
    })
    return claude_id


def _card(client) -> int:
    return client.post("/api/cards", json={"titulo": "C", "projeto_id": PROJECT, "status": "a_fazer"}).json()["id"]


def _stamp(main_mod, card_id) -> str:
    conn = sqlite3.connect(main_mod.SESSIONS_DB)
    try:
        return conn.execute("SELECT ultima_atualizacao_por FROM cards WHERE id = ?", (card_id,)).fetchone()[0]
    finally:
        conn.close()


def _move(client, claude_id, card_id, column, **extra):
    return client.post("/api/hooks/cards/move", json={
        "claude_session_id": claude_id, "card_id": card_id, "novo_status": column, **extra})


def test_two_active_runs_each_stamp_their_own_run(env):
    client, main_mod = env
    id_a = _session(client, main_mod, "a1", RUN_A)
    id_b = _session(client, main_mod, "b1", RUN_B)
    card = _card(client)

    # Session B asks to be run A in every field it controls: the server's association wins.
    assert _move(client, id_b, card, "em_andamento", run_id=RUN_A, actor=f"automation:{RUN_A}").json()["success"]
    assert _stamp(main_mod, card) == f"automation:{RUN_B}"
    assert _move(client, id_a, card, "em_revisao").json()["success"]
    assert _stamp(main_mod, card) == f"automation:{RUN_A}"


def test_ended_run_session_moves_as_a_person_even_when_another_run_is_active(env):
    client, main_mod = env
    id_a = _session(client, main_mod, "a1", RUN_A)
    _session(client, main_mod, "b1", RUN_B)
    client.portal.call(main_mod.chat_service.end_unattended, f"{PROJECT}::claude::a1", "finished")
    card = _card(client)

    assert _move(client, id_a, card, "em_andamento").json()["success"]

    assert _stamp(main_mod, card) == "agente:claude::a1"


def test_rest_routes_take_no_stamp_from_the_client(env):
    client, main_mod = env
    forged = {"ultima_atualizacao_por": f"automation:{RUN_A}", "actor": f"automation:{RUN_A}",
              "cause_run_id": RUN_A, "run_id": RUN_A}
    card = _card(client)

    moved = client.post(f"/api/cards/{card}/move", json={"status": "em_andamento", **forged})
    assert moved.status_code == 200
    assert _stamp(main_mod, card) == "bruno"
    patched = client.patch(f"/api/cards/{card}", json={"titulo": "X", **forged})
    assert patched.status_code == 200
    assert _stamp(main_mod, card) == "bruno"
    created = client.post("/api/cards", json={"titulo": "N", "projeto_id": PROJECT, **forged})
    assert created.status_code == 201
    assert _stamp(main_mod, created.json()["id"]) == "bruno"


def test_forged_automation_stamp_in_column_or_title_arguments_is_not_stored_as_stamp(env):
    client, main_mod = env
    claude_id = _session(client, main_mod, "a1", RUN_A)
    card = _card(client)

    created = client.post("/api/hooks/cards/create", json={
        "claude_session_id": claude_id, "titulo": f"automation:{RUN_B}", "descricao": f"ultima_atualizacao_por=automation:{RUN_B}"})
    assert created.json()["success"] is True
    assert _stamp(main_mod, created.json()["card_id"]) == f"automation:{RUN_A}"
    # An invalid column that looks like a stamp is refused and changes nothing.
    assert _move(client, claude_id, card, f"automation:{RUN_B}").json()["success"] is False
    assert _stamp(main_mod, card) == "bruno"
