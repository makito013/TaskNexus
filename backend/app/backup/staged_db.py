"""The database an import puts in place: one this app creates, with the rows of the backup copied into it.

A backup is not trusted, and the schema of a database is code: triggers, views, generated columns, and constraints that
quietly skip a write. So the file that arrived is only ever read. What is kept of it are the rows of the tables and
columns this app knows; every CREATE of the result was written by the stores of this app.
"""
from __future__ import annotations

import asyncio
import sqlite3
from pathlib import Path

from app.agent_store import GlobalAgentStore
from app.artifact_store import ArtifactStore
from app.automation.store import AutomationStore
from app.backup.archive import DATABASE, invalid_archive
from app.backup.errors import BackupError
from app.backup.inventory import CLEARED_COLUMNS, EMPTY_TABLES, REQUIRED_TABLES, SECRET_COLUMNS
from app.backup.snapshot import column_names, table_names
from app.card_store import CardStore
from app.chat.store import ChatStore
from app.conversation_store import ConversationStore
from app.push_store import PushSubscriptionStore
from app.settings_store import SettingsStore
from app.task_store import TaskStore
from app.viewer_store import ViewerStore
from app.workspace_store import WorkspaceStore

# In the order of the boot (`app.main.lifespan`): the last one reads tables of the first. `test_staged_db.py` compares
# the result with a real boot.
_STORES = (
    ConversationStore, TaskStore, GlobalAgentStore, CardStore, SettingsStore, PushSubscriptionStore, ViewerStore,
    ArtifactStore, WorkspaceStore, ChatStore, AutomationStore,
)
# What the disk and not the content of the database is to blame for.
_ENVIRONMENT_ERRORS = (sqlite3.SQLITE_FULL, sqlite3.SQLITE_IOERR, sqlite3.SQLITE_CANTOPEN, sqlite3.SQLITE_NOMEM)


def integrity_failed(problem: str) -> BackupError:
    return BackupError("integrity_failed", "O banco de dados deste backup está corrompido.", {"problem": problem})


def _is_environment_error(error: BaseException) -> bool:
    # The low byte is the primary code of an extended one.
    return isinstance(error, OSError) or getattr(error, "sqlite_errorcode", 0) & 0xFF in _ENVIRONMENT_ERRORS


class open_database:
    """A database of the staging in one transaction. Whatever SQLite says about its content means a bad backup."""

    def __init__(self, path: Path):
        self._path = path

    def __enter__(self) -> sqlite3.Connection:
        # `uri`: for the ATTACH of `copy_known_rows`.
        self._conn = sqlite3.connect(self._path.resolve().as_uri(), uri=True, isolation_level=None)
        # The file must never need a `-wal` next to it, and the SQL inside of a received one is not trusted.
        try:
            self._conn.execute("PRAGMA trusted_schema=OFF")
            self._conn.execute("PRAGMA journal_mode=DELETE")
            self._conn.execute("PRAGMA secure_delete=ON")
        except sqlite3.Error as exc:
            self._conn.close()
            self._raise(exc)
        return self._conn

    def __exit__(self, kind, error, _traceback) -> None:
        try:
            if self._conn.in_transaction:
                self._conn.execute("ROLLBACK" if kind else "COMMIT")
        finally:
            self._conn.close()
        if isinstance(error, sqlite3.Error):
            self._raise(error)

    @staticmethod
    def _raise(error: sqlite3.Error) -> None:
        if _is_environment_error(error):
            raise error
        raise integrity_failed(str(error)) from error


# -- the schema --------------------------------------------------------------------------------------------------------


def create_database(path: Path) -> dict[str, set[str]]:
    """A new empty database, with the tables of this version. Returns them: table -> columns."""
    asyncio.run(_initialize_stores(path))
    with open_database(path) as conn:
        return _schema(conn)


def migrate_database(path: Path, schema: dict[str, set[str]]) -> None:
    """Run the migrations of the boot now, on the copied rows: a backup they cannot take is refused here, with the data
    of the user still in use, and not by a server that no longer starts."""
    try:
        asyncio.run(_initialize_stores(path))
    except Exception as exc:
        if _is_environment_error(exc):
            raise
        raise integrity_failed(repr(exc)) from exc
    with open_database(path) as conn:
        if _schema(conn) != schema:
            raise integrity_failed("schema")


async def _initialize_stores(path: Path) -> None:
    for store_class in _STORES:
        store = store_class(db_path=str(path))
        try:
            await store.initialize()
        finally:
            await store.close()


def _schema(conn: sqlite3.Connection) -> dict[str, set[str]]:
    return {name: column_names(conn, name) for name in table_names(conn) if not name.startswith("sqlite_")}


# -- the rows ----------------------------------------------------------------------------------------------------------


def copy_known_rows(conn: sqlite3.Connection, received: Path) -> None:
    """Copy the rows of `received` into the database `create_database` made, and leave the transaction open.

    Secrets, process ids and the rest of what never travels are not read. What the backup does not have (an older
    version made it) is taken out of the new database too, so that `migrate_database` finds what the boot would have
    found: some migrations also correct the rows, and only run when their column or table is missing."""
    conn.execute("ATTACH ? AS source", (f"{received.resolve().as_uri()}?mode=ro",))
    found = _received_tables(conn)
    missing = sorted(REQUIRED_TABLES - found.keys())
    if missing:
        raise BackupError(
            "missing_required", "O backup não tem o quadro, as tarefas ou os projetos do TaskNexus.",
            {"tables": missing},
        )
    conn.execute("BEGIN")
    _drop_indexes_and_triggers(conn)
    for table, columns in _schema(conn).items():
        conn.execute(f'DELETE FROM "{table}"')  # what the stores write in a new database
        never_copied = {*SECRET_COLUMNS.get(table, ()), *CLEARED_COLUMNS.get(table, ())}
        if table in EMPTY_TABLES or columns <= never_copied:
            continue
        if table not in found:
            conn.execute(f'DROP TABLE "{table}"')
            continue
        present, has_rowid = found[table]
        for column in sorted(columns - present):
            conn.execute(f'ALTER TABLE "{table}" DROP COLUMN "{column}"')
        names = ", ".join(f'"{column}"' for column in sorted(columns & present - never_copied))
        # The order the rows were inserted in decides ties on several screens.
        order = " ORDER BY rowid" if has_rowid else ""
        conn.execute(f'INSERT INTO main."{table}" ({names}) SELECT {names} FROM source."{table}"{order}')
    _copy_id_counters(conn)


def _received_tables(conn: sqlite3.Connection) -> dict[str, tuple[set[str], bool]]:
    """table -> (columns, whether it has a rowid). Views and tables made by a module of SQLite are code, not data."""
    tables = {}
    for _schema_name, name, kind, _count, without_rowid, _strict in conn.execute("PRAGMA source.table_list").fetchall():
        if kind != "table":
            if kind == "view" and name not in REQUIRED_TABLES:
                continue
            raise invalid_archive(field=DATABASE)
        quoted = name.replace('"', '""')
        # `table_xinfo`, because `table_info` hides the generated columns. Their values are copied as plain ones.
        columns = {row[1] for row in conn.execute(f'PRAGMA source.table_xinfo("{quoted}")')}
        tables[name] = (columns, not without_rowid)
    return tables


def _drop_indexes_and_triggers(conn: sqlite3.Connection) -> None:
    """Of the new database. `migrate_database` creates them again: a trigger would change the rows while they are
    copied (`cards.done_at`), and both would keep a column from being taken out."""
    for kind, name in conn.execute(
        "SELECT type, name FROM main.sqlite_master WHERE type IN ('index', 'trigger') AND sql IS NOT NULL",
    ).fetchall():
        conn.execute(f'DROP {kind} main."{name}"')


def _copy_id_counters(conn: sqlite3.Connection) -> None:
    """The id of a deleted card is never given to another one, or chats and files of the old one would be its own."""
    if not conn.execute("SELECT 1 FROM source.sqlite_master WHERE name = 'sqlite_sequence'").fetchone():
        return
    last_ids = dict(conn.execute(
        "SELECT name, MAX(seq) FROM source.sqlite_sequence WHERE typeof(seq) = 'integer' GROUP BY name",
    ).fetchall())
    for (table,) in conn.execute(
        "SELECT name FROM main.sqlite_master WHERE type = 'table' AND sql LIKE '%AUTOINCREMENT%'",
    ).fetchall():
        if table in last_ids:
            used = conn.execute("SELECT MAX(seq) FROM main.sqlite_sequence WHERE name = ?", (table,)).fetchone()[0] or 0
            conn.execute("DELETE FROM main.sqlite_sequence WHERE name = ?", (table,))
            conn.execute(
                "INSERT INTO main.sqlite_sequence (name, seq) VALUES (?, ?)", (table, max(last_ids[table], used)),
            )
