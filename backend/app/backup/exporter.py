"""Writing a `.tnxbak`: the sanitized snapshot, the files of the cards, the settings that may travel and the secrets,
encrypted. Blocking: call it in a thread."""
from __future__ import annotations

import hashlib
import os
import shutil
import sqlite3
import sys
import tempfile
import time
import zipfile
from contextlib import closing
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, BinaryIO, Callable, Iterator

from dotenv import dotenv_values

from app.backup import archive as archive_mod
from app.backup.archive import ATTACHMENTS_PREFIX, CHUNK_BYTES, DATABASE, MANIFEST, NEW_FILE_FLAGS, SECRETS, SETTINGS
from app.backup.archive import UPLOADS_PREFIX
from app.backup.errors import BackupError
from app.backup.inventory import ENV_ALLOWLIST, ENV_SECRET_PATTERN
from app.backup.manifest import DatabaseInfo, FileEntry, Manifest, ProjectRoot, SourceInfo, secrets_aad
from app.backup.secrets_box import encrypt
from app.backup.snapshot import Snapshot, column_names, make_snapshot
from app.card_attachment_files import UnsafeFilePathError, stored_file_size
from app.paths import AppPaths
from app.version import APP_VERSION, SCHEMA_VERSION

MIN_PASSWORD_LENGTH = 8
# How much of the progress bar the copy of the database takes; the rest is the writing of the archive.
_SNAPSHOT_SHARE = 0.5
Progress = Callable[[float], None]


def check_password(password: Any) -> None:
    if not isinstance(password, str) or len(password) < MIN_PASSWORD_LENGTH:
        raise BackupError(
            "weak_password", f"A senha do backup precisa ter pelo menos {MIN_PASSWORD_LENGTH} caracteres.",
            {"min_length": MIN_PASSWORD_LENGTH},
        )


def backup_filename() -> str:
    return time.strftime("tasknexus-backup-%Y%m%d-%H%M.tnxbak")


def exports_dir(paths: AppPaths) -> Path:
    """Where the temporary files of an export live: private, on the disk of the database, emptied at every boot."""
    return paths.backups / paths.own_name("exports")


def export_backup(paths: AppPaths, password: str, out_path: Path, *, progress: Progress | None = None) -> Manifest:
    """Write the backup to `out_path`, which only appears when it is complete. An exception raised by `progress`
    cancels the export. On any failure nothing is left behind."""
    check_password(password)
    report = progress or (lambda _share: None)
    temporary = exports_dir(paths)
    temporary.mkdir(mode=0o700, parents=True, exist_ok=True)
    # `mkdtemp` is private (0700): the snapshot holds the secrets until its cleaning ends.
    work = Path(tempfile.mkdtemp(prefix="work-", dir=temporary))
    try:
        snapshot_db = work / "sessions.db"
        secrets: dict[str, Any] = {}
        snapshot = make_snapshot(
            paths.db, snapshot_db, secrets_out=secrets, progress=lambda share: report(share * _SNAPSHOT_SHARE),
        )
        settings, secrets["env_secrets"] = _portable_settings(paths.config_env)
        return _write_archive(paths, snapshot_db, snapshot, settings, secrets, password, out_path, report)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _write_archive(
    paths: AppPaths, snapshot_db: Path, snapshot: Snapshot, settings: dict[str, str], secrets: dict[str, Any],
    password: str, out_path: Path, report: Progress,
) -> Manifest:
    part = out_path.with_name(out_path.name + ".part")
    part.unlink(missing_ok=True)  # of an export that was killed
    # Created with O_EXCL: never through a link someone left in the folder.
    descriptor = os.open(part, NEW_FILE_FLAGS, 0o600)
    try:
        with os.fdopen(descriptor, "w+b") as file:
            # A database that compresses more than an import accepts goes in without compression.
            for compression in (zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED):
                file.seek(0)
                file.truncate()
                with zipfile.ZipFile(file, "w", compression) as target:
                    manifest = _fill(target, paths, snapshot_db, snapshot, settings, secrets, password, report)
                try:
                    archive_mod.check_limits(target.infolist(), file.seek(0, os.SEEK_END))
                    break
                except BackupError:
                    if compression == zipfile.ZIP_STORED:
                        raise
            file.flush()
            os.fsync(file.fileno())
        os.replace(part, out_path)
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    report(1.0)
    return manifest


def _fill(
    target: zipfile.ZipFile, paths: AppPaths, snapshot_db: Path, snapshot: Snapshot, settings: dict[str, str],
    secrets: dict[str, Any], password: str, report: Progress,
) -> Manifest:
    with closing(sqlite3.connect(snapshot_db)) as conn:
        wanted = list(_card_files(conn, paths))
        project_roots = _project_roots(conn)
    found, missing = _split_missing(wanted)
    database_size = snapshot_db.stat().st_size
    total = database_size + sum(size for *_rest, size in found) or 1
    written = 0

    def advance(count: int) -> None:
        nonlocal written
        written += count
        report(_SNAPSHOT_SHARE + (1 - _SNAPSHOT_SHARE) * min(written / total, 1.0))

    with open(snapshot_db, "rb") as source:
        database = _add_stream(target, DATABASE, source, target.compression, advance)
    files: list[FileEntry] = []
    for name, root, folders, filename, _size in found:
        try:
            source = open(root.joinpath(*map(str, folders), filename), "rb")
        except FileNotFoundError:  # erased meanwhile
            missing.append(name)
            continue
        with source:
            # Mostly images and documents that are compressed already; stored, they never look like a bomb either.
            files.append(_add_stream(target, name, source, zipfile.ZIP_STORED, advance))
    if settings:
        files.append(_add_bytes(target, SETTINGS, _format_settings(settings)))

    manifest = Manifest(
        app_version=APP_VERSION,
        schema_version=SCHEMA_VERSION,
        created_at=datetime.now(timezone.utc).isoformat(timespec="seconds"),
        source=SourceInfo(mode="clone", os=_os_name(), path_style="windows" if os.name == "nt" else "posix"),
        db=DatabaseInfo(
            sha256=database.sha256, user_version=snapshot.user_version, counts=snapshot.counts,
            absent_tables=snapshot.absent_tables,
        ),
        files=tuple(files), missing_files=tuple(missing), project_roots=project_roots,
        agents_with_env=tuple(sorted(secrets["agents"])),
    )
    # Always present, even with nothing to hide: an import can then tell a wrong password from a right one.
    blob, params = encrypt(secrets, password, aad=secrets_aad(manifest.to_json()))
    _add_bytes(target, SECRETS, blob)
    manifest = replace(manifest, secrets=params)
    _add_bytes(target, MANIFEST, manifest.to_json())
    return manifest


def _card_files(conn: sqlite3.Connection, paths: AppPaths) -> Iterator[tuple[str, Path, tuple[int, ...], str]]:
    """Every file a card points to: name in the archive, root, folders below it, name of the file."""
    if column_names(conn, "card_images"):
        for card_id, filename in conn.execute("SELECT card_id, filename FROM card_images ORDER BY id"):
            yield f"{UPLOADS_PREFIX}/{card_id}/{filename}", paths.board_uploads, (card_id,), filename
    if column_names(conn, "card_attachments"):
        for card_id, row_id, filename in conn.execute("SELECT card_id, id, filename FROM card_attachments ORDER BY id"):
            yield (
                f"{ATTACHMENTS_PREFIX}/{card_id}/{row_id}/{filename}", paths.board_attachments, (card_id, row_id),
                filename,
            )


def _split_missing(wanted) -> tuple[list[tuple[str, Path, tuple[int, ...], str, int]], list[str]]:
    found, missing = [], []
    for name, root, folders, filename in wanted:
        try:
            size = stored_file_size(str(root), folders, filename)
        except UnsafeFilePathError:  # a link or a name that leads elsewhere: never followed
            size = None
        if size is None:
            missing.append(name)
        else:
            found.append((name, root, folders, filename, size))
    return found, missing


def _project_roots(conn: sqlite3.Connection) -> tuple[ProjectRoot, ...]:
    rows = conn.execute(
        "SELECT project.key, folder.path FROM workspace_projects project JOIN project_folders folder "
        "ON folder.project_id = project.id WHERE folder.is_primary = 1 ORDER BY project.id"
    )
    return tuple(ProjectRoot(project_key=key, path=path) for key, path in rows if key and path)


def _add_stream(
    target: zipfile.ZipFile, name: str, source: BinaryIO, compression: int, advance: Callable[[int], None],
) -> FileEntry:
    """The hash is of the bytes that were written, not of the file, which may be changing."""
    digest = hashlib.sha256()
    size = 0
    with target.open(_entry(name, compression), "w", force_zip64=True) as out:
        while chunk := source.read(CHUNK_BYTES):
            digest.update(chunk)
            size += len(chunk)
            out.write(chunk)
            advance(len(chunk))
    return FileEntry(path=name, size=size, sha256=digest.hexdigest())


def _add_bytes(target: zipfile.ZipFile, name: str, data: bytes) -> FileEntry:
    target.writestr(_entry(name, zipfile.ZIP_DEFLATED), data)
    return FileEntry(path=name, size=len(data), sha256=hashlib.sha256(data).hexdigest())


def _entry(name: str, compression: int) -> zipfile.ZipInfo:
    info = zipfile.ZipInfo(name, date_time=time.localtime()[:6])
    info.compress_type = compression
    info.external_attr = 0o100600 << 16
    return info


def _portable_settings(env_file: Path | None) -> tuple[dict[str, str], dict[str, str]]:
    """The lines of `.env` that travel: the ordinary ones and the secret ones."""
    if env_file is None:
        return {}, {}
    values = dotenv_values(env_file, interpolate=False, encoding="utf-8")
    allowed = {name: value for name, value in values.items() if name in ENV_ALLOWLIST and value is not None}
    secret = {name: value for name, value in allowed.items() if ENV_SECRET_PATTERN.search(name)}
    return {name: value for name, value in allowed.items() if name not in secret}, secret


def _format_settings(settings: dict[str, str]) -> bytes:
    quoted = {name: value.replace("\\", "\\\\").replace("'", "\\'") for name, value in sorted(settings.items())}
    return "".join(f"{name}='{value}'\n" for name, value in quoted.items()).encode("utf-8")


def _os_name() -> str:
    return {"win32": "windows", "darwin": "macos"}.get(sys.platform, "linux")
