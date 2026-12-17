"""CA06: a phase 3 database gets the named grids once, with every panel where it was, or stays exactly as it was."""
from __future__ import annotations

import json
import sqlite3

import pytest

from app.automation import store as store_module
from app.automation.store import AutomationStore, _dump

PHASE3_LAYOUTS = """CREATE TABLE monitor_layouts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    source TEXT NOT NULL,
    workspace_key TEXT,
    panels TEXT NOT NULL DEFAULT '[]',
    position INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
)"""
RUNS = [{"kind": "terminal", "ref": {"run_id": "r1"}}, {"kind": "chat", "ref": {"run_id": "r2"}}]
CHATS = [{"kind": "chat", "ref": {"chat_session_key": "pasta::claude::é"}}]


def phase3_db(path) -> None:
    """Raw DDL and rows, as phase 3 wrote them: the name of a grid was its id."""
    rows = [
        ("automations", "automations", "automations", None, _dump(RUNS)),
        ("project:.w3", "project:.w3", "project", ".w3", _dump(CHATS)),
        ("project:pasta-legada", "project:pasta-legada", "project", "pasta-legada", _dump([])),  # only opened
        ("project:x", "Renamed by hand", "project", "x", _dump([])),
    ]
    conn = sqlite3.connect(path)
    conn.execute(PHASE3_LAYOUTS)
    conn.executemany(
        "INSERT INTO monitor_layouts (id, name, source, workspace_key, panels, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, 10.0, 20.0)", rows,
    )
    conn.commit()
    conn.close()


def snapshot(path) -> tuple[list, list, list]:
    conn = sqlite3.connect(path)
    try:
        return (
            conn.execute("PRAGMA table_info(monitor_layouts)").fetchall(),
            conn.execute("PRAGMA index_info(ix_monitor_layouts_scope)").fetchall(),
            conn.execute("SELECT * FROM monitor_layouts ORDER BY id").fetchall(),
        )
    finally:
        conn.close()


async def boot(path) -> None:
    store = AutomationStore(db_path=path)
    try:
        await store.initialize()
    finally:
        await store.close()


@pytest.mark.asyncio
async def test_phase3_database_is_migrated_once(tmp_path):
    path = str(tmp_path / "sessions.db")
    phase3_db(path)

    await boot(path)

    conn = sqlite3.connect(path)
    rows = conn.execute(
        "SELECT id, name, workspace_key, panels, position, revision, created_at, updated_at FROM monitor_layouts "
        "ORDER BY id").fetchall()
    conn.close()
    assert [(*row[:3], json.loads(row[3]), *row[4:]) for row in rows] == [
        ("automations", "Grade 1", None, RUNS, 0, 1, 10.0, 20.0),
        ("project:.w3", "Grade 1", ".w3", CHATS, 0, 1, 10.0, 20.0),
        ("project:x", "Renamed by hand", "x", [], 0, 1, 10.0, 20.0),
    ]
    assert [column[2] for column in snapshot(path)[1]] == ["source", "workspace_key", "position"]


@pytest.mark.asyncio
async def test_store_init_twice_is_noop(tmp_path):
    path = str(tmp_path / "sessions.db")
    phase3_db(path)
    await boot(path)
    conn = sqlite3.connect(path)
    with conn:  # a grid that looks like a phase 3 row after the migration: the user named it so, and emptied it
        conn.execute("UPDATE monitor_layouts SET name = 'automations', panels = '[]', revision = 5 WHERE id = 'automations'")
    conn.close()
    before = snapshot(path)

    await boot(path)

    assert snapshot(path) == before


@pytest.mark.asyncio
async def test_a_new_database_goes_through_the_same_migration(tmp_path):
    path = str(tmp_path / "sessions.db")

    await boot(path)

    columns, index, rows = snapshot(path)
    assert "revision" in {column[1] for column in columns} and len(index) == 3 and rows == []


@pytest.mark.asyncio
async def test_failed_migration_rolls_back(tmp_path, monkeypatch):
    path = str(tmp_path / "sessions.db")
    phase3_db(path)
    columns, _, rows = snapshot(path)
    steps = store_module._LAYOUTS_PHASE4_STEPS
    monkeypatch.setattr(store_module, "_LAYOUTS_PHASE4_STEPS", (*steps[:2], "SELECT * FROM no_such_table", *steps[2:]))

    with pytest.raises(sqlite3.OperationalError):
        await boot(path)

    after_columns, _, after_rows = snapshot(path)
    assert (after_columns, after_rows) == (columns, rows)  # no column, and the empty row is back

    monkeypatch.undo()
    await boot(path)
    assert [row[0] for row in snapshot(path)[2]] == ["automations", "project:.w3", "project:x"]


def phase3_put(path, layout_id: str, source: str, workspace_key: str | None, panels: list) -> None:
    """The upsert of the phase 3 code (`de752ee`), which knows nothing about `revision`."""
    conn = sqlite3.connect(path)
    with conn:
        conn.execute(
            "INSERT INTO monitor_layouts (id, name, source, workspace_key, panels, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, 30.0, 40.0) ON CONFLICT(id) DO UPDATE SET panels = excluded.panels, "
            "updated_at = excluded.updated_at", (layout_id, layout_id, source, workspace_key, _dump(panels)),
        )
    conn.close()


async def write_pin(store: AutomationStore) -> dict:
    return (await store.pin_panels("automations", CHATS))[0]


async def write_rename(store: AutomationStore) -> dict:
    return (await store.rename_layout("automations", "Builds"))[0]


async def write_legacy_put(store: AutomationStore) -> dict:
    return await store.replace_layout_panels("automations", CHATS)


WRITES = [
    pytest.param(write_pin, "Grade 1", RUNS + CHATS, id="pin"),
    pytest.param(write_rename, "Builds", RUNS, id="rename"),
    pytest.param(write_legacy_put, "Grade 1", CHATS, id="legacy_put"),
]


@pytest.mark.asyncio
@pytest.mark.parametrize("write, name, panels", WRITES)
async def test_a_row_written_by_the_phase3_code_after_the_migration_is_writable(tmp_path, write, name, panels):
    """The server went back to phase 3 for a while, then forward again: its rows have revision 0."""
    path = str(tmp_path / "sessions.db")
    await boot(path)
    phase3_put(path, "automations", "automations", None, RUNS)

    store = AutomationStore(db_path=path)
    await store.initialize()
    try:
        [found] = await store.list_layouts("automations", None)
        assert (found["name"], found["panels"], found["revision"]) == ("Grade 1", RUNS, 1)
        saved = await write(store)
        assert (saved["name"], saved["panels"], saved["revision"]) == (name, panels, 2)
        assert await store.list_layouts("automations", None) == [saved]
    finally:
        await store.close()


@pytest.mark.asyncio
async def test_a_row_written_by_the_phase3_code_is_deletable_beside_other_grids(tmp_path):
    path = str(tmp_path / "sessions.db")
    store = AutomationStore(db_path=path)
    await store.initialize()
    other, _ = await store.create_layout("automations", None, "Grade 2", [])
    await store.delete_layout("automations", 1)
    await store.close()
    phase3_put(path, "automations", "automations", None, RUNS)

    store = AutomationStore(db_path=path)
    await store.initialize()
    try:
        deleted, left = await store.delete_layout("automations", 1)
        assert deleted["panels"] == RUNS and [row["id"] for row in left] == [other["id"]]
    finally:
        await store.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("write, name, panels", WRITES)
async def test_a_row_written_by_the_phase3_code_while_the_store_is_open_is_writable(tmp_path, write, name, panels):
    """An old server still running on the same file: no boot of the new one comes between its row and the write."""
    path = str(tmp_path / "sessions.db")
    store = AutomationStore(db_path=path)
    await store.initialize()
    try:
        phase3_put(path, "automations", "automations", None, RUNS)
        saved = await write(store)
        assert (saved["panels"], saved["revision"], saved["created_at"]) == (panels, 1, 30.0)
        assert await store.list_layouts("automations", None) == [saved]
    finally:
        await store.close()


@pytest.mark.asyncio
async def test_the_boot_normalization_only_touches_rows_without_revision(tmp_path):
    path = str(tmp_path / "sessions.db")
    await boot(path)
    phase3_put(path, "automations", "automations", None, RUNS)
    phase3_put(path, "project:opened", "project", "opened", [])  # the GET of phase 3 wrote it, nothing in it
    conn = sqlite3.connect(path)
    with conn:
        conn.executemany(
            "INSERT INTO monitor_layouts (id, name, source, workspace_key, panels, position, revision, created_at, "
            "updated_at) VALUES (?, ?, 'project', ?, ?, ?, ?, 1.0, 2.0)",
            [
                ("project:a", "project:a", "a", _dump(CHATS), 3, 1),
                ("project:b", "project:b", "b", "[]", 0, 7),
                ("g_" + "0" * 32, "Grade 2", "a", "[]", 1, 2),
            ],
        )
    conn.close()
    before = {row[0]: row for row in snapshot(path)[2]}

    await boot(path)

    after = {row[0]: row for row in snapshot(path)[2]}
    assert "project:opened" not in after
    written_by_phase3 = after.pop("automations")
    assert written_by_phase3[1] == "Grade 1" and written_by_phase3[-1] == 1
    assert after == {key: row for key, row in before.items() if key not in ("automations", "project:opened")}
