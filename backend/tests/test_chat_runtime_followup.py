"""The `followup` command of an automation chat (ADR-AUT-16; CA23), the turn a resumed run goes on with (card 443): it
goes to the same conversation in the runtime's owner task, under the same policy, and the chat tells its observer that
it is settled once more. Real runtime and store, scripted engine."""
from __future__ import annotations

import asyncio
import os
from functools import partial

import pytest

from app.chat import runtime as runtime_mod
from app.chat.engine import EngineMessage, UnattendedPolicy
from app.chat.permissions import REASON_NOT_IN_ALLOWLIST
from tests.chat_fakes import Rig, assistant_text, init_message, result_message, subagent_tool_result
from tests.test_chat_service_unattended import _call, _code, _create, _row
from tests.test_chat_endpoints import env, wait_until  # noqa: F401  (fixture)

CWD = "C:/work/proj" if os.name == "nt" else "/work/proj"
OUTSIDE = "C:/elsewhere/a.txt" if os.name == "nt" else "/elsewhere/a.txt"


@pytest.fixture
def db(tmp_path):
    return tmp_path / "chat.db"


@pytest.fixture(autouse=True)
def quick_settle_grace(monkeypatch):
    monkeypatch.setattr(runtime_mod, "UNATTENDED_SETTLE_GRACE_SECONDS", 0.05)


async def _settled_run(rig):
    runtime = await rig.start(cwd=CWD, unattended=UnattendedPolicy(mode="tool_list", allowed_tools=("Read",), run_id="r"))
    await runtime.submit("send", text="go", client_msg_id=None)
    await rig.wait_for(lambda: rig.settled)
    return runtime


@pytest.mark.asyncio
async def test_followup_goes_to_same_session_key(db):
    async with Rig(db) as rig:
        runtime = await _settled_run(rig)
        await runtime.submit("followup", text="now the next step")
        await rig.wait_for(lambda: len(rig.settled) == 2)
        process = rig.engine.last
        users = await rig.events("message.user")

    assert rig.engine.spawns == 1 and process.queries == ["go", "now the next step"]
    assert [key for key, _summary in rig.settled] == [rig.session_key, rig.session_key]
    assert [event["payload"]["text"] for event in users] == ["go", "now the next step"]


@pytest.mark.asyncio
async def test_followup_rearms_settled_once(db):
    async with Rig(db) as rig:
        runtime = await _settled_run(rig)
        await runtime.submit("followup", text="again")
        await rig.wait_for(lambda: len(rig.settled) == 2)
        # A turn the CLI starts on its own after the second settle tells nothing more.
        rig.engine.last.push(assistant_text("more", message_id="m9"), result_message())
        await runtime.submit("check_settled")

    assert len(rig.settled) == 2


@pytest.mark.parametrize("messages,worked", [
    ([], False),
    ([assistant_text("API Error: 400", model="<synthetic>")], False),
    ([EngineMessage(kind="assistant", model="haiku", blocks=[{"type": "text", "text": "x"}],
                    data={"error": "invalid_request"})], False),
    ([assistant_text("I looked at it")], True),
    ([EngineMessage(kind="user_tool_result", results=[{"tool_use_id": "t", "is_error": False, "content": ""}])], True),
    ([subagent_tool_result("t1", "t2")], True),
])
@pytest.mark.asyncio
async def test_settled_tells_whether_the_last_message_led_to_any_work(db, messages, worked):
    """Card 443: a refusal of the API with no work done means the conversation cannot go on."""
    async with Rig(db) as rig:
        runtime = await _settled_run(rig)  # this turn did work: it must not count for the next one

        async def refused(process, text):
            process.push(*messages, result_message(is_error=True, api_error_status=400))

        rig.engine.on_query = refused
        await runtime.submit("followup", text="go on")
        await rig.wait_for(lambda: len(rig.settled) == 2)

    assert [summary["worked"] for _key, summary in rig.settled] == [True, worked]


@pytest.mark.asyncio
async def test_the_work_of_a_turn_the_cli_opened_first_is_not_of_the_queued_message(db):
    async def refused(process, text):
        process.push(result_message(is_error=True, api_error_status=400))

    async with Rig(db) as rig:
        runtime = await rig.start(cwd=CWD, unattended=UnattendedPolicy(mode="tool_list", run_id="r"))
        rig.engine.on_query = refused
        rig.engine.last.push(assistant_text("a task of before ended"))
        await rig.wait_for(lambda: runtime.turn.active)
        await runtime.submit("followup", text="go on")
        assert rig.engine.last.queries == []
        rig.engine.last.push(result_message())
        await rig.wait_for(lambda: rig.settled)

    assert len(rig.settled) == 1
    assert rig.settled[0][1]["worked"] is False and rig.settled[0][1]["api_error_status"] == 400


def _empty_end(**data):
    """What the CLI sends for the notice of a shell that stopped with the process before (real CLI 2.1.358)."""
    return result_message(num_turns=0, cost_usd=0, terminal_reason=None, **data)


async def _resumed(rig, *messages, resuming=True):
    """A run resumed by a followup that is answered with `messages`."""
    async def answer(process, text):
        process.push(*messages)

    runtime = await rig.start(cwd=CWD, unattended=UnattendedPolicy(mode="tool_list", run_id="r"))
    rig.engine.on_query = answer
    await runtime.submit("followup", text="go on", resuming=resuming)
    return runtime


@pytest.mark.asyncio
async def test_an_empty_end_right_after_the_resume_is_not_the_end_of_the_run(db):
    """Card 443, contingency C1: the run would end as a success with nothing done."""
    async with Rig(db) as rig:
        await _resumed(rig, init_message("s"), _empty_end(), init_message("s"), assistant_text("done"), result_message())
        await rig.wait_for(lambda: rig.settled)
        await asyncio.sleep(0.15)

    assert len(rig.settled) == 1
    assert rig.settled[0][1]["worked"] is True and rig.settled[0][1]["num_turns"] == 1


@pytest.mark.parametrize("later", [
    [assistant_text("done"), result_message()],
    [result_message(is_error=True, api_error_status=400)],  # a refusal after the empty end is not swallowed
    [_empty_end(), init_message("s"), assistant_text("done"), result_message()],  # one notice per shell
])
@pytest.mark.asyncio
async def test_the_turn_that_answers_the_resume_may_take_longer_than_the_grace(db, later):
    async with Rig(db) as rig:
        runtime = await _resumed(rig, init_message("s"), _empty_end(), init_message("s"))
        await rig.wait_for(lambda: runtime.turn.active)
        await asyncio.sleep(0.2)  # four times the grace
        assert rig.settled == [] and runtime.turn.active and not runtime.turn.injected
        rig.engine.last.push(*later)
        await rig.wait_for(lambda: rig.settled)

    assert len(rig.settled) == 1 and rig.settled[0][1]["num_turns"] == 1


@pytest.mark.asyncio
async def test_a_second_empty_end_restarts_the_grace(db, monkeypatch):
    monkeypatch.setattr(runtime_mod, "UNATTENDED_SETTLE_GRACE_SECONDS", 0.4)
    async with Rig(db) as rig:
        await _resumed(rig, _empty_end())
        await asyncio.sleep(0.25)
        rig.engine.last.push(_empty_end())
        await asyncio.sleep(0.25)  # past the grace of the first end, not of the second
        assert rig.settled == []
        await rig.wait_for(lambda: rig.settled)

    assert len(rig.settled) == 1


@pytest.mark.asyncio
async def test_an_empty_end_with_no_turn_after_it_ends_the_run_after_the_grace(db):
    async with Rig(db) as rig:
        await _resumed(rig, init_message("s"), _empty_end())
        await rig.wait_for(lambda: rig.settled)

    assert len(rig.settled) == 1 and rig.settled[0][1]["worked"] is False


@pytest.mark.parametrize("messages,resuming", [
    ([assistant_text("done"), result_message()], True),
    ([result_message(is_error=True, api_error_status=400)], True),
    ([result_message(is_error=False, api_error_status=529)], True),
    ([result_message(is_error=True, subtype="error_during_execution")], True),
    ([_empty_end()], False),  # a followup that resumes nothing
])
@pytest.mark.asyncio
async def test_an_answer_or_a_failure_of_the_resumed_turn_ends_the_run_at_once(db, monkeypatch, messages, resuming):
    monkeypatch.setattr(runtime_mod, "UNATTENDED_SETTLE_GRACE_SECONDS", 3600)
    async with Rig(db) as rig:
        await _resumed(rig, *messages, resuming=resuming)
        await rig.wait_for(lambda: rig.settled)

    assert len(rig.settled) == 1


@pytest.mark.asyncio
async def test_tool_outside_list_still_denied_in_second_turn(db):
    async def deny_in_second_turn(process, text):
        process._turns += 1
        if text == "again":
            decision = await process.ask_permission("Write", {"file_path": OUTSIDE, "content": "x"})
            assert decision.behavior == "deny"
        process.push(assistant_text("ok", message_id=f"msg-{process._turns}"), result_message())

    async with Rig(db) as rig:
        rig.engine.on_query = deny_in_second_turn
        runtime = await _settled_run(rig)
        gate = await rig.engine.last.callbacks.unattended_gate("Bash", {"command": "x"}, None)
        await runtime.submit("followup", text="again")
        await rig.wait_for(lambda: len(rig.settled) == 2)
        denied = await rig.events("permission.auto_denied")

    assert gate == ("deny", REASON_NOT_IN_ALLOWLIST)
    # The denials of the second turn are its own: what was denied before it (here between the turns) never shows
    # again in the next turn's result.
    assert rig.settled[1][1]["permission_denials"] == ["Write"]
    assert [event["payload"]["tool_name"] for event in denied] == ["Bash", "Write"]


def _followup(env, key, text):
    """The `followup` command on the live runtime of the chat, as a resume submits it."""
    env.client.portal.call(partial(env.main.chat_service.manager.get(key).submit, "followup", text=text))


def test_ws_send_refused_during_followup(env):
    gate = {}

    async def second_turn_waits(process, text):
        process._turns += 1
        if text == "the next step":
            gate["process"] = process  # the turn stays open until the test ends it
            return
        process.push(assistant_text("ok", message_id=f"msg-{process._turns}"), result_message())

    env.engine.on_query = second_turn_waits
    key, observer = _create(env)
    wait_until(lambda: observer.settled)
    service = env.main.chat_service
    _followup(env, key, "the next step")
    wait_until(lambda: "process" in gate)

    assert _code(lambda: _call(env, service.send, key, "hello")) == "automation_running"
    assert _code(lambda: _call(env, service.set_permission_mode, key, "fullAccess")) == "automation_running"
    env.client.portal.call(gate["process"].push, result_message())
    wait_until(lambda: len(observer.settled) == 2)
    assert env.engine.last.queries == ["run the automation", "the next step"]


def test_chat_back_to_default_after_close(env):
    key, observer = _create(env, mode="approve_all")
    wait_until(lambda: observer.settled)
    service = env.main.chat_service
    _followup(env, key, "the next step")
    wait_until(lambda: len(observer.settled) == 2)
    _call(env, service.end_unattended, key, "run_finished")

    assert _row(env, key)[2:] == (None, "default")
    _call(env, service.send, key, "a person goes on")  # a plain chat again
    assert env.engine.specs[-1].unattended is None
