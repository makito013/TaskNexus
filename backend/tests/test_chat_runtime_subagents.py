"""The runtime and sub-agents (fatia 4: S4, S6, progress limit). Scripted engine, real SQLite and hub."""
from __future__ import annotations

import asyncio

import pytest

from app.chat.runtime import SUBAGENT_PROGRESS_MIN_INTERVAL
from tests.chat_fakes import Rig, assistant_text, result_message, subagent_tool_use, task_message

pytestmark = pytest.mark.asyncio

P = "toolu_agent"


@pytest.fixture
def db(tmp_path):
    return tmp_path / "chat.db"


def _frames(reader, kind):
    frames = []
    while not reader.queue.empty():
        frames.append(reader.queue.get_nowait())
    return [frame for frame in frames if frame["type"] == kind]


async def _until_logged(rig, kind):
    for _ in range(300):
        if kind in await rig.kinds():
            return
        await asyncio.sleep(0.01)
    raise AssertionError(f"{kind} never logged")


class _Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


async def test_live_progress_of_a_task_reaches_the_readers_at_most_once_per_interval(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        clock = _Clock()
        runtime.clock = clock
        handled = []
        feed = runtime.normalizer.feed
        runtime.normalizer.feed = lambda message: (handled.append(message.kind), feed(message))[1]
        reader, _ = await rig.hub.add_reader()
        process = rig.engine.last

        async def push(message):
            count = len(handled)
            process.push(message)
            await rig.wait_for(lambda: len(handled) > count)

        await push(task_message("started", tool_use_id=P))
        # ten progress messages within one interval, then one after it
        for _ in range(10):
            await push(task_message("progress", tool_use_id=P, last_tool_name="Read"))
            clock.now += SUBAGENT_PROGRESS_MIN_INTERVAL / 20
        clock.now += SUBAGENT_PROGRESS_MIN_INTERVAL
        await push(task_message("progress", tool_use_id=P, last_tool_name="Grep"))
        progress = _frames(reader, "subagent.progress")

    assert [f["last_tool_name"] for f in progress] == ["Read", "Grep"]
    assert all(f["seq"] is None for f in progress)
    assert "subagent.progress" not in await rig.kinds()


async def test_a_permission_request_of_a_sub_agent_tool_names_the_tool_use_that_spawned_it(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("started", "a1", tool_use_id=P))
        process.push(subagent_tool_use(P, "toolu_write", name="Write"))
        await rig.wait_for(lambda: "toolu_write" in runtime.agent_tool_parent)
        waiting = process.ask_permission("Write", {"file_path": "C:/work/proj/c.txt"},
                                         tool_use_id="toolu_write", agent_id="a1")
        await rig.wait_for(lambda: runtime.pending)
        request = (await rig.events("permission.request"))[0]["payload"]
        await runtime.decide(next(iter(runtime.pending)), behavior="deny")
        await waiting

    assert request["parent_tool_use_id"] == P and request["agent_id"] == "a1"


async def test_a_request_that_comes_before_the_tool_call_is_logged_resolves_the_sub_agent_by_its_agent_id(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("started", "a1", tool_use_id=P))
        await rig.wait_for(lambda: "a1" in runtime.normalizer.state.tasks)
        waiting = process.ask_permission("Write", {"file_path": "C:/work/proj/c.txt"},
                                         tool_use_id="toolu_not_seen_yet", agent_id="a1")
        await rig.wait_for(lambda: runtime.pending)
        request = (await rig.events("permission.request"))[0]["payload"]
        await runtime.decide(next(iter(runtime.pending)), behavior="deny")
        await waiting

    assert request["parent_tool_use_id"] == P


async def test_a_request_of_the_main_agent_has_no_sub_agent(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("WebFetch", {"url": "https://example.com"})
        await rig.wait_for(lambda: runtime.pending)
        request = (await rig.events("permission.request"))[0]["payload"]
        await runtime.decide(next(iter(runtime.pending)), behavior="deny")
        await waiting

    assert request["parent_tool_use_id"] is None


async def test_a_background_sub_agent_keeps_the_runtime_from_idling_until_its_first_terminal_signal(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("started", "bg", tool_use_id=P, is_backgrounded=True))
        await rig.wait_for(lambda: runtime.turn.background_tasks)
        busy = (runtime.idle, runtime.turn_running, runtime.snapshot()["background_tasks"])
        state = await rig.hooks().state_payload(rig.session_key)
        # the update comes first (observed order): the task leaves the set there, the end waits for the notification
        process.push(task_message("updated", "bg", status="completed"))
        await rig.wait_for(lambda: not runtime.turn.background_tasks)
        ended_before_notification = "subagent.ended" in await rig.kinds()
        process.push(task_message("notification", "bg", tool_use_id=P, status="completed", summary="ok"))
        await _until_logged(rig, "subagent.ended")
        kinds = await rig.kinds()

    assert busy == (False, False, 1)
    assert state["background_tasks"] == 1 and state["turn"] == "idle"
    assert ended_before_notification is False
    assert kinds.count("subagent.ended") == 1


async def test_a_foreground_sub_agent_is_not_a_background_task(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        rig.engine.last.push(task_message("started", "fg", tool_use_id=P))
        await rig.wait_for(lambda: "fg" in runtime.normalizer.state.tasks)

        assert runtime.turn.background_tasks == set()


async def test_closing_ends_every_open_sub_agent_as_stopped_and_clears_the_maps(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("started", "bg", tool_use_id=P, is_backgrounded=True))
        process.push(subagent_tool_use(P, "toolu_read"))
        process.push(task_message("started", "a2", tool_use_id="toolu_other"))
        process.push(task_message("updated", "a2", status="completed"))
        await rig.wait_for(lambda: "toolu_read" in runtime.agent_tool_parent)
        await rig.wait_for(lambda: "a2" in runtime.normalizer.state.pending_ends)
        await runtime.close("terminated")
        ended = [e["payload"] for e in await rig.events("subagent.ended")]
        kinds = await rig.kinds()

    assert sorted((e["task_id"], e["status"]) for e in ended) == [("a2", "completed"), ("bg", "stopped")]
    assert kinds.index("subagent.ended") < kinds.index("status")
    assert runtime.turn.background_tasks == set() and runtime.agent_tool_parent == {}


async def test_a_sub_agent_end_forgets_its_tools(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("started", "a1", tool_use_id=P))
        process.push(subagent_tool_use(P, "toolu_read"))
        process.push(task_message("notification", "a1", tool_use_id=P, status="completed", summary="s"))
        process.push(result_message())
        await _until_logged(rig, "turn.ended")

        assert runtime.agent_tool_parent == {}


# -- a sub-agent resumed by the main agent's SendMessage (card 423) -------------------------------------------

RESUME = "toolu_send_message"


async def _log_an_earlier_run(rig, task_id="a1"):
    """What a process that is gone left in the log: one run of the sub-agent, with its end."""
    await rig.store.append_event(rig.session_key, "subagent.started", {
        "parent_tool_use_id": P, "task_id": task_id, "description": "Read two files", "background": False})
    await rig.store.append_event(rig.session_key, "subagent.ended", {
        "parent_tool_use_id": P, "task_id": task_id, "status": "completed"})


async def test_a_sub_agent_of_an_earlier_process_that_is_resumed_is_logged_and_asks_under_its_original_parent(db):
    async with Rig(db) as rig:
        await _log_an_earlier_run(rig)
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("started", "a1", tool_use_id=RESUME, is_backgrounded=True))
        await rig.wait_for(lambda: "a1" in runtime.normalizer.state.tasks)
        waiting = process.ask_permission("Write", {"file_path": "C:/work/proj/c.txt"},
                                         tool_use_id="toolu_not_seen_yet", agent_id="a1")
        await rig.wait_for(lambda: runtime.pending)
        request = (await rig.events("permission.request"))[0]["payload"]
        await runtime.decide(next(iter(runtime.pending)), behavior="deny")
        await waiting
        started = [e["payload"]["parent_tool_use_id"] for e in await rig.events("subagent.started")]
        open_now = await rig.store.open_subagents(rig.session_key)

    assert started == [P, P]
    assert request["parent_tool_use_id"] == P
    assert open_now == [{"parent_tool_use_id": P, "task_id": "a1"}]


async def test_a_map_of_earlier_sub_agents_that_cannot_be_read_does_not_stop_the_start(db):
    async with Rig(db) as rig:
        async def broken(_session_key):
            raise RuntimeError("no such table")

        rig.store.first_task_parents = broken
        runtime = await rig.start()

        assert runtime.alive and runtime.normalizer.state.original_parents == {}


async def test_a_resumed_background_sub_agent_holds_the_runtime_again_until_its_new_end(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(task_message("started", "a1", tool_use_id=P, is_backgrounded=True))
        await rig.wait_for(lambda: runtime.turn.background_tasks)
        process.push(task_message("notification", "a1", tool_use_id=P, status="completed", summary="one"))
        await rig.wait_for(lambda: not runtime.turn.background_tasks)
        # The start of a resumed run that does not say it is in the background keeps what the first one said.
        process.push(task_message("started", "a1", tool_use_id=RESUME, is_backgrounded=None))
        await rig.wait_for(lambda: runtime.turn.background_tasks)
        held = runtime.idle
        process.push(task_message("notification", "a1", tool_use_id=RESUME, status="completed", summary="two"))
        await rig.wait_for(lambda: not runtime.turn.background_tasks)
        for _ in range(300):
            if len(await rig.events("subagent.ended")) == 2:
                break
            await asyncio.sleep(0.01)
        events = [(e["kind"], e["payload"]["parent_tool_use_id"]) for e in await rig.events()
                  if e["kind"].startswith("subagent.")]

    assert held is False
    assert events == [("subagent.started", P), ("subagent.ended", P)] * 2
