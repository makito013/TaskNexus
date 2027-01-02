"""`/api/backup/*`: exporting in two steps (build, then an ordinary download) and importing in two steps (check, then
confirm; the next boot applies it).

Errors follow the convention of the app: `{"detail": {"code", "message", ...}}`. The `Host` and `Origin` checks of
`app.request_guard` come before every route here. No password is ever logged, stored or sent back.
"""
from __future__ import annotations

import asyncio
import logging
import secrets as random
import shutil
import sqlite3
import tempfile
import threading
from contextlib import asynccontextmanager
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, AsyncIterator, BinaryIO, Callable

from fastapi import APIRouter, Body, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from app.backup.apply import read_import_state, read_last_import
from app.backup.errors import BackupError
from app.backup.exporter import backup_filename, check_password, export_backup, exports_dir
from app.backup.importer import confirm_import, discard_import, stage_import
from app.backup.remap import PathMapping
from app.paths import AppPaths

logger = logging.getLogger(__name__)

EXPORT_TTL_SECONDS = 15 * 60
MAX_UPLOAD_BYTES = 2 * 2 ** 30
# The password is the only ordinary field of the upload, and such fields are kept in memory.
MAX_FIELD_BYTES = 64 * 1024
MAX_MAPPINGS = 200

_STATUS = {
    "export_not_found": 404, "staging_not_found": 404,
    "export_in_progress": 409, "export_not_ready": 409, "import_in_progress": 409, "import_already_confirmed": 409,
    "confirm_replace_required": 409, "shared_folders": 409,
    "import_interrupted": 409,
    "archive_too_large": 413,
    "database_not_found": 500, "sanitize_failed": 500, "io_error": 500,
    "insufficient_space": 507,
}
RESTART_HINT = (
    "Reinicie o servidor (deploy) para aplicar a importação. O que for criado até lá fica só na cópia dos dados atuais."
)


def _http_error(error: BackupError) -> HTTPException:
    return HTTPException(
        status_code=_STATUS.get(error.code, 422),
        detail={**(error.detail or {}), "code": error.code, "message": error.message},
    )


def _as_backup_error(exc: Exception) -> BackupError:
    if isinstance(exc, BackupError):
        return exc
    logger.error("backup: unexpected failure", exc_info=exc)
    if isinstance(exc, (OSError, sqlite3.Error)):
        return BackupError("io_error", "Não foi possível ler ou gravar os arquivos do backup neste computador.")
    return BackupError("unexpected_error", "O backup falhou por um erro inesperado. Veja o log do servidor.")


@asynccontextmanager
async def _http_errors() -> AsyncIterator[None]:
    try:
        yield
    except (BackupError, OSError, sqlite3.Error) as exc:
        raise _http_error(_as_backup_error(exc)) from None


class ExportRequest(BaseModel):
    # Any type: the answer to a bad password has the code of the contract, and FastAPI's own would echo the value.
    password: Any = None


class MappingInput(BaseModel):
    from_prefix: str
    to_prefix: str


class ConfirmRequest(BaseModel):
    path_mappings: list[MappingInput] = Field(default_factory=list, max_length=MAX_MAPPINGS)
    confirm_replace: bool = False


class _Cancelled(Exception):
    pass


@dataclass
class _Export:
    id: str
    path: Path
    filename: str
    status: str = "building"  # "building" | "ready" | "failed"
    progress: float = 0.0
    size_bytes: int | None = None
    missing_files: int = 0  # listed by a card, but not on the disk: the user should know before trusting the backup
    error: dict[str, str] | None = None
    cancelled: threading.Event = field(default_factory=threading.Event)
    task: asyncio.Task | None = None

    def report(self, share: float) -> None:
        """Called by the thread that writes the backup; raising is how that thread is stopped."""
        if self.cancelled.is_set():
            raise _Cancelled()
        self.progress = round(share, 3)

    def to_dict(self) -> dict[str, Any]:
        body: dict[str, Any] = {"export_id": self.id, "status": self.status, "progress": self.progress}
        if self.size_bytes is not None:
            body |= {"size_bytes": self.size_bytes, "missing_files": self.missing_files}
        if self.error is not None:
            body["error"] = self.error
        return body


class BackupService:
    """One export and one import at a time. Exports live in memory plus one file each; an import lives on the disk."""

    def __init__(
        self, *, paths: Callable[[], AppPaths] = AppPaths.from_env, export_ttl: float = EXPORT_TTL_SECONDS,
        max_upload_bytes: int = MAX_UPLOAD_BYTES,
    ):
        self._paths = paths  # read on every use, like the folders of `CardFileRetention`
        self._export_ttl = export_ttl
        self._max_upload_bytes = max_upload_bytes
        self._exports: dict[str, _Export] = {}
        self._importing = False
        self._unconfirmed: str | None = None  # the last import checked; it holds readable secrets on the disk

    async def start(self) -> None:
        """Erase what an export cut by the death of the process left behind."""
        await asyncio.to_thread(shutil.rmtree, exports_dir(self._paths()), ignore_errors=True)

    async def shutdown(self) -> None:
        exports = list(self._exports.values())
        for export in exports:
            export.cancelled.set()
        await asyncio.gather(*(export.task for export in exports if export.task), return_exceptions=True)
        for export in exports:
            await self._forget(export)

    # -- export ------------------------------------------------------------------------------------------------------

    def start_export(self, password: Any) -> dict[str, Any]:
        check_password(password)
        # No `await` between the check and the insertion: two requests can never both pass.
        if any(export.status == "building" for export in self._exports.values()):
            raise BackupError("export_in_progress", "Já existe um backup sendo gerado. Aguarde ele terminar.")
        paths = self._paths()
        export_id = random.token_hex(16)
        export = _Export(export_id, exports_dir(paths) / f"{export_id}.tnxbak", backup_filename())
        self._exports[export_id] = export
        export.task = asyncio.create_task(self._build(export, paths, password), name="backup-export")
        return {"export_id": export_id, "status": export.status}

    async def _build(self, export: _Export, paths: AppPaths, password: str) -> None:
        try:
            manifest = await asyncio.to_thread(export_backup, paths, password, export.path, progress=export.report)
            export.missing_files = len(manifest.missing_files)
            export.size_bytes = export.path.stat().st_size
            export.status = "ready"
        except _Cancelled:
            export.status = "failed"
        except Exception as exc:  # noqa: BLE001 - whoever is polling must learn that it ended
            error = _as_backup_error(exc)
            export.error = {"code": error.code, "message": error.message}
            export.status = "failed"
        asyncio.get_running_loop().call_later(self._export_ttl, self._expire, export)

    def _expire(self, export: _Export) -> None:
        if export.id in self._exports:
            export.task = asyncio.create_task(self._forget(export), name="backup-export-expire")

    async def _forget(self, export: _Export) -> None:
        self._exports.pop(export.id, None)
        try:
            await asyncio.to_thread(export.path.unlink, missing_ok=True)
        except OSError:  # still being sent to someone else on Windows; that download erases it when it ends
            logger.warning("the file of an export could not be erased yet", exc_info=True)

    def export(self, export_id: str) -> _Export:
        export = self._exports.get(export_id)
        if export is None:
            raise BackupError("export_not_found", "Este backup não está mais disponível. Gere outro.")
        return export

    def download(self, export_id: str) -> FileResponse:
        export = self.export(export_id)
        if export.status != "ready":
            raise BackupError("export_not_ready", "Este backup ainda não está pronto.")
        return FileResponse(
            export.path, media_type="application/zip", filename=export.filename, headers={"Cache-Control": "no-store"},
            background=BackgroundTask(self._forget, export),
        )

    # -- import ------------------------------------------------------------------------------------------------------

    @asynccontextmanager
    async def _one_import(self) -> AsyncIterator[None]:
        if self._importing:
            raise BackupError("import_in_progress", "Já existe uma importação em andamento. Aguarde ela terminar.")
        self._importing = True
        try:
            yield
        finally:
            self._importing = False

    async def stage(self, request: Request) -> dict[str, Any]:
        async with self._one_import():
            paths = self._paths()
            async with self._received(request, paths) as (file, password):
                staged = await asyncio.to_thread(stage_import, file, password, paths)
            await self._drop_unconfirmed(paths)
            self._unconfirmed = staged.staging_id
        body = asdict(staged)
        manifest = {name: body.pop(name) for name in ("app_version", "created_at", "source")}
        return {"manifest": manifest, **body}

    async def _drop_unconfirmed(self, paths: AppPaths) -> None:
        """Only the last upload can still be confirmed: nobody would come back to erase the others."""
        previous, self._unconfirmed = self._unconfirmed, None
        if previous is None:
            return
        try:
            await asyncio.to_thread(discard_import, previous, paths)
        except BackupError:
            pass  # already gone

    @asynccontextmanager
    async def _received(self, request: Request, paths: AppPaths) -> AsyncIterator[tuple[BinaryIO, str | None]]:
        """The uploaded file, on the disk of the staging and never in memory, erased as soon as it is closed."""
        declared = request.headers.get("content-length", "")
        size = int(declared) if declared.isascii() and declared.isdigit() else 0
        if size > self._max_upload_bytes:
            raise self._too_large()
        await asyncio.to_thread(paths.staging.mkdir, mode=0o700, parents=True, exist_ok=True)
        if size > shutil.disk_usage(paths.staging).free:
            raise BackupError("insufficient_space", "Não há espaço livre em disco para receber o backup.")
        parser = _UploadParser(request.headers, self._limited(request), paths.staging)
        try:
            try:
                form = await parser.parse()
            except _UploadTooLarge:
                raise self._too_large() from None
            except (MultiPartException, KeyError):  # KeyError: a body without a content type
                raise BackupError("invalid_request", "O envio do backup está incompleto ou malformado.") from None
            file, password = form.get("file"), form.get("password")
            if not isinstance(file, UploadFile) or isinstance(password, UploadFile):
                raise BackupError("invalid_request", "Envie o arquivo do backup e a senha.")
            yield file.file, password
        finally:
            parser.close()

    async def _limited(self, request: Request) -> AsyncIterator[bytes]:
        """The declared size may be missing or false, so what arrives is counted too."""
        received = 0
        async for chunk in request.stream():
            received += len(chunk)
            if received > self._max_upload_bytes:
                raise _UploadTooLarge("upload too large")
            yield chunk

    def _too_large(self) -> BackupError:
        return BackupError(
            "archive_too_large",
            "O backup passa do tamanho aceito pelo navegador. Importe pela linha de comando: python -m app.backup import.",
            {"max_bytes": self._max_upload_bytes},
        )

    async def confirm(self, staging_id: str, body: ConfirmRequest) -> dict[str, Any]:
        mappings = [PathMapping(item.from_prefix, item.to_prefix) for item in body.path_mappings]
        async with self._one_import():
            confirmed = await asyncio.to_thread(
                confirm_import, staging_id, mappings, body.confirm_replace, self._paths(),
            )
            if self._unconfirmed == staging_id:
                self._unconfirmed = None
        return {
            "restart_required": True, "restart_hint": RESTART_HINT, "pre_import_dir": str(confirmed.pre_import_dir),
            "rewritten_paths": confirmed.rewritten_paths, "discarded_folders": list(confirmed.discarded_folders),
        }

    async def last_import(self) -> dict[str, Any]:
        return {"last_import": await asyncio.to_thread(read_last_import, self._paths())}

    async def import_state(self) -> dict[str, Any]:
        """Never changes the import, and nothing of the backup that is secret is in it."""
        return await asyncio.to_thread(read_import_state, self._paths())

    async def discard(self, staging_id: str) -> None:
        async with self._one_import():
            await asyncio.to_thread(discard_import, staging_id, self._paths())


class _UploadTooLarge(MultiPartException):
    """A subclass, so that the parser closes its files when the stream raises it."""


class _UploadParser(MultiPartParser):
    """Starlette's parser, which is what `UploadFile` uses, with two differences: the file goes to the folder of the
    staging (the temporary folder of the system can be memory) and an ordinary field has a maximum size."""

    def __init__(self, headers, stream, folder: Path):
        super().__init__(headers, stream, max_files=1, max_fields=4)
        self._folder = folder

    def on_headers_finished(self) -> None:
        super().on_headers_finished()
        if self._current_part.file is not None:
            file = tempfile.TemporaryFile(dir=self._folder)
            self._files_to_close_on_error.append(file)
            self._current_part.file.file = file

    def on_part_data(self, data: bytes, start: int, end: int) -> None:
        super().on_part_data(data, start, end)
        if self._current_part.file is None and len(self._current_part.data) > MAX_FIELD_BYTES:
            raise MultiPartException("field too large")

    def close(self) -> None:
        for file in self._files_to_close_on_error:
            file.close()


def create_backup_router(service: BackupService) -> APIRouter:
    router = APIRouter()

    @router.post("/api/backup/exports", status_code=202)
    async def start_export(body: ExportRequest = Body(default_factory=ExportRequest)) -> dict:
        async with _http_errors():
            return service.start_export(body.password)

    @router.get("/api/backup/exports/{export_id}")
    async def get_export(export_id: str) -> dict:
        async with _http_errors():
            return service.export(export_id).to_dict()

    @router.get("/api/backup/exports/{export_id}/download")
    async def download_export(export_id: str) -> FileResponse:
        async with _http_errors():
            return service.download(export_id)

    @router.post("/api/backup/imports")
    async def stage(request: Request) -> dict:
        async with _http_errors():
            return await service.stage(request)

    @router.get("/api/backup/last-import")
    async def last_import() -> dict:
        async with _http_errors():
            return await service.last_import()

    @router.get("/api/backup/import-state")
    async def import_state() -> dict:
        async with _http_errors():
            return await service.import_state()

    @router.post("/api/backup/imports/{staging_id}/confirm", status_code=202)
    async def confirm(staging_id: str, body: ConfirmRequest) -> dict:
        async with _http_errors():
            return await service.confirm(staging_id, body)

    @router.delete("/api/backup/imports/{staging_id}")
    async def discard(staging_id: str) -> dict:
        async with _http_errors():
            await service.discard(staging_id)
        return {"status": "discarded", "staging_id": staging_id}

    return router
