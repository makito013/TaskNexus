"""Putting a confirmed import in place, at boot, before any store opens the database.

The result is always the old data or the new data, never a mix, even when the process is killed half way:

1. the old database is closed for everyone (or the import waits: another server is using it) and kept aside;
2. a journal says what is about to move;
3. the folders of the cards are swapped, the old ones going to `pre-import-<when>`;
4. one `os.replace` puts the new database over the old one. This is the commit: a prepared database that is no longer
   in the staging was applied. Before it, the next boot moves everything back; after it, it only finishes the cleaning.
"""
from __future__ import annotations

import logging
import os
import shutil
import sqlite3
import time
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from app.backup.errors import BackupError
from app.backup.importer import (
    JOURNAL, READY, STAGED_ATTACHMENTS, STAGED_DB, STAGED_UPLOADS, agents_without_env, file_sha256, read_json, remove_tree,
    require_own_folders, staging_dir, write_json,
)
from app.paths import AppPaths

logger = logging.getLogger(__name__)

# An antivirus or an indexer may hold a file for a moment on Windows.
MOVE_ATTEMPTS = 5
MOVE_WAIT_SECONDS = 0.2
_PENDING_FIELDS = (
    "staging_id", "confirmed_at", "secrets_status", "agents_to_reconfigure", "ended_runs", "disabled_automations",
    "discarded_folders",
)
_IN_USE = (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED)


@dataclass(frozen=True)
class ApplyResult:
    pre_import_dir: Path
    summary: dict[str, Any]  # what `last-import.json` holds


def last_import_file(paths: AppPaths) -> Path:
    return paths.data_dir / "runtime" / f"{paths.own_name('last-import')}.json"


def last_error_file(paths: AppPaths) -> Path:
    return paths.data_dir / f"{paths.own_name('import-last-error')}.json"


def apply_pending_import(paths: AppPaths) -> ApplyResult | None:
    """Apply the confirmed import, if there is one; anything else in the staging is discarded.

    Raises BackupError. `database_in_use`: nothing was touched and the import stays ready for the next boot.
    `import_failed`: the old data is in place and the import was dropped. `import_rollback_failed`: the data may be
    mixed, so the app must not open it; the next call tries to go back again."""
    if not paths.staging.is_dir():
        return None
    if (finished := _recover(paths)) is not None:
        return finished
    ready: dict[str, Any] | None = None
    try:
        ready = read_json(paths.staging / READY)
        if ready is None:
            remove_tree(paths.staging)
            return None
        folder = staging_dir(ready.get("staging_id"), paths)
        close_database(paths.db)
        require_own_folders(paths)
        _check_prepared(folder, ready, paths)
        kept = paths.backups / str(ready["pre_import_name"])
        _swap(paths, folder, kept, ready)
    except BackupError as exc:
        if exc.code in ("database_in_use", "import_rollback_failed"):
            raise
        raise _give_up(paths, ready, exc) from exc
    except Exception as exc:
        raise _give_up(paths, ready, exc) from exc
    return _finish(paths, ready)


def close_database(db: Path) -> None:
    """Fold the `-wal` into the database and prove nobody else has it open.

    Leaving WAL mode needs the file for itself, so it fails even against a server that is only waiting. A checkpoint
    would not: it succeeds with idle connections around, and on macOS and Linux the server would then go on writing to
    the file that was moved away."""
    if not db.is_file() or db.stat().st_size == 0:
        return
    try:
        with closing(sqlite3.connect(db, timeout=0, isolation_level=None)) as conn:
            conn.execute("PRAGMA journal_mode=DELETE")
            conn.execute("BEGIN EXCLUSIVE")
            conn.execute("ROLLBACK")
    except sqlite3.OperationalError as exc:
        if getattr(exc, "sqlite_errorcode", 0) & 0xFF in _IN_USE:
            raise BackupError(
                "database_in_use", "O banco está em uso por outro servidor. Pare o TaskNexus e tente de novo.",
                {"path": str(db)},
            ) from exc
        raise
    except sqlite3.DatabaseError:
        pass  # damaged, maybe the very reason for the import: its files are kept as they are


def _check_prepared(folder: Path, ready: dict[str, Any], paths: AppPaths) -> None:
    if os.stat(folder).st_dev != os.stat(paths.data_dir).st_dev:
        raise OSError("the staging folder is on another volume than the database")
    if file_sha256(folder / STAGED_DB) != ready.get("db_sha256"):
        raise ValueError("the prepared database changed after it was confirmed")


def read_import_state(paths: AppPaths) -> dict[str, Any]:
    """`pending`: the import the next boot will apply, in the form a confirmation shows, or None. `last_error`: the last
    boot could not apply one, until another import works."""
    pending = last_error = None
    try:
        ready = read_json(paths.staging / READY)
        if ready is not None and not (paths.staging / JOURNAL).exists():
            pending = {name: ready[name] for name in _PENDING_FIELDS if name in ready}
            pending["pre_import_dir"] = str(paths.backups / str(ready["pre_import_name"]))
        # Only the instant: what happened is in the log, in the words of the system.
        if (failure := read_json(last_error_file(paths))) is not None:
            last_error = {"failed_at": failure["failed_at"]}
    except (OSError, ValueError, KeyError):
        logger.warning("the state of the imports could not be read", exc_info=True)
    return {"pending": pending, "last_error": last_error}


def read_last_import(paths: AppPaths) -> dict[str, Any] | None:
    """What an import left for the user to do, or None when there was none. An agent leaves the list as soon as it has
    variables again, or is deleted."""
    try:
        summary = read_json(last_import_file(paths))
    except (OSError, ValueError):
        logger.warning("the summary of the last import could not be read", exc_info=True)
        return None
    if summary is None:
        return None
    listed = summary.get("agents_to_reconfigure") or []
    agents: tuple[dict[str, str], ...] = ()
    if listed:
        with closing(sqlite3.connect(f"{paths.db.resolve().as_uri()}?mode=ro", uri=True)) as conn:
            agents = agents_without_env(conn, [agent["id"] for agent in listed])
    return {
        "imported_at": summary["imported_at"], "secrets_status": summary["secrets_status"],
        "agents_to_reconfigure": list(agents),
    }


# -- swapping --------------------------------------------------------------------------------------------------------


def _swap(paths: AppPaths, folder: Path, kept: Path, ready: dict[str, Any]) -> None:
    staged_db = folder / STAGED_DB
    kept.mkdir(mode=0o700, parents=True, exist_ok=True)
    moves = _plan_folders(paths, folder, kept, ready["staging_id"])
    _keep_database(paths.db, kept / paths.db.name)
    for suffix in ("-wal", "-shm"):  # only a damaged database still has them
        name = paths.db.name + suffix
        moves.append({"live": str(paths.data_dir / name), "incoming": None, "kept": str(kept / name)})
    write_json(paths.staging / JOURNAL, {
        "ready": ready, "staged_db": str(staged_db), "moves": moves,
    })
    try:
        for move in moves:
            live, incoming, old = Path(move["live"]), move["incoming"], Path(move["kept"])
            if live.exists():
                _move(live, old)
            if incoming is not None:
                _move(Path(incoming), live)
        _move(staged_db, paths.db)
    except BaseException:
        _undo(paths, moves)
        raise


def _plan_folders(
    paths: AppPaths, folder: Path, kept: Path, staging_id: str,
) -> list[dict[str, str | None]]:
    """The two folders of the cards. One on another volume than the database cannot be renamed there, so its new
    content is copied next to it first, and its old content stays next to it too."""
    moves: list[dict[str, str | None]] = []
    for live, name in ((paths.board_uploads, STAGED_UPLOADS), (paths.board_attachments, STAGED_ATTACHMENTS)):
        incoming, old = folder / name, kept / name
        live.parent.mkdir(parents=True, exist_ok=True)
        if not _same_volume(live.parent, folder):
            beside = live.parent / f".import-incoming-{staging_id}"
            remove_tree(beside / name)
            beside.mkdir(mode=0o700, exist_ok=True)
            shutil.copytree(incoming, beside / name)
            incoming = beside / name
            old = live.parent / f".{kept.name}" / name
            old.parent.mkdir(mode=0o700, exist_ok=True)
        moves.append({"live": str(live), "incoming": str(incoming), "kept": str(old)})
    return moves


def _same_volume(one: Path, other: Path) -> bool:
    return os.stat(one).st_dev == os.stat(other).st_dev


def _keep_database(db: Path, kept: Path) -> None:
    """A second name for the same file where the disk allows it, so that the database in use is never missing."""
    if not db.exists():
        return
    kept.unlink(missing_ok=True)  # of an attempt that was killed: the one in use is still the old one
    try:
        os.link(db, kept)
    except OSError:
        shutil.copy2(db, kept)


def _move(source: Path, target: Path) -> None:
    """Every rename of an import goes through here. It never crosses volumes."""
    for attempt in range(MOVE_ATTEMPTS):
        try:
            os.replace(source, target)
            return
        except PermissionError:
            if attempt == MOVE_ATTEMPTS - 1:
                raise
            time.sleep(MOVE_WAIT_SECONDS)


# -- going back ------------------------------------------------------------------------------------------------------


def _recover(paths: AppPaths) -> ApplyResult | None:
    """Settle an import that was cut by the death of the process."""
    try:
        journal = read_json(paths.staging / JOURNAL)
    except (OSError, ValueError) as exc:
        raise _rollback_failed(exc) from exc
    if journal is None:
        return None
    if Path(journal["staged_db"]).exists():
        logger.warning("an import was interrupted half way: going back to the previous data")
        _undo(paths, journal["moves"])
        return None
    # Applied. Nothing here depends on `READY`, which another program may be holding.
    return _finish(paths, journal["ready"])


def _undo(paths: AppPaths, moves: list[dict[str, str | None]]) -> None:
    """Every step can be repeated: a death in the middle of this one is settled by the next boot."""
    try:
        for move in reversed(moves):
            live, old = Path(move["live"]), Path(move["kept"])
            incoming = Path(move["incoming"]) if move["incoming"] else None
            if incoming is not None and not incoming.exists() and live.exists():
                _move(live, incoming)
            if old.exists():
                if live.is_dir():
                    live.rmdir()  # empty: `app.main` creates the uploads folder when it is imported
                _move(old, live)
        (paths.staging / JOURNAL).unlink()
    except Exception as exc:
        raise _rollback_failed(exc) from exc


def _rollback_failed(cause: Exception) -> BackupError:
    return BackupError(
        "import_rollback_failed",
        "A importação falhou e os dados anteriores não puderam ser recolocados. Feche os programas que usam a pasta "
        "de dados e inicie o servidor de novo. Os dados anteriores estão na pasta pre-import.",
        {"problem": repr(cause)},
    )


def _give_up(paths: AppPaths, ready: dict[str, Any] | None, cause: Exception) -> BackupError:
    """The old data is in place. The import is dropped: applied at some later boot, it would replace data that was
    created after this one."""
    error = BackupError(
        "import_failed", "A importação não pôde ser aplicada. Os dados anteriores continuam em uso.",
        {"problem": cause.message if isinstance(cause, BackupError) else repr(cause)},
    )
    logger.error("the import could not be applied: %r", cause)
    _best_effort(lambda: write_json(
        last_error_file(paths), {"failed_at": time.time(), "code": error.code, **error.detail},
    ))
    if ready is not None and isinstance(name := ready.get("pre_import_name"), str):
        # A second name of the database in use, which nobody should find and open. Anything else there is a copy, and
        # a copy is never erased: it could be the only one.
        kept = paths.backups / name
        if _is_same_file(kept / paths.db.name, paths.db):
            _remove_file(kept / paths.db.name)
        for folder in (kept, *(parent / f".{name}" for parent in _card_folder_parents(paths))):
            _best_effort(lambda: folder.rmdir() if folder.is_dir() else None)
        _remove_incoming(paths, ready.get("staging_id"))
    _remove_file(paths.staging / READY)
    remove_tree(paths.staging)
    return error


def _is_same_file(one: Path, other: Path) -> bool:
    try:
        return os.path.samefile(one, other)
    except OSError:
        return False


def _card_folder_parents(paths: AppPaths) -> set[Path]:
    return {paths.board_uploads.parent, paths.board_attachments.parent}


def _remove_incoming(paths: AppPaths, staging_id: Any) -> None:
    for parent in _card_folder_parents(paths):
        remove_tree(parent / f".import-incoming-{staging_id}")


# -- finishing -------------------------------------------------------------------------------------------------------


def _finish(paths: AppPaths, ready: dict[str, Any]) -> ApplyResult:
    """The new data is in place, so from here on nothing may fail the import. May run again at the next boots, while
    another program does not let the staging go."""
    kept = paths.backups / str(ready["pre_import_name"])
    hidden = ("staging_id", "db_sha256", "pre_import_name")
    summary = {
        "imported_at": time.time(), "pre_import_dir": str(kept),
        **{name: value for name, value in ready.items() if name not in hidden},
    }

    def write_summary() -> None:
        target = last_import_file(paths)
        try:
            if (read_json(target) or {}).get("pre_import_dir") == summary["pre_import_dir"]:
                return  # written by an earlier boot, and maybe already dismissed by the user
        except ValueError:
            pass
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        write_json(target, summary)

    _best_effort(write_summary)
    _remove_file(last_error_file(paths))
    _remove_incoming(paths, ready["staging_id"])
    # `READY` before the journal: alone, it would ask for an import whose database is gone. While it cannot be removed
    # the journal stays, and the next boot comes back here.
    if _remove_held_file(paths.staging / READY):
        _remove_file(paths.staging / JOURNAL)
        remove_tree(paths.staging)
    return ApplyResult(pre_import_dir=kept, summary=summary)


def _remove_held_file(path: Path) -> bool:
    for _attempt in range(MOVE_ATTEMPTS):
        _remove_file(path)
        if not path.exists():
            return True
        time.sleep(MOVE_WAIT_SECONDS)
    return False


def _remove_file(path: Path) -> None:
    _best_effort(lambda: path.unlink(missing_ok=True))


def _best_effort(action: Callable[[], None]) -> None:
    try:
        action()
    except OSError:
        logger.warning("a file of the import could not be written or removed", exc_info=True)
