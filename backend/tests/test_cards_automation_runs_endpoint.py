"""Card 415: `GET /api/cards/{id}/automation-runs`, the "Runs" section of the card. Newest first, the skipped
runs included, the total, 404 for a card that does not exist or was deleted, and the history stays after the chat of a run is
erased by the retention."""
from __future__ import annotations

import json
import sqlite3
import time
import uuid

from tests.test_hooks_cards import _insert_card_direct, client  # noqa: F401  (fixture)


def insert_run(db_path: str, card_id: int | None, *, status: str = "succeeded", created_at: float,
               automation_id: int = 7, warnings: list | None = None, **extra) -> str:
    """A run row written straight to the table: the runner is not what these tests are about."""
    run_id = uuid.uuid4().hex
    row = {
        "id": run_id, "automation_id": automation_id, "automation_name": "Revisar card",
        "automation_snapshot": json.dumps({"agent_kind": "claude"}), "status": status, "trigger_source": "card_event",
        "card_id": card_id, "project_ref": "meu-projeto", "context": json.dumps({"values": {"card.title": "T"}}),
        "warnings": json.dumps(warnings or []), "created_at": created_at, "queued_at": created_at,
        "updated_at": created_at, "started_at": created_at + 1, "ended_at": created_at + 60, **extra,
    }
    conn = sqlite3.connect(db_path)
    try:
        with conn:
            conn.execute(f"INSERT INTO automation_runs ({', '.join(row)}) VALUES ({', '.join('?' for _ in row)})",
                         tuple(row.values()))
    finally:
        conn.close()
    return run_id


def test_the_runs_of_a_card_come_newest_first_with_the_skipped_and_the_total(client, tmp_path):
    db = str(tmp_path / "sessions.db")
    card_id = _insert_card_direct(db, titulo="Com automação", projeto_id="meu-projeto")
    other = _insert_card_direct(db, titulo="Outro", projeto_id="meu-projeto")
    now = time.time()
    old = insert_run(db, card_id, status="failed", created_at=now - 300, failure_kind="timeout",
                     failure_detail="took too long")
    new = insert_run(db, card_id, status="succeeded_with_warnings", created_at=now - 100,
                     warnings=[{"code": "tools_denied", "tools": ["Bash"]}], main_outcome="succeeded",
                     on_finish_state="done")
    skipped = insert_run(db, card_id, status="skipped", created_at=now - 50, failure_kind="chain_rate_limited",
                         repeat_count=2)
    insert_run(db, other, created_at=now - 10)

    response = client.get(f"/api/cards/{card_id}/automation-runs")

    assert response.status_code == 200
    body = response.json()
    assert body["total"] == 3
    assert [run["id"] for run in body["runs"]] == [skipped, new, old]
    assert (body["runs"][0]["status"], body["runs"][0]["failure_kind"], body["runs"][0]["repeat_count"]) == (
        "skipped", "chain_rate_limited", 2)
    first = body["runs"][1]
    assert first == {
        "id": new, "automation_id": 7, "automation_name": "Revisar card", "trigger_source": "card_event",
        "status": "succeeded_with_warnings", "main_outcome": "succeeded", "on_finish_state": "done",
        "failure_kind": None, "failure_detail": None, "warnings": ["tools_denied"], "attempt_count": 0, "tries_used": 0,
        "queued_at": now - 100, "started_at": now - 99, "ended_at": now - 40, "repeat_count": 0,
        "pause": None, "paused_at": None, "resumed_at": None, "resumes_next": False,
    }
    assert body["runs"][2]["failure_kind"] == "timeout"


def test_the_section_shows_at_most_20_runs_and_counts_them_all(client, tmp_path):
    db = str(tmp_path / "sessions.db")
    card_id = _insert_card_direct(db, titulo="Muitas", projeto_id="meu-projeto")
    now = time.time()
    for index in range(23):
        insert_run(db, card_id, created_at=now - index, status="skipped" if index % 4 == 0 else "succeeded")

    body = client.get(f"/api/cards/{card_id}/automation-runs").json()

    assert len(body["runs"]) == 20 and body["total"] == 23


def test_a_card_without_runs_has_an_empty_history(client, tmp_path):
    card_id = _insert_card_direct(str(tmp_path / "sessions.db"), titulo="Sem", projeto_id="meu-projeto")

    assert client.get(f"/api/cards/{card_id}/automation-runs").json() == {"runs": [], "total": 0}


def test_a_missing_or_deleted_card_is_404(client, tmp_path):
    card_id = _insert_card_direct(str(tmp_path / "sessions.db"), titulo="Apagar", projeto_id="meu-projeto")
    client.delete(f"/api/cards/{card_id}")

    assert client.get(f"/api/cards/{card_id}/automation-runs").status_code == 404
    assert client.get("/api/cards/999999/automation-runs").status_code == 404


def test_the_history_stays_after_the_chat_of_the_run_is_erased(client, tmp_path):
    """Criterion 4: the retention erases the chat, never the run nor its attempt."""
    import app.main as main_mod

    db = str(tmp_path / "sessions.db")
    card_id = _insert_card_direct(db, titulo="Histórico", projeto_id="meu-projeto")
    run_id = insert_run(db, card_id, created_at=time.time() - 3600)
    key = "meu-projeto::claude::purged"
    conn = sqlite3.connect(db)
    with conn:
        conn.execute("INSERT INTO chat_sessions (session_key, project_ref, agent_id, cwd, origin, automation_run_id, "
                     "created_at, updated_at) VALUES (?, 'meu-projeto', 'claude', 'C:/x', 'automation', ?, 1.0, 1.0)",
                     (key, run_id))
        conn.execute("INSERT INTO chat_events (session_key, seq, ts, kind, payload) VALUES (?, 1, 1.0, "
                     "'message.user', '{}')", (key,))
        conn.execute("INSERT INTO automation_run_attempts (id, run_id, attempt_no, agent_id, agent_kind, status, "
                     "chat_session_key, started_at) VALUES ('att-1', ?, 1, 'claude', 'claude', 'succeeded', ?, 1.0)",
                     (run_id, key))
    conn.close()

    client.portal.call(main_mod._purge_automation_chat, key)

    conn = sqlite3.connect(db)
    try:
        assert conn.execute("SELECT COUNT(*) FROM chat_sessions WHERE session_key = ?", (key,)).fetchone() == (0,)
        assert conn.execute("SELECT COUNT(*) FROM chat_events WHERE session_key = ?", (key,)).fetchone() == (0,)
        assert conn.execute("SELECT chat_session_key FROM automation_run_attempts").fetchall() == [(key,)]
    finally:
        conn.close()
    body = client.get(f"/api/cards/{card_id}/automation-runs").json()
    assert [run["id"] for run in body["runs"]] == [run_id]


def test_a_paused_run_tells_the_card_since_when_it_waits(client, tmp_path):
    db = str(tmp_path / "sessions.db")
    card_id = _insert_card_direct(db, titulo="Pausado", projeto_id="meu-projeto")
    insert_run(db, card_id, status="waiting_answers", created_at=time.time() - 60, ended_at=None,
               wait_state=json.dumps({"attempt_no": 1, "paused_at": 100.0, "question_ids": [4, 5]}))

    [run] = client.get(f"/api/cards/{card_id}/automation-runs").json()["runs"]

    assert run["pause"] == {"paused_at": 100.0, "resume_at": None, "pending_count": 2}
    assert run["paused_at"] == 100.0


def test_a_run_that_left_its_pause_still_tells_when_it_paused(client, tmp_path):
    db = str(tmp_path / "sessions.db")
    card_id = _insert_card_direct(db, titulo="Retomado", projeto_id="meu-projeto")
    insert_run(db, card_id, status="cancelled", created_at=time.time() - 60,
               wait_state=json.dumps({"attempt_no": 1, "paused_at": 100.0}))

    [run] = client.get(f"/api/cards/{card_id}/automation-runs").json()["runs"]

    assert (run["pause"], run["paused_at"]) == (None, 100.0)
