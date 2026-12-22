"""The runtime and background shells (card 339): a shell keeps the conversation running, apart from the sub-agents,
and is never given up for silence. Scripted engine, real SQLite and hub."""
from __future__ import annotations

import asyncio

import pytest

from app.chat.runtime import BACKGROUND_TASK_STALE_SECONDS
from app.chat.service import ChatService
from tests.chat_fakes import Rig, result_message, task_message

pytestmark = pytest.mark.asyncio

P = "toolu_bash"


@pytest.fixture
def db(tmp_path):
    return tmp_path / "chat.db"


def _shell(task_id="b1", description="Sleep 20 seconds in background"):
    return task_message("started", task_id, tool_use_id=P, task_type="local_bash", is_backgrounded=True,
                        description=description, subagent_type=None)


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


async def test_a_shell_keeps_the_runtime_from_idling_until_its_end(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(_shell())
        process.push(result_message())
        await rig.wait_for(lambda: runtime.turn.background_shells and not runtime.turn_running)
        busy = (runtime.idle, runtime.turn_running, runtime.snapshot()["background_shells"])
        state = await rig.hooks().state_payload(rig.session_key)
        while_running = ChatService._live_status(runtime)
        process.push(task_message("updated", "b1", status="completed"))
        await rig.wait_for(lambda: not runtime.turn.background_shells)
        after = ChatService._live_status(runtime)

    assert busy == (False, False, 1)
    assert state["background_shells"] == 1 and state["background_tasks"] == 0
    assert while_running == "running"
    assert after == "idle"


async def test_a_shell_marked_to_keep_running_reads_as_idle_but_still_holds_the_process(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(_shell(description="[keep-running] dev server"))
        process.push(result_message())
        await _until_logged(rig, "turn.ended")

        assert runtime.turn.holding_shells == set()
        assert ChatService._live_status(runtime) == "idle"
        assert runtime.idle is False
        assert runtime.snapshot()["background_shells"] == 1

        process.push(task_message("updated", "b1", status="completed"))
        await rig.wait_for(lambda: not runtime.turn.background_shells)

        assert runtime.turn.released_shells == set()


async def test_closing_forgets_the_shells_marked_to_keep_running(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        rig.engine.last.push(_shell(description="[keep-running] dev server"))
        await rig.wait_for(lambda: runtime.turn.released_shells)
        await runtime.close("terminated")

    assert runtime.turn.background_shells == set()
    assert runtime.turn.released_shells == set()


async def test_a_silent_shell_is_never_given_up(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        clock = _Clock()
        runtime.clock = clock
        rig.engine.last.push(_shell())
        await rig.wait_for(lambda: runtime.turn.background_shells)
        clock.now += BACKGROUND_TASK_STALE_SECONDS + 1

        assert runtime._stale_background_tasks() == []
        assert runtime.turn.background_shells == {"b1"}


async def test_a_shell_is_not_a_background_sub_agent(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        rig.engine.last.push(_shell())
        await rig.wait_for(lambda: runtime.turn.background_shells)

        assert runtime.turn.background_tasks == set()


async def test_a_repeated_start_of_an_ended_shell_does_not_run_it_again(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(_shell())
        process.push(task_message("notification", "b1", tool_use_id=P, status="completed"))
        process.push(_shell())
        process.push(result_message())
        await _until_logged(rig, "turn.ended")

        assert runtime.turn.background_shells == set()
        assert ChatService._live_status(runtime) == "idle"


async def test_an_end_with_an_unknown_status_ends_the_shell_for_the_runtime_too(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(_shell())
        process.push(task_message("notification", "b1", tool_use_id=P, status=None))
        await _until_logged(rig, "shell.ended")
        process.push(result_message())
        await _until_logged(rig, "turn.ended")

        assert runtime.turn.background_shells == set()


async def test_closing_ends_open_shells_and_clears_the_set(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        rig.engine.last.push(_shell())
        await _until_logged(rig, "shell.started")
        await runtime.close("terminated")
        ended = [e["payload"] for e in await rig.events("shell.ended")]
        kinds = await rig.kinds()

    assert ended == [{"task_id": "b1", "status": "stopped"}]
    assert kinds.index("shell.ended") < kinds.index("status")
    assert runtime.turn.background_shells == set()
