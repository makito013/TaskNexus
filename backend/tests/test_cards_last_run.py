"""Card 424: `last_run` on `GET /api/cards`, per card and per nested subcard, never summed into the parent. Every
assertion reads the HTTP body, because the response model drops a field it does not declare. An active run is inserted
as `running`, so the runner of the application never picks it up."""
from __future__ import annotations

import logging
import sqlite3
import time
from unittest.mock import AsyncMock

from tests.test_cards_automation_runs_endpoint import insert_run
from tests.test_hooks_cards import _insert_card_direct, client  # noqa: F401  (fixture)


def _db(tmp_path) -> str:
    return str(tmp_path / "sessions.db")


def _card(tmp_path, **cols) -> int:
    return _insert_card_direct(_db(tmp_path), projeto_id="meu-projeto", **cols)


def _running(tmp_path, card_id: int, **extra) -> str:
    extra.setdefault("created_at", time.time())
    return insert_run(_db(tmp_path), card_id, status="running", ended_at=None, **extra)


def _ask(tmp_path, card_id: int) -> None:
    conn = sqlite3.connect(_db(tmp_path))
    with conn:
        conn.execute("INSERT INTO card_questions (card_id, question, asked_by, created_at) VALUES (?, 'Qual?', "
                     "'agente:claude', ?)", (card_id, time.time()))
    conn.close()


def _board(client) -> dict:
    response = client.get("/api/cards")
    assert response.status_code == 200
    return {card["id"]: card for card in response.json()}


def test_a_card_brings_every_field_of_its_last_run(client, tmp_path):
    card_id = _card(tmp_path)
    now = time.time()
    run_id = insert_run(_db(tmp_path), card_id, status="failed", created_at=now - 100, triage="error",
                        attention_at=now - 20, failure_kind="timeout", failure_detail="secret detail")

    response = client.get("/api/cards")

    assert response.json()[0]["last_run"] == {
        "id": run_id, "automation_id": 7, "automation_name": "Revisar card", "status": "failed",
        "created_at": now - 100, "started_at": now - 99, "ended_at": now - 40, "triage": "error",
        "attention_at": now - 20,
    }
    assert "secret detail" not in response.text and "failure_detail" not in response.text


def test_a_card_without_runs_has_a_null_last_run(client, tmp_path):
    card_id = _card(tmp_path)

    assert _board(client)[card_id]["last_run"] is None


def test_an_unknown_status_is_not_an_error(client, tmp_path):
    card_id = _card(tmp_path)
    insert_run(_db(tmp_path), card_id, status="exploded", created_at=time.time() - 100)

    assert _board(client)[card_id]["last_run"]["status"] == "exploded"


def test_each_card_and_subcard_brings_only_its_own_run(client, tmp_path):
    only_child_parent = _card(tmp_path, titulo="Só o filho")
    only_child = _card(tmp_path, parent_id=only_child_parent)
    silent_sibling = _card(tmp_path, parent_id=only_child_parent)
    only_parent = _card(tmp_path, titulo="Só o pai")
    silent_child = _card(tmp_path, parent_id=only_parent)
    both = _card(tmp_path, titulo="Ambos")
    active_child = _card(tmp_path, parent_id=both)
    ended_child = _card(tmp_path, parent_id=both)
    now = time.time()
    child_run = _running(tmp_path, only_child)
    parent_run = insert_run(_db(tmp_path), only_parent, created_at=now - 300)
    both_run = insert_run(_db(tmp_path), both, status="failed", created_at=now - 300)
    active_run = _running(tmp_path, active_child, automation_id=8)
    ended_run = insert_run(_db(tmp_path), ended_child, created_at=now - 100)

    board = _board(client)

    def runs_of(card_id):
        return {sub["id"]: sub["last_run"] and sub["last_run"]["id"] for sub in board[card_id]["subcards"]}

    assert board[only_child_parent]["last_run"] is None
    assert runs_of(only_child_parent) == {only_child: child_run, silent_sibling: None}
    assert board[only_parent]["last_run"]["id"] == parent_run
    assert runs_of(only_parent) == {silent_child: None}
    assert board[both]["last_run"]["id"] == both_run
    assert runs_of(both) == {active_child: active_run, ended_child: ended_run}


def test_the_runs_are_read_in_one_call_with_the_ids_of_cards_and_subcards(client, tmp_path, monkeypatch):
    import app.main as main_mod

    first = _card(tmp_path)
    child = _card(tmp_path, parent_id=first)
    second = _card(tmp_path)
    spy = AsyncMock(wraps=main_mod.automation_service.last_runs_of_cards)
    monkeypatch.setattr(main_mod.automation_service, "last_runs_of_cards", spy)

    _board(client)

    assert spy.await_count == 1
    assert sorted(spy.await_args.args[0]) == sorted([first, child, second])


def test_a_new_subcard_answers_with_a_null_last_run(client, tmp_path):
    parent = _card(tmp_path)

    response = client.post(f"/api/cards/{parent}/subcards", json={"titulo": "Filho"})

    assert response.status_code == 201 and response.json()["last_run"] is None


def test_a_failing_read_of_the_runs_keeps_the_board_and_the_questions(client, tmp_path, monkeypatch, caplog):
    import app.main as main_mod

    parent = _card(tmp_path)
    child = _card(tmp_path, parent_id=parent)
    _ask(tmp_path, parent)
    _running(tmp_path, parent)
    _running(tmp_path, child, automation_id=8)
    broken = AsyncMock(side_effect=RuntimeError("secret detail"))
    healthy = main_mod.automation_store.last_runs_by_card
    caplog.set_level(logging.WARNING)

    def logged():
        return [r.getMessage() for r in caplog.records if "last runs" in r.getMessage()]

    monkeypatch.setattr(main_mod.automation_store, "last_runs_by_card", broken)
    card = _board(client)[parent]
    _board(client)

    assert card["last_run"] is None and card["subcards"][0]["last_run"] is None
    assert [question["question"] for question in card["questions"]] == ["Qual?"]
    assert len(logged()) == 1 and "RuntimeError" in logged()[0] and "secret detail" not in caplog.text

    monkeypatch.setattr(main_mod.automation_store, "last_runs_by_card", healthy)
    assert _board(client)[parent]["last_run"]["status"] == "running"
    monkeypatch.setattr(main_mod.automation_store, "last_runs_by_card", broken)
    _board(client)

    assert len(logged()) == 2
