"""CA30: the four tables appear next to the legacy ones without touching them, a second boot changes nothing."""
from __future__ import annotations

import sqlite3

import pytest

from app.automation.store import AutomationStore
from app.chat.store import ChatStore
from app.conversation_store import ConversationStore

TABLES = {"automations", "automation_runs", "automation_run_attempts", "monitor_layouts"}
INDEXES = {
    "ux_automation_runs_active_pair", "ux_automation_runs_dedupe", "ix_automation_runs_status",
    "ix_automation_runs_automation",
}


def _legacy_db(path) -> None:
    """A database as it was before the automations: only the tables of today, with data in them."""
    conn = sqlite3.connect(path)
    conn.executescript(
        """
        CREATE TABLE sessions (session_key TEXT PRIMARY KEY, claude_session_id TEXT NOT NULL);
        INSERT INTO sessions VALUES ('legacy-key', 'legacy-id');
        CREATE TABLE cards (id INTEGER PRIMARY KEY AUTOINCREMENT, titulo TEXT NOT NULL);
        INSERT INTO cards (titulo) VALUES ('kept');
        """
    )
    conn.commit()
    conn.close()


def _schema(path) -> tuple[set[str], set[str], list]:
    conn = sqlite3.connect(path)
    try:
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        indexes = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index'")}
        columns = [tuple(r) for r in conn.execute("PRAGMA table_info(automation_runs)")]
        return tables, indexes, columns
    finally:
        conn.close()


@pytest.mark.asyncio
async def test_initialize_twice_on_a_legacy_database_adds_the_four_tables_and_changes_nothing_else(tmp_path):
    path = str(tmp_path / "sessions.db")
    _legacy_db(path)
    snapshots = []
    for _ in range(2):
        store = AutomationStore(db_path=path)
        await store.initialize()
        await store.close()
        snapshots.append(_schema(path))

    tables, indexes, _ = snapshots[0]
    assert TABLES <= tables and INDEXES <= indexes
    assert snapshots[0] == snapshots[1]  # the second boot changed nothing
    conn = sqlite3.connect(path)
    assert conn.execute("SELECT claude_session_id FROM sessions").fetchall() == [("legacy-id",)]
    assert conn.execute("SELECT titulo FROM cards").fetchall() == [("kept",)]
    conn.close()


@pytest.mark.asyncio
async def test_the_columns_of_phase_two_exist_and_are_inert(tmp_path):
    path = str(tmp_path / "sessions.db")
    store = AutomationStore(db_path=path)
    await store.initialize()
    await store.close()

    _, _, run_columns = _schema(path)
    names = {c[1] for c in run_columns}
    assert {"trigger_event_id", "dedupe_key", "chain_depth", "parent_run_id", "next_attempt_at", "context"} <= names
    conn = sqlite3.connect(path)
    automation_columns = {r[1] for r in conn.execute("PRAGMA table_info(automations)")}
    assert {"trigger_config", "on_finish", "retry_max", "next_fire_at", "fire_count", "last_fired_at"} <= automation_columns
    attempt_columns = {r[1] for r in conn.execute("PRAGMA table_info(automation_run_attempts)")}
    assert {"chat_session_key", "pty_key", "error_kind", "resets_at", "process_identity", "output_tail"} <= attempt_columns
    conn.close()


@pytest.mark.asyncio
async def test_every_store_of_the_file_boots_twice_in_the_same_order_as_the_app(tmp_path):
    path = str(tmp_path / "sessions.db")
    _legacy_db(path)
    for _ in range(2):
        conversations, chat, automations = ConversationStore(db_path=path), ChatStore(db_path=path), AutomationStore(db_path=path)
        for store in (conversations, chat, automations):
            await store.initialize()
        for store in (conversations, chat, automations):
            await store.close()

    tables, indexes, _ = _schema(path)
    assert TABLES <= tables and INDEXES <= indexes and "chat_sessions" in tables
