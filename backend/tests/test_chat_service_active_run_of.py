"""`ChatService.active_run_of`: a card write made from an automation chat is attributed to its run only while the
run is active (the chat still carries its unattended policy). Real `ChatStore`, no route."""
from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock

import pytest
import pytest_asyncio

from app.chat.service import ChatService
from app.chat.store import ChatStore

KEY = "meu-projeto::claude::abc123"
POLICY = {"mode": "tool_list", "allowed_tools": ["Read"], "run_id": "run-1"}


@pytest_asyncio.fixture
async def chat_store(tmp_path):
    store = ChatStore(db_path=str(tmp_path / "chat.db"))
    await store.initialize()
    yield store
    await store.close()


@pytest.fixture
def service(chat_store):
    manager = MagicMock()
    manager.close = AsyncMock()
    return ChatService(
        store=MagicMock(), chat_store=chat_store, manager=manager, engine_factory=MagicMock(),
        cli_resolver=MagicMock(), resolve_project=MagicMock(), resolve_agent=MagicMock(),
        agent_exists=MagicMock(), escritorio_mcp_servers=MagicMock(), session_lock=MagicMock(),
        pty_is_alive=MagicMock(), pty_evict=AsyncMock(), mark_needs_attention=AsyncMock(),
        dispatch_push=AsyncMock(), ack=AsyncMock(),
    )


async def _create_session(chat_store, *, run_id="run-1", policy=POLICY):
    await chat_store.create_chat_session({
        "session_key": KEY, "project_ref": "meu-projeto", "agent_id": "claude", "cwd": "",
        "origin": "automation", "automation_run_id": run_id, "unattended_policy": policy,
    })


@pytest.mark.asyncio
async def test_returns_run_id_while_policy_is_set(service, chat_store):
    await _create_session(chat_store)
    assert await service.active_run_of(KEY) == "run-1"


@pytest.mark.asyncio
async def test_returns_none_after_end_unattended(service, chat_store):
    await _create_session(chat_store)
    await service.end_unattended(KEY, "finished")

    row = await chat_store.get_chat_session(KEY)
    assert row["automation_run_id"] == "run-1"  # the row keeps the run; only the policy is gone
    assert await service.active_run_of(KEY) is None


@pytest.mark.asyncio
async def test_returns_none_for_unknown_key(service):
    assert await service.active_run_of("nobody::claude::zzzzzz") is None
    assert await service.active_run_of(None) is None


@pytest.mark.asyncio
async def test_returns_none_for_an_ordinary_chat(service, chat_store):
    await _create_session(chat_store, run_id=None, policy=None)
    assert await service.active_run_of(KEY) is None
