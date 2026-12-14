"""Phase 3 B1/B2: the migration of the time triggers (two columns, two tables, one index) on a copy holding rows of
phases 1 and 2 (CA03, RNF05), and the schedule reads and writes of `AutomationStore` (T3, T5, C53, C70)."""
from __future__ import annotations

import sqlite3
import uuid

import pytest
import pytest_asyncio

from app.automation.store import ActivePairError, AutomationStore

AUTOMATION = {
    "name": "Daily report", "product": "board", "trigger_type": "schedule", "command": "Write-Output ok",
    "params": [], "agent_id": "terminal", "agent_kind": "terminal", "model": None, "folder_ref": "proj",
    "use_card_folder": False, "permission_mode": "tool_list", "allowed_tools": [], "approve_all_confirmed_at": None,
    "max_duration_seconds": 300, "idle_end_seconds": None, "enabled": True,
    "trigger_config": {"kind": "daily", "at": "09:00", "skip_missed": False},
}
NEW_TABLES = {"automation_pending_occurrences", "automation_settings"}
NEW_INDEXES = {"ux_automation_runs_active_schedule", "ix_pending_due"}


class FrozenClock:
    """A clock that only moves when told: the same tick for two writes (the 15.6 ms of this machine, C53)."""

    def __init__(self, at: float = 1_765_900_000.0):
        self.at = at

    def __call__(self) -> float:
        return self.at


def run_row(automation_id: int, card_id: int | None, source: str = "schedule", **extra) -> dict:
    return {
        "id": uuid.uuid4().hex, "automation_id": automation_id, "automation_name": "Daily report",
        "automation_snapshot": {"agent_kind": "terminal"}, "trigger_source": source, "card_id": card_id,
        "project_ref": "proj", "context": {"values": {}}, **extra,
    }


def pending_row(conn, automation_id: int, card_id: int, due_at: float = 1.0) -> None:
    conn.execute(
        "INSERT INTO automation_pending_occurrences (automation_id, card_id, occurrence_key, due_at, due_date, created_at) "
        "VALUES (?, ?, ?, ?, '2026-12-14', 1.0)",
        (automation_id, card_id, f"schedule:{automation_id}:c{card_id}:2026-12-14", due_at),
    )


def sql(path, query, params=()):
    conn = sqlite3.connect(path)
    try:
        with conn:
            return conn.execute(query, params).fetchall()
    finally:
        conn.close()


@pytest_asyncio.fixture
async def clock():
    return FrozenClock()


@pytest_asyncio.fixture
async def store(tmp_path, clock):
    s = AutomationStore(db_path=str(tmp_path / "a.db"), clock=clock)
    await s.initialize()
    yield s
    await s.close()


# -- B1: the migration ----------------------------------------------------------------------------------------------


def _schema(path) -> dict:
    conn = sqlite3.connect(path)
    try:
        return {
            "objects": sorted(conn.execute("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").fetchall()),
            "automations": [tuple(r) for r in conn.execute("PRAGMA table_info(automations)")],
        }
    finally:
        conn.close()


async def _phase2_db(path: str) -> None:
    """A database as phase 2 left it (no phase 3 column, table or index), with automations of phase 1 and 2 and runs."""
    store = AutomationStore(db_path=path)
    await store.initialize()
    manual = await store.create_automation({**AUTOMATION, "trigger_type": "manual", "trigger_config": {}})
    event = await store.create_automation({
        **AUTOMATION, "name": "On review", "trigger_type": "card_event",
        "trigger_config": {"event": "entered_column", "column": "review"}, "retry_max": 2,
    })
    await store.insert_run(run_row(manual["id"], None, source="manual"))
    await store.insert_run(run_row(event["id"], 7, source="card_event", dedupe_key="evt-1", trigger_detail={"event": "moved"}))
    await store.close()
    conn = sqlite3.connect(path)
    with conn:
        conn.execute("DROP INDEX ux_automation_runs_active_schedule")
        conn.execute("DROP TABLE automation_pending_occurrences")
        conn.execute("DROP TABLE automation_settings")
        conn.execute("ALTER TABLE automations DROP COLUMN schedule_checked_at")
        conn.execute("ALTER TABLE automations DROP COLUMN schedule_zone")
    conn.close()


def _rows(path) -> dict:
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    try:
        automations = [dict(r) for r in conn.execute("SELECT * FROM automations ORDER BY id")]
        runs = [dict(r) for r in conn.execute("SELECT * FROM automation_runs ORDER BY rowid")]
        return {"automations": automations, "runs": runs}
    finally:
        conn.close()


@pytest.mark.asyncio
async def test_new_columns_and_tables_are_added_once(tmp_path):
    path = str(tmp_path / "sessions.db")
    snapshots = []
    for _ in range(2):
        store = AutomationStore(db_path=path)
        await store.initialize()
        await store.close()
        snapshots.append(_schema(path))

    names = {name for _type, name, _sql in snapshots[0]["objects"]}
    assert NEW_TABLES <= names and NEW_INDEXES <= names
    columns = {c[1]: c for c in snapshots[0]["automations"]}
    assert columns["schedule_checked_at"][2] == "REAL" and columns["schedule_zone"][2] == "TEXT"
    assert snapshots[0] == snapshots[1]  # CA03: a second boot changes nothing


@pytest.mark.asyncio
async def test_migration_on_copy_with_phase1_and_phase2_rows_changes_no_old_row(tmp_path):
    path = str(tmp_path / "sessions.db")
    await _phase2_db(path)
    before = _rows(path)

    for _ in range(2):
        store = AutomationStore(db_path=path)
        await store.initialize()
        await store.close()

    after = _rows(path)
    assert [{k: v for k, v in row.items() if k not in ("schedule_checked_at", "schedule_zone")} for row in after["automations"]] == before["automations"]
    assert all(row["schedule_checked_at"] is None and row["schedule_zone"] is None for row in after["automations"])
    assert after["runs"] == before["runs"]
    names = {name for _type, name, _sql in _schema(path)["objects"]}
    assert NEW_TABLES <= names and NEW_INDEXES <= names


# -- the overlap index (ADR-AUT-24) -----------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_active_schedule_index_blocks_second_active_schedule_run_without_card(store):
    automation = await store.create_automation(AUTOMATION)
    await store.insert_run(run_row(automation["id"], None))

    with pytest.raises(ActivePairError):  # the same IntegrityError message as the pair index (T5: no card_id in it)
        await store.insert_run(run_row(automation["id"], None))
    assert len(await store.list_runs(automation_id=automation["id"])) == 1


@pytest.mark.asyncio
async def test_active_schedule_index_ignores_manual_and_card_runs(store):
    automation = await store.create_automation(AUTOMATION)
    await store.insert_run(run_row(automation["id"], None))

    await store.insert_run(run_row(automation["id"], 5))  # a before_due run has its card
    await store.insert_run(run_row(automation["id"], 6))
    await store.insert_run(run_row(automation["id"], None, source="card_event"))
    assert len(await store.list_runs(automation_id=automation["id"])) == 4


@pytest.mark.asyncio
async def test_a_finished_schedule_run_frees_the_overlap_index(store):
    automation = await store.create_automation(AUTOMATION)
    first = await store.insert_run(run_row(automation["id"], None))
    await store.update_run(first["id"], status="succeeded")

    await store.insert_run(run_row(automation["id"], None))
    await store.insert_run(run_row(automation["id"], None, status="skipped", failure_kind="previous_run_active"))
    assert len(await store.list_runs(automation_id=automation["id"])) == 3


@pytest.mark.asyncio
async def test_manual_run_never_hits_schedule_overlap_index(store):
    automation = await store.create_automation(AUTOMATION)
    await store.insert_run(run_row(automation["id"], None))

    for _ in range(3):  # "Run now" of a time automation, with a scheduled run active (T5)
        await store.insert_run(run_row(automation["id"], None, source="manual"))
    assert len(await store.list_runs(automation_id=automation["id"])) == 4


# -- T3: the schedule is written in the same transaction as the save ------------------------------------------------


@pytest.mark.asyncio
async def test_create_with_schedule_state_writes_the_schedule_columns(store):
    created = await store.create_automation(
        AUTOMATION, {"next_fire_at": 2000.0, "schedule_checked_at": 1000.0, "schedule_zone": "America/Sao_Paulo"},
    )

    assert (created["next_fire_at"], created["schedule_checked_at"], created["schedule_zone"]) == (2000.0, 1000.0, "America/Sao_Paulo")
    plain = await store.create_automation({**AUTOMATION, "trigger_type": "manual", "trigger_config": {}})
    assert (plain["next_fire_at"], plain["schedule_checked_at"], plain["schedule_zone"]) == (None, None, None)


@pytest.mark.asyncio
async def test_update_with_schedule_state_is_one_transaction(store, tmp_path, monkeypatch):
    automation = await store.create_automation(AUTOMATION, {"next_fire_at": 2000.0, "schedule_checked_at": 1000.0})
    sql(str(tmp_path / "a.db"), "INSERT INTO automation_pending_occurrences VALUES (?, 3, 'k', 1.0, '2026-12-14', 1.0)",
        (automation["id"],))
    conn = store._conn
    original = conn.execute
    calls = []

    def failing_second(query, *args, **kwargs):
        if query.startswith(("UPDATE", "DELETE")):
            calls.append(query)
            if len(calls) == 2:
                raise sqlite3.OperationalError("disk I/O error injected on the second write")
        return original(query, *args, **kwargs)

    monkeypatch.setattr(conn, "execute", failing_second)
    with pytest.raises(sqlite3.OperationalError):
        await store.update_automation(automation["id"], {"enabled": False}, {"next_fire_at": None, "drop_pending": True})
    monkeypatch.undo()

    row = await store.get_automation(automation["id"])
    assert len(calls) == 2  # the UPDATE ran, the DELETE of the pending failed: both rolled back
    assert (row["enabled"], row["next_fire_at"], row["schedule_checked_at"]) == (True, 2000.0, 1000.0)
    assert len(await store.pending_of(automation["id"])) == 1


@pytest.mark.asyncio
async def test_disable_drops_pending_in_same_write(store, tmp_path):
    automation = await store.create_automation(AUTOMATION, {"next_fire_at": 2000.0, "schedule_checked_at": 1000.0})
    other = await store.create_automation(AUTOMATION)
    conn = sqlite3.connect(str(tmp_path / "a.db"))
    with conn:
        pending_row(conn, automation["id"], 3, due_at=5.0)
        pending_row(conn, automation["id"], 4, due_at=2.0)
        pending_row(conn, other["id"], 3)
    conn.close()
    assert [p["card_id"] for p in await store.pending_of(automation["id"])] == [4, 3]  # by due_at
    assert await store.count_pending() == {automation["id"]: 2, other["id"]: 1}

    row = await store.update_automation(automation["id"], {"enabled": False}, {"next_fire_at": None, "drop_pending": True})

    assert row["enabled"] is False and row["next_fire_at"] is None
    assert row["schedule_checked_at"] == 1000.0  # disabling keeps the watermark
    assert await store.pending_of(automation["id"]) == [] and await store.count_pending() == {other["id"]: 1}


@pytest.mark.asyncio
async def test_the_watermark_never_goes_back_on_a_save(store, clock):
    automation = await store.create_automation(AUTOMATION, {"schedule_checked_at": 5000.0})

    row = await store.update_automation(automation["id"], {"enabled": True}, {"schedule_checked_at": 4000.0})

    assert row["schedule_checked_at"] == 5000.0  # a clock that went back (CA08)
    row = await store.update_automation(automation["id"], {"enabled": True}, {"schedule_checked_at": 6000.0})
    assert row["schedule_checked_at"] == 6000.0


@pytest.mark.asyncio
async def test_update_always_moves_updated_at_on_the_same_tick(store, clock):
    """C53: two writes in the same tick of a coarse clock still give two values, so the scheduler's compare-and-set
    sees the edit."""
    automation = await store.create_automation(AUTOMATION)
    first = await store.update_automation(automation["id"], {"name": "A"})
    second = await store.update_automation(automation["id"], {"enabled": False})

    assert automation["updated_at"] < first["updated_at"] < second["updated_at"]
    assert second["updated_at"] - automation["updated_at"] < 0.001
    clock.at += 10
    third = await store.update_automation(automation["id"], {"enabled": True})
    assert third["updated_at"] == clock.at


@pytest.mark.asyncio
async def test_set_schedule_state_keeps_updated_at(store, clock):
    automation = await store.create_automation(AUTOMATION)
    clock.at += 5

    await store.set_schedule_state(automation["id"], checked_at=clock.at, next_fire_at=9999.0, zone="Europe/Lisbon", drop_pending=False)

    row = await store.get_automation(automation["id"])
    assert (row["schedule_checked_at"], row["next_fire_at"], row["schedule_zone"]) == (clock.at, 9999.0, "Europe/Lisbon")
    assert row["updated_at"] == automation["updated_at"]  # machine state, not an edit of the user


@pytest.mark.asyncio
async def test_delete_automation_drops_pending(store, tmp_path, clock):
    never_ran = await store.create_automation(AUTOMATION)
    with_history = await store.create_automation(AUTOMATION)
    await store.insert_run(run_row(with_history["id"], None))
    conn = sqlite3.connect(str(tmp_path / "a.db"))
    with conn:
        pending_row(conn, never_ran["id"], 3)
        pending_row(conn, with_history["id"], 3)
    conn.close()

    assert await store.delete_automation(never_ran["id"]) and await store.delete_automation(with_history["id"])

    assert await store.count_pending() == {}
    hidden = await store.get_automation(with_history["id"], include_deleted=True)
    assert hidden["updated_at"] > with_history["updated_at"]  # C53: the mark moves updated_at on the same tick


# -- reads ------------------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_schedule_automations_and_next_wake(store):
    armed = await store.create_automation(AUTOMATION, {"next_fire_at": 3000.0})
    later = await store.create_automation(AUTOMATION, {"next_fire_at": 5000.0})
    await store.create_automation({**AUTOMATION, "enabled": False}, {"next_fire_at": 1500.0})
    await store.create_automation({**AUTOMATION, "trigger_type": "manual", "trigger_config": {}}, {"next_fire_at": 1200.0})
    gone = await store.create_automation(AUTOMATION, {"next_fire_at": 1100.0})
    await store.delete_automation(gone["id"])

    assert [a["id"] for a in await store.schedule_automations()] == [armed["id"], later["id"]]
    assert await store.next_schedule_wake(1000.0) == 3000.0
    assert await store.next_schedule_wake(3000.0) == 5000.0  # only the future one (C42)
    assert await store.next_schedule_wake(5000.0) is None


@pytest.mark.asyncio
async def test_settings_roundtrip_and_delete(store, clock):
    assert await store.get_setting("timezone") is None

    await store.put_setting("timezone", "America/New_York")
    await store.put_setting("timezone", "Europe/Lisbon")
    assert await store.get_setting("timezone") == "Europe/Lisbon"
    await store.put_setting("timezone", None)
    assert await store.get_setting("timezone") is None
    await store.put_setting("timezone", None)  # deleting what is not there is fine


@pytest.mark.asyncio
async def test_last_schedule_runs_ignores_manual_runs(store, clock):
    automation = await store.create_automation(AUTOMATION)
    other = await store.create_automation(AUTOMATION)
    first = await store.insert_run(run_row(automation["id"], None, status="skipped", failure_kind="schedule_missed"))
    clock.at += 1
    await store.insert_run(run_row(automation["id"], None, source="manual"))
    await store.insert_run(run_row(other["id"], None, source="manual"))

    last = await store.last_schedule_runs()

    assert set(last) == {automation["id"]} and last[automation["id"]]["id"] == first["id"]
    clock.at += 1
    newer = await store.insert_run(run_row(automation["id"], 9, status="skipped", failure_kind="due_date_removed"))
    assert (await store.last_schedule_runs())[automation["id"]]["id"] == newer["id"]
