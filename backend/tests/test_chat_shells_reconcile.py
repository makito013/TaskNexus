"""A shell left running in the log by a process that died without closing (a backend killed hard) is ended at boot
and when the conversation starts again, like the sub-agents (card 339, final review). Real SQLite."""
from __future__ import annotations

import asyncio

import pytest
import pytest_asyncio

from app.chat.manager import ChatManager
from app.chat.store import ChatStore
from tests.chat_fakes import Rig, init_message

pytestmark = pytest.mark.asyncio


async def _log_two_shells(store, key):
    await store.append_event(key, "shell.started", {"task_id": "b1", "tool_use_id": "toolu_1", "description": "d"})
    await store.append_event(key, "shell.started", {"task_id": "b2", "tool_use_id": "toolu_2", "description": "d"})
    await store.append_event(key, "shell.ended", {"task_id": "b2", "status": "completed"})


async def _ends(store, key):
    events, _, _ = await store.events_since(key, 0, 1000)
    return [e["payload"] for e in events if e["kind"] == "shell.ended"]


@pytest_asyncio.fixture
async def store(tmp_path):
    chat_store = ChatStore(db_path=str(tmp_path / "chat.db"))
    await chat_store.initialize()
    yield chat_store
    await chat_store.close()


async def test_the_store_lists_only_the_shells_with_no_end_after_their_start(store):
    await store.create_chat_session({"session_key": "k", "project_ref": "p", "agent_id": "a", "cwd": "x"})
    await _log_two_shells(store, "k")

    assert await store.open_shells("k") == ["b1"]


async def test_the_boot_ends_the_shells_a_live_looking_session_left_running(store):
    await store.create_chat_session({"session_key": "run", "project_ref": "p", "agent_id": "a", "cwd": "x",
                                     "status": "running", "runtime_owner_pid": 4242})
    await _log_two_shells(store, "run")

    await ChatManager.reconcile_on_boot(store)

    assert await _ends(store, "run") == [{"task_id": "b2", "status": "completed"}, {"task_id": "b1", "status": "stopped"}]
    assert await store.open_shells("run") == []


async def test_starting_the_conversation_again_ends_the_shells_an_earlier_process_left_running(tmp_path):
    async with Rig(tmp_path / "chat.db") as rig:
        await _log_two_shells(rig.store, rig.session_key)
        await rig.start()
        rig.engine.last.push(init_message("sid-2"))
        for _ in range(300):
            if "session.started" in await rig.kinds():
                break
            await asyncio.sleep(0.01)
        kinds = await rig.kinds()
        ends = await _ends(rig.store, rig.session_key)

    assert ends[-1] == {"task_id": "b1", "status": "stopped"}
    assert len(ends) == 2 and kinds.index("session.started") > len(kinds) - 1 - kinds[::-1].index("shell.ended")
