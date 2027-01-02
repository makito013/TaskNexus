"""Backups nobody should accept: a good one taken apart, changed and put together again (not a test module)."""
from __future__ import annotations

import hashlib
import json
import sqlite3
import zipfile
from contextlib import closing
from pathlib import Path
from typing import Callable

MANIFEST, DATABASE = "manifest.json", "db/sessions.db"


def unpack(backup: Path) -> dict[str, bytes]:
    with zipfile.ZipFile(backup) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def pack(backup: Path, entries: dict[str, bytes], extra: list[tuple[zipfile.ZipInfo, bytes]] = ()) -> Path:
    with zipfile.ZipFile(backup, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in entries.items():
            archive.writestr(name, data)
        for info, data in extra:
            archive.writestr(info, data)
    return backup


def add_entry(backup: Path, name: str, data: bytes = b"x", *, mode: int = 0o100600) -> Path:
    """An entry with exactly this name: `ZipInfo` would correct a backslash on Windows."""
    info = zipfile.ZipInfo("placeholder")
    info.filename = info.orig_filename = name
    info.external_attr = mode << 16
    return pack(backup, unpack(backup), [(info, data)])


def change_manifest(backup: Path, change: Callable[[dict], None]) -> Path:
    entries = unpack(backup)
    manifest = json.loads(entries[MANIFEST])
    change(manifest)
    entries[MANIFEST] = json.dumps(manifest).encode()
    return pack(backup, entries)


def change_database(backup: Path, *statements: str, folder: Path) -> Path:
    """Run SQL in the database and sign it again in the manifest, as whoever forges a file would."""
    entries = unpack(backup)
    path = folder / "forged.db"
    path.write_bytes(entries[DATABASE])
    with closing(sqlite3.connect(path, isolation_level=None)) as conn:
        for statement in statements:
            conn.execute(statement)
    entries[DATABASE] = path.read_bytes()
    path.unlink()
    manifest = json.loads(entries[MANIFEST])
    manifest["db"]["sha256"] = hashlib.sha256(entries[DATABASE]).hexdigest()
    entries[MANIFEST] = json.dumps(manifest).encode()
    return pack(backup, entries)
