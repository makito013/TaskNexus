"""CA30: the four tables appear next to the legacy ones without touching them, a second boot changes nothing."""
from __future__ import annotations

import sqlite3

import pytest

from app.automation.store import AutomationStore
from app.chat.store import ChatStore
from app.conversation_store import ConversationStore

TABLES = {"automations", "automation_runs", "automation_run_attempts", "monitor_layouts"}
INDEXES = {
    "ux_automation_runs_active_pair_v2", "ux_automation_runs_dedupe", "ix_automation_runs_status",
    "ix_automation_runs_automation", "ix_automation_runs_wake", "ix_monitor_layouts_scope",
}
PHASE2_RUN_COLUMNS = ("trigger_detail", "repeat_count", "main_outcome", "on_finish_state", "attention_at")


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


# -- phase 2 (decision T1, contingency C34) ----------------------------------------------------------------------


def _automation_values(name: str) -> dict:
    return {
        "name": name, "product": "board", "trigger_type": "manual", "command": "go", "params": [],
        "agent_id": "claude", "agent_kind": "claude", "model": None, "folder_ref": "proj", "use_card_folder": True,
        "permission_mode": "tool_list", "allowed_tools": ["Read"], "approve_all_confirmed_at": None,
        "max_duration_seconds": 3600, "idle_end_seconds": None, "enabled": True,
    }


async def _phase1_db(path: str) -> None:
    """A database as phase 1 left it: its tables without the phase 2 columns and index, and one automation whose
    `retry_max` holds the schema default (6) phase 1 never wrote."""
    store = AutomationStore(db_path=path)
    await store.initialize()
    await store.create_automation(_automation_values("phase 1"))
    await store.close()
    conn = sqlite3.connect(path)
    with conn:
        conn.execute("DROP INDEX ix_automation_runs_wake")
        for column in PHASE2_RUN_COLUMNS:
            conn.execute(f"ALTER TABLE automation_runs DROP COLUMN {column}")
        conn.execute("ALTER TABLE automations DROP COLUMN dedup_discarded_count")
        conn.execute("UPDATE automations SET retry_max = 6")
    conn.close()


def _retry_max(path: str) -> dict:
    conn = sqlite3.connect(path)
    try:
        return dict(conn.execute("SELECT name, retry_max FROM automations"))
    finally:
        conn.close()


@pytest.mark.asyncio
async def test_phase1_database_gains_phase2_columns_idempotently(tmp_path):
    path = str(tmp_path / "sessions.db")
    await _phase1_db(path)
    snapshots = []
    for _ in range(2):
        store = AutomationStore(db_path=path)
        await store.initialize()
        await store.close()
        snapshots.append(_schema(path))

    _, indexes, run_columns = snapshots[0]
    assert set(PHASE2_RUN_COLUMNS) <= {c[1] for c in run_columns} and INDEXES <= indexes
    assert snapshots[0] == snapshots[1]
    conn = sqlite3.connect(path)
    assert "dedup_discarded_count" in {r[1] for r in conn.execute("PRAGMA table_info(automations)")}
    conn.close()


@pytest.mark.asyncio
async def test_phase1_automations_get_retry_max_zero_once(tmp_path):
    path = str(tmp_path / "sessions.db")
    await _phase1_db(path)

    store = AutomationStore(db_path=path)
    await store.initialize()
    created_after = await store.create_automation({**_automation_values("phase 2"), "retry_max": 6})
    await store.close()
    assert _retry_max(path) == {"phase 1": 0, "phase 2": 6}
    assert created_after["retry_max"] == 6

    store = AutomationStore(db_path=path)  # a second boot never resets again
    await store.initialize()
    await store.close()
    assert _retry_max(path) == {"phase 1": 0, "phase 2": 6}


@pytest.mark.asyncio
async def test_a_failed_reset_rolls_the_new_column_back_and_the_next_boot_does_both(tmp_path, monkeypatch):
    path = str(tmp_path / "sessions.db")
    await _phase1_db(path)

    async def broken(self):
        raise RuntimeError("crash between the column and the reset")

    monkeypatch.setattr(AutomationStore, "_reset_phase1_retries", broken)
    store = AutomationStore(db_path=path)
    with pytest.raises(RuntimeError):
        await store.initialize()
    await store.close()
    conn = sqlite3.connect(path)
    assert "dedup_discarded_count" not in {r[1] for r in conn.execute("PRAGMA table_info(automations)")}
    conn.close()
    assert _retry_max(path) == {"phase 1": 6}

    monkeypatch.undo()
    store = AutomationStore(db_path=path)
    await store.initialize()
    await store.close()
    assert _retry_max(path) == {"phase 1": 0}


@pytest.mark.asyncio
async def test_an_existing_database_gains_max_concurrent_runs_as_no_limit(tmp_path):
    path = str(tmp_path / "sessions.db")
    store = AutomationStore(db_path=path)
    await store.initialize()
    await store.create_automation(_automation_values("old"))
    await store.close()
    conn = sqlite3.connect(path)
    with conn:
        conn.execute("ALTER TABLE automations DROP COLUMN max_concurrent_runs")
    conn.close()

    for _ in range(2):
        store = AutomationStore(db_path=path)
        await store.initialize()
        (old,) = await store.list_automations()
        assert old["max_concurrent_runs"] is None
        await store.update_automation(old["id"], {"max_concurrent_runs": None})
        await store.close()


@pytest.mark.asyncio
async def test_wake_index_exists(tmp_path):
    path = str(tmp_path / "sessions.db")
    store = AutomationStore(db_path=path)
    await store.initialize()
    await store.close()

    conn = sqlite3.connect(path)
    try:
        columns = [r[2] for r in conn.execute("PRAGMA index_info(ix_automation_runs_wake)")]
    finally:
        conn.close()
    assert columns == ["status", "next_attempt_at"]


# -- card 414: the triage columns and the backfill of the history ----------------------------------------------------

# (status, attention_at, the triage the backfill gives)
HISTORY = (
    ("failed", None, None), ("interrupted", None, None), ("failed", 5.0, "error"), ("interrupted", 5.0, "error"),
    ("succeeded_with_warnings", None, "done"), ("succeeded_with_warnings", 5.0, "done"), ("succeeded", 5.0, "done"),
    ("cancelled", 5.0, "done"), ("succeeded", None, None), ("cancelled", None, None), ("skipped", None, None),
    ("skipped", 5.0, None), ("queued", None, None), ("running", 5.0, None), ("waiting_retry", None, None),
)


async def _db_before_triage(path: str) -> None:
    """A database as it was before card 414: one run per line of `HISTORY`, without the columns of the triage."""
    store = AutomationStore(db_path=path)
    await store.initialize()
    automation = await store.create_automation(_automation_values("old"))
    for index, (status, attention_at, _) in enumerate(HISTORY):
        await store.insert_run({
            "id": f"r{index}", "automation_id": automation["id"], "automation_name": "old", "automation_snapshot": {},
            "trigger_source": "manual", "project_ref": "proj",
        })
        await store.update_run(f"r{index}", status=status, attention_at=attention_at)
    await store.close()
    conn = sqlite3.connect(path)
    with conn:
        for column in ("triage", "triaged_at"):
            conn.execute(f"ALTER TABLE automation_runs DROP COLUMN {column}")
    conn.close()


def _rows(path: str, columns: str) -> list[tuple]:
    conn = sqlite3.connect(path)
    try:
        return conn.execute(f"SELECT {columns} FROM automation_runs ORDER BY rowid").fetchall()
    finally:
        conn.close()


@pytest.mark.asyncio
async def test_the_triage_backfill_files_only_what_would_wait_and_leaves_the_rest_of_the_row(tmp_path):
    path = str(tmp_path / "sessions.db")
    await _db_before_triage(path)
    untouched = _rows(path, "id, status, attention_at, ended_at, updated_at")

    store = AutomationStore(db_path=path)
    await store.initialize()
    waiting = await store.list_runs(view="attention", limit=200)
    errors = await store.list_runs(view="errors", limit=200)
    await store.close()

    assert _rows(path, "triage, triaged_at") == [(triage, None) for _, _, triage in HISTORY]
    assert _rows(path, "id, status, attention_at, ended_at, updated_at") == untouched
    assert waiting == []  # nothing of the history waits for a decision
    assert {run["id"] for run in errors} == {"r0", "r1", "r2", "r3"}


@pytest.mark.asyncio
async def test_the_triage_backfill_runs_once(tmp_path):
    path = str(tmp_path / "sessions.db")
    await _db_before_triage(path)
    store = AutomationStore(db_path=path)
    await store.initialize()
    await store.clear_triage("r4")
    await store.close()

    store = AutomationStore(db_path=path)
    await store.initialize()
    waiting = await store.list_runs(view="attention")
    await store.close()

    assert [run["id"] for run in waiting] == ["r4"]


@pytest.mark.asyncio
async def test_a_failed_backfill_rolls_the_triage_columns_back_and_the_next_boot_does_both(tmp_path, monkeypatch):
    path = str(tmp_path / "sessions.db")
    await _db_before_triage(path)

    async def broken(self):
        raise RuntimeError("crash between the columns and the backfill")

    monkeypatch.setattr(AutomationStore, "_backfill_triage", broken)
    store = AutomationStore(db_path=path)
    with pytest.raises(RuntimeError):
        await store.initialize()
    await store.close()
    assert not {"triage", "triaged_at"} & {column[1] for column in _schema(path)[2]}

    monkeypatch.undo()
    store = AutomationStore(db_path=path)
    await store.initialize()
    await store.close()
    assert _rows(path, "triage") == [(triage,) for _, _, triage in HISTORY]


@pytest.mark.asyncio
async def test_an_existing_database_gains_the_columns_of_the_card_moves(tmp_path):
    path = str(tmp_path / "sessions.db")
    store = AutomationStore(db_path=path)
    await store.initialize()
    old = await store.create_automation({**_automation_values("old"), "on_finish": {"move_to_column": "feito"}})
    await store.insert_run({
        "id": "run-1", "automation_id": old["id"], "automation_name": "old", "automation_snapshot": {},
        "trigger_source": "manual", "project_ref": "proj",
    })
    await store.close()
    conn = sqlite3.connect(path)
    with conn:
        conn.execute("ALTER TABLE automations DROP COLUMN on_start")
        conn.execute("ALTER TABLE automation_runs DROP COLUMN card_column")
    conn.close()

    for _ in range(2):
        store = AutomationStore(db_path=path)
        await store.initialize()
        (row,) = await store.list_automations()
        assert row["on_start"] == {} and row["on_finish"] == {"move_to_column": "feito"}
        assert (await store.get_run("run-1"))["card_column"] is None
        await store.close()


# -- the pause for answers (card 465) -------------------------------------------------------------------------------

OLD_PAIR_INDEX = "ux_automation_runs_active_pair"


async def _db_before_the_pause(path, *runs) -> None:
    """A database of the version before the pause, with these runs `(id, card_id, status)` of one automation."""
    store = AutomationStore(db_path=path)
    await store.initialize()
    automation = await store.create_automation(_automation_values("old"))
    await store.close()
    conn = sqlite3.connect(path)
    with conn:
        conn.execute(f"DROP INDEX {OLD_PAIR_INDEX}_v2")
        for column in ("wait_state", "resume_priority_at"):
            conn.execute(f"ALTER TABLE automation_runs DROP COLUMN {column}")
        for run_id, card_id, status in runs:
            conn.execute(
                "INSERT INTO automation_runs (id, automation_id, automation_name, automation_snapshot, trigger_source, "
                "project_ref, card_id, status, queued_at, created_at, updated_at) "
                "VALUES (?, ?, 'old', '{}', 'manual', 'proj', ?, ?, 1, 1, 1)", (run_id, automation["id"], card_id, status))
    conn.close()


def _create_old_index(path):
    conn = sqlite3.connect(path)
    with conn:
        conn.execute(
            f"CREATE UNIQUE INDEX {OLD_PAIR_INDEX} ON automation_runs(automation_id, card_id) "
            "WHERE card_id IS NOT NULL AND status IN ('queued','running','waiting_retry')"
        )
    conn.close()


@pytest.mark.asyncio
async def test_an_existing_database_gains_the_pause_and_its_index_replaces_the_old_one(tmp_path):
    path = str(tmp_path / "sessions.db")
    await _db_before_the_pause(path, ("live", 7, "waiting_retry"), ("over", 7, "succeeded"))
    _create_old_index(path)

    for _ in range(2):
        store = AutomationStore(db_path=path)
        await store.initialize()
        assert store.answer_pause_ready
        row = await store.get_run("live")
        assert (row["status"], row["wait_state"], row["resume_priority_at"]) == ("waiting_retry", None, None)
        await store.close()
        assert {name for name in _schema(path)[1] if name.startswith(OLD_PAIR_INDEX)} == {f"{OLD_PAIR_INDEX}_v2"}

    conn = sqlite3.connect(path)
    with conn:
        conn.execute("UPDATE automation_runs SET status = 'waiting_answers' WHERE id = 'live'")
    with pytest.raises(sqlite3.IntegrityError):  # a paused run holds its pair
        conn.execute("UPDATE automation_runs SET status = 'queued' WHERE id = 'over'")
    conn.close()


@pytest.mark.asyncio
async def test_a_database_where_the_new_index_cannot_exist_keeps_the_old_one_and_every_run(tmp_path):
    path = str(tmp_path / "sessions.db")
    # Two active runs of one pair: only a database somebody changed by hand, or an older version ran over, has them.
    await _db_before_the_pause(path, ("one", 7, "waiting_answers"), ("two", 7, "queued"))
    _create_old_index(path)

    for _ in range(2):
        store = AutomationStore(db_path=path)
        await store.initialize()
        assert not store.answer_pause_ready
        assert [(await store.get_run(run_id))["status"] for run_id in ("one", "two")] == ["waiting_answers", "queued"]
        await store.close()
        assert {name for name in _schema(path)[1] if name.startswith(OLD_PAIR_INDEX)} == {OLD_PAIR_INDEX}
