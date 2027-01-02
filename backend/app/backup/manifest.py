"""`manifest.json` of a backup: what is inside, who made it and whether this version can read it. No secret goes in."""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from typing import Any

from app.backup.errors import BackupError
from app.backup.inventory import COUNTED_TABLES
from app.backup.secrets_box import KdfParams
from app.version import is_newer, parse_semver

FORMAT_NAME = "tasknexus-backup"
FORMAT_VERSION = 1

_SHA256 = re.compile(r"[0-9a-f]{64}")


@dataclass(frozen=True)
class FileEntry:
    path: str
    size: int
    sha256: str


@dataclass(frozen=True)
class ProjectRoot:
    project_key: str
    path: str


@dataclass(frozen=True)
class SourceInfo:
    mode: str  # "clone" | "installed"
    os: str  # "windows" | "macos" | "linux"
    path_style: str  # "windows" | "posix"


@dataclass(frozen=True)
class DatabaseInfo:
    sha256: str
    user_version: int
    counts: dict[str, int]
    absent_tables: tuple[str, ...] = ()  # optional tables the source database did not have


@dataclass(frozen=True)
class Manifest:
    app_version: str
    schema_version: int
    created_at: str  # ISO 8601, UTC
    source: SourceInfo
    db: DatabaseInfo
    files: tuple[FileEntry, ...] = ()
    missing_files: tuple[str, ...] = ()  # referenced by a card but not on the disk of the source
    project_roots: tuple[ProjectRoot, ...] = ()
    agents_with_env: tuple[str, ...] = ()  # ids only: who has to be configured again when `secrets.enc` does not open
    secrets: KdfParams | None = None  # None = the backup has no `secrets.enc`
    format_version: int = FORMAT_VERSION

    def to_json(self) -> bytes:
        secrets = {"present": False} if self.secrets is None else {"present": True, **self.secrets.to_dict()}
        raw = {
            "format": FORMAT_NAME,
            "format_version": self.format_version,
            "app_version": self.app_version,
            "schema_version": self.schema_version,
            "created_at": self.created_at,
            "source": {"mode": self.source.mode, "os": self.source.os, "path_style": self.source.path_style},
            "db": {
                "sha256": self.db.sha256, "user_version": self.db.user_version, "counts": self.db.counts,
                "absent_tables": list(self.db.absent_tables),
            },
            "files": [{"path": entry.path, "size": entry.size, "sha256": entry.sha256} for entry in self.files],
            "missing_files": list(self.missing_files),
            "project_roots": [{"project_key": root.project_key, "path": root.path} for root in self.project_roots],
            "agents_with_env": list(self.agents_with_env),
            "secrets": secrets,
        }
        return json.dumps(raw, ensure_ascii=False, indent=2).encode("utf-8")

    @classmethod
    def from_json(cls, data: bytes) -> "Manifest":
        """Strict on what this version needs, silent on fields it does not know."""
        raw = _load(data)
        # Before anything else: a newer format may have changed the very fields checked below.
        if raw.get("format") != FORMAT_NAME:
            raise _invalid("format")
        format_version = _integer(raw, "format_version", minimum=1)
        if format_version > FORMAT_VERSION:
            raise _format_too_new(format_version, FORMAT_VERSION)
        source, db = _object(raw, "source"), _object(raw, "db")
        return cls(
            format_version=format_version,
            app_version=_version(raw, "app_version"),
            schema_version=_integer(raw, "schema_version"),
            created_at=_text(raw, "created_at"),
            source=SourceInfo(
                mode=_choice(source, "mode", ("clone", "installed")),
                os=_choice(source, "os", ("windows", "macos", "linux")),
                path_style=_choice(source, "path_style", ("windows", "posix")),
            ),
            db=DatabaseInfo(
                sha256=_sha256(db, "sha256"), user_version=_integer(db, "user_version"), counts=_counts(db),
                absent_tables=_texts(db, "absent_tables"),
            ),
            files=_files(raw),
            missing_files=_texts(raw, "missing_files"),
            project_roots=tuple(
                ProjectRoot(project_key=_text(item, "project_key"), path=_text(item, "path"))
                for item in _objects(raw, "project_roots")
            ),
            agents_with_env=_texts(raw, "agents_with_env") if "agents_with_env" in raw else (),
            secrets=_secrets(_object(raw, "secrets")),
        )


def secrets_aad(manifest_json: bytes) -> bytes:
    """What `secrets.enc` is bound to: the hash of the manifest without its `secrets` block.

    Computed from the bytes, never from a `Manifest`, so a field this version ignores still counts and the import
    gets the same value as the export."""
    raw = _load(manifest_json)
    raw.pop("secrets", None)
    canonical = json.dumps(raw, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(canonical.encode("ascii")).digest()


def check_compat(
    manifest: Manifest, *, supported_format: int = FORMAT_VERSION, app_version: str, schema_version: int,
) -> None:
    """Refuse a backup this version cannot read. An older one is accepted: the stores migrate it on the next boot."""
    if manifest.format_version > supported_format:
        raise _format_too_new(manifest.format_version, supported_format)
    newer_schema = max(manifest.schema_version, manifest.db.user_version) > schema_version
    if newer_schema or is_newer(manifest.app_version, app_version):
        raise BackupError(
            "app_too_new",
            f"Este backup foi feito pela versão {manifest.app_version}, mais nova que a instalada ({app_version}). "
            "Atualize o TaskNexus e tente de novo.",
            {"backup_version": manifest.app_version, "app_version": app_version},
        )


def _format_too_new(found: int, supported: int) -> BackupError:
    return BackupError(
        "format_too_new", "Este backup usa um formato mais novo. Atualize o TaskNexus e tente de novo.",
        {"format_version": found, "supported": supported},
    )


def _invalid(name: str) -> BackupError:
    return BackupError("invalid_archive", "O arquivo não é um backup válido do TaskNexus.", {"field": name})


def _load(data: bytes) -> dict[str, Any]:
    try:
        raw = json.loads(data)
    except (ValueError, RecursionError):
        raise _invalid("manifest.json") from None
    if not isinstance(raw, dict):
        raise _invalid("manifest.json")
    return raw


def _object(raw: dict, name: str) -> dict:
    value = raw.get(name)
    if not isinstance(value, dict):
        raise _invalid(name)
    return value


def _objects(raw: dict, name: str) -> list[dict]:
    value = raw.get(name)
    if not isinstance(value, list) or not all(isinstance(item, dict) for item in value):
        raise _invalid(name)
    return value


def _integer(raw: dict, name: str, *, minimum: int = 0) -> int:
    value = raw.get(name)
    if type(value) is not int or value < minimum:  # `type`, because True is an int for isinstance
        raise _invalid(name)
    return value


def _text(raw: dict, name: str) -> str:
    value = raw.get(name)
    if not isinstance(value, str) or not value:
        raise _invalid(name)
    return value


def _texts(raw: dict, name: str) -> tuple[str, ...]:
    value = raw.get(name)
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise _invalid(name)
    return tuple(value)


def _choice(raw: dict, name: str, allowed: tuple[str, ...]) -> str:
    value = _text(raw, name)
    if value not in allowed:
        raise _invalid(name)
    return value


def _sha256(raw: dict, name: str) -> str:
    value = _text(raw, name)
    if not _SHA256.fullmatch(value):
        raise _invalid(name)
    return value


def _version(raw: dict, name: str) -> str:
    value = _text(raw, name)
    try:
        parse_semver(value)
    except ValueError:
        raise _invalid(name) from None
    return value


def _counts(db: dict) -> dict[str, int]:
    counts = _object(db, "counts")
    return {name: _integer(counts, name) for name in COUNTED_TABLES}


def _files(raw: dict) -> tuple[FileEntry, ...]:
    entries = tuple(
        FileEntry(path=_text(item, "path"), size=_integer(item, "size"), sha256=_sha256(item, "sha256"))
        for item in _objects(raw, "files")
    )
    if len({entry.path for entry in entries}) != len(entries):
        raise _invalid("files")
    return entries


def _secrets(raw: dict) -> KdfParams | None:
    present = raw.get("present")
    if type(present) is not bool:
        raise _invalid("secrets")
    if not present:
        return None
    try:
        return KdfParams.from_dict(raw)
    except ValueError:
        raise _invalid("secrets") from None
