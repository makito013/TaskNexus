"""Card 415, `ChatStore`: the `hidden_at` column (migration of an older database), the writes that hide and unhide a chat
without moving `updated_at`, the projection the retention reads and the "a person wrote after the run" check."""
from __future__ import annotations

import sqlite3

import pytest
import pytest_asyncio

from app.chat.store import ChatStore

KEY = "proj::claude::abc123"

# `chat_sessions` as it was before `hidden_at` existed (and before the automation columns).
_OLD_DDL = """
CREATE TABLE chat_sessions (
    session_key TEXT PRIMARY KEY, project_ref TEXT NOT NULL, agent_id TEXT NOT NULL, cli_path TEXT,
    cli_version TEXT, cwd TEXT NOT NULL, add_dirs TEXT NOT NULL DEFAULT '[]', model TEXT,
    permission_mode TEXT NOT NULL DEFAULT 'default', status TEXT NOT NULL DEFAULT 'new', last_error TEXT,
    last_seq INTEGER NOT NULL DEFAULT 0, origin TEXT NOT NULL DEFAULT 'chat', runtime_owner_pid INTEGER,
    created_at REAL NOT NULL, updated_at REAL NOT NULL
)
"""


def _row(key: str = KEY, **extra) -> dict:
    return {"session_key": key, "project_ref": "proj", "agent_id": "claude", "cwd": "C:/work/proj", **extra}


def _columns(path) -> list[str]:
    conn = sqlite3.connect(path)
    try:
        return [row[1] for row in conn.execute("PRAGMA table_info(chat_sessions)")]
    finally:
        conn.close()


@pytest_asyncio.fixture
async def store(tmp_path):
    s = ChatStore(db_path=str(tmp_path / "chat.db"))
    await s.initialize()
    await s.create_chat_session(_row(origin="automation", automation_run_id="run-1", updated_at=100.0))
    yield s
    await s.close()


@pytest.mark.asyncio
async def test_an_older_database_gets_the_column_once_and_keeps_its_rows(tmp_path):
    path = tmp_path / "old.db"
    conn = sqlite3.connect(path)
    conn.execute(_OLD_DDL)
    conn.execute("INSERT INTO chat_sessions (session_key, project_ref, agent_id, cwd, created_at, updated_at) "
                 "VALUES ('old::claude::k', 'old', 'claude', 'C:/old', 1.0, 2.0)")
    conn.commit()
    conn.close()

    for _ in range(2):
        s = ChatStore(db_path=str(path))
        await s.initialize()
        row = await s.get_chat_session("old::claude::k")
        await s.close()
        assert row["hidden_at"] is None and row["updated_at"] == 2.0

    assert _columns(path).count("hidden_at") == 1


@pytest.mark.asyncio
async def test_a_new_database_is_created_with_the_column(store, tmp_path):
    assert "hidden_at" in _columns(tmp_path / "chat.db")
    assert (await store.get_chat_session(KEY))["hidden_at"] is None


@pytest.mark.asyncio
async def test_mark_hidden_keeps_the_first_instant_and_never_moves_updated_at(store):
    assert await store.mark_hidden([(KEY, 500.0)]) == 1
    assert await store.mark_hidden([(KEY, 900.0)]) == 0

    row = await store.get_chat_session(KEY)
    assert row["hidden_at"] == 500.0
    assert row["updated_at"] == 100.0


@pytest.mark.asyncio
async def test_mark_hidden_takes_many_chats_in_one_call_and_ignores_unknown_keys(store):
    await store.create_chat_session(_row("proj::claude::second", updated_at=100.0))

    changed = await store.mark_hidden([(KEY, 1.0), ("proj::claude::second", 2.0), ("nope::claude::x", 3.0)])

    assert changed == 2
    assert await store.mark_hidden([]) == 0


@pytest.mark.asyncio
async def test_hidden_is_not_updatable_through_update_chat_session(store):
    with pytest.raises(ValueError):
        await store.update_chat_session(KEY, hidden_at=1.0)


@pytest.mark.asyncio
async def test_clear_hidden_makes_the_chat_visible_without_moving_updated_at(store):
    await store.mark_hidden([(KEY, 500.0)])

    await store.clear_hidden(KEY)

    row = await store.get_chat_session(KEY)
    assert row["hidden_at"] is None and row["updated_at"] == 100.0


@pytest.mark.asyncio
async def test_retention_rows_are_the_chats_of_one_origin_without_any_content(store):
    await store.create_chat_session(_row("proj::claude::manual"))
    await store.mark_hidden([(KEY, 500.0)])

    rows = await store.list_retention_rows("automation")

    assert rows == [{
        "session_key": KEY, "automation_run_id": "run-1", "hidden_at": 500.0, "unattended_policy": None,
        "status": "new", "created_at": rows[0]["created_at"], "updated_at": 100.0,
    }]


def _event(path, seq: int, ts: float, kind: str, payload: str) -> None:
    """An event at a chosen instant (`append_event` stamps the wall clock, too coarse on Windows to order two)."""
    conn = sqlite3.connect(path)
    try:
        with conn:
            conn.execute("INSERT INTO chat_events (session_key, seq, ts, kind, payload) VALUES (?, ?, ?, ?, ?)",
                         (KEY, seq, ts, kind, payload))
    finally:
        conn.close()


@pytest.mark.asyncio
async def test_has_user_message_after_counts_a_person_and_not_an_import(store, tmp_path):
    path = tmp_path / "chat.db"
    _event(path, 1, 10.0, "message.user", '{"text": "the prompt", "origin": "ui"}')
    _event(path, 2, 20.0, "message.assistant", '{"text": "done"}')
    run_ended = 30.0
    assert await store.has_user_message_after(KEY, run_ended) is False

    _event(path, 3, 40.0, "message.user", '{"text": "imported", "origin": "import"}')
    assert await store.has_user_message_after(KEY, run_ended) is False

    _event(path, 4, 50.0, "message.user", '{"text": "a person"}')  # no origin: an older row of a person
    assert await store.has_user_message_after(KEY, run_ended) is True
    assert await store.has_user_message_after(KEY, 50.0) is False
    assert await store.has_user_message_after(KEY, 5.0) is True
