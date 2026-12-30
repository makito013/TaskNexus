"""REST `/api/chat/*` and WebSocket `/ws/chat/{session_key}` of the chat (contracts 3 and 4 of
the architecture). Thin: everything with a decision in it lives in `ChatService`.

Origin and Host checks (ADR-49, stage 10 R1): the backend has no auth and the chat approves tool
execution, so a page of another site open in the user's browser must not be able to send or decide.
The check no longer lives here: `app.request_guard.RequestGuardMiddleware` wraps the whole app (HTTP and
WebSocket, this router included) and refuses with 403 / close 4403 before any route runs. The decision
functions are re-exported below for the callers that import them from this module.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Any, Literal

from fastapi import APIRouter, Body, HTTPException, Query, WebSocket, WebSocketDisconnect
from pydantic import BaseModel

from ..request_guard import (  # noqa: F401 - re-exported: the V2 tests and callers import them from here
    WS_CLOSE_ORIGIN, allowed_hosts_from_env, allowed_origins_from_env, host_allowed, host_name, origin_allowed,
    request_refusal,
)
from .errors import ChatCommandError, ChatError, public_detail
from .hub import OVERFLOW, TooManyReaders
from .service import ChatService, is_subagent_detail

logger = logging.getLogger(__name__)

WS_REPLAY_PAGE = 500
MAX_SEQ = 2**63 - 1  # what SQLite can bind
WS_CLOSE_NORMAL = 1000
WS_CLOSE_NOT_FOUND = 4404
WS_CLOSE_SLOW_READER = 4408
WS_CLOSE_TOO_MANY = 4429


# The HTTP status of every code of the contract (any other code is a plain 400). `spawn_failed` and
# `resume_failed` are 200: the failure was recorded as a `status` event and in `last_error`, which
# is what the client reads.
HTTP_STATUS = {
    "project_not_found": 404, "agent_not_found": 404, "session_not_found": 404, "permission_not_found": 404,
    "engine_conflict": 409, "closed_while_starting": 409, "already_decided": 409, "automation_running": 409,
    "permission_expired": 410,
    "agent_not_chat_capable": 422, "mode_not_allowed": 422, "model_not_allowed": 422,
    "first_message_too_long": 422, "scope_not_allowed": 422, "invalid_name": 422, "unknown_connector": 422,
    "invalid_engine": 422, "folder_unavailable": 422, "invalid_command": 422, "invalid_model": 422,
    "invalid_frame": 422,
    "probe_failed": 502, "process_error": 502,
    "engine_unavailable": 503, "capacity_exceeded": 503,
    "spawn_failed": 200, "resume_failed": 200,
}


def _http_error(exc: ChatError) -> HTTPException:
    return HTTPException(
        status_code=HTTP_STATUS.get(exc.code, 400), detail={"code": exc.code, "message": exc.message}
    )


class CreateChatBody(BaseModel):
    project_ref: str
    agent_id: str
    model: str | None = None
    permission_mode: str | None = None
    first_message: str | None = None


class SwitchEngineBody(BaseModel):
    engine: Literal["chat", "pty"]
    confirm: bool = False


class DecideBody(BaseModel):
    behavior: Literal["allow", "deny"]
    scope: Literal["once", "session"] = "once"
    message: str | None = None
    interrupt: bool = False
    answers: dict | None = None


class AllowlistBody(BaseModel):
    allowlist: list[str]


def create_chat_router(service: ChatService) -> APIRouter:
    # Host and Origin are checked for the whole app by `RequestGuardMiddleware`, before this router runs.
    router = APIRouter()
    ws_router = APIRouter()

    async def guarded(call):
        try:
            return await call
        except ChatError as exc:
            raise _http_error(exc) from exc

    # -- reads ----------------------------------------------------------------------------------------

    @router.get("/api/chat/health")
    async def chat_health():
        return await service.health()

    @router.get("/api/chat/sessions")
    async def list_chat_sessions(project_ref: str | None = None):
        return await service.list_sessions(project_ref)

    @router.get("/api/chat/hidden-sessions")
    async def list_hidden_chat_sessions():
        return await service.list_hidden_sessions()

    @router.get("/api/chat/sessions/{session_key:path}/events")
    async def chat_events(session_key: str, since: int = Query(0, ge=0), limit: int = Query(500, ge=1, le=1000)):
        return await guarded(service.events(session_key, since, limit))

    # Not `/subagents/{id}/events`: the greedy `{session_key:path}/events` above would take it.
    @router.get("/api/chat/sessions/{session_key:path}/subagent-events")
    async def chat_subagent_events(
        session_key: str, parent_tool_use_id: str, since: int = Query(0, ge=0, le=MAX_SEQ)
    ):
        return await guarded(service.subagent_events(session_key, parent_tool_use_id, since))

    @router.get("/api/chat/sessions/{session_key:path}/commands")
    async def chat_commands_of_session(session_key: str):
        return await guarded(service.session_commands(session_key))

    @router.get("/api/chat/commands")
    async def get_chat_commands():
        return await service.get_commands()

    @router.get("/api/chat/models")
    async def get_chat_models():
        return await service.get_models()

    @router.get("/api/chat/agents/{agent_id}/connectors")
    async def get_connectors(agent_id: str):
        return await guarded(service.get_connectors(agent_id))

    # -- writes (Origin checked) ----------------------------------------------------------------------

    @router.post("/api/chat/sessions", status_code=201)
    async def create_chat(body: CreateChatBody):
        return await guarded(service.create(
            body.project_ref, body.agent_id, body.model, body.permission_mode, body.first_message
        ))

    @router.post("/api/chat/sessions/{session_key:path}/open")
    async def open_chat(session_key: str):
        return await guarded(service.open(session_key))

    @router.post("/api/chat/sessions/{session_key:path}/close")
    async def close_chat(session_key: str):
        return await guarded(service.close(session_key))

    @router.post("/api/chat/sessions/{session_key:path}/switch-engine")
    async def switch_engine(session_key: str, body: SwitchEngineBody):
        return await guarded(service.switch_engine(session_key, body.engine, body.confirm))

    @router.post("/api/chat/permissions/{permission_id}/decide")
    async def decide_permission(permission_id: str, body: DecideBody):
        return await guarded(service.decide(
            permission_id, behavior=body.behavior, scope=body.scope, message=body.message,
            interrupt=body.interrupt, answers=body.answers, by="rest",
        ))

    @router.put("/api/chat/commands")
    async def put_chat_commands(body: dict = Body(...)):
        return await guarded(service.put_commands(body.get("commands")))

    @router.put("/api/chat/models")
    async def put_chat_models(body: dict = Body(...)):
        return await guarded(service.put_models(body.get("models")))

    @router.put("/api/chat/agents/{agent_id}/connectors")
    async def put_connectors(agent_id: str, body: AllowlistBody):
        return await guarded(service.put_connectors(agent_id, body.allowlist))

    @router.post("/api/chat/agents/{agent_id}/connectors/refresh")
    async def refresh_connectors(agent_id: str):
        return await guarded(service.refresh_connectors(agent_id))

    # -- the WebSocket ----------------------------------------------------------------------------------

    @ws_router.websocket("/ws/chat/{session_key:path}")
    async def chat_socket(websocket: WebSocket, session_key: str):
        await websocket.accept()  # accepted first so the close codes below reach the browser
        try:
            since = max(0, int(websocket.query_params.get("since", "0")))
        except ValueError:
            since = 0
        try:
            reader, cutoff = await service.attach(session_key)
        except ChatError:
            await websocket.close(code=WS_CLOSE_NOT_FOUND)
            return
        except TooManyReaders:
            await websocket.close(code=WS_CLOSE_TOO_MANY)
            return

        write_lock = asyncio.Lock()
        hub = service.hub(session_key)
        commands: set[asyncio.Task] = set()

        async def send(message: dict | list[dict]) -> None:
            """One frame, or a page of the replay: the frames of a list, in order, in one message."""
            async with write_lock:
                await websocket.send_text(json.dumps(message, ensure_ascii=False, default=str))

        def direct(kind: str, **payload: Any) -> dict:
            return hub.frame(kind, payload, None, time.time())

        async def reject(request_id: Any, code: str, message: str = "") -> None:
            await send(direct("command.rejected", request_id=request_id, code=code, message=message or code))

        async def run_command(frame: dict) -> None:
            request_id = frame.get("request_id")
            kind = frame.get("type")
            try:
                if kind == "send":
                    if frame.get("attachments"):
                        raise ChatCommandError("attachments_unsupported", "attachments are not supported yet")
                    text = frame.get("text")
                    if not isinstance(text, str):
                        raise ChatCommandError("invalid_frame", "text must be a string")
                    await service.send(session_key, text, frame.get("client_msg_id"))
                elif kind == "permission.decide":
                    await service.decide(
                        str(frame.get("id", "")), behavior=frame.get("behavior", ""),
                        scope=frame.get("scope") or "once", message=frame.get("message"),
                        interrupt=bool(frame.get("interrupt")), answers=frame.get("answers"),
                        by="ws", session_key=session_key,
                    )
                elif kind == "interrupt":
                    await service.interrupt(session_key)
                elif kind == "set_model":
                    await service.set_model(session_key, str(frame.get("model", "")))
                elif kind == "set_permission_mode":
                    await service.set_permission_mode(session_key, str(frame.get("mode", "")))
                elif kind == "ack":
                    await service.ack(session_key)
                else:
                    raise ChatCommandError("invalid_frame", "unknown frame type")
            except ChatCommandError as exc:
                await reject(request_id, exc.code, exc.message)
            except ChatError as exc:
                if exc.code in ("spawn_failed", "resume_failed"):
                    return  # already published as a `status` event
                if exc.code == "engine_unavailable":
                    await send(direct("status", code="engine_unavailable", detail=exc.message))
                else:
                    await reject(request_id, exc.code, exc.message)
            except (WebSocketDisconnect, RuntimeError):
                return
            except Exception:  # noqa: BLE001 - one bad command must not drop the socket
                logger.exception("chat ws %s: command %s failed", session_key, kind)
                await reject(request_id, "invalid_frame", "the command could not be handled")

        async def pump_live() -> str:
            while True:
                frame = await reader.queue.get()
                if frame is OVERFLOW:
                    return "slow"
                if frame["seq"] is not None and frame["seq"] <= cutoff:
                    continue  # already sent by the replay
                await send(frame)

        async def receive() -> str:
            while True:
                try:
                    raw = await websocket.receive_text()
                except WebSocketDisconnect:
                    return "gone"
                try:
                    frame = json.loads(raw)
                except ValueError:
                    frame = None
                if not isinstance(frame, dict):
                    await reject(None, "invalid_frame", "frames are JSON objects")
                    continue
                task = asyncio.ensure_future(run_command(frame))
                commands.add(task)
                task.add_done_callback(commands.discard)

        close_code = WS_CLOSE_NORMAL
        try:
            await send(direct("session.state", **(await service.state_payload(session_key))))
            if not service.sdk_status().available:
                await send(direct("status", code="engine_unavailable",
                                  detail=public_detail(service.sdk_status().detail)))
            # `subagent_detail=active` (card 423): the replay leaves out what the ended sub-agents did, but for
            # the calls that started other ones. Read once per connection, and only the replay is filtered, never what
            # comes live.
            subagent_detail = websocket.query_params.get("subagent_detail")
            left_out = await service.subagents_left_out(session_key, cutoff, subagent_detail)
            # Who asks for it also reads a page of the replay as one message: thousands of small ones are what makes a
            # long conversation slow to open. Every other client still gets one frame per message.
            paged = subagent_detail == "active"
            position = since
            while position < cutoff:
                events, _, has_more = await service.chat_store.events_since(session_key, position, WS_REPLAY_PAGE)
                page = []
                for event in events:
                    if event["seq"] > cutoff:
                        has_more = False
                        break
                    position = event["seq"]
                    if is_subagent_detail(event, left_out):
                        continue
                    frame = hub.frame(event["kind"], event["payload"], event["seq"], event["ts"])
                    if paged:
                        page.append(frame)
                    else:
                        await send(frame)
                if page:
                    await send(page)
                if not events or not has_more:
                    break
            await send(direct("replay.complete", last_seq=cutoff))
            live = asyncio.ensure_future(pump_live())
            incoming = asyncio.ensure_future(receive())
            done, pending = await asyncio.wait({live, incoming}, return_when=asyncio.FIRST_COMPLETED)
            for task in pending:
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
            if live in done and live.result() == "slow":
                close_code = WS_CLOSE_SLOW_READER
        except (WebSocketDisconnect, RuntimeError):
            close_code = WS_CLOSE_NORMAL
        finally:
            service.detach(session_key, reader)
            try:
                await websocket.close(code=close_code)
            except Exception:  # noqa: BLE001 - already closed by the peer
                pass

    root = APIRouter()
    root.include_router(router)
    root.include_router(ws_router)
    return root
