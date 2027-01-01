"""Is another process working in a Claude conversation right now (card 443)?

Two processes writing in one conversation damage it, so a resume asks here first. The claude CLI keeps one
`<config dir>/sessions/<pid>.json` per live process, with the conversation it is in and whether it is working. That file
is internal to the CLI, with no contract: whatever is missing or cannot be read counts as "nobody there" (logged once),
never as a reason to hold a run. Read only: a process found here is never touched.
"""
from __future__ import annotations

import json
import logging
import time
from collections.abc import Collection
from dataclasses import dataclass
from pathlib import Path

from ..process_tree import process_identity

logger = logging.getLogger(__name__)

IDLE_STATUS = "idle"
# The CLI rewrites its record at every change of status: a read that meets a half-written file looks once more.
REREAD_SECONDS = 0.05


@dataclass(frozen=True)
class ExternalSession:
    """The process found working in the conversation: what a log line needs, nothing of the conversation itself."""

    pid: int
    entrypoint: str | None
    status: str | None


class ExternalSessionProbe:
    def __init__(self) -> None:
        self._warned: set[str] = set()

    def find_busy(
        self, session_id: str, config_dir: Path, ignored_pids: Collection[int | None] = (),
    ) -> ExternalSession | None:
        """A live process, other than `ignored_pids`, working in this conversation. A record with no status, or with
        one this code does not know, counts as working; only an idle one does not. Blocking: call it in a thread."""
        folder = Path(config_dir) / "sessions"
        try:
            paths = sorted(path for path in folder.iterdir() if path.suffix == ".json")
        except OSError as exc:
            self._warn_once(str(folder), "the records of the live claude processes cannot be listed", exc)
            return None
        for path in paths:
            record = self._read(path)
            if record is None or str(record.get("sessionId")).lower() != session_id.lower():
                continue
            pid, status = record.get("pid"), record.get("status")
            if status == IDLE_STATUS or not self._is_alive(path, pid, record.get("procStart")) or pid in ignored_pids:
                continue
            return ExternalSession(pid, record.get("entrypoint"), status)
        return None

    def _read(self, path: Path) -> dict | None:
        for last_try in (False, True):
            try:
                record = json.loads(path.read_bytes())
                if not isinstance(record, dict):
                    raise ValueError("not an object")
                return record
            except FileNotFoundError:
                return None  # the process ended meanwhile
            except (OSError, ValueError, RecursionError) as exc:
                if last_try:
                    self._warn_once(str(path), "the record of a claude process cannot be read", exc)
                else:
                    time.sleep(REREAD_SECONDS)
        return None

    def _is_alive(self, path: Path, pid: object, proc_start: object) -> bool:
        """The very process that wrote the record: Windows reuses PIDs, so its creation time must match too."""
        identity = process_identity(pid)
        if identity is None:
            return False
        if identity.created == 0:
            return True  # no creation time on this platform (`process_identity`): the PID is all there is
        try:
            return int(proc_start) == identity.created
        except (TypeError, ValueError) as exc:
            self._warn_once(str(path), "the record of a claude process has no usable start time", exc)
            return False

    def _warn_once(self, subject: str, message: str, exc: Exception) -> None:
        if subject in self._warned:
            return
        self._warned.add(subject)
        logger.warning("%s (%s); a conversation in use by another process may look free", message, type(exc).__name__)
