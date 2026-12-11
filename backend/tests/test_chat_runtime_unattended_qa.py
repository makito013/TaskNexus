"""QA probes for the settled summary of an automation chat (phase B)."""
from __future__ import annotations

import pytest

from app.chat.engine import EngineMessage
from tests.chat_fakes import Rig, assistant_text, result_message
from tests.test_chat_runtime_unattended import _send, _start, db, quick_settle_grace  # noqa: F401  (fixtures)

pytestmark = pytest.mark.asyncio


async def test_one_denied_sub_agent_is_one_name_in_the_summary(db):  # noqa: F811
    """The hook sees `Agent`, the result's `permission_denials` says `Task`: one denial must not become two entries."""
    async with Rig(db) as rig:
        runtime = await _start(rig)

        async def on_query(proc, text):
            await proc.callbacks.unattended_gate("Agent", {"prompt": "x"}, None)
            proc.push(result_message(permission_denials=[{"tool_name": "Task", "tool_use_id": "t1", "tool_input": {}}]))

        rig.engine.on_query = on_query
        await _send(runtime)
        await rig.wait_for(lambda: rig.settled)

    assert len(rig.settled[0][1]["permission_denials"]) == 1, rig.settled[0][1]["permission_denials"]


async def test_a_transient_api_error_in_a_turn_that_succeeds_still_shows_as_assistant_error_but_not_as_is_error(db):  # noqa: F811
    """Pins today's behaviour (not a defect by the TL's text): `assistant_error` is the last error seen in the turn and
    stays set when the turn recovers. The runner (phase C) must decide failure from `is_error`/`api_error_status`, and
    read `assistant_error` only when `is_error` is true."""
    async with Rig(db) as rig:
        runtime = await _start(rig)

        async def on_query(proc, text):
            proc.push(EngineMessage(kind="assistant", message_id="m1", model="haiku",
                                    blocks=[{"type": "text", "text": "err"}], data={"error": "server_error"}))
            proc.push(assistant_text("recovered"))
            proc.push(result_message())

        rig.engine.on_query = on_query
        await _send(runtime)
        await rig.wait_for(lambda: rig.settled)

    summary = rig.settled[0][1]
    assert summary["is_error"] is False and summary["api_error_status"] is None
    assert summary["assistant_error"] == "server_error"
