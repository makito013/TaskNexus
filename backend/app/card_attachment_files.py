"""Disk side of board card file attachments (CardStore only touches the
database, same split as card images).

Layout: `{root}/{card_id}/{attachment_id}/{original sanitized name}`. One
folder per attachment, so the route that serves it can pass that folder as the
"project root" to file_serving: neighbour resolution (`f/<path>`) can never
reach another attachment, and the original name (with its extension) drives
the kind/Content-Type detection and the download name.

`root` must NOT be the statically-mounted board_uploads/: an uploaded .html
there would run same-origin without the sandbox CSP that file_serving adds.
"""
from __future__ import annotations

import mimetypes
import os
import shutil
import stat
from typing import Any

from app.attachments import _sanitize_filename
from app.file_access import is_denied
from app.image_validation import UploadTooLargeError

_CHUNK_SIZE = 65536


def clean_filename(raw_name: str | None) -> str | None:
    """Disk-safe basename for an uploaded file, or None when the name is
    unusable: empty, path traversal, or a name the viewer refuses to serve
    (`.env`, keys, sqlite files…), which would be uploaded but never opened."""
    name = _sanitize_filename(raw_name or "")
    if name is None or name in (".", "..") or is_denied(name):
        return None
    return name


def guess_mime_type(filename: str) -> str:
    return mimetypes.guess_type(filename)[0] or "application/octet-stream"


def attachment_dir(root: str, card_id: int, attachment_id: int) -> str:
    return os.path.join(root, str(card_id), str(attachment_id))


async def save_upload(upload: Any, dest_path: str, max_bytes: int) -> int:
    """Streams `upload` to `dest_path` in chunks (never the whole file in
    memory). Raises UploadTooLargeError past `max_bytes`; the caller removes
    the partial file. Returns the number of bytes written."""
    os.makedirs(os.path.dirname(dest_path), exist_ok=True)
    total = 0
    with open(dest_path, "wb") as dest:
        while True:
            chunk = await upload.read(_CHUNK_SIZE)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise UploadTooLargeError(f"Upload exceeds {max_bytes} bytes")
            dest.write(chunk)
    return total


def copy_file(src_path: str, dest_path: str, max_bytes: int) -> int:
    """Copies a file of the agent's project into an attachment folder.
    Synchronous (run it in a thread). Raises UploadTooLargeError past
    `max_bytes`, checked before copying anything."""
    size = os.path.getsize(src_path)
    if size > max_bytes:
        raise UploadTooLargeError(f"File exceeds {max_bytes} bytes")
    os.makedirs(os.path.dirname(dest_path), exist_ok=True)
    shutil.copyfile(src_path, dest_path)
    return size


def remove_attachment_dir(root: str, card_id: int, attachment_id: int) -> None:
    """Best effort: a leftover folder is harmless (the row is the source of
    truth for what the card lists)."""
    shutil.rmtree(attachment_dir(root, card_id, attachment_id), ignore_errors=True)
    _remove_if_empty(os.path.join(root, str(card_id)))


def remove_card_dir(root: str, card_id: int) -> None:
    shutil.rmtree(os.path.join(root, str(card_id)), ignore_errors=True)


# -- strict removal, for the file retention ------------------------------------
#
# The helpers above hide failures and erase whole folders, which is fine when the
# row is already gone. The retention erases the file BEFORE its row and has to
# know what happened, so everything below handles one regular file at a time and
# lets OSError propagate. Never `rmtree` here.


class UnsafeFilePathError(OSError):
    """The path does not lead exactly to a regular file of its own folder: a name
    that is not a plain one, or a link/junction on the way. Nothing is touched.
    An OSError so that one bad file counts as a failure like any other."""


def _checked_path(root: str, folders: tuple[int, ...], filename: str) -> str:
    """`{root}/{folders}/{filename}`, refusing anything that resolves elsewhere.
    Only `root` itself may be a link."""
    # A colon is a drive or an alternate stream on Windows, and an ordinary
    # character elsewhere.
    forbidden = "/\\\0:" if os.name == "nt" else "/\\\0"
    if filename in ("", ".", "..") or any(char in filename for char in forbidden):
        raise UnsafeFilePathError("The stored name is not a plain file name")
    expected = os.path.join(os.path.realpath(root), *map(str, folders), filename)
    if os.path.normcase(os.path.realpath(expected)) != os.path.normcase(expected):
        raise UnsafeFilePathError("The path leaves the folder of the file")
    return expected


def stored_file_size(root: str, folders: tuple[int, ...], filename: str) -> int | None:
    """Size of a stored file, or None when it does not exist."""
    try:
        info = os.lstat(_checked_path(root, folders, filename))
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode):
        raise UnsafeFilePathError("The path is not a regular file")
    return info.st_size


def remove_stored_file(root: str, folders: tuple[int, ...], filename: str) -> int | None:
    """Erases one stored file and returns the bytes freed, or None when it does
    not exist. The folders stay: see `remove_empty_folders`."""
    size = stored_file_size(root, folders, filename)
    if size is None:
        return None
    try:
        os.unlink(_checked_path(root, folders, filename))
    except FileNotFoundError:
        return None
    return size


def remove_empty_folders(root: str, folders: tuple[int, ...]) -> None:
    """Removes the folders of an erased file, innermost first, while they are
    empty."""
    for depth in range(len(folders), 0, -1):
        _remove_if_empty(os.path.join(root, *map(str, folders[:depth])))


def _is_junction(info: os.stat_result) -> bool:
    """A Windows junction: `lstat` reports it as an ordinary folder."""
    return getattr(info, "st_reparse_tag", 0) == getattr(stat, "IO_REPARSE_TAG_MOUNT_POINT", -1)


def measure_folder(root: str) -> tuple[int, int]:
    """Number and total size of the regular files under `root`, without
    following links. A file or subfolder that vanishes meanwhile is ignored; any
    other failure propagates, so a partial sum never passes for the total."""
    files = total = 0
    pending = [root]
    while pending:
        folder = pending.pop()
        try:
            with os.scandir(folder) as entries:
                children = [entry.path for entry in entries]
        except FileNotFoundError:
            if folder == root:
                raise
            continue
        for path in children:
            try:
                info = os.lstat(path)
            except FileNotFoundError:
                continue
            if stat.S_ISDIR(info.st_mode) and not _is_junction(info):
                pending.append(path)
            elif stat.S_ISREG(info.st_mode):
                files += 1
                total += info.st_size
    return files, total


def _remove_if_empty(path: str) -> None:
    try:
        os.rmdir(path)
    except OSError:
        pass
