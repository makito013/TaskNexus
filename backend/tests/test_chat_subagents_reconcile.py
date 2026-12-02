"""A sub-agent left running in the log by a process that died without closing (a backend killed hard) is ended
at boot and when the conversation starts again (QA phase 4, bug 4). Real SQLite."""
from __future__ import annotations

import asyncio

import pytest
import pytest_asyncio

from app.chat.manager import ChatManager
from app.chat.store import ChatStore
from tests.chat_fakes import Rig, init_message

pytestmark = pytest.mark.asyncio

P = "toolu_left_running"
Q = "toolu_ended"


def _started(parent, task_id):
    return {"parent_tool_use_id": parent, "task_id": task_id, "description": "d", "task_type": "local_agent",
            "subagent_type": "Explore", "background": True}


def _ended(parent, task_id, status="completed"):
    return {"parent_tool_use_id": parent, "task_id": task_id, "status": status, "summary": "s", "usage": None,
            "dropped": 0}


async def _log_two_sub_agents(store, key):
    await store.append_event(key, "subagent.started", _started(P, "a1"))
    await store.append_event(key, "subagent.started", _started(Q, "a2"))
    await store.append_event(key, "subagent.ended", _ended(Q, "a2"))


async def _ends(store, key):
    events, _, _ = await store.events_since(key, 0, 1000)
    return [e["payload"] for e in events if e["kind"] == "subagent.ended"]


@pytest_asyncio.fixture
async def store(tmp_path):
    chat_store = ChatStore(db_path=str(tmp_path / "chat.db"))
    await chat_store.initialize()
    yield chat_store
    await chat_store.close()


async def test_the_store_lists_only_the_sub_agents_with_no_end_after_their_start(store):
    await store.create_chat_session({"session_key": "k", "project_ref": "p", "agent_id": "a", "cwd": "x"})
    await _log_two_sub_agents(store, "k")
    await store.append_event("k", "subagent.started", _started("toolu_given_up", "a3"))
    await store.append_event("k", "subagent.ended", _ended("toolu_given_up", "a3", status="unresponsive"))

    assert await store.open_subagents("k") == [{"parent_tool_use_id": P, "task_id": "a1"}]


async def test_the_boot_ends_the_sub_agents_a_live_looking_session_left_running(store):
    for key, status, pid in (("run", "running", 4242), ("done", "stopped", None)):
        await store.create_chat_session({"session_key": key, "project_ref": "p", "agent_id": "a", "cwd": "x",
                                         "status": status, "runtime_owner_pid": pid})
        await _log_two_sub_agents(store, key)

    await ChatManager.reconcile_on_boot(store)

    assert await _ends(store, "run") == [
        _ended(Q, "a2"),
        {"parent_tool_use_id": P, "task_id": "a1", "status": "stopped", "summary": "", "usage": None, "dropped": 0},
    ]
    assert await store.open_subagents("run") == []
    # A session that closed was not touched: whatever it holds was there before this fix.
    assert await _ends(store, "done") == [_ended(Q, "a2")]


async def test_a_second_boot_adds_no_second_end(store):
    await store.create_chat_session({"session_key": "run", "project_ref": "p", "agent_id": "a", "cwd": "x",
                                     "status": "running", "runtime_owner_pid": 4242})
    await _log_two_sub_agents(store, "run")
    await ChatManager.reconcile_on_boot(store)
    await store.update_chat_session("run", status="running", runtime_owner_pid=4243)

    await ChatManager.reconcile_on_boot(store)

    assert [end["task_id"] for end in await _ends(store, "run")] == ["a2", "a1"]


async def test_starting_the_conversation_again_ends_what_an_earlier_process_left_running_before_it_starts(tmp_path):
    async with Rig(tmp_path / "chat.db") as rig:
        await _log_two_sub_agents(rig.store, rig.session_key)
        await rig.start()
        rig.engine.last.push(init_message("sid-2"))
        for _ in range(300):
            if "session.started" in await rig.kinds():
                break
            await asyncio.sleep(0.01)
        events, _, _ = await rig.store.events_since(rig.session_key, 0, 1000)

    kinds = [e["kind"] for e in events]
    ends = [e["payload"] for e in events if e["kind"] == "subagent.ended"]
    assert [end["task_id"] for end in ends] == ["a2", "a1"] and ends[1]["status"] == "stopped"
    assert kinds.index("subagent.ended", kinds.index("subagent.ended") + 1) < kinds.index("session.started")


async def test_a_failure_to_end_the_sub_agents_of_one_session_does_not_stop_the_boot(store, monkeypatch):
    for key in ("bad", "good"):
        await store.create_chat_session({"session_key": key, "project_ref": "p", "agent_id": "a", "cwd": "x",
                                         "status": "running", "runtime_owner_pid": 4242})
        await _log_two_sub_agents(store, key)
    original = store.open_subagents

    async def failing_for_bad(session_key):
        if session_key == "bad":
            raise RuntimeError("unreadable log")
        return await original(session_key)

    monkeypatch.setattr(store, "open_subagents", failing_for_bad)

    result = await ChatManager.reconcile_on_boot(store)

    sessions = {s["session_key"]: s for s in await store.list_chat_sessions()}
    assert result["stopped"] == 2
    assert sessions["bad"]["status"] == "stopped" and sessions["bad"]["runtime_owner_pid"] is None
    assert [end["task_id"] for end in await _ends(store, "good")] == ["a2", "a1"]
