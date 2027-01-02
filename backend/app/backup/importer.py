"""Importing a backup, up to the point where the next boot (`app.backup.apply`) can put it in place.

`stage_import` checks the whole file and prepares a database and the folders of the cards in `import-staging/<id>/`;
`confirm_import` rewrites the folders and writes `READY`, last and atomically. Until then the data in use is never
touched. Blocking: call everything here in a thread.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
import secrets as random
import shutil
import sqlite3
import time
from contextlib import closing
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, BinaryIO, Iterable

from dotenv import dotenv_values

from app.automation.models import ACTIVE_RUN_STATUSES
from app.backup.archive import (
    ATTACHMENTS_PREFIX, CHUNK_BYTES, DATABASE, MAX_SECRETS_BYTES, MAX_SETTINGS_BYTES, SECRETS, SETTINGS,
    UPLOADS_PREFIX, BackupArchive, invalid_archive, open_archive,
)
from app.backup.errors import BackupError
from app.backup.inventory import COUNTED_TABLES, ENV_ALLOWLIST, ENV_SECRET_PATTERN, REQUIRED_TABLES
from app.backup.manifest import check_compat, secrets_aad
from app.backup.remap import (
    PathGroup, PathMapping, apply_mappings, collect_paths, exists_here, group_by_prefix,
)
from app.backup.secrets_box import CorruptSecrets, WrongPassword, decrypt
from app.backup.snapshot import column_names, sanitize, table_names
from app.paths import AppPaths
from app.version import APP_VERSION, SCHEMA_VERSION

READY = "READY"
JOURNAL = "APPLYING"  # written by `app.backup.apply` while it moves things
SUMMARY = "summary.json"  # written last in the folder of an import: without it the preparation did not finish
STAGED_DB = "sessions.db"
STAGED_UPLOADS = "board_uploads"
STAGED_ATTACHMENTS = "board_attachments"

_STAGING_ID = re.compile(r"[0-9a-f]{16}")
# What the disk and not the content of the database is to blame for.
_ENVIRONMENT_ERRORS = (sqlite3.SQLITE_FULL, sqlite3.SQLITE_IOERR, sqlite3.SQLITE_CANTOPEN, sqlite3.SQLITE_NOMEM)
_VAPID_COLUMNS = ("private_pem", "public_key")


@dataclass(frozen=True)
class StagedImport:
    staging_id: str
    app_version: str
    created_at: str
    source: dict[str, str]
    counts: dict[str, int]
    secrets_status: str  # "ok" | "wrong_password" | "absent"
    agents_to_reconfigure: tuple[dict[str, str], ...]  # {id, name} of the agents whose variables were not imported
    path_groups: tuple[PathGroup, ...]
    will_replace_existing: bool
    missing_files: int  # the cards list them, but the source no longer had them
    ended_runs: int  # automation runs that were waiting or running in the source
    disabled_automations: int  # automations with a trigger, turned off
    settings: dict[str, str]  # lines of the `.env` of the source, for information: nothing applies them


@dataclass(frozen=True)
class ConfirmedImport:
    staging_id: str
    pre_import_dir: Path  # where the current data goes at the next boot
    rewritten_paths: int
    discarded_folders: tuple[str, ...]


def staging_dir(staging_id: Any, paths: AppPaths) -> Path:
    """The folder of an import. The id comes from a URL, so its form is checked before it becomes a path."""
    if not isinstance(staging_id, str) or not _STAGING_ID.fullmatch(staging_id):
        raise staging_not_found()
    return paths.staging / staging_id


def staging_not_found() -> BackupError:
    return BackupError("staging_not_found", "Esta importação não existe mais. Envie o backup de novo.")


def require_own_folders(paths: AppPaths) -> None:
    if paths.shares_folders_of_default_db():
        raise BackupError(
            "shared_folders",
            "Este servidor usa outro banco com as pastas de arquivos do servidor principal. Defina BOARD_UPLOADS_ROOT "
            "e BOARD_ATTACHMENTS_ROOT antes de importar.",
        )


def _require_no_journal(paths: AppPaths) -> None:
    """While an interrupted import waits to be undone, its prepared files are what tells how far it went."""
    if (paths.staging / JOURNAL).exists():
        raise BackupError(
            "import_interrupted", "Uma importação anterior foi interrompida no meio. Inicie o servidor para resolvê-la.",
        )


# -- staging ---------------------------------------------------------------------------------------------------------


def stage_import(archive: Path | BinaryIO, password: str | None, paths: AppPaths) -> StagedImport:
    """Check the backup and prepare it. A wrong password is not an error: everything but the secrets is imported."""
    require_own_folders(paths)
    _require_no_journal(paths)
    with open_archive(archive) as opened:
        check_compat(opened.manifest, app_version=APP_VERSION, schema_version=SCHEMA_VERSION)
        paths.staging.mkdir(mode=0o700, parents=True, exist_ok=True)
        _check_free_space(paths.staging, opened.unpacked_bytes)
        staging_id = random.token_hex(8)
        folder = staging_dir(staging_id, paths)
        folder.mkdir(mode=0o700)
        try:
            return _prepare(opened, password, paths, staging_id, folder)
        except BaseException:
            remove_tree(folder)
            raise


def _prepare(
    archive: BackupArchive, password: str | None, paths: AppPaths, staging_id: str, folder: Path,
) -> StagedImport:
    manifest = archive.manifest
    database = folder / STAGED_DB
    archive.copy(DATABASE, manifest.db.sha256, database)
    files, ended_runs, disabled_automations = _check_and_clean_database(database, archive)
    _extract_files(archive, files, folder)
    settings = _read_settings(archive)
    payload, secrets_status = _open_secrets(archive, password)
    with _open_database(database) as conn:
        if payload is not None:
            _store_secrets(conn, payload)
        to_reconfigure = agents_without_env(conn, manifest.agents_with_env) if payload is None else ()
        groups = tuple(group_by_prefix(collect_paths(conn)))
    staged = StagedImport(
        staging_id=staging_id, app_version=manifest.app_version, created_at=manifest.created_at,
        source=asdict(manifest.source), counts=manifest.db.counts, secrets_status=secrets_status,
        agents_to_reconfigure=to_reconfigure, path_groups=groups,
        will_replace_existing=has_existing_data(paths.db), missing_files=len(manifest.missing_files),
        ended_runs=ended_runs, disabled_automations=disabled_automations, settings=settings,
    )
    write_json(folder / SUMMARY, asdict(staged))
    return staged


def _check_free_space(folder: Path, required: int) -> None:
    available = shutil.disk_usage(folder).free
    if available < required:
        raise BackupError(
            "insufficient_space", "Não há espaço livre em disco para importar o backup.",
            {"required_bytes": required, "available_bytes": available},
        )


class _open_database:
    """The staged database in one transaction. Whatever SQLite says about its content means a bad backup."""

    def __init__(self, path: Path):
        self._path = path

    def __enter__(self) -> sqlite3.Connection:
        self._conn = sqlite3.connect(self._path, isolation_level=None)
        # The file must never need a `-wal` next to it, and its own SQL (defaults, indexes) is not trusted.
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
        # The low byte is the primary code of an extended one.
        if getattr(error, "sqlite_errorcode", 0) & 0xFF in _ENVIRONMENT_ERRORS:
            raise error
        raise _integrity_failed(str(error)) from error


def _integrity_failed(problem: str) -> BackupError:
    return BackupError("integrity_failed", "O banco de dados deste backup está corrompido.", {"problem": problem})


def _check_and_clean_database(path: Path, archive: BackupArchive) -> tuple[dict[str, tuple[Path, str]], int, int]:
    """Returns the files the cards point to (see `_wanted_files`) and what was done to the automations."""
    expected = archive.manifest.db
    with _open_database(path) as conn:
        problem = conn.execute("PRAGMA integrity_check").fetchone()[0]
        if problem != "ok":
            raise _integrity_failed(str(problem))
        # The number the database itself carries: the manifest could say another one.
        user_version = conn.execute("PRAGMA user_version").fetchone()[0]
        if user_version != expected.user_version:
            raise _integrity_failed("user_version")
        _drop_executable_schema(conn)
        tables = table_names(conn)
        missing = sorted(REQUIRED_TABLES - tables)
        if missing:
            raise BackupError(
                "missing_required", "O backup não tem o quadro, as tarefas ou os projetos do TaskNexus.",
                {"tables": missing},
            )
        counts = {
            name: conn.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0] if table in tables else 0
            for name, table in COUNTED_TABLES.items()
        }
        if counts != expected.counts:
            raise _integrity_failed("counts")
        # The export already did this; a file made by something else must not bring process ids or readable secrets.
        if "env" in column_names(conn, "global_agents"):
            conn.execute("UPDATE global_agents SET env = NULL")
        sanitize(conn, tables, {})
        conn.execute("BEGIN")
        return _wanted_files(conn), *_quiet_automations(conn)


def _drop_executable_schema(conn: sqlite3.Connection) -> None:
    """A trigger or a view is code that would run later inside the app. The stores create their own again at boot."""
    for kind, name, sql in conn.execute("SELECT type, name, sql FROM sqlite_master").fetchall():
        if kind in ("trigger", "view"):
            quoted = name.replace('"', '""')
            conn.execute(f'DROP {kind} "{quoted}"')
        elif kind == "table" and re.match(r"\s*CREATE\s+VIRTUAL\b", sql or "", re.IGNORECASE):
            raise invalid_archive(field=DATABASE)


def _quiet_automations(conn: sqlite3.Connection) -> tuple[int, int]:
    """Nothing starts by itself after an import (decision D-exec-1): the runs that had not finished end as interrupted
    by the change of server, and the automations with a trigger are turned off, for the user to turn back on."""
    now = time.time()
    ended = disabled = 0
    run_columns = column_names(conn, "automation_runs")
    if run_columns:
        active = ",".join(f"'{status}'" for status in ACTIVE_RUN_STATUSES)
        fields = {"ended_at": str(now), "updated_at": str(now), "next_attempt_at": "NULL"}
        fields |= {name: "NULL" for name in ("wait_state", "resume_priority_at") if name in run_columns}
        where = f"status IN ({active})"
        if "main_outcome" in run_columns:
            # The work itself was done; only the final step was cut. As `AutomationRunner` does after a restart.
            ended += _update(
                conn, "automation_runs", {**fields, "status": "main_outcome", "on_finish_state": "'interrupted'"},
                f"{where} AND main_outcome IS NOT NULL",
            )
        ended += _update(
            conn, "automation_runs", {**fields, "status": "'interrupted'", "failure_kind": "'server_restart'"}, where,
        )
    if column_names(conn, "automation_run_attempts"):
        _update(
            conn, "automation_run_attempts",
            {"status": "'interrupted'", "error_kind": "'server_restart'", "ended_at": str(now)},
            "status IN ('starting', 'running')",
        )
    if "trigger_type" in column_names(conn, "automations"):
        disabled = _update(
            conn, "automations", {"enabled": "0", "next_fire_at": "NULL"}, "enabled != 0 AND trigger_type != 'manual'",
        )
    if column_names(conn, "automation_pending_occurrences"):
        conn.execute("DELETE FROM automation_pending_occurrences")
    return ended, disabled


def _update(conn: sqlite3.Connection, table: str, fields: dict[str, str], where: str) -> int:
    """`fields` holds SQL expressions written in this module, never a value of the backup."""
    assignments = ", ".join(f"{name} = {expression}" for name, expression in fields.items())
    return conn.execute(f"UPDATE {table} SET {assignments} WHERE {where}").rowcount


# -- files of the cards ----------------------------------------------------------------------------------------------


def _wanted_files(conn: sqlite3.Connection) -> dict[str, tuple[Path, str]]:
    """Name in the archive -> folder (relative to the staging) and name of the file here. The name on the disk comes
    from the database, where it is also corrected when this system does not accept it."""
    wanted: dict[str, tuple[Path, str]] = {}
    for table, column, prefix, root in (
        ("card_images", "card_id", UPLOADS_PREFIX, STAGED_UPLOADS),
        ("card_attachments", "card_id, id", ATTACHMENTS_PREFIX, STAGED_ATTACHMENTS),
    ):
        if not column_names(conn, table):
            continue
        for row_id, filename, *folders in conn.execute(f"SELECT id, filename, {column} FROM {table}").fetchall():
            if not _is_plain_name(filename) or any(type(folder) is not int or folder < 1 for folder in folders):
                raise BackupError(
                    "unsafe_entry", "O backup foi recusado: um arquivo de card tem nome inseguro.",
                    {"entry": str(filename)[:200]},
                )
            local = local_filename(filename)
            if local != filename:
                conn.execute(f"UPDATE {table} SET filename = ? WHERE id = ?", (local, row_id))
            below = "/".join(map(str, folders))
            wanted[f"{prefix}/{below}/{filename}"] = (Path(root, *map(str, folders)), local)
    return wanted


def _is_plain_name(name: Any) -> bool:
    return isinstance(name, str) and name not in ("", ".", "..") and not any(char in name for char in "/\\\0")


def local_filename(name: str, *, windows: bool = os.name == "nt") -> str:
    """Windows refuses names the other systems accept, and reads `a:b` as a stream hidden in the file `a`."""
    if not windows:
        return name
    clean = re.sub(r'[<>:"|?*\x01-\x1f]', "_", name).rstrip(". ") or "_"
    if re.fullmatch(r"(?i:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)\s*", clean.split(".")[0]):
        clean = "_" + clean
    return clean


def _extract_files(archive: BackupArchive, wanted: dict[str, tuple[Path, str]], folder: Path) -> None:
    # Both exist even when empty: they take the place of the folders in use, and the server needs them.
    root = _long_path(folder)
    for name in (STAGED_UPLOADS, STAGED_ATTACHMENTS):
        (root / name).mkdir(mode=0o700)
    for entry in archive.manifest.files:
        if entry.path == SETTINGS:
            continue
        place = wanted.get(entry.path)
        if place is None:
            raise invalid_archive(entry=entry.path[:200])
        (root / place[0]).mkdir(mode=0o700, parents=True, exist_ok=True)
        archive.copy(entry.path, entry.sha256, root / place[0] / place[1], entry.size)


def _long_path(path: Path) -> Path:
    """The staging is deeper than the final folder, so a long name that fits there could pass the 260 characters of
    Windows here. This prefix lifts the limit."""
    return Path("\\\\?\\" + str(path)) if os.name == "nt" and not str(path).startswith("\\\\") else path


def remove_tree(path: Path) -> None:
    """Best effort: what stays is erased at the next boot."""
    shutil.rmtree(_long_path(path), ignore_errors=True)


# -- settings and secrets ----------------------------------------------------------------------------------------------


def _read_settings(archive: BackupArchive) -> dict[str, str]:
    entry = next((entry for entry in archive.manifest.files if entry.path == SETTINGS), None)
    if entry is None:
        return {}
    try:
        text = archive.read_verified(entry, MAX_SETTINGS_BYTES).decode("utf-8")
    except UnicodeDecodeError:
        raise invalid_archive(field=SETTINGS) from None
    values = dotenv_values(stream=io.StringIO(text), interpolate=False)
    return {
        name: value for name, value in values.items()
        if name in ENV_ALLOWLIST and not ENV_SECRET_PATTERN.search(name) and value is not None
    }


def _open_secrets(archive: BackupArchive, password: str | None) -> tuple[dict[str, Any] | None, str]:
    params = archive.manifest.secrets
    if params is None:
        return None, "absent"
    blob = archive.read(SECRETS, MAX_SECRETS_BYTES)
    if not password:
        return None, "wrong_password"
    try:
        return decrypt(blob, password, params, aad=secrets_aad(archive.manifest_bytes)), "ok"
    except WrongPassword:
        return None, "wrong_password"


def _store_secrets(conn: sqlite3.Connection, payload: dict[str, Any]) -> None:
    """Back to the tables they came from, in the same form they rest in every day."""
    agents, vapid = payload.get("agents"), payload.get("vapid")
    if not isinstance(agents, dict) or not all(_is_variables(text) for text in agents.values()):
        raise CorruptSecrets()
    conn.execute("BEGIN")
    if agents:
        if "env" not in column_names(conn, "global_agents"):
            raise CorruptSecrets()
        conn.executemany("UPDATE global_agents SET env = ? WHERE id = ?", [(env, key) for key, env in agents.items()])
    if vapid is not None and "vapid_keys" in table_names(conn):
        if not isinstance(vapid, dict) or not all(isinstance(vapid.get(name), str) for name in _VAPID_COLUMNS):
            raise CorruptSecrets()
        conn.execute(
            "INSERT INTO vapid_keys (id, private_pem, public_key, created_at) VALUES (1, ?, ?, ?)",
            (*(vapid[name] for name in _VAPID_COLUMNS), time.time()),
        )


def agents_without_env(conn: sqlite3.Connection, agent_ids: Iterable[str]) -> tuple[dict[str, str], ...]:
    """{id, name} of those agents that exist and have no variables."""
    if not {"id", "nome", "env"} <= column_names(conn, "global_agents"):
        return ()
    wanted = set(agent_ids)
    rows = conn.execute("SELECT id, nome, env FROM global_agents ORDER BY id").fetchall()
    return tuple({"id": key, "name": name} for key, name, env in rows if key in wanted and env in (None, "", "{}"))


def _is_variables(text: Any) -> bool:
    try:
        variables = json.loads(text)
    except (TypeError, ValueError, RecursionError):
        return False
    return isinstance(variables, dict) and all(isinstance(value, str) for value in variables.values())


# -- confirming ------------------------------------------------------------------------------------------------------


def has_existing_data(db: Path) -> bool:
    """Whether an import would replace something. What cannot be read counts as data."""
    if not db.is_file() or db.stat().st_size == 0:
        return False
    try:
        with closing(sqlite3.connect(f"{db.resolve().as_uri()}?mode=ro", uri=True)) as conn:
            tables = table_names(conn)
            return any(
                conn.execute(f'SELECT 1 FROM "{table}" LIMIT 1').fetchone()
                for table in COUNTED_TABLES.values() if table in tables
            )
    except sqlite3.Error:
        return True


def confirm_import(
    staging_id: str, mappings: list[PathMapping], confirm_replace: bool, paths: AppPaths,
) -> ConfirmedImport:
    """Rewrite the folders and leave the import ready for the next boot. A refusal changes nothing, so the same import
    can be confirmed again with other mappings."""
    folder = staging_dir(staging_id, paths)
    _require_no_journal(paths)
    summary = read_json(folder / SUMMARY)
    if summary is None:
        raise staging_not_found()
    ready = read_json(paths.staging / READY)
    if ready is not None and ready.get("staging_id") == staging_id:
        raise BackupError(
            "import_already_confirmed", "Esta importação já foi confirmada. Reinicie o servidor para aplicar.",
        )
    require_own_folders(paths)
    if not confirm_replace and has_existing_data(paths.db):
        raise BackupError(
            "confirm_replace_required", "Já existem dados neste TaskNexus. Confirme que eles podem ser substituídos.",
        )
    database = folder / STAGED_DB
    with _open_database(database) as conn:
        conn.execute("BEGIN")
        result = apply_mappings(conn, mappings)
        _forget_missing_projects_root(conn)
    kept = _free_name(paths.backups, time.strftime("pre-import-%Y%m%d-%H%M%S"))
    try:
        write_json(paths.staging / READY, {
            "staging_id": staging_id, "db_sha256": file_sha256(database), "pre_import_name": kept,
            "discarded_folders": list(result.discarded_folders),
            **{name: value for name, value in summary.items() if name not in ("staging_id", "will_replace_existing")},
        })
    except BaseException:
        # The folders are already rewritten, so a second try with others would silently do nothing: start over.
        remove_tree(folder)
        raise
    if ready is not None:  # an import confirmed before this one: `READY` now points here
        remove_tree(staging_dir(ready.get("staging_id"), paths))
    return ConfirmedImport(staging_id, paths.backups / kept, result.rewritten, result.discarded_folders)


def _forget_missing_projects_root(conn: sqlite3.Connection) -> None:
    """A stored root wins over `PROJECTS_ROOT`, so one that does not exist here would hide the right one."""
    if "projects_root_path" not in column_names(conn, "app_settings"):
        return
    for rowid, path in conn.execute("SELECT rowid, projects_root_path FROM app_settings").fetchall():
        if path is not None and not exists_here(path):
            conn.execute("UPDATE app_settings SET projects_root_path = NULL WHERE rowid = ?", (rowid,))


def discard_import(staging_id: str, paths: AppPaths) -> None:
    """Also takes back a confirmed import that no boot has applied yet."""
    folder = staging_dir(staging_id, paths)
    _require_no_journal(paths)
    if not folder.is_dir():
        raise staging_not_found()
    ready = read_json(paths.staging / READY)
    if ready is not None and ready.get("staging_id") == staging_id:
        (paths.staging / READY).unlink()  # first: a `READY` without its folder would be a failed import at boot
    remove_tree(folder)


# -- small files -----------------------------------------------------------------------------------------------------


def _free_name(parent: Path, name: str) -> str:
    candidates = (name, *(f"{name}-{number}" for number in range(2, 1000)))
    return next(candidate for candidate in candidates if not (parent / candidate).exists())


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as file:
        while chunk := file.read(CHUNK_BYTES):
            digest.update(chunk)
    return digest.hexdigest()


def write_json(path: Path, content: dict[str, Any]) -> None:
    """Atomic: the file has the whole content or does not exist."""
    temporary = path.with_name(path.name + ".tmp")
    with open(temporary, "w", encoding="utf-8") as file:
        json.dump(content, file, ensure_ascii=False, indent=2)
        file.flush()
        os.fsync(file.fileno())
    os.replace(temporary, path)


def read_json(path: Path) -> dict[str, Any] | None:
    """None when it does not exist; ValueError when it is not one of ours."""
    try:
        content = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    if not isinstance(content, dict):
        raise ValueError(f"unexpected content in {path.name}")
    return content
