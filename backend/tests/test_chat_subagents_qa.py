"""Adverse sequences for sub-agents (phase 4 QA): scripted engine, real SQLite and hub."""
from __future__ import annotations

import asyncio

import pytest

from app.chat.normalizer import SUBAGENT_MAX_EVENTS
from tests.chat_fakes import (
    Rig, assistant_text, result_message, subagent_tool_result, subagent_tool_use, task_message,
)

pytestmark = pytest.mark.asyncio

P = "toolu_agent"
Q = "toolu_agent_two"


@pytest.fixture
def db(tmp_path):
    return tmp_path / "chat.db"


async def _until_kind(rig, kind, count=1):
    for _ in range(400):
        if (await rig.kinds()).count(kind) >= count:
            return
        await asyncio.sleep(0.01)
    raise AssertionError(f"{kind} x{count} never logged")


async def _settled(rig, runtime, process):
    """Every message pushed so far was handled by the runtime (a marker message goes through)."""
    marker = f"marker-{len(await rig.kinds())}"
    process.push(assistant_text(marker, message_id=marker))
    for _ in range(400):
        events = await rig.events("message.assistant")
        if any(e["payload"].get("message_id") == marker for e in events):
            return
        await asyncio.sleep(0.01)
    raise AssertionError("marker never logged")


def _of(events, kind):
    return [e["payload"] for e in events if e["kind"] == kind]


async def test_a_notification_without_a_start_leaves_no_trace_and_no_background_task(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("notification", "ghost", tool_use_id=P, status="completed", summary="x"))
        process.push(task_message("updated", "ghost", status="failed"))
        await _settled(rig, runtime, process)
        kinds = await rig.kinds()

    assert "subagent.ended" not in kinds and "subagent.started" not in kinds
    assert runtime.turn.background_tasks == set()


async def test_a_duplicate_end_and_a_duplicate_start_give_one_start_and_one_end(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("started", "a1", tool_use_id=P))
        process.push(task_message("started", "a1", tool_use_id=P))
        process.push(task_message("notification", "a1", tool_use_id=P, status="completed", summary="one"))
        process.push(task_message("notification", "a1", tool_use_id=P, status="failed", summary="two"))
        process.push(task_message("updated", "a1", status="killed"))
        await _settled(rig, runtime, process)
        events = await rig.events()

    started, ended = _of(events, "subagent.started"), _of(events, "subagent.ended")
    assert len(started) == 1 and len(ended) == 1
    assert ended[0]["status"] == "completed" and ended[0]["summary"] == "one"


async def test_two_interleaved_sub_agents_keep_their_own_tools_ends_and_ceilings(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("started", "a1", tool_use_id=P))
        process.push(task_message("started", "a2", tool_use_id=Q))
        process.push(subagent_tool_use(P, "t1", message_id="m1"))
        process.push(subagent_tool_use(Q, "t2", message_id="m2"))
        process.push(subagent_tool_result(Q, "t2"))
        process.push(task_message("notification", "a2", tool_use_id=Q, status="failed", summary="boom"))
        process.push(subagent_tool_result(P, "t1"))
        process.push(task_message("notification", "a1", tool_use_id=P, status="completed", summary="fine"))
        await _settled(rig, runtime, process)
        events = await rig.events()

    ended = {p["task_id"]: p for p in _of(events, "subagent.ended")}
    assert ended["a1"]["parent_tool_use_id"] == P and ended["a1"]["status"] == "completed"
    assert ended["a2"]["parent_tool_use_id"] == Q and ended["a2"]["status"] == "failed"
    results = {p["tool_use_id"]: p["parent_tool_use_id"] for p in _of(events, "tool.result")}
    assert results == {"t1": P, "t2": Q}
    assert runtime.agent_tool_parent == {}


async def test_a_sub_agent_inside_a_sub_agent_is_keyed_by_the_tool_use_that_spawned_it(db):
    inner = "toolu_inner_agent"
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("started", "outer", tool_use_id=P))
        process.push(subagent_tool_use(P, inner, name="Agent", message_id="m-inner"))
        process.push(task_message("started", "inner", tool_use_id=inner))
        process.push(subagent_tool_use(inner, "deep_read", message_id="m-deep"))
        await rig.wait_for(lambda: "deep_read" in runtime.agent_tool_parent)
        waiting = process.ask_permission("Write", {"file_path": "C:/work/proj/c.txt"},
                                         tool_use_id="deep_read", agent_id="inner")
        await rig.wait_for(lambda: runtime.pending)
        request = (await rig.events("permission.request"))[0]["payload"]
        await runtime.decide(next(iter(runtime.pending)), behavior="deny")
        await waiting
        process.push(task_message("notification", "inner", tool_use_id=inner, status="completed", summary="i"))
        process.push(task_message("notification", "outer", tool_use_id=P, status="completed", summary="o"))
        await _settled(rig, runtime, process)
        events = await rig.events()

    assert request["parent_tool_use_id"] == inner
    parents = {p["task_id"]: p["parent_tool_use_id"] for p in _of(events, "subagent.ended")}
    assert parents == {"inner": inner, "outer": P}
    assert [p["parent_tool_use_id"] for p in _of(events, "message.assistant") if p.get("parent_tool_use_id")] == [P, inner]


async def test_past_the_ceiling_one_truncation_is_logged_and_the_kept_tools_still_get_their_result(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("started", "a1", tool_use_id=P))
        process.push(subagent_tool_use(P, "first", message_id="first"))
        for index in range(SUBAGENT_MAX_EVENTS + 20):
            process.push(subagent_tool_use(P, f"tool-{index}", message_id=f"m-{index}"))
        process.push(subagent_tool_result(P, "first"))
        process.push(task_message("notification", "a1", tool_use_id=P, status="completed", summary="s"))
        await _settled(rig, runtime, process)
        events = await rig.events()

    persisted = [e for e in events if e["payload"].get("parent_tool_use_id") == P
                 and e["kind"] in ("message.assistant", "tool.result")]
    assert len(persisted) <= SUBAGENT_MAX_EVENTS + 1  # +1: the result of an already logged tool is exempt
    assert any(p["tool_use_id"] == "first" for p in _of(events, "tool.result"))
    assert len(_of(events, "subagent.truncated")) == 1
    assert _of(events, "subagent.ended")[0]["dropped"] >= 20


async def test_closing_with_live_sub_agents_ends_each_exactly_once_even_if_closed_twice(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("started", "a1", tool_use_id=P))
        process.push(task_message("started", "bg", tool_use_id=Q, is_backgrounded=True))
        await rig.wait_for(lambda: "bg" in runtime.normalizer.state.tasks)
        await runtime.close("terminated")
        await runtime.close("terminated")
        events = await rig.events()

    ended = sorted((p["task_id"], p["status"]) for p in _of(events, "subagent.ended"))
    assert ended == [("a1", "stopped"), ("bg", "stopped")]
    assert runtime.snapshot()["background_tasks"] == 0


async def test_interrupting_with_a_background_sub_agent_and_queued_messages_keeps_the_sub_agent_alive(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        rig.engine.reply_to_interrupt = False

        async def hold_turn(proc, text):
            proc.push(assistant_text("working", message_id=f"w-{len(proc.queries)}"))

        rig.engine.on_query = hold_turn
        await runtime.submit("send", text="first", client_msg_id="c1")
        process.push(task_message("started", "bg", tool_use_id=P, is_backgrounded=True))
        await rig.wait_for(lambda: runtime.turn.background_tasks)
        await runtime.submit("send", text="second", client_msg_id="c2")
        await runtime.submit("send", text="third", client_msg_id="c3")
        assert len(runtime.turn.queue) == 2
        await runtime.submit("interrupt")
        process.push(result_message(subtype="error_during_execution", is_error=True, terminal_reason="aborted_streaming"))
        await _until_kind(rig, "turn.ended")
        await rig.wait_for(lambda: not runtime.turn.busy)
        state = await rig.hooks().state_payload(rig.session_key)
        queue_after = len(runtime.turn.queue)
        sent_to_process = list(process.queries)

        # the sub-agent is still not evictable; its terminal signal frees the runtime
        assert runtime.idle is False
        process.push(task_message("notification", "bg", tool_use_id=P, status="completed", summary="late"))
        await rig.wait_for(lambda: not runtime.turn.background_tasks)
        assert runtime.idle is True  # no reader is attached here, so the freed runtime can now be evicted
        late_state = await rig.hooks().state_payload(rig.session_key)

    assert queue_after == 0 and sent_to_process == ["first"]
    assert state["background_tasks"] == 1 and state["turn"] == "idle"
    assert late_state["background_tasks"] == 0


async def test_a_background_sub_agent_that_never_ends_pins_the_runtime_against_idle_eviction(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("started", "bg", tool_use_id=P, is_backgrounded=True))
        process.push(result_message())
        await rig.wait_for(lambda: runtime.turn.background_tasks)
        runtime.last_activity -= 10_000  # a very long silence

        assert runtime.idle is False  # only the housekeeping pass gives a silent one up (test_chat_subagents_stale.py)


async def test_a_sub_agent_message_with_an_unknown_parent_is_logged_with_that_parent_and_breaks_nothing(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(subagent_tool_use("toolu_never_started", "orphan", message_id="orph"))
        process.push(subagent_tool_result("toolu_never_started", "orphan"))
        process.push(assistant_text("main words", message_id="main"))
        await _settled(rig, runtime, process)
        events = await rig.events()
        main = [p for p in _of(events, "message.assistant") if p["message_id"] == "main"]
        alive = runtime.alive

    assert main and "parent_tool_use_id" not in main[0]
    assert [p["parent_tool_use_id"] for p in _of(events, "tool.result")] == ["toolu_never_started"]
    assert alive


async def test_replay_in_small_pages_after_a_reconnect_keeps_the_order_and_never_carries_live_progress(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("started", "a1", tool_use_id=P))
        for index in range(5):
            process.push(subagent_tool_use(P, f"t{index}", message_id=f"m{index}"))
            process.push(task_message("progress", "a1", tool_use_id=P, last_tool_name="Read"))
            process.push(subagent_tool_result(P, f"t{index}"))
        process.push(task_message("notification", "a1", tool_use_id=P, status="completed", summary="done"))
        await _settled(rig, runtime, process)
        collected, since = [], 0
        while True:
            page, last_seq, _ = await rig.store.events_since(rig.session_key, since, 4)
            if not page:
                break
            collected.extend(page)
            since = page[-1]["seq"]

    seqs = [e["seq"] for e in collected]
    assert seqs == sorted(seqs) and len(set(seqs)) == len(seqs)
    kinds = [e["kind"] for e in collected]
    assert "subagent.progress" not in kinds
    assert kinds.index("subagent.started") < kinds.index("subagent.ended")
    assert kinds.count("tool.result") == 5


async def test_an_update_only_end_releases_the_background_task_and_ends_when_the_next_message_comes(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("started", "bg", tool_use_id=P, is_backgrounded=True))
        await rig.wait_for(lambda: runtime.turn.background_tasks)
        process.push(task_message("updated", "bg", status="killed"))
        await rig.wait_for(lambda: not runtime.turn.background_tasks)
        before = await rig.kinds()
        process.push(assistant_text("next", message_id="next"))
        await _until_kind(rig, "subagent.ended")
        events = await rig.events()

    assert "subagent.ended" not in before
    assert _of(events, "subagent.ended")[0]["status"] == "stopped"


async def test_a_background_sub_agent_keeps_the_conversation_running_in_the_lists_after_the_turn_ends(db):
    """Card 334: the lists (`live_status`) say "running" while a sub-agent works in the background, even with the
    main agent's turn over, and go back to "idle" when it ends."""
    from app.chat.service import ChatService

    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("started", "bg", tool_use_id=P, is_backgrounded=True))
        process.push(result_message())
        await rig.wait_for(lambda: runtime.turn.background_tasks and not runtime.turn_running)
        while_working = ChatService._live_status(runtime)
        process.push(task_message("updated", "bg", status="killed"))
        await rig.wait_for(lambda: not runtime.turn.background_tasks)
        after = ChatService._live_status(runtime)

    assert while_working == "running"
    assert after == "idle"
