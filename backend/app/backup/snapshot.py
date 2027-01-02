"""A consistent copy of the live database, without secrets, ready to go into a backup.

The copy is made while the app keeps writing (WAL). Every secret leaves the copy through `secrets_out`, and the file is
rebuilt at the end, so that not even the free pages keep an old value. The source is opened read-only.
"""
from __future__ import annotations

import json
import os
import shutil
import sqlite3
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from app.backup.errors import BackupError
from app.backup.inventory import (
    CLEARED_COLUMNS, COUNTED_TABLES, EMPTY_TABLES, REQUIRED_TABLES, SECRET_COLUMNS, classified_columns,
)

PAGES_PER_STEP = 1024
# The copy, plus the temporary file and the journal of the VACUUM, each up to the size of the database.
SPACE_FACTOR = 3
_SIDECARS = ("-wal", "-shm", "-journal")


@dataclass(frozen=True)
class Snapshot:
    counts: dict[str, int]
    absent_tables: tuple[str, ...]  # known tables the source does not have (an older version made it)
    user_version: int


def make_snapshot(
    db: Path, dest: Path, *, secrets_out: dict[str, Any], progress: Callable[[float], None] | None = None,
) -> Snapshot:
    """Copy `db` to the new file `dest` and sanitize the copy. Blocking: call it in a thread.

    `secrets_out` receives `agents` (agent id -> the JSON text of its variables) and `vapid` (the row of the key pair,
    or None), and only when everything worked. `progress` gets 0..1 while the pages are copied; an exception it raises
    cancels the snapshot. On any failure `dest` is removed."""
    if not db.is_file():
        raise BackupError("database_not_found", f"O banco de dados não foi encontrado: {db}", {"path": str(db)})
    try:
        with closing(sqlite3.connect(f"{db.resolve().as_uri()}?mode=ro", uri=True, isolation_level=None)) as source:
            return _snapshot_from(source, dest, secrets_out, progress)
    except sqlite3.OperationalError:
        raise  # locked, disk full, I/O: nothing is wrong with the data
    except sqlite3.DatabaseError as exc:
        raise _integrity_failed(str(exc)) from exc


def _snapshot_from(
    source: sqlite3.Connection, dest: Path, secrets_out: dict[str, Any], progress: Callable[[float], None] | None,
) -> Snapshot:
    # One read transaction for the whole copy. Without it every commit of the app between two steps would restart the
    # copy from the first page, and a busy database would never finish.
    source.execute("BEGIN")
    tables = _table_names(source)
    missing = sorted(REQUIRED_TABLES - tables)
    if missing:
        raise BackupError(
            "missing_required", "O banco não tem as tabelas obrigatórias de um backup do TaskNexus.",
            {"tables": missing},
        )
    _check_free_space(source, dest)

    # Created here, private and new: it holds the secrets until the sanitizing ends.
    os.close(os.open(dest, os.O_CREAT | os.O_EXCL | os.O_RDWR, 0o600))
    try:
        secrets: dict[str, Any] = {}
        with closing(sqlite3.connect(dest, isolation_level=None)) as copy:
            source.backup(copy, pages=PAGES_PER_STEP, progress=_step_reporter(progress))
            # The header of the copy says WAL, as in the source; a file that travels must not need a second one.
            copy.execute("PRAGMA journal_mode=DELETE")
            copy.execute("PRAGMA secure_delete=ON")
            _sanitize(copy, tables, secrets)
            copy.execute("VACUUM")
            problem = copy.execute("PRAGMA integrity_check").fetchone()[0]
            if problem != "ok":
                raise _integrity_failed(problem)
            snapshot = Snapshot(
                counts={
                    name: copy.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0] if table in tables else 0
                    for name, table in COUNTED_TABLES.items()
                },
                absent_tables=tuple(sorted((set(classified_columns()) | EMPTY_TABLES) - tables)),
                user_version=copy.execute("PRAGMA user_version").fetchone()[0],
            )
    except BaseException:
        _remove(dest)
        raise
    secrets_out.update(secrets)
    return snapshot


def _sanitize(copy: sqlite3.Connection, tables: set[str], secrets: dict[str, Any]) -> None:
    """Move the secrets out of the copy and clear what only makes sense on this machine. A database of an older
    version may miss tables and columns: what is not there has nothing to hide."""
    copy.execute("BEGIN")
    secrets["agents"] = {}
    if "env" in _column_names(copy, "global_agents"):
        for agent_id, env in copy.execute("SELECT id, env FROM global_agents WHERE env IS NOT NULL"):
            if not _is_empty_json(env):
                secrets["agents"][agent_id] = env
        copy.execute("UPDATE global_agents SET env = NULL")
    secrets["vapid"] = None
    if "vapid_keys" in tables:
        cursor = copy.execute("SELECT * FROM vapid_keys LIMIT 1")
        names = [description[0] for description in cursor.description]
        row = cursor.fetchone()
        secrets["vapid"] = dict(zip(names, row)) if row else None
        copy.execute("DELETE FROM vapid_keys")
    for table in sorted(EMPTY_TABLES & tables):
        copy.execute(f'DELETE FROM "{table}"')
    for table, columns in CLEARED_COLUMNS.items():
        for column in _column_names(copy, table) & set(columns):
            copy.execute(f'UPDATE "{table}" SET "{column}" = NULL WHERE "{column}" IS NOT NULL')
    copy.execute("COMMIT")
    _check_no_secret_left(copy)


def _check_no_secret_left(copy: sqlite3.Connection) -> None:
    """A column added to `SECRET_COLUMNS` without a rule in `_sanitize` stops the backup instead of leaking."""
    for table, columns in SECRET_COLUMNS.items():
        for column in _column_names(copy, table) & set(columns):
            if copy.execute(f'SELECT 1 FROM "{table}" WHERE "{column}" IS NOT NULL LIMIT 1').fetchone():
                raise BackupError(
                    "sanitize_failed", "O backup foi cancelado: um segredo não pôde ser retirado da cópia.",
                    {"column": f"{table}.{column}"},
                )


def _check_free_space(source: sqlite3.Connection, dest: Path) -> None:
    pages = source.execute("PRAGMA page_count").fetchone()[0]
    required = pages * source.execute("PRAGMA page_size").fetchone()[0] * SPACE_FACTOR
    available = shutil.disk_usage(dest.parent).free
    if available < required:
        raise BackupError(
            "insufficient_space", "Não há espaço livre em disco para gerar o backup.",
            {"required_bytes": required, "available_bytes": available},
        )


def _step_reporter(progress: Callable[[float], None] | None):
    if progress is None:
        return None

    def report(_status: int, remaining: int, total: int) -> None:
        progress(1.0 if total == 0 else (total - remaining) / total)

    return report


def _table_names(conn: sqlite3.Connection) -> set[str]:
    return {name for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}


def _column_names(conn: sqlite3.Connection, table: str) -> set[str]:
    """Empty when the table does not exist."""
    return {row[1] for row in conn.execute(f'PRAGMA table_info("{table}")')}


def _is_empty_json(text: str) -> bool:
    try:
        return not json.loads(text)
    except ValueError:
        return False  # unreadable, so it is treated as a secret


def _integrity_failed(problem: str) -> BackupError:
    return BackupError("integrity_failed", "O banco de dados está corrompido.", {"problem": problem})


def _remove(path: Path) -> None:
    for name in (str(path), *(f"{path}{suffix}" for suffix in _SIDECARS)):
        Path(name).unlink(missing_ok=True)
