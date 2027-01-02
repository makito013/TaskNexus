"""Retention of the files of done cards (card 463): attachments and images, never the cards.

Three uses of one selection (`CardStore.list_deletable_files`), which differ only in the cutoff:

- "Excluir agora" (`purge`): everything that was already eligible when the screen read the numbers (`as_of`), whatever
  the configured period;
- the periodic pass (`run_pass`): what has been eligible for more than the configured number of days, 0 being never;
- saving the period (`save_retention_days`): what that period would erase at once, so the owner confirms it first.

Each file is rechecked and erased on its own (`CardStore.delete_file_if_eligible`): one failure never stops the
others. A row whose file is not on the disk is never erased, because a wrong or unmounted folder looks the same.

The instance guard: a copy of the database keeps the card ids, so a test instance that points at the default folders
would erase real files. When the database is not the default one but some folder is, nothing is erased.

Everything comes in through the constructor. The log is one `print()` line per run that has something to tell
(production runs uvicorn at `--log-level warning`), with counts only: never a file name or a title.
"""
from __future__ import annotations

import asyncio
import os
import time
from typing import Callable

from . import card_attachment_files
from .card_store import DeletableFile, DoneColumnMissingError

PASS_INTERVAL_SECONDS = 6 * 3600
DAY_SECONDS = 86400


# Every code of `BoardFilesError`; the client keeps one text per code, in every language (`serverCodes.test.js`).
BOARD_FILES_CODES = ("done_column_missing", "files_unavailable", "confirmation_required", "unsafe_instance")


class BoardFilesError(Exception):
    """A refusal the API reports as `detail.code`; `extra` joins the same object."""

    def __init__(self, code: str, message: str, **extra):
        super().__init__(message)
        self.code = code
        self.message = message
        self.extra = extra


def _done_column_missing() -> BoardFilesError:
    return BoardFilesError("done_column_missing", "Nenhuma coluna está marcada como concluída no board.")


def _files_unavailable() -> BoardFilesError:
    return BoardFilesError("files_unavailable", "Não foi possível ler as pastas de arquivos dos cards.")


def _same_path(first: str, second: str) -> bool:
    try:
        if os.path.samefile(first, second):
            return True
    except OSError:
        pass  # one of them does not exist: compare the names
    return os.path.normcase(os.path.realpath(first)) == os.path.normcase(os.path.realpath(second))


class CardFileRetention:
    def __init__(
        self, *, card_store, settings_store,
        attachments_root: Callable[[], str], uploads_root: Callable[[], str],
        default_db_path: str, default_attachments_root: str, default_uploads_root: str,
        clock: Callable[[], float] = time.time, out: Callable[[str], None] | None = None,
    ):
        self._card_store = card_store
        self._settings_store = settings_store
        # Functions, read on every use: a folder captured at import could be the real one in a test.
        self._roots = {"attachment": attachments_root, "image": uploads_root}
        self._default_db_path = default_db_path
        self._default_roots = (default_attachments_root, default_uploads_root)
        self._clock = clock
        self._out = out or (lambda line: print(line, flush=True))
        # One erasing run at a time, manual or periodic.
        self._run_lock = asyncio.Lock()
        # Held for "read the period + erase one file" by the periodic pass and for the write by
        # `save_retention_days`: once a new period is saved, a pass still using the old one erases nothing else, and
        # saving waits for one file at most. Always taken before the lock of the card store.
        self._period_lock = asyncio.Lock()
        self._stop: asyncio.Event | None = None
        self._task: asyncio.Task | None = None

    # -- life cycle -------------------------------------------------------------------------------------------------

    def start(self, interval: float = PASS_INTERVAL_SECONDS) -> None:
        """A first pass right away, in the background, then one every `interval` seconds."""
        if self._task is not None:
            return
        self._stop = asyncio.Event()
        self._task = asyncio.get_running_loop().create_task(self._loop(interval), name="card-file-retention")

    async def _loop(self, interval: float) -> None:
        while not self._stopping():
            await self._safe_pass()
            try:
                await asyncio.wait_for(self._stop.wait(), timeout=interval)
            except asyncio.TimeoutError:
                pass

    def _stopping(self) -> bool:
        return self._stop is not None and self._stop.is_set()

    async def shutdown(self) -> None:
        """Lets the file being erased finish and leaves the rest for later. Never cancels: a cancellation between the
        disk and the database would leave a row without its file."""
        if self._stop is not None:
            self._stop.set()
        task, self._task = self._task, None
        if task is not None:
            await task
        async with self._run_lock:  # a manual run still going stops at its next file
            pass

    async def _safe_pass(self) -> None:
        try:
            await self.run_pass()
        except BoardFilesError as exc:
            self._out(f"==> AVISO: limpeza de arquivos de cards não executada: {exc.code}")
        except Exception as exc:  # noqa: BLE001 - housekeeping never ends the backend
            # The type only: a message could carry a path.
            self._out(f"==> AVISO: limpeza de arquivos de cards falhou ({type(exc).__name__})")

    # -- operations -------------------------------------------------------------------------------------------------

    async def usage(self) -> dict:
        """What is on the disk and how much of it "Excluir agora" would erase. Fails instead of reporting 0."""
        as_of = self._clock()
        await self._require_roots()
        total_files, total_bytes = await self._measure(self._measure_roots)
        done_column = await self._card_store.get_done_column()
        deletable = None
        if done_column is not None:
            try:
                deletable = await self._deletable_on_disk(as_of, as_of)
            except DoneColumnMissingError:  # it lost the mark since the line above
                done_column = None
        return {
            "as_of": as_of,
            "done_column": done_column and {"slug": done_column["slug"], "label": done_column["label"]},
            "total": {"files": total_files, "bytes": total_bytes},
            "deletable": deletable,
        }

    async def purge(self, as_of: float) -> dict:
        """Erases now, ignoring the period, what was eligible at `as_of`. Runs in a task of its own: a request that is
        cancelled does not cut it between the disk and the database."""
        self._require_safe_instance()
        return await asyncio.shield(asyncio.get_running_loop().create_task(self._purge(as_of)))

    async def _purge(self, as_of: float) -> dict:
        async with self._run_lock:
            now = self._clock()
            return await self._erase(min(as_of, now), now, origin="manual")

    async def run_pass(self) -> dict | None:
        """One periodic pass. None when there was nothing to do: the period is 0."""
        async with self._run_lock:
            days = await self._retention_days()
            if days <= 0:
                return None
            self._require_safe_instance()
            now = self._clock()
            return await self._erase(now - days * DAY_SECONDS, now, origin="automática", days=days)

    async def save_retention_days(self, days: int, *, confirm_expired: bool) -> dict:
        """Saves the period. 0 is always accepted: it is how the retention is turned off. Any other needs a done
        column and, when it would erase something at once, the confirmation of the owner."""
        if days > 0:
            now = self._clock()
            await self._require_roots()
            try:
                expired = await self._deletable_on_disk(now - days * DAY_SECONDS, now)
            except DoneColumnMissingError as exc:
                raise _done_column_missing() from exc
            if expired["files"] and not confirm_expired:
                raise BoardFilesError(
                    "confirmation_required", "Já existem arquivos vencidos com esse prazo.", **expired,
                )
        async with self._period_lock:
            return await self._settings_store.update_board(days)

    # -- checks -----------------------------------------------------------------------------------------------------

    def is_unsafe_instance(self) -> bool:
        """Another database with a default folder: the ids of its cards may be those of the real files."""
        if _same_path(self._card_store.db_path, self._default_db_path):
            return False
        return any(_same_path(root(), default) for root in self._roots.values() for default in self._default_roots)

    def _require_safe_instance(self) -> None:
        if self.is_unsafe_instance():
            raise BoardFilesError(
                "unsafe_instance",
                "Este servidor usa outro banco de dados com as pastas de arquivos padrão. Nada foi apagado.",
            )

    async def _require_roots(self) -> None:
        """A folder that does not exist while the database has files of its kind is a wrong or unmounted one."""
        for kind in await self._card_store.list_file_kinds():
            if not os.path.isdir(self._roots[kind]()):
                raise _files_unavailable()

    async def _retention_days(self) -> int:
        return (await self._settings_store.get_board())["done_files_retention_days"]

    # -- disk -------------------------------------------------------------------------------------------------------

    @staticmethod
    def _folders(file: DeletableFile) -> tuple[int, ...]:
        return (file.card_id, file.file_id) if file.kind == "attachment" else (file.card_id,)

    def _remove(self, file: DeletableFile) -> int | None:
        return card_attachment_files.remove_stored_file(
            self._roots[file.kind](), self._folders(file), file.filename
        )

    async def _measure(self, measure: Callable[..., tuple[int, int]], *args) -> tuple[int, int]:
        try:
            return await asyncio.to_thread(measure, *args)
        except OSError as exc:
            raise _files_unavailable() from exc

    def _measure_roots(self) -> tuple[int, int]:
        files = size = 0
        for root in self._roots.values():
            if not os.path.isdir(root()):
                continue  # nothing was ever stored: `_require_roots` already refused the other case
            root_files, root_size = card_attachment_files.measure_folder(root())
            files += root_files
            size += root_size
        return files, size

    async def _deletable_on_disk(self, cutoff: float, now: float) -> dict:
        selected = await self._card_store.list_deletable_files(cutoff, now)
        files, size = await self._measure(self._measure_files, selected)
        return {"files": files, "bytes": size}

    def _measure_files(self, selected: list[DeletableFile]) -> tuple[int, int]:
        """Only what a run would really erase: neither what is missing nor what it refuses to touch."""
        files = total = 0
        for file in selected:
            try:
                size = card_attachment_files.stored_file_size(
                    self._roots[file.kind](), self._folders(file), file.filename
                )
            except card_attachment_files.UnsafeFilePathError:
                continue
            if size is not None:
                files += 1
                total += size
        return files, total

    # -- erasing ----------------------------------------------------------------------------------------------------

    async def _erase(self, cutoff: float, now: float, *, origin: str, days: int | None = None) -> dict:
        """Called under the run lock. `days` is the period this run was selected with; None for the manual one."""
        await self._require_roots()
        try:
            selected = await self._card_store.list_deletable_files(cutoff, now)
        except DoneColumnMissingError as exc:
            raise _done_column_missing() from exc

        report = {"deleted_files": 0, "freed_bytes": 0, "failed_files": 0, "skipped_files": 0}
        missing = 0
        try:
            for file in selected:
                if self._stopping():
                    break
                if days is None:
                    outcome, freed_bytes = await self._erase_file(file, cutoff, now)
                else:
                    async with self._period_lock:
                        if await self._retention_days() != days:
                            break
                        outcome, freed_bytes = await self._erase_file(file, cutoff, now)
                if outcome == "missing":
                    missing += 1
                else:
                    report[f"{outcome}_files"] += 1
                    report["freed_bytes"] += freed_bytes
        finally:
            # Also when the run is interrupted by an error: what is gone must be in the log.
            self._log(report, missing, origin)
        return report

    async def _erase_file(self, file: DeletableFile, cutoff: float, now: float) -> tuple[str, int]:
        try:
            outcome, freed_bytes = await self._card_store.delete_file_if_eligible(file, cutoff, now, self._remove)
        except Exception as exc:  # noqa: BLE001 - one file never stops the others
            self._out(
                f"==> AVISO: arquivo de card não apagado: tipo={file.kind} id={file.file_id} ({type(exc).__name__})"
            )
            return "failed", 0
        if outcome == "deleted":
            # Only after the commit, and synchronous: an upload from the screen creates its folder and opens its file
            # with no await in between, so this never lands in the middle.
            card_attachment_files.remove_empty_folders(self._roots[file.kind](), self._folders(file))
        return outcome, freed_bytes

    def _log(self, report: dict, missing: int, origin: str) -> None:
        if not (report["deleted_files"] or report["failed_files"] or missing):
            return
        self._out(
            f"==> Limpeza de arquivos de cards: origem={origin} apagados={report['deleted_files']} "
            f"bytes={report['freed_bytes']} falhas={report['failed_files']} ausentes={missing}"
        )
