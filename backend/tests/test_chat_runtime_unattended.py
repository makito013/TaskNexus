"""The runtime of an automation chat (ADR-AUT-01, B6): no card, no `permission.request`, no push; every denial
is logged as `permission.auto_denied` (names and codes only); the chat tells its observer once, when it is
settled (turn over, queue empty, nothing left in the background)."""
from __future__ import annotations

import asyncio
import os

import pytest

from app.chat import runtime as runtime_mod
from app.chat.engine import EngineMessage, UnattendedPolicy
from app.chat.permissions import REASON_NOT_IN_ALLOWLIST, REASON_NO_USER, REASON_OUTSIDE
from tests.chat_fakes import Rig, assistant_text, result_message, task_message

pytestmark = pytest.mark.asyncio

CWD = "C:/work/proj" if os.name == "nt" else "/work/proj"
INSIDE = os.path.join(CWD, "a.txt")
OUTSIDE = "C:/elsewhere/a.txt" if os.name == "nt" else "/elsewhere/a.txt"


@pytest.fixture
def db(tmp_path):
    return tmp_path / "chat.db"


@pytest.fixture(autouse=True)
def quick_settle_grace(monkeypatch):
    monkeypatch.setattr(runtime_mod, "UNATTENDED_SETTLE_GRACE_SECONDS", 0.05)


def _policy(mode="tool_list", tools=("Read",)):
    return UnattendedPolicy(mode=mode, allowed_tools=tuple(tools), run_id="run-1")


async def _start(rig, mode="tool_list", tools=("Read",)):
    return await rig.start(cwd=CWD, unattended=_policy(mode, tools),
                           permission_mode="acceptEdits" if mode == "approve_all" else "default")


async def _send(runtime, text="go"):
    await runtime.submit("send", text=text, client_msg_id=None)


# -- permissions ---------------------------------------------------------------------------------------------


async def test_a_denied_request_gets_no_card_no_request_and_no_push(db):
    async with Rig(db) as rig:
        runtime = await _start(rig)
        decision = await rig.engine.last.ask_permission("Write", {"file_path": OUTSIDE, "content": "secret"},
                                                        agent_id="sub-1")
        pending, kinds = dict(runtime.pending), await rig.kinds()
        denied = await rig.events("permission.auto_denied")

    assert decision.behavior == "deny" and decision.interrupt is False
    assert decision.message.startswith("No user is present") and REASON_OUTSIDE in decision.message
    assert pending == {}
    assert "permission.request" not in kinds and rig.pending_calls == []
    assert [e["payload"] for e in denied] == [{"tool_name": "Write", "reason": REASON_OUTSIDE, "agent_id": "sub-1"}]
    assert "secret" not in repr(denied)  # never the input


async def test_an_allowed_request_answers_at_once_with_no_log(db):
    async with Rig(db) as rig:
        runtime = await _start(rig)
        decision = await rig.engine.last.ask_permission("Read", {"file_path": INSIDE})
        kinds = await rig.kinds()

    assert decision.behavior == "allow" and not decision.updated_permissions
    assert "permission.auto_denied" not in kinds and "permission.request" not in kinds
    assert runtime.pending == {}


async def test_a_question_is_denied_with_its_own_message(db):
    async with Rig(db) as rig:
        await _start(rig, mode="approve_all", tools=())
        decision = await rig.engine.last.ask_permission("AskUserQuestion", {"questions": []})

    assert decision.behavior == "deny"
    assert decision.message.startswith("No user is present to answer")


async def test_the_hook_gate_uses_the_same_verdict_and_logs_its_denials(db):
    async with Rig(db) as rig:
        await _start(rig)
        gate = rig.engine.last.callbacks.unattended_gate
        denied = await gate("Bash", {"command": "rm -rf /"}, "sub-2")
        allowed = await gate("Read", {"file_path": INSIDE}, None)
        events = await rig.events("permission.auto_denied")

    assert denied == ("deny", REASON_NOT_IN_ALLOWLIST)
    assert allowed == ("allow", None)
    assert [e["payload"] for e in events] == [
        {"tool_name": "Bash", "reason": REASON_NOT_IN_ALLOWLIST, "agent_id": "sub-2"}]


async def test_a_log_that_cannot_be_written_still_denies(db, monkeypatch):
    async with Rig(db) as rig:
        runtime = await _start(rig)

        async def broken(*args, **kwargs):
            raise RuntimeError("disk full")

        monkeypatch.setattr(runtime.hub, "publish", broken)
        decision = await rig.engine.last.ask_permission("Write", {"file_path": OUTSIDE})
        gate = await rig.engine.last.callbacks.unattended_gate("Bash", {"command": "x"}, None)

    assert decision.behavior == "deny"
    assert gate == ("deny", REASON_NOT_IN_ALLOWLIST)


async def test_a_supervised_chat_has_no_unattended_gate(db):
    async with Rig(db) as rig:
        await rig.start()
        assert rig.engine.last.callbacks.unattended_gate is None


# -- settled -------------------------------------------------------------------------------------------------


async def test_settled_is_told_once_after_the_turn_with_the_summary(db):
    async with Rig(db) as rig:
        runtime = await _start(rig)
        await _send(runtime)
        await rig.wait_for(lambda: rig.settled)
        rig.engine.last.push(assistant_text("again", message_id="m9"), result_message())
        await asyncio.sleep(0.2)

    assert len(rig.settled) == 1
    key, summary = rig.settled[0]
    assert key == rig.session_key
    assert summary == {"is_error": False, "subtype": "success", "terminal_reason": "end_turn",
                       "api_error_status": None, "assistant_error": None, "permission_denials": [],
                       "num_turns": 1, "cost_usd": 0.001, "worked": True}


async def test_settled_waits_for_a_background_shell_and_its_injected_turn(db):
    async with Rig(db) as rig:
        runtime = await _start(rig)
        process = rig.engine.last

        async def on_query(proc, text):
            proc.push(task_message("started", "b1", tool_use_id="toolu_bash", task_type="local_bash",
                                   is_backgrounded=True, description="sleep", subagent_type=None))
            proc.push(result_message(permission_denials=[{"tool_name": "Write", "tool_use_id": "t1",
                                                          "tool_input": {"file_path": OUTSIDE}}]))

        rig.engine.on_query = on_query
        await _send(runtime)
        await rig.wait_for(lambda: runtime.turn.background_shells and not runtime.turn.active)
        await asyncio.sleep(0.2)
        before_end = list(rig.settled)
        # The shell ends and the CLI wakes the agent with a turn of its own (injected).
        process.push(task_message("updated", "b1", status="completed"))
        process.push(assistant_text("the shell finished", message_id="m2"))
        process.push(result_message(num_turns=2, permission_denials=[{"tool_name": "Task", "tool_use_id": "t2",
                                                                      "tool_input": {}}]))
        await rig.wait_for(lambda: rig.settled)
        await asyncio.sleep(0.2)

    assert before_end == []
    assert len(rig.settled) == 1
    summary = rig.settled[0][1]
    assert summary["num_turns"] == 2
    assert summary["permission_denials"] == ["Write", "Agent"]  # every turn of the run, names only (`Task` is `Agent`)


async def test_settled_comes_after_a_grace_when_a_background_task_ends_with_no_new_turn(db):
    async with Rig(db) as rig:
        runtime = await _start(rig)
        process = rig.engine.last

        async def on_query(proc, text):
            proc.push(task_message("started", "a1", tool_use_id="toolu_agent", is_backgrounded=True))
            proc.push(result_message())

        rig.engine.on_query = on_query
        await _send(runtime)
        await rig.wait_for(lambda: runtime.turn.background_tasks and not runtime.turn.active)
        await asyncio.sleep(0.15)
        before_end = list(rig.settled)
        process.push(task_message("notification", "a1", status="completed", summary="done"))
        await rig.wait_for(lambda: rig.settled)

    assert before_end == []
    assert len(rig.settled) == 1


async def test_an_injected_turn_inside_the_grace_postpones_settled_to_its_end(db, monkeypatch):
    monkeypatch.setattr(runtime_mod, "UNATTENDED_SETTLE_GRACE_SECONDS", 0.3)
    async with Rig(db) as rig:
        runtime = await _start(rig)
        process = rig.engine.last

        async def on_query(proc, text):
            proc.push(task_message("started", "b1", tool_use_id="toolu_bash", task_type="local_bash",
                                   is_backgrounded=True, description="sleep", subagent_type=None))
            proc.push(result_message())

        rig.engine.on_query = on_query
        await _send(runtime)
        await rig.wait_for(lambda: runtime.turn.background_shells and not runtime.turn.active)
        process.push(task_message("updated", "b1", status="completed"))
        process.push(assistant_text("working on it", message_id="m3"))
        await asyncio.sleep(0.5)  # the grace is over while the injected turn runs
        during = list(rig.settled)
        process.push(result_message(num_turns=3))
        await rig.wait_for(lambda: rig.settled)

    assert during == []
    assert rig.settled[0][1]["num_turns"] == 3


async def test_nothing_settles_before_the_first_turn_ended(db):
    async with Rig(db) as rig:
        await _start(rig)
        await asyncio.sleep(0.2)
    assert rig.settled == []


async def test_auto_denials_join_the_summary(db):
    async with Rig(db) as rig:
        runtime = await _start(rig)

        async def on_query(proc, text):
            await proc.callbacks.unattended_gate("Bash", {"command": "x"}, None)
            proc.push(result_message())

        rig.engine.on_query = on_query
        await _send(runtime)
        await rig.wait_for(lambda: rig.settled)

    assert rig.settled[0][1]["permission_denials"] == ["Bash"]


async def test_a_supervised_chat_never_settles(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        await _send(runtime)
        await rig.wait_for(lambda: not runtime.turn.active)
        await asyncio.sleep(0.2)
    assert rig.settled == []


# -- signals of the SDK --------------------------------------------------------------------------------------


async def test_a_rate_limit_event_reaches_the_live_hook(db):
    async with Rig(db) as rig:
        await _start(rig)
        data = {"rate_limit_info": {"status": "rejected", "resets_at": 1765300000}, "uuid": "u", "session_id": "s"}
        rig.engine.last.push(EngineMessage(kind="rate_limit", data=data))
        await rig.wait_for(lambda: rig.live_events)
        kinds = await rig.kinds()

    assert rig.live_events == [(rig.session_key, "rate_limit", {"detail": data})]
    assert "rate_limit" not in kinds  # still ephemeral


async def test_the_api_error_of_the_turn_reaches_settled(db):
    async with Rig(db) as rig:
        runtime = await _start(rig)

        async def on_query(proc, text):
            proc.push(EngineMessage(kind="assistant", message_id="m1", model="haiku",
                                    blocks=[{"type": "text", "text": "limit"}], data={"error": "rate_limit"}))
            proc.push(result_message(is_error=True, api_error_status=429))

        rig.engine.on_query = on_query
        await _send(runtime)
        await rig.wait_for(lambda: rig.settled)

    summary = rig.settled[0][1]
    assert summary["is_error"] is True
    assert summary["api_error_status"] == 429 and summary["assistant_error"] == "rate_limit"


async def test_the_stop_hook_still_reaches_the_service(db):
    """The service decides (no attention, no push while the row has a policy); the runtime only forwards."""
    async with Rig(db) as rig:
        await _start(rig)
        await rig.engine.last.fire_stop()
    assert len(rig.stops) == 1


async def test_no_question_tool_ever_waits(db):
    async with Rig(db) as rig:
        runtime = await _start(rig, mode="approve_all", tools=())
        results = await asyncio.wait_for(asyncio.gather(
            rig.engine.last.ask_permission("ExitPlanMode", {"plan": "x"}),
            rig.engine.last.ask_permission("AskUserQuestion", {"questions": []}, tool_use_id="t2"),
        ), 2.0)
        events = await rig.events("permission.auto_denied")

    assert [r.behavior for r in results] == ["deny", "deny"]
    assert {e["payload"]["reason"] for e in events} == {REASON_NO_USER}
    assert runtime.pending == {}
