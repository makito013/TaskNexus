"""Reading a `.tnxbak` (a zip) nobody vouches for.

Nothing in the file is trusted: every entry must have one of the few names an export writes, be an ordinary file and
stay within the limits below, before a single byte is decompressed. The caller chooses where each entry goes, so no
name of the archive ever becomes a path by itself.
"""
from __future__ import annotations

import hashlib
import os
import re
import stat
import struct
import unicodedata
import zipfile
import zlib
from contextlib import contextmanager
from pathlib import Path
from typing import BinaryIO, Iterable, Iterator

from app.backup.errors import BackupError
from app.backup.manifest import FileEntry, Manifest

MANIFEST = "manifest.json"
DATABASE = "db/sessions.db"
SETTINGS = "config/settings.env"
SECRETS = "secrets.enc"
UPLOADS_PREFIX = "files/board_uploads"
ATTACHMENTS_PREFIX = "files/board_attachments"

_GIB = 2 ** 30
MAX_ENTRIES = 100_000
MAX_TOTAL_BYTES = 20 * _GIB
MAX_TOTAL_RATIO = 20
MAX_ENTRY_RATIO = 200
# A small archive may expand this much whatever its ratio: a nearly empty database compresses more than 20 times.
RATIO_FREE_BYTES = _GIB // 4
# The list of entries is read whole into memory by `zipfile`, so it is measured first.
MAX_DIRECTORY_BYTES = 64 * 2 ** 20
MAX_MANIFEST_BYTES = 32 * 2 ** 20
MAX_SECRETS_BYTES = 16 * 2 ** 20
MAX_SETTINGS_BYTES = 2 ** 20

CHUNK_BYTES = 2 ** 20
NEW_FILE_FLAGS = os.O_CREAT | os.O_EXCL | os.O_RDWR | getattr(os, "O_BINARY", 0)

_ID = r"[1-9][0-9]{0,18}"
_ENTRY_NAME = re.compile(
    "|".join((
        re.escape(MANIFEST), re.escape(DATABASE), re.escape(SETTINGS), re.escape(SECRETS),
        rf"{UPLOADS_PREFIX}/{_ID}/[^/]+", rf"{ATTACHMENTS_PREFIX}/{_ID}/{_ID}/[^/]+",
    )), re.DOTALL,
)
_BROKEN_ZIP = (zipfile.BadZipFile, zlib.error, EOFError, RuntimeError, NotImplementedError, ValueError, struct.error)


def invalid_archive(**detail) -> BackupError:
    return BackupError("invalid_archive", "O arquivo não é um backup válido do TaskNexus.", detail or None)


def _unsafe_entry(name: str) -> BackupError:
    return BackupError(
        "unsafe_entry", "O backup foi recusado: ele contém um arquivo com nome ou tipo inseguro.",
        {"entry": name[:200]},
    )


def _checksum_mismatch(name: str) -> BackupError:
    return BackupError(
        "checksum_mismatch", "O backup está corrompido ou foi alterado: um arquivo não confere com o manifesto.",
        {"entry": name},
    )


def _too_large() -> BackupError:
    return BackupError("archive_too_large", "O backup foi recusado: o conteúdo descompactado passa do limite aceito.")


class BackupArchive:
    """An open archive whose entries were all checked. `manifest_bytes` is what the secrets are bound to."""

    def __init__(self, archive: zipfile.ZipFile, size: int):
        self._zip = archive
        infos = archive.infolist()
        _check_entries(infos)
        check_limits(infos, size)
        self._infos = {info.filename: info for info in infos}
        self.manifest_bytes = self.read(MANIFEST, MAX_MANIFEST_BYTES)
        self.manifest = Manifest.from_json(self.manifest_bytes)
        self._check_contents()

    @property
    def unpacked_bytes(self) -> int:
        return sum(info.file_size for info in self._infos.values())

    @property
    def database_bytes(self) -> int:
        return self._infos[DATABASE].file_size

    def _check_contents(self) -> None:
        expected = {MANIFEST, DATABASE, *(entry.path for entry in self.manifest.files)}
        if self.manifest.secrets is not None:
            expected.add(SECRETS)
        if expected != set(self._infos):
            raise invalid_archive(field="files")

    def read(self, name: str, limit: int) -> bytes:
        """A small entry, whole."""
        info = self._infos.get(name)
        if info is None or info.file_size > limit:
            raise invalid_archive(field=name)
        try:
            return self._zip.read(info)
        except _BROKEN_ZIP:
            raise invalid_archive(field=name) from None

    def read_verified(self, entry: FileEntry, limit: int) -> bytes:
        data = self.read(entry.path, limit)
        if len(data) != entry.size or hashlib.sha256(data).hexdigest() != entry.sha256:
            raise _checksum_mismatch(entry.path)
        return data

    def copy(self, name: str, sha256: str, dest: Path | None, size: int | None = None) -> None:
        """Decompress one entry into the new private file `dest` (or nowhere, only to verify it)."""
        info = self._infos[name]
        digest = hashlib.sha256()
        total = 0
        out = None if dest is None else os.fdopen(os.open(dest, NEW_FILE_FLAGS, 0o600), "wb")
        try:
            # `zipfile` never returns more than the declared size, which `check_limits` already bounded.
            for chunk in self._chunks(info):
                digest.update(chunk)
                total += len(chunk)
                if out is not None:
                    out.write(chunk)
        finally:
            if out is not None:
                out.close()
        if digest.hexdigest() != sha256 or size not in (None, total):
            raise _checksum_mismatch(name)

    def _chunks(self, info: zipfile.ZipInfo) -> Iterator[bytes]:
        try:
            with self._zip.open(info) as source:
                while chunk := source.read(CHUNK_BYTES):
                    yield chunk
        except _BROKEN_ZIP:
            raise _checksum_mismatch(info.filename) from None

    def verify(self) -> None:
        """Read everything once and compare it with the manifest."""
        self.copy(DATABASE, self.manifest.db.sha256, None)
        for entry in self.manifest.files:
            self.copy(entry.path, entry.sha256, None, entry.size)


@contextmanager
def open_archive(source: Path | BinaryIO) -> Iterator[BackupArchive]:
    """Raises BackupError for a file that is not an acceptable backup, and OSError when it cannot be read."""
    if isinstance(source, Path):
        with open(source, "rb") as file, open_archive(file) as archive:
            yield archive
        return
    size = source.seek(0, os.SEEK_END)
    source.seek(0)
    try:
        # The same reading of the end of the file `ZipFile` does, only to know the size of the directory before it.
        end = zipfile._EndRecData(source)
        if not end or end[zipfile._ECD_SIZE] > MAX_DIRECTORY_BYTES or end[zipfile._ECD_ENTRIES_TOTAL] > MAX_ENTRIES:
            raise invalid_archive()
        opened = zipfile.ZipFile(source)
    except (*_BROKEN_ZIP, OSError):  # OSError: a forged offset makes the seek itself fail
        raise invalid_archive() from None
    with opened:
        yield BackupArchive(opened, size)


def _check_entries(infos: list[zipfile.ZipInfo]) -> None:
    seen: set[str] = set()
    for info in infos:
        # `filename` was already cut at a NUL and, on Windows, had its backslashes replaced: judge what is in the file.
        name = info.orig_filename
        if _is_unsafe_name(name) or stat.S_IFMT(info.external_attr >> 16) not in (0, stat.S_IFREG):
            raise _unsafe_entry(name)
        # Two names that land on the same file in a system that ignores case or the form of an accent.
        normalized = unicodedata.normalize("NFC", name).casefold()
        if normalized in seen:
            raise _unsafe_entry(name)
        seen.add(normalized)
        if not _ENTRY_NAME.fullmatch(name):
            raise invalid_archive(entry=name[:200])
        if info.flag_bits & 0x1 or info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise invalid_archive(entry=name[:200])


def _is_unsafe_name(name: str) -> bool:
    return (
        "\\" in name or "\0" in name or name.startswith("/") or re.match(r"[A-Za-z]:", name) is not None
        or any(part in ("", ".", "..") for part in name.rstrip("/").split("/"))
    )


def check_limits(infos: Iterable[zipfile.ZipInfo], archive_size: int) -> None:
    """Refuse a decompression bomb by the declared sizes. The export runs it on its own file too, so that it never
    hands over a backup the import would refuse."""
    infos = list(infos)
    total = sum(info.file_size for info in infos)
    if len(infos) > MAX_ENTRIES or total > MAX_TOTAL_BYTES:
        raise _too_large()
    if total <= RATIO_FREE_BYTES:
        return
    if total > MAX_TOTAL_RATIO * archive_size or any(
        info.file_size > MAX_ENTRY_RATIO * max(info.compress_size, 1) for info in infos
    ):
        raise _too_large()
