"""A failed write of `message.user` must leave no trace: not remembered, not queued, not dispatched."""
from __future__ import annotations

import pytest

from app.chat.runtime import ChatCommandError
from tests.chat_fakes import Rig, assistant_text, init_message, result_message

pytestmark = pytest.mark.asyncio


@pytest.fixture
def db(tmp_path):
    return tmp_path / "chat.db"


def _holding(rig):
    rig.turns = []

    async def on_query(process, text):
        rig.turns.append(text)
        if len(rig.turns) == 1:
            process.push(init_message(process.session_id))
        process.push(assistant_text(f"working on: {text}", message_id=f"m{len(rig.turns)}"))

    rig.engine.on_query = on_query


def _fail_next_user_publish(rig):
    real = rig.hub.publish
    state = {"armed": True}

    async def flaky(kind, payload, *args, **kwargs):
        if kind == "message.user" and state["armed"]:
            state["armed"] = False
            raise OSError("disk full")
        return await real(kind, payload, *args, **kwargs)

    rig.hub.publish = flaky


async def test_failed_publish_of_a_queued_message_leaves_queue_untouched_and_resend_goes_once(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="running")
        _fail_next_user_publish(rig)
        with pytest.raises(ChatCommandError) as failed:
            await runtime.submit("send", text="retry me", client_msg_id="c1")
        assert failed.value.code == "process_error"
        assert not runtime.turn.queue
        await runtime.submit("send", text="retry me", client_msg_id="c1")  # same id: accepted
        assert len(runtime.turn.queue) == 1
        process.push(result_message())
        await rig.wait_for(lambda: len(process.queries) == 2)
        process.push(result_message())
        await rig.wait_for(lambda: not runtime.turn_running)
        users = [e["payload"]["text"] for e in await rig.events("message.user")]

    assert process.queries == ["running", "retry me"]
    assert users == ["running", "retry me"]


async def test_failed_publish_of_an_idle_send_dispatches_nothing_and_resend_goes_once(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        _fail_next_user_publish(rig)
        with pytest.raises(ChatCommandError) as failed:
            await runtime.submit("send", text="first", client_msg_id="c1")
        assert failed.value.code == "process_error"
        assert process.queries == [] and not runtime.turn_running
        await runtime.submit("send", text="first", client_msg_id="c1")
        process.push(result_message())
        await rig.wait_for(lambda: not runtime.turn_running)
        users = [e["payload"]["text"] for e in await rig.events("message.user")]

    assert process.queries == ["first"]
    assert users == ["first"]
