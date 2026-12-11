"""REST of the automations and of the monitor (contract C4). Thin: every decision lives in `AutomationService`.

Every error has the body `{code, detail, field?}` at the top level (not FastAPI's `{"detail": ...}`), and a body that
cannot be read is a `validation_error`, never a 500. Path and query values arrive as text and are checked by the
service, so FastAPI's own 422 never replaces that body. Host and Origin are checked for the whole app by
`RequestGuardMiddleware` before any route runs.
"""
from __future__ import annotations

import json
import logging
from typing import Awaitable, Callable

from fastapi import APIRouter, Request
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
    except ValueError:
        raise AutomationError("validation_error", "the request body is not valid JSON") from None


def create_automation_router(service: AutomationService) -> APIRouter:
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
        return await respond(lambda: _sync(service.capabilities))

    @router.get("/api/automations/card-options")
    async def card_options(q: str | None = None, limit: str | None = None):
        return await respond(lambda: service.card_options(q, limit))

    @router.get("/api/automations/commands")
    async def commands(folder_ref: str | None = None, agent_id: str | None = None):
        return await respond(lambda: service.commands(folder_ref, agent_id))

    @router.post("/api/automations/preview")
    async def preview(request: Request):
        return await respond(lambda: _with_body(request, service.preview))

    @router.get("/api/automations/runs")
    async def list_runs(
        status: str | None = None, automation_id: str | None = None, limit: str | None = None, before: str | None = None,
    ):
        return await respond(lambda: service.list_runs(status, automation_id, limit, before))

    @router.get("/api/automations/runs/{run_id}")
    async def get_run(run_id: str):
        return await respond(lambda: service.get_run(run_id))

    @router.post("/api/automations/runs/{run_id}/cancel")
    async def cancel_run(run_id: str):
        return await respond(lambda: service.cancel_run(run_id), 202)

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
    async def activity(source: str | None = None, workspace_key: str | None = None):
        return await respond(lambda: service.activity(source, workspace_key))

    @router.get("/api/monitor/layouts/{layout_id}")
    async def get_layout(layout_id: str):
        return await respond(lambda: service.get_layout(layout_id))

    @router.put("/api/monitor/layouts/{layout_id}")
    async def put_layout(layout_id: str, request: Request):
        return await respond(lambda: _with_body(request, lambda raw: service.put_layout(layout_id, raw)))

    return router


async def _sync(call):
    return call()


async def _with_body(request: Request, call, optional: bool = False):
    return await call(await _body(request, optional))
