"""`AutomationStore`: the four tables of the automations, in `sessions.db` next to the other stores (own connection,
WAL, `busy_timeout`, one lock for the writes: the same pattern as `ChatStore`). Columns of phases 2 and 3 exist
already and stay empty or inert. Every `CREATE ... IF NOT EXISTS`: a second boot changes nothing (CA30)."""
from __future__ import annotations

import asyncio
import contextlib
import json
import time
import uuid

import aiosqlite

from .models import ACTIVE_RUN_STATUSES

_SCHEMA = (
    """CREATE TABLE IF NOT EXISTS automations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        product TEXT NOT NULL DEFAULT 'board',
        trigger_type TEXT NOT NULL DEFAULT 'manual',
        trigger_config TEXT NOT NULL DEFAULT '{}',
        command TEXT NOT NULL,
        params TEXT NOT NULL DEFAULT '[]',
        agent_id TEXT NOT NULL,
        agent_kind TEXT NOT NULL,
        model TEXT,
        folder_ref TEXT NOT NULL,
        use_card_folder INTEGER NOT NULL DEFAULT 1,
        permission_mode TEXT NOT NULL DEFAULT 'tool_list',
        allowed_tools TEXT NOT NULL DEFAULT '[]',
        approve_all_confirmed_at REAL,
        max_duration_seconds INTEGER NOT NULL,
        idle_end_seconds INTEGER,
        on_finish TEXT NOT NULL DEFAULT '{}',
        retry_max INTEGER NOT NULL DEFAULT 6,
        enabled INTEGER NOT NULL DEFAULT 1,
        next_fire_at REAL,
        fire_count INTEGER NOT NULL DEFAULT 0,
        last_fired_at REAL,
        deleted_at REAL,
        created_at REAL NOT NULL,
        updated_at REAL NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS automation_runs (
        id TEXT PRIMARY KEY,
        automation_id INTEGER NOT NULL,
        automation_name TEXT NOT NULL,
        automation_snapshot TEXT NOT NULL,
        status TEXT NOT NULL,
        trigger_source TEXT NOT NULL,
        trigger_event_id TEXT,
        dedupe_key TEXT,
        chain_depth INTEGER NOT NULL DEFAULT 0,
        parent_run_id TEXT,
        card_id INTEGER,
        project_ref TEXT NOT NULL,
        context TEXT NOT NULL DEFAULT '{}',
        attempt_count INTEGER NOT NULL DEFAULT 0,
        next_attempt_at REAL,
        warnings TEXT NOT NULL DEFAULT '[]',
        failure_kind TEXT,
        failure_detail TEXT,
        created_at REAL NOT NULL,
        queued_at REAL NOT NULL,
        started_at REAL,
        ended_at REAL,
        updated_at REAL NOT NULL,
        cancel_requested_at REAL
    )""",
    # One active run per (automation, card): atomic, so two clicks never start two runs (RF17).
    """CREATE UNIQUE INDEX IF NOT EXISTS ux_automation_runs_active_pair ON automation_runs(automation_id, card_id)
       WHERE card_id IS NOT NULL AND status IN ('queued','running','waiting_retry')""",
    """CREATE UNIQUE INDEX IF NOT EXISTS ux_automation_runs_dedupe ON automation_runs(dedupe_key)
       WHERE dedupe_key IS NOT NULL""",
    "CREATE INDEX IF NOT EXISTS ix_automation_runs_status ON automation_runs(status, queued_at)",
    "CREATE INDEX IF NOT EXISTS ix_automation_runs_automation ON automation_runs(automation_id, created_at)",
    """CREATE TABLE IF NOT EXISTS automation_run_attempts (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        attempt_no INTEGER NOT NULL,
        agent_id TEXT NOT NULL,
        agent_kind TEXT NOT NULL,
        status TEXT NOT NULL,
        chat_session_key TEXT,
        pty_key TEXT,
        process_pid INTEGER,
        process_identity TEXT,
        codex_thread_id TEXT,
        prompt_sha256 TEXT,
        prompt_echo_ok INTEGER,
        exit_code INTEGER,
        error_kind TEXT,
        error_detail TEXT,
        api_error_status INTEGER,
        resets_at REAL,
        permission_denials TEXT NOT NULL DEFAULT '[]',
        output_tail TEXT,
        started_at REAL NOT NULL,
        ended_at REAL,
        UNIQUE(run_id, attempt_no)
    )""",
    """CREATE TABLE IF NOT EXISTS monitor_layouts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        source TEXT NOT NULL,
        workspace_key TEXT,
        panels TEXT NOT NULL DEFAULT '[]',
        position INTEGER NOT NULL DEFAULT 0,
        created_at REAL NOT NULL,
        updated_at REAL NOT NULL
    )""",
)

_JSON_COLUMNS = {
    "automations": ("trigger_config", "params", "allowed_tools", "on_finish"),
    "automation_runs": ("automation_snapshot", "context", "warnings"),
    "automation_run_attempts": ("permission_denials", "process_identity"),
    "monitor_layouts": ("panels",),
}
_BOOLEAN_COLUMNS = ("use_card_folder", "enabled", "prompt_echo_ok")
_RUN_UPDATABLE = frozenset({
    "status", "attempt_count", "warnings", "failure_kind", "failure_detail", "started_at", "ended_at",
    "cancel_requested_at", "next_attempt_at", "queued_at",
})
_ATTEMPT_UPDATABLE = frozenset({
    "status", "chat_session_key", "pty_key", "process_pid", "process_identity", "codex_thread_id", "prompt_sha256",
    "prompt_echo_ok", "exit_code", "error_kind", "error_detail", "api_error_status", "resets_at",
    "permission_denials", "output_tail", "ended_at",
})
_AUTOMATION_COLUMNS = (
    "name", "product", "trigger_type", "command", "params", "agent_id", "agent_kind", "model", "folder_ref",
    "use_card_folder", "permission_mode", "allowed_tools", "approve_all_confirmed_at", "max_duration_seconds",
    "idle_end_seconds", "enabled",
)


class ActivePairError(Exception):
    """The (automation, card) pair already has an active run."""


def _row(table: str, row: aiosqlite.Row | None) -> dict | None:
    if row is None:
        return None
    data = dict(row)
    for name in _JSON_COLUMNS[table]:
        if name in data and isinstance(data[name], str):
            data[name] = json.loads(data[name])
    for name in _BOOLEAN_COLUMNS:
        if name in data and data[name] is not None:
            data[name] = bool(data[name])
    return data


def _dump(value) -> str:
    return json.dumps(value, ensure_ascii=False)


class AutomationStore:
    def __init__(self, db_path: str = "sessions.db"):
        self.db_path = db_path
        self._conn: aiosqlite.Connection | None = None
        self._tx_lock = asyncio.Lock()

    async def initialize(self) -> None:
        self._conn = await aiosqlite.connect(self.db_path)
        self._conn.row_factory = aiosqlite.Row
        try:
            await self._conn.execute("PRAGMA journal_mode=WAL")
        except aiosqlite.OperationalError:
            pass
        await self._conn.execute("PRAGMA busy_timeout=5000")
        for statement in _SCHEMA:
            await self._conn.execute(statement)
        await self._conn.commit()

    async def close(self) -> None:
        if self._conn:
            await self._conn.close()
            self._conn = None

    @contextlib.asynccontextmanager
    async def _write(self):
        """The lock and the transaction of one write; a failure (cancellation included) rolls it back, so the open
        transaction never holds SQLite's write lock against the other stores of the file."""
        async with self._tx_lock:
            try:
                # IMMEDIATE takes the write lock up front and waits for it (`busy_timeout`). A deferred transaction
                # that reads first and writes after fails at once with "database is locked" when another store of
                # the file commits in between (the chat writes events all the time).
                await self._conn.execute("BEGIN IMMEDIATE")
                yield
            except BaseException:
                await self._conn.rollback()
                raise
            await self._conn.commit()

    async def _query(self, query: str, params: tuple = ()) -> list[aiosqlite.Row]:
        """A read, under the same lock as the writes. The connection is shared by every task: a SELECT left open
        between two awaits keeps a read snapshot, and a write of another task that starts meanwhile fails at once
        with "database is locked" when another store of the file has committed after that snapshot."""
        async with self._tx_lock:
            async with self._conn.execute(query, params) as cursor:
                return await cursor.fetchall()

    async def _fetch(self, table: str, query: str, params: tuple = ()) -> list[dict]:
        return [_row(table, row) for row in await self._query(query, params)]

    async def _one(self, table: str, query: str, params: tuple = ()) -> dict | None:
        rows = await self._fetch(table, query, params)
        return rows[0] if rows else None

    # -- automations --------------------------------------------------------------------------------------

    async def create_automation(self, values: dict) -> dict:
        now = time.time()
        columns = {name: values[name] for name in _AUTOMATION_COLUMNS}
        for name in ("params", "allowed_tools"):
            columns[name] = _dump(columns[name])
        columns["created_at"] = columns["updated_at"] = now
        names = ", ".join(columns)
        marks = ", ".join("?" for _ in columns)
        async with self._write():
            cursor = await self._conn.execute(
                f"INSERT INTO automations ({names}) VALUES ({marks})", tuple(columns.values())
            )
            automation_id = cursor.lastrowid
        return await self.get_automation(automation_id, include_deleted=True)

    async def get_automation(self, automation_id: int, include_deleted: bool = False) -> dict | None:
        query = "SELECT * FROM automations WHERE id = ?"
        if not include_deleted:
            query += " AND deleted_at IS NULL"
        return await self._one("automations", query, (automation_id,))

    async def list_automations(self) -> list[dict]:
        return await self._fetch("automations", "SELECT * FROM automations WHERE deleted_at IS NULL ORDER BY id")

    async def update_automation(self, automation_id: int, values: dict) -> dict | None:
        columns = {name: values[name] for name in _AUTOMATION_COLUMNS if name in values}
        for name in ("params", "allowed_tools"):
            if name in columns:
                columns[name] = _dump(columns[name])
        columns["updated_at"] = time.time()
        assignments = ", ".join(f"{name} = ?" for name in columns)
        async with self._write():
            await self._conn.execute(
                f"UPDATE automations SET {assignments} WHERE id = ? AND deleted_at IS NULL",
                (*columns.values(), automation_id),
            )
        return await self.get_automation(automation_id)

    async def delete_automation(self, automation_id: int) -> bool:
        """Remove it for good when it never ran; with history it is only marked (the runs keep their snapshot).
        False when it did not exist."""
        async with self._write():
            async with self._conn.execute(
                "SELECT 1 FROM automations WHERE id = ? AND deleted_at IS NULL", (automation_id,)
            ) as cursor:
                if await cursor.fetchone() is None:
                    return False
            async with self._conn.execute(
                "SELECT 1 FROM automation_runs WHERE automation_id = ? LIMIT 1", (automation_id,)
            ) as cursor:
                has_history = await cursor.fetchone() is not None
            if has_history:
                await self._conn.execute(
                    "UPDATE automations SET deleted_at = ?, enabled = 0, updated_at = ? WHERE id = ?",
                    (time.time(), time.time(), automation_id),
                )
            else:
                await self._conn.execute("DELETE FROM automations WHERE id = ?", (automation_id,))
        return True

    async def active_run_counts(self) -> dict[int, int]:
        marks = ",".join("?" for _ in ACTIVE_RUN_STATUSES)
        rows = await self._query(
            f"SELECT automation_id, COUNT(*) AS n FROM automation_runs WHERE status IN ({marks}) GROUP BY automation_id",
            ACTIVE_RUN_STATUSES,
        )
        return {row["automation_id"]: row["n"] for row in rows}

    async def last_runs(self) -> dict[int, dict]:
        """The most recent run of each automation."""
        rows = await self._fetch(
            "automation_runs",
            "SELECT r.* FROM automation_runs r WHERE r.id = (SELECT id FROM automation_runs "
            "WHERE automation_id = r.automation_id ORDER BY created_at DESC, id DESC LIMIT 1)",
        )
        return {row["automation_id"]: row for row in rows}

    # -- runs ------------------------------------------------------------------------------------------------

    async def insert_run(self, values: dict) -> dict:
        """Insert a queued run. `ActivePairError` when the (automation, card) pair already has an active one."""
        now = time.time()
        row = {
            "id": values["id"], "automation_id": values["automation_id"], "automation_name": values["automation_name"],
            "automation_snapshot": _dump(values["automation_snapshot"]), "status": "queued",
            "trigger_source": values["trigger_source"], "trigger_event_id": values.get("trigger_event_id"),
            "dedupe_key": values.get("dedupe_key"), "chain_depth": values.get("chain_depth", 0),
            "parent_run_id": values.get("parent_run_id"), "card_id": values.get("card_id"),
            "project_ref": values["project_ref"], "context": _dump(values.get("context", {})),
            "created_at": now, "queued_at": now, "updated_at": now,
        }
        names = ", ".join(row)
        marks = ", ".join("?" for _ in row)
        try:
            async with self._write():
                await self._conn.execute(f"INSERT INTO automation_runs ({names}) VALUES ({marks})", tuple(row.values()))
        except aiosqlite.IntegrityError as exc:
            if "automation_runs.automation_id" in str(exc):
                raise ActivePairError(str(exc)) from None
            raise
        return await self.get_run(values["id"])

    async def get_run(self, run_id: str) -> dict | None:
        return await self._one("automation_runs", "SELECT * FROM automation_runs WHERE id = ?", (run_id,))

    async def active_run_of_pair(self, automation_id: int, card_id: int) -> dict | None:
        marks = ",".join("?" for _ in ACTIVE_RUN_STATUSES)
        return await self._one(
            "automation_runs",
            f"SELECT * FROM automation_runs WHERE automation_id = ? AND card_id = ? AND status IN ({marks})",
            (automation_id, card_id, *ACTIVE_RUN_STATUSES),
        )

    async def list_runs(
        self, status: str | None = None, automation_id: int | None = None, limit: int = 50, before: float | None = None,
    ) -> list[dict]:
        clauses, params = [], []
        if status:
            clauses.append("status = ?")
            params.append(status)
        if automation_id is not None:
            clauses.append("automation_id = ?")
            params.append(automation_id)
        if before is not None:
            clauses.append("created_at < ?")
            params.append(before)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        return await self._fetch(
            "automation_runs",
            f"SELECT * FROM automation_runs {where} ORDER BY created_at DESC, id DESC LIMIT ?", (*params, limit),
        )

    async def runs_with_status(self, *statuses: str) -> list[dict]:
        marks = ",".join("?" for _ in statuses)
        return await self._fetch(
            "automation_runs",
            f"SELECT * FROM automation_runs WHERE status IN ({marks}) ORDER BY queued_at, id", tuple(statuses),
        )

    async def recent_and_active_runs(self, since: float) -> list[dict]:
        marks = ",".join("?" for _ in ACTIVE_RUN_STATUSES)
        return await self._fetch(
            "automation_runs",
            f"SELECT * FROM automation_runs WHERE status IN ({marks}) OR COALESCE(ended_at, created_at) >= ? "
            "ORDER BY created_at DESC, id DESC",
            (*ACTIVE_RUN_STATUSES, since),
        )

    async def next_queued(self) -> dict | None:
        return await self._one(
            "automation_runs", "SELECT * FROM automation_runs WHERE status = 'queued' ORDER BY queued_at, id LIMIT 1"
        )

    async def update_run(self, run_id: str, only_if: tuple[str, ...] | None = None, **fields) -> bool:
        """Update columns of a run (`only_if`: only while it is in one of these states, so a late event never
        rewrites a final state). True when a row changed."""
        unknown = set(fields) - _RUN_UPDATABLE
        if unknown:
            raise ValueError(f"cannot update automation_runs columns: {sorted(unknown)}")
        values = dict(fields)
        if "warnings" in values:
            values["warnings"] = _dump(values["warnings"])
        values["updated_at"] = time.time()
        assignments = ", ".join(f"{name} = ?" for name in values)
        query = f"UPDATE automation_runs SET {assignments} WHERE id = ?"
        params = [*values.values(), run_id]
        if only_if:
            query += f" AND status IN ({','.join('?' for _ in only_if)})"
            params.extend(only_if)
        async with self._write():
            cursor = await self._conn.execute(query, tuple(params))
            return cursor.rowcount > 0

    # -- attempts --------------------------------------------------------------------------------------------

    async def insert_attempt(self, run_id: str, attempt_no: int, agent_id: str, agent_kind: str) -> dict:
        attempt_id = uuid.uuid4().hex
        async with self._write():
            await self._conn.execute(
                "INSERT INTO automation_run_attempts (id, run_id, attempt_no, agent_id, agent_kind, status, started_at) "
                "VALUES (?, ?, ?, ?, ?, 'starting', ?)",
                (attempt_id, run_id, attempt_no, agent_id, agent_kind, time.time()),
            )
        return await self.get_attempt(attempt_id)

    async def get_attempt(self, attempt_id: str) -> dict | None:
        return await self._one(
            "automation_run_attempts", "SELECT * FROM automation_run_attempts WHERE id = ?", (attempt_id,)
        )

    async def attempts_of(self, run_id: str) -> list[dict]:
        return await self._fetch(
            "automation_run_attempts",
            "SELECT * FROM automation_run_attempts WHERE run_id = ? ORDER BY attempt_no", (run_id,),
        )

    async def attempts_of_runs(self, run_ids: list[str]) -> dict[str, list[dict]]:
        if not run_ids:
            return {}
        marks = ",".join("?" for _ in run_ids)
        rows = await self._fetch(
            "automation_run_attempts",
            f"SELECT * FROM automation_run_attempts WHERE run_id IN ({marks}) ORDER BY run_id, attempt_no",
            tuple(run_ids),
        )
        grouped: dict[str, list[dict]] = {run_id: [] for run_id in run_ids}
        for row in rows:
            grouped[row["run_id"]].append(row)
        return grouped

    async def update_attempt(self, attempt_id: str, **fields) -> None:
        unknown = set(fields) - _ATTEMPT_UPDATABLE
        if unknown:
            raise ValueError(f"cannot update automation_run_attempts columns: {sorted(unknown)}")
        values = dict(fields)
        for name in ("permission_denials", "process_identity"):
            if name in values and values[name] is not None:
                values[name] = _dump(values[name])
        assignments = ", ".join(f"{name} = ?" for name in values)
        async with self._write():
            await self._conn.execute(
                f"UPDATE automation_run_attempts SET {assignments} WHERE id = ?", (*values.values(), attempt_id)
            )

    # -- monitor layouts -------------------------------------------------------------------------------------

    async def get_layout(self, layout_id: str) -> dict | None:
        return await self._one("monitor_layouts", "SELECT * FROM monitor_layouts WHERE id = ?", (layout_id,))

    async def put_layout(self, layout_id: str, name: str, source: str, workspace_key: str | None, panels: list) -> dict:
        now = time.time()
        async with self._write():
            await self._conn.execute(
                "INSERT INTO monitor_layouts (id, name, source, workspace_key, panels, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET panels = excluded.panels, "
                "updated_at = excluded.updated_at",
                (layout_id, name, source, workspace_key, _dump(panels), now, now),
            )
        return await self.get_layout(layout_id)
