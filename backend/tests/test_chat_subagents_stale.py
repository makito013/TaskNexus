"""A background sub-agent that goes silent is given up (QA phase 4, bug 1): scripted engine, real SQLite and hub,
a clock moved by hand."""
from __future__ import annotations

import asyncio

import pytest

from app.chat.manager import ChatManager
from app.chat.runtime import BACKGROUND_TASK_STALE_SECONDS, PENDING_END_GRACE_SECONDS
from tests.chat_fakes import Rig, assistant_text, result_message, subagent_tool_use, task_message

pytestmark = pytest.mark.asyncio

P = "toolu_bg"
Q = "toolu_bg_two"


@pytest.fixture
def db(tmp_path):
    return tmp_path / "chat.db"


class _Clock:
    """A clock the test moves by hand, installed over the runtime's own (no real waiting)."""

    def __init__(self, runtime):
        self.now = runtime.clock()
        runtime.clock = self

    def __call__(self) -> float:
        return self.now


async def _settled(rig, process):
    """Every message pushed so far was handled by the runtime (a marker message goes through)."""
    marker = f"marker-{len(await rig.kinds())}"
    process.push(assistant_text(marker, message_id=marker))
    for _ in range(400):
        events = await rig.events("message.assistant")
        if any(e["payload"].get("message_id") == marker for e in events):
            return
        await asyncio.sleep(0.01)
    raise AssertionError("marker never logged")


async def _start_background(rig, tasks=(("bg", P),)):
    runtime = await rig.start()
    process = rig.engine.last
    clock = _Clock(runtime)
    for task_id, parent in tasks:
        process.push(task_message("started", task_id, tool_use_id=parent, is_backgrounded=True))
    process.push(result_message())
    await rig.wait_for(lambda: len(runtime.turn.background_tasks) == len(tasks))
    await _settled(rig, process)
    return runtime, process, clock


async def _sweep(rig, runtime, clock, *, ends=None):
    """One housekeeping pass. With `ends`, wait until the log holds that many `subagent.ended` (the owner task
    runs the release); without, the pass must not have asked for any release (decided synchronously in it)."""
    manager = ChatManager(max_processes=2, idle_timeout=10**9, pending_ttl=10**9, clock=clock)
    manager._runtimes[rig.session_key] = runtime
    await manager.sweep()
    if ends is None:
        assert runtime._stale_background_tasks() == []
        return
    for _ in range(400):
        if len(await _ends(rig)) >= ends:
            return
        await asyncio.sleep(0.01)
    raise AssertionError(f"{ends} sub-agent end(s) never logged")


async def _ends(rig):
    return [e["payload"] for e in await rig.events("subagent.ended")]


async def test_a_silent_background_sub_agent_is_given_up_by_the_housekeeping_pass_and_frees_the_runtime(db):
    async with Rig(db) as rig:
        runtime, _process, clock = await _start_background(rig)
        clock.now += BACKGROUND_TASK_STALE_SECONDS + 1
        await _sweep(rig, runtime, clock, ends=1)
        ends = await _ends(rig)
        background, idle = set(runtime.turn.background_tasks), runtime.idle
        state = runtime.snapshot()

    assert ends == [{"parent_tool_use_id": P, "task_id": "bg", "status": "unresponsive", "summary": "",
                     "usage": None, "dropped": 0}]
    assert background == set() and idle is True and state["background_tasks"] == 0


async def test_nothing_is_given_up_before_the_limit(db):
    async with Rig(db) as rig:
        runtime, _process, clock = await _start_background(rig)
        clock.now += BACKGROUND_TASK_STALE_SECONDS - 1
        await _sweep(rig, runtime, clock)
        ends = await _ends(rig)
        background = set(runtime.turn.background_tasks)

    assert ends == [] and background == {"bg"}


async def test_a_message_of_that_sub_agent_restarts_its_clock(db):
    async with Rig(db) as rig:
        runtime, process, clock = await _start_background(rig)
        clock.now += BACKGROUND_TASK_STALE_SECONDS - 10
        process.push(subagent_tool_use(P, "t1", message_id="sub-1"))
        await _settled(rig, process)
        clock.now += 20  # past the limit counted from the start, not from its last message
        await _sweep(rig, runtime, clock)
        ends = await _ends(rig)
        background = set(runtime.turn.background_tasks)

    assert ends == [] and background == {"bg"}


async def test_a_task_progress_restarts_its_clock_even_when_it_is_not_sent_to_the_screen(db):
    async with Rig(db) as rig:
        runtime, process, clock = await _start_background(rig)
        clock.now += BACKGROUND_TASK_STALE_SECONDS - 10
        process.push(task_message("progress", "bg", last_tool_name="Grep"))
        process.push(task_message("progress", "bg", last_tool_name="Read"))  # throttled, still a sign of life
        await _settled(rig, process)
        clock.now += 20
        await _sweep(rig, runtime, clock)
        ends = await _ends(rig)

    assert ends == []


async def test_a_sub_agent_it_spawned_keeps_it_alive(db):
    inner = "toolu_inner"
    async with Rig(db) as rig:
        runtime, process, clock = await _start_background(rig)
        process.push(subagent_tool_use(P, inner, name="Agent", message_id="m-inner"))
        process.push(task_message("started", "inner", tool_use_id=inner))
        await _settled(rig, process)
        clock.now += BACKGROUND_TASK_STALE_SECONDS - 10
        process.push(subagent_tool_use(inner, "deep", message_id="m-deep"))
        await _settled(rig, process)
        clock.now += 20
        await _sweep(rig, runtime, clock)
        ends = await _ends(rig)
        background = set(runtime.turn.background_tasks)

    assert ends == [] and background == {"bg"}


async def test_traffic_of_the_main_agent_or_of_another_sub_agent_does_not_keep_it_alive(db):
    async with Rig(db) as rig:
        runtime, process, clock = await _start_background(rig, (("bg", P), ("bg2", Q)))
        clock.now += BACKGROUND_TASK_STALE_SECONDS - 10
        process.push(subagent_tool_use(Q, "tq", message_id="sub-q"))
        process.push(assistant_text("main words", message_id="main-1"))
        process.push(result_message())
        await _settled(rig, process)
        clock.now += 20
        await _sweep(rig, runtime, clock, ends=1)
        ends = await _ends(rig)
        background = set(runtime.turn.background_tasks)

    assert [end["task_id"] for end in ends] == ["bg"]
    assert background == {"bg2"}


async def test_a_pending_approval_holds_the_release_and_its_answer_restarts_the_silence(db):
    async with Rig(db) as rig:
        runtime, process, clock = await _start_background(rig)
        waiting = process.ask_permission("Write", {"file_path": "C:/work/proj/c.txt"}, tool_use_id="tw", agent_id="bg")
        await rig.wait_for(lambda: runtime.pending)
        clock.now += BACKGROUND_TASK_STALE_SECONDS * 2
        await _sweep(rig, runtime, clock)
        held = (await _ends(rig), set(runtime.turn.background_tasks))
        await runtime.decide(next(iter(runtime.pending)), behavior="deny")
        await waiting
        await _sweep(rig, runtime, clock)  # the denied sub-agent goes on: its silence counts from the answer
        after_answer = (await _ends(rig), set(runtime.turn.background_tasks))
        clock.now += BACKGROUND_TASK_STALE_SECONDS + 1
        await _sweep(rig, runtime, clock, ends=1)
        released = (await _ends(rig), set(runtime.turn.background_tasks))

    assert held == ([], {"bg"})
    assert after_answer == ([], {"bg"})
    assert [end["status"] for end in released[0]] == ["unresponsive"] and released[1] == set()


async def test_an_approval_answered_an_hour_later_neither_gives_the_sub_agent_up_nor_lets_the_runtime_idle(db):
    """Reviewer's reproduction: the sub-agent is alive, running the tool just approved; with the default
    housekeeping times (idle 30 min) it must be neither "unresponsive" nor evicted as idle."""
    async with Rig(db) as rig:
        runtime, process, clock = await _start_background(rig)
        waiting = process.ask_permission("Write", {"file_path": "C:/work/proj/c.txt"}, tool_use_id="tw", agent_id="bg")
        await rig.wait_for(lambda: runtime.pending)
        clock.now += 3600
        await runtime.decide(next(iter(runtime.pending)), behavior="allow")
        await waiting
        manager = ChatManager(max_processes=2, idle_timeout=1800, pending_ttl=14400, clock=clock)
        manager._runtimes[rig.session_key] = runtime
        asked = []
        for _ in range(2):  # 30 s and 60 s after the answer
            clock.now += 30
            await manager.sweep()
            # What the pass decided, synchronously: no release asked, and the idle time counts from the answer.
            asked.append((runtime._stale_background_tasks(), clock.now - runtime.last_activity <= 60))
        await _settled(rig, process)
        after = (await _ends(rig), set(runtime.turn.background_tasks), runtime.idle, runtime.alive)
        clock.now += BACKGROUND_TASK_STALE_SECONDS - 60 + 1  # 900 s of silence counted from the answer
        await _sweep(rig, runtime, clock, ends=1)
        released = [end["status"] for end in await _ends(rig)]

    assert asked == [([], True), ([], True)]
    assert after == ([], {"bg"}, False, True)
    assert released == ["unresponsive"]


async def test_a_real_end_that_comes_after_the_release_is_still_logged_and_the_close_adds_none(db):
    async with Rig(db) as rig:
        runtime, process, clock = await _start_background(rig)
        clock.now += BACKGROUND_TASK_STALE_SECONDS + 1
        await _sweep(rig, runtime, clock, ends=1)
        process.push(task_message("notification", "bg", tool_use_id=P, status="completed", summary="late"))
        await _settled(rig, process)
        await runtime.close("shutdown")
        ends = await _ends(rig)

    assert [(end["status"], end["summary"]) for end in ends] == [("unresponsive", ""), ("completed", "late")]


async def test_a_given_up_sub_agent_that_never_ends_gets_no_second_end_when_the_process_closes(db):
    async with Rig(db) as rig:
        runtime, _process, clock = await _start_background(rig)
        clock.now += BACKGROUND_TASK_STALE_SECONDS + 1
        await _sweep(rig, runtime, clock, ends=1)
        await runtime.close("shutdown")
        ends = await _ends(rig)

    assert [end["status"] for end in ends] == ["unresponsive"]


async def test_an_end_that_came_only_as_task_updated_is_released_by_the_pass_once_the_process_is_quiet(db):
    async with Rig(db) as rig:
        runtime, process, clock = await _start_background(rig)
        process.push(task_message("updated", "bg", status="completed"))
        await rig.wait_for(lambda: not runtime.turn.background_tasks and runtime.normalizer.state.pending_ends)
        clock.now += PENDING_END_GRACE_SECONDS - 1
        await _sweep(rig, runtime, clock)
        early = (await _ends(rig), runtime._pending_ends_are_stale())
        clock.now += 2
        await _sweep(rig, runtime, clock, ends=1)
        ends = await _ends(rig)

    assert early == ([], False)
    assert [(end["task_id"], end["status"]) for end in ends] == [("bg", "completed")]
