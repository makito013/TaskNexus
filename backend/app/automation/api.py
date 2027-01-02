"""REST of the automations and of the monitor (contract C4). Thin: every decision lives in `AutomationService`.

Every error has the body `{code, detail, field?}` at the top level (not FastAPI's `{"detail": ...}`), and a body that
cannot be read is a `validation_error`, never a 500. Path and query values arrive as text and are checked by the
service, so FastAPI's own 422 never replaces that body. Host and Origin are checked for the whole app by
`RequestGuardMiddleware` before any route runs.
"""
from __future__ import annotations

import asyncio
import json
import logging
from typing import Awaitable, Callable

from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, Response

from .errors import AutomationError
from .service import AutomationService

logger = logging.getLogger(__name__)


def _error(exc: AutomationError) -> JSONResponse:
    return JSONResponse(exc.body(), status_code=exc.status)


async def _body(request: Request, optional: bool = False):
    """The JSON of the request; an unreadable one is a `validation_error`."""
    raw = await request.body()
    if not raw.strip():
        if optional:
            return {}
        raise AutomationError("validation_error", "the request body is empty")
    try:
        return json.loads(raw)
    except (ValueError, RecursionError):  # RecursionError: absurdly nested JSON
        raise AutomationError("validation_error", "the request body is not valid JSON") from None


def create_automation_router(service: AutomationService, host=None, notify_registry=None) -> APIRouter:
    router = APIRouter()

    async def respond(call: Callable[[], Awaitable], status_code: int = 200) -> Response:
        try:
            result = await call()
        except AutomationError as exc:
            return _error(exc)
        except Exception:  # noqa: BLE001 - never a stack trace to the client; the log has the class only
            logger.exception("automation api: an unexpected error")
            return JSONResponse({"code": "internal_error", "detail": "unexpected error"}, status_code=500)
        if result is None:
            return Response(status_code=status_code)
        return JSONResponse(result, status_code=status_code)

    # The static paths come before `{automation_id}`: a path parameter would swallow them.

    @router.get("/api/automations/capabilities")
    async def capabilities():
        return await respond(service.capabilities)

    @router.get("/api/automations/card-options")
    async def card_options(q: str | None = None, limit: str | None = None):
        return await respond(lambda: service.card_options(q, limit))

    @router.get("/api/automations/commands")
    async def commands(folder_ref: str | None = None, agent_id: str | None = None):
        return await respond(lambda: service.commands(folder_ref, agent_id))

    @router.post("/api/automations/preview")
    async def preview(request: Request):
        return await respond(lambda: _with_body(request, service.preview))

    # Phase 3 (contract C17): the server's zone and clock, and the preview of a schedule being edited.

    @router.get("/api/automations/schedule-info")
    async def schedule_info():
        return await respond(service.schedule_info)

    @router.put("/api/automations/timezone")
    async def set_timezone(request: Request):
        return await respond(lambda: _with_body(request, service.set_timezone))

    @router.post("/api/automations/schedule-preview")
    async def schedule_preview(request: Request):
        return await respond(lambda: _with_body(request, service.schedule_preview))

    @router.get("/api/automations/runs")
    async def list_runs(
        status: str | None = None, automation_id: str | None = None, limit: str | None = None, before: str | None = None,
        view: str | None = None, before_id: str | None = None, summary: str | None = None,
    ):
        return await respond(lambda: service.list_runs(
            status, automation_id, limit, before, view=view, before_id=before_id, summary=summary,
        ))

    @router.get("/api/automations/runs/{run_id}")
    async def get_run(run_id: str):
        return await respond(lambda: service.get_run(run_id))

    @router.post("/api/automations/runs/{run_id}/cancel")
    async def cancel_run(run_id: str):
        return await respond(lambda: service.cancel_run(run_id), 202)

    @router.post("/api/automations/runs/{run_id}/retry-now")
    async def retry_now(run_id: str):
        return await respond(lambda: service.retry_now(run_id), 202)

    @router.post("/api/automations/runs/{run_id}/continue")
    async def continue_run(run_id: str):
        return await respond(lambda: service.continue_run(run_id), 202)

    @router.post("/api/automations/runs/{run_id}/switch-agent")
    async def switch_agent(run_id: str, request: Request):
        return await respond(lambda: _with_body(request, lambda raw: service.switch_agent(run_id, raw)))

    @router.post("/api/automations/runs/{run_id}/ack")
    async def ack_run(run_id: str):
        return await respond(lambda: service.ack_run(run_id), 204)

    @router.post("/api/automations/runs/{run_id}/triage")
    async def triage_run(run_id: str, request: Request):
        return await respond(lambda: _with_body(request, lambda raw: service.triage_run(run_id, raw)))

    @router.delete("/api/automations/runs/{run_id}/triage")
    async def untriage_run(run_id: str):
        return await respond(lambda: service.untriage_run(run_id))

    @router.get("/api/automations/runs/{run_id}/agent-options")
    async def agent_options(run_id: str):
        return await respond(lambda: service.agent_options(run_id))

    @router.get("/api/automations")
    async def list_automations():
        return await respond(service.list_automations)

    @router.post("/api/automations")
    async def create_automation(request: Request):
        return await respond(lambda: _with_body(request, service.create_automation), 201)

    @router.get("/api/automations/{automation_id}")
    async def get_automation(automation_id: str):
        return await respond(lambda: service.get_automation(automation_id))

    @router.put("/api/automations/{automation_id}")
    async def update_automation(automation_id: str, request: Request):
        return await respond(lambda: _with_body(request, lambda raw: service.update_automation(automation_id, raw)))

    @router.patch("/api/automations/{automation_id}")
    async def patch_automation(automation_id: str, request: Request):
        return await respond(lambda: _with_body(request, lambda raw: service.set_enabled(automation_id, raw)))

    @router.delete("/api/automations/{automation_id}")
    async def delete_automation(automation_id: str):
        return await respond(lambda: service.delete_automation(automation_id), 204)

    @router.post("/api/automations/{automation_id}/runs")
    async def run_now(automation_id: str, request: Request):
        return await respond(
            lambda: _with_body(request, lambda raw: service.run_now(automation_id, raw), optional=True), 201
        )

    @router.get("/api/monitor/activity")
    async def activity(source: str | None = None, workspace_key: str | None = None, include: str | None = None):
        return await respond(lambda: service.activity(source, workspace_key, include_all=include == "all"))

    # Phase 4 (contract C24.3): the named grids. Every write answers `{layout, layouts}`.

    @router.get("/api/monitor/grids")
    async def list_grids(source: str | None = None, workspace_key: str | None = None):
        return await respond(lambda: service.list_grids(source, workspace_key))

    @router.post("/api/monitor/grids")
    async def create_grid(request: Request):
        return await respond(lambda: _with_body(request, service.create_grid), 201)

    @router.patch("/api/monitor/grids/{layout_id}")
    async def update_grid(layout_id: str, request: Request):
        return await respond(lambda: _with_body(request, lambda raw: service.update_grid(layout_id, raw)))

    @router.delete("/api/monitor/grids/{layout_id}")
    async def delete_grid(layout_id: str, revision: str | None = None):
        return await respond(lambda: service.delete_grid(layout_id, revision))

    @router.post("/api/monitor/grids/{layout_id}/pin")
    async def pin_grid(layout_id: str, request: Request):
        return await respond(lambda: _with_body(request, lambda raw: service.pin_grid(layout_id, raw)))

    @router.post("/api/monitor/grids/{layout_id}/unpin")
    async def unpin_grid(layout_id: str, request: Request):
        return await respond(lambda: _with_body(request, lambda raw: service.unpin_grid(layout_id, raw)))

    @router.post("/api/monitor/grids/{layout_id}/swap")
    async def swap_grid(layout_id: str, request: Request):
        return await respond(lambda: _with_body(request, lambda raw: service.swap_grid(layout_id, raw)))

    @router.post("/api/monitor/grids/{layout_id}/move")
    async def move_grid(layout_id: str, request: Request):
        return await respond(lambda: _with_body(request, lambda raw: service.move_grid(layout_id, raw)))

    # The grids saved in the monitors the Dashboard replaced (card 435).

    @router.get("/api/monitor/saved-grids")
    async def saved_grids():
        return await respond(service.saved_grids)

    @router.post("/api/monitor/saved-grids/import")
    async def import_saved_grids(request: Request):
        return await respond(lambda: _with_body(request, service.import_saved_grids))

    @router.post("/api/monitor/saved-grids/discard")
    async def discard_saved_grids(request: Request):
        return await respond(lambda: _with_body(request, service.discard_saved_grids))

    # The routes of phase 1, kept for a tab opened before the update (C24.7); the new frontend never calls them.

    @router.get("/api/monitor/layouts/{layout_id}")
    async def get_layout(layout_id: str):
        return await respond(lambda: service.get_layout(layout_id))

    @router.put("/api/monitor/layouts/{layout_id}")
    async def put_layout(layout_id: str, request: Request):
        return await respond(lambda: _with_body(request, lambda raw: service.put_layout(layout_id, raw)))

    @router.post("/api/hooks/automation-notify")
    async def automation_notify(request: Request):
        """The end of a codex turn of an automation run (ADR-AUT-05). Fire and forget: always 200, whatever the body
        holds; an unknown token changes nothing. The adapter posts the attempt's token in `session_id`."""
        try:
            payload = json.loads(await request.body() or b"{}")
        except ValueError:
            payload = {}
        if notify_registry is not None and isinstance(payload, dict):
            try:
                notify_registry.deliver(payload.get("token") or payload.get("session_id"), payload.get("codex"))
            except Exception:  # noqa: BLE001 - the codex turn loop must never see an error from here
                logger.exception("automation notify: delivering the event failed")
        return JSONResponse({"status": "ok"})

    @router.websocket("/ws/automation-terminal/{attempt_id}")
    async def automation_terminal(websocket: WebSocket, attempt_id: str):
        await terminal_panel(websocket, host, attempt_id)

    return router


# -- the terminal panel (contract C4) ------------------------------------------------------------------------------

CLOSE_NOT_FOUND = 4404
CLOSE_TAKEN_OVER = 4409
CLOSE_FELL_BEHIND = 1013  # "try again later": the panel reconnects and gets a fresh snapshot


class _PanelReader:
    def __init__(self, websocket: WebSocket):
        self.websocket = websocket
        self.evicted = False

    async def evict(self) -> None:
        self.evicted = True
        try:
            await self.websocket.close(code=CLOSE_TAKEN_OVER, reason="taken over")
        except Exception:  # noqa: BLE001 - it may be gone already
            pass


async def terminal_panel(websocket: WebSocket, host, attempt_id: str) -> None:
    """One panel reading an automation's terminal. Never spawns anything: an unknown or expired attempt is 4404.

    The first client frame is `{type: "attach", takeover, cols, rows}`; another reader without `takeover` gets
    `{type: "busy"}` and the socket waits for a new `attach`; with it, the previous reader is closed with 4409. Then
    `{type: "ready", state, exit_code?}`, the ring as bytes and the live output as bytes. Bytes from the client go to
    the process while it lives; `{type: "resize"}` resizes it. At the end `{type: "exited", exit_code}` and the socket
    stays open, read only. Any internal error becomes `{type: "error"}` and a normal close (never a reconnect storm)."""
    await websocket.accept()
    hosted = host.get(attempt_id) if host is not None else None
    if hosted is None:
        await websocket.close(code=CLOSE_NOT_FOUND, reason="attempt not found")
        return
    reader = _PanelReader(websocket)
    sub = None
    try:
        attach = await _attach(websocket, host, hosted, reader)
        if attach is None:
            return
        _resize(hosted, attach.get("cols"), attach.get("rows"))
        sub = hosted.tee.subscribe()
        ready = {"type": "ready", "state": "running" if hosted.alive else "exited"}
        if not hosted.alive:
            ready["exit_code"] = hosted.exit_code
        await websocket.send_text(json.dumps(ready))
        if sub.snapshot:
            await websocket.send_bytes(sub.snapshot)
        pump = asyncio.ensure_future(_pump(websocket, hosted, sub))
        try:
            await _inbound(websocket, hosted, reader)
        finally:
            pump.cancel()
            await asyncio.gather(pump, return_exceptions=True)
    except WebSocketDisconnect:
        pass
    except Exception:  # noqa: BLE001
        logger.exception("automation terminal %s: the panel failed", attempt_id)
        try:
            await websocket.send_text(json.dumps({"type": "error"}))
            await websocket.close(code=1000)
        except Exception:  # noqa: BLE001
            pass
    finally:
        if sub is not None:
            hosted.tee.unsubscribe(sub)
        host.release_reader(hosted, reader)


async def _attach(websocket: WebSocket, host, hosted, reader: _PanelReader) -> dict | None:
    while True:
        message = await websocket.receive()
        if message["type"] == "websocket.disconnect":
            return None
        frame = _json_frame(message)
        if frame is None or frame.get("type") != "attach":
            continue
        claimed, previous = host.claim_reader(hosted, reader, frame.get("takeover") is True)
        if not claimed:
            await websocket.send_text(json.dumps({"type": "busy"}))
            continue
        if previous is not None:
            await previous.evict()
        return frame


async def _pump(websocket: WebSocket, hosted, sub) -> None:
    while True:
        item = await sub.queue.get()
        if item is None:
            await websocket.send_text(json.dumps({"type": "exited", "exit_code": hosted.exit_code}))
            return
        await websocket.send_bytes(item)
        if sub.overflowed:  # the marker was the last thing it gets: reconnect for a fresh snapshot
            await websocket.close(code=CLOSE_FELL_BEHIND, reason="fell behind")
            return


async def _inbound(websocket: WebSocket, hosted, reader: _PanelReader) -> None:
    while True:
        try:
            message = await websocket.receive()
        except RuntimeError:  # the socket was closed under us by a takeover
            if reader.evicted:
                return
            raise
        if message["type"] == "websocket.disconnect" or reader.evicted:
            return
        data = message.get("bytes")
        if data is not None:
            if hosted.alive and hosted.reader is reader:
                try:
                    await hosted.write(data)
                except RuntimeError:  # the process ended between the check and the write
                    pass
            continue
        frame = _json_frame(message)
        if frame is not None and frame.get("type") == "resize" and hosted.reader is reader:
            _resize(hosted, frame.get("cols"), frame.get("rows"))


def _json_frame(message: dict) -> dict | None:
    text = message.get("text")
    if text is None:
        return None
    try:
        frame = json.loads(text)
    except ValueError:
        return None
    return frame if isinstance(frame, dict) else None


def _resize(hosted, cols, rows) -> None:
    if isinstance(cols, int) and isinstance(rows, int) and not isinstance(cols, bool) and not isinstance(rows, bool):
        try:
            hosted.resize(cols, rows)
        except ValueError:
            pass


async def _with_body(request: Request, call, optional: bool = False):
    return await call(await _body(request, optional))
