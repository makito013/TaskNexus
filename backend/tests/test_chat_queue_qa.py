"""QA, phase 3: adversarial sequences over the turn state and the message queue, with the fake engine.

Invariants checked in every test: the chat ends idle, no message is lost or sent twice, the order of
the sends is the order of the queries, and every discard is announced."""
from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from app.chat.engine import EngineMessage
from app.chat.manager import ChatManager
from app.chat.runtime import INJECTED_TURN_STALE_SECONDS, LATE_DELTA_GRACE_SECONDS, ChatCommandError
from tests.chat_fakes import SESSION_UUID, Rig, assistant_text, init_message, result_message

pytestmark = pytest.mark.asyncio


@pytest.fixture
def db(tmp_path):
    return tmp_path / "chat.db"


def _holding(rig):
    """The process answers with words and holds its `result` until the test pushes it."""
    rig.turns = []

    async def on_query(process, text):
        rig.turns.append(text)
        if len(rig.turns) == 1:
            process.push(init_message(process.session_id))
        process.push(assistant_text(f"working on: {text}", message_id=f"m{len(rig.turns)}"))

    rig.engine.on_query = on_query


async def _drain_all(rig, runtime, process, expected):
    """Push one `result` per expected query, waiting for each message to be written."""
    for n in range(1, expected + 1):
        await rig.wait_for(lambda n=n: len(process.queries) >= n)
        process.push(result_message())
    await rig.wait_for(lambda: not runtime.turn_running)


async def test_ten_messages_in_a_row_are_each_sent_once_in_order_and_the_chat_ends_idle(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        texts = [f"m{n}" for n in range(11)]
        for n, text in enumerate(texts):
            await runtime.submit("send", text=text, client_msg_id=f"c{n}")
        await _drain_all(rig, runtime, process, 11)
        users = await rig.events("message.user")
        dequeued = await rig.events("message.dequeued")
        ended = await rig.events("turn.ended")
        row = await rig.store.get_chat_session(rig.session_key)

    assert process.queries == texts
    assert [e["payload"]["text"] for e in users] == texts
    assert len(dequeued) == 10 and len(ended) == 11
    assert row["status"] == "idle" and not runtime.turn.queue


async def test_the_eleventh_queued_message_is_refused_and_after_a_turn_the_same_id_goes_through(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="running")
        for n in range(10):
            await runtime.submit("send", text=f"q{n}", client_msg_id=f"c{n}")
        for _ in range(3):  # a hammering client: still refused, nothing logged, nothing remembered
            with pytest.raises(ChatCommandError) as refused:
                await runtime.submit("send", text="overflow", client_msg_id="c-over")
            assert refused.value.code == "queue_full"
        process.push(result_message())
        await rig.wait_for(lambda: len(process.queries) == 2)  # one slot is free again
        await runtime.submit("send", text="overflow", client_msg_id="c-over")
        users = [e["payload"]["text"] for e in await rig.events("message.user")]

    assert users.count("overflow") == 1


async def test_interrupt_twice_is_harmless_and_discards_once(db):
    async with Rig(db) as rig:
        _holding(rig)
        rig.engine.reply_to_interrupt = False
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="running")
        await runtime.submit("send", text="q1")
        await runtime.submit("interrupt")
        await runtime.submit("interrupt")
        discarded = await rig.events("message.discarded")
        process.push(result_message(subtype="error_during_execution", is_error=True))
        await rig.wait_for(lambda: not runtime.turn_running)
        row = await rig.store.get_chat_session(rig.session_key)

    assert len(discarded) == 1 and discarded[0]["payload"]["reason"] == "interrupted"
    assert process.queries == ["running"] and row["status"] == "idle" and not runtime.turn.interrupting


async def test_two_sends_after_an_interrupt_and_a_second_interrupt_discard_only_those_two(db):
    async with Rig(db) as rig:
        _holding(rig)
        rig.engine.reply_to_interrupt = False
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="running")
        await runtime.submit("send", text="dropped-1")
        await runtime.submit("interrupt")
        await runtime.submit("send", text="r1-a", client_msg_id="a")
        await runtime.submit("send", text="r1-b", client_msg_id="b")
        await runtime.submit("interrupt")  # the second click, before the turn ended
        discarded = await rig.events("message.discarded")
        process.push(result_message(subtype="error_during_execution", is_error=True))
        await rig.wait_for(lambda: not runtime.turn_running)

    assert len(discarded) == 2 and len(discarded[1]["payload"]["message_ids"]) == 2
    assert process.queries == ["running"]


async def test_the_dispatch_failure_frees_the_chat_and_a_later_send_still_works(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="running")
        await runtime.submit("send", text="doomed")

        async def broken(process_, text):
            raise OSError("pipe closed")

        rig.engine.on_query = broken
        process.push(result_message())
        await rig.wait_for(lambda: not runtime.turn_running)
        _holding(rig)
        await runtime.submit("send", text="after")
        await rig.wait_for(lambda: "after" in process.queries)
        process.push(result_message())
        await rig.wait_for(lambda: not runtime.turn_running)

    assert not runtime.turn.queue


async def test_a_dispatch_failure_with_the_process_alive_says_so_and_notifies_the_end_of_the_turn(db):
    """The discard carries its own reason (not "closed": the process is alive and the chat is not closed),
    and the user who left is told: the end-of-turn notice that the queue held back is owed once."""
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="running")
        await runtime.submit("send", text="doomed")
        await runtime.submit("send", text="collateral")
        ids = [m.message_id for m in runtime.turn.queue]

        async def broken(process_, text):
            raise OSError("pipe closed")

        rig.engine.on_query = broken
        process.push(result_message())
        await rig.wait_for(lambda: rig.stops)  # the notice is the last step of the failure path
        discarded = await rig.events("message.discarded")
        closed = [e for e in await rig.events("status") if e["payload"].get("code") == "closed"]
        assert runtime.alive and rig.stops == [(rig.session_key, {})]

    assert [e["payload"] for e in discarded] == [{"message_ids": ids, "reason": "dispatch_failed"}]
    assert closed == []


async def test_a_failing_end_of_turn_notice_does_not_break_the_dispatch_failure(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="running")
        await runtime.submit("send", text="doomed")

        async def broken(process_, text):
            raise OSError("pipe closed")

        calls = []

        async def failing_stop(key, payload):
            calls.append(key)
            raise RuntimeError("push service down")

        rig.engine.on_query = broken
        runtime.hooks.on_stop = failing_stop
        process.push(result_message())
        await rig.wait_for(lambda: calls)  # the notice is the last step of the failure path
        row = await rig.store.get_chat_session(rig.session_key)
        assert runtime.alive and row["status"] == "idle" and not runtime.turn_running
        _holding(rig)
        await runtime.submit("send", text="after")
        await rig.wait_for(lambda: "after" in process.queries)


async def test_closing_the_conversation_with_a_queue_announces_the_discard_and_sends_nothing_more(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="running")
        await runtime.submit("send", text="q1")
        await runtime.submit("send", text="q2")
        await runtime.close("terminated")
        events = await rig.events()

    kinds = [e["kind"] for e in events]
    discarded = [e for e in events if e["kind"] == "message.discarded"]
    assert len(discarded) == 1 and discarded[0]["payload"]["reason"] == "closed"
    assert len(discarded[0]["payload"]["message_ids"]) == 2
    assert kinds.index("message.discarded") < kinds.index("status")
    assert process.queries == ["running"]


async def test_the_process_dying_in_the_middle_of_a_dispatch_loses_nothing_silently(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="running")
        for n in range(4):
            await runtime.submit("send", text=f"q{n}")
        process.push(result_message())
        await rig.wait_for(lambda: len(process.queries) == 2)
        process.die()
        await rig.wait_for(lambda: rig.closed)
        events = await rig.events()

    sent = {e["payload"]["message_id"] for e in events if e["kind"] == "message.user"}
    dequeued = {e["payload"]["message_id"] for e in events if e["kind"] == "message.dequeued"}
    discarded = {i for e in events if e["kind"] == "message.discarded" for i in e["payload"]["message_ids"]}
    # Every logged message is either the direct one, dequeued, or discarded: none unaccounted for.
    assert not dequeued & discarded
    assert len(sent) == 5 and len(dequeued) + len(discarded) == 4


async def test_a_permission_request_pending_with_a_queue_is_cancelled_by_interrupt_and_the_queue_discarded(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="write")
        task = process.ask_permission("Write", {"file_path": "a.txt"})
        await rig.wait_for(lambda: runtime.pending)
        await runtime.submit("send", text="queued behind the card")
        await runtime.submit("interrupt")
        decision = await asyncio.wait_for(task, 2)
        await rig.wait_for(lambda: not runtime.turn_running)

    assert decision.behavior == "deny" and not runtime.pending and not runtime.turn.queue


async def test_switching_the_mode_with_messages_waiting_keeps_the_queue_and_the_order(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="running")
        await runtime.submit("send", text="q1")
        await runtime.submit("set_permission_mode", mode="acceptEdits")
        await runtime.submit("send", text="q2")
        await runtime.submit("set_permission_mode", mode="plan")
        assert [m.text for m in runtime.turn.queue] == ["q1", "q2"]
        await _drain_all(rig, runtime, process, 3)

    assert process.queries == ["running", "q1", "q2"] and runtime.permission_mode == "plan"
    assert rig.engine.violations == []


async def test_two_clients_sending_at_once_each_message_is_sent_once(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await asyncio.gather(*[
            runtime.submit("send", text=f"{client}-{n}", client_msg_id=f"{client}{n}")
            for n in range(4) for client in ("a", "b")
        ])
        await _drain_all(rig, runtime, process, 8)

    assert sorted(process.queries) == sorted(f"{c}-{n}" for n in range(4) for c in "ab")
    assert len(process.queries) == 8


async def test_the_same_client_id_sent_twice_at_once_is_one_message_even_when_idle(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        await asyncio.gather(
            runtime.submit("send", text="dup", client_msg_id="same"),
            runtime.submit("send", text="dup", client_msg_id="same"),
        )
        await rig.wait_for(lambda: not runtime.turn_running)

    assert process.queries == ["dup"]


# -- the two windows the Dev pointed at --------------------------------------------------------------


async def test_window_a_a_send_between_the_toplevel_init_and_the_first_assistant_goes_out_directly(db):
    """Characterization: an injected turn's `init` does not mark the chat busy, so a send now is written
    straight to the process (the CLI holds it behind the injected turn). Effects asserted below."""
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(init_message(SESSION_UUID))  # the injected turn begins; no assistant yet
        await asyncio.sleep(0.05)
        assert not runtime.turn.active
        await runtime.submit("send", text="mine", client_msg_id="c1")
        direct = (await rig.events("message.user"))[-1]["payload"]["delivery"]
        # The CLI now answers its own injected turn first, then ends it with a result.
        process.push(assistant_text("injected reply", message_id="m-inj"), result_message())
        await rig.wait_for(lambda: not runtime.turn_running)
        events = await rig.events()
        # ... then it runs mine in a turn of its own.
        process.push(init_message(SESSION_UUID), assistant_text("reply to mine", message_id="m-mine"))
        await rig.wait_for(lambda: runtime.turn.active)
        process.push(result_message())
        await rig.wait_for(lambda: not runtime.turn_running)

    kinds = [e["kind"] for e in events]
    assert direct == "sent"  # not queued
    # The user bubble is logged BEFORE the injected reply it did not answer (out of order for the reader).
    assert kinds.index("message.user") < kinds.index("message.assistant")
    # The injected turn's end declared the chat idle while the message was still pending in the CLI.
    assert "turn.ended" in kinds


async def test_window_b_a_send_while_turn_ended_is_being_logged_is_queued_then_dispatched_once(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="running")
        process.push(result_message())
        # Race the send against the reader handling the `result`.
        await asyncio.gather(
            asyncio.sleep(0), runtime.submit("send", text="racer", client_msg_id="r"),
        )
        await rig.wait_for(lambda: "racer" in process.queries)
        process.push(result_message())
        await rig.wait_for(lambda: not runtime.turn_running)
        users = [e["payload"]["text"] for e in await rig.events("message.user")]

    assert process.queries == ["running", "racer"] and users.count("racer") == 1


# -- F3.6: an injected turn that never ends ----------------------------------------------------------


class _Clock:
    """A clock the test moves by hand, installed over the runtime's own (no real waiting)."""

    def __init__(self, runtime):
        self.now = runtime.clock()
        runtime.clock = self

    def __call__(self) -> float:
        return self.now


async def _release(runtime):
    """What the housekeeping pass does, then wait for the owner task to have run it."""
    runtime.request_stale_turn_release()
    await asyncio.sleep(0.1)


async def _start_injected(rig, **kwargs):
    runtime = await rig.start(**kwargs)
    process = rig.engine.last
    clock = _Clock(runtime)
    process.push(init_message(SESSION_UUID), assistant_text("a background task finished", message_id="m-inj"))
    await rig.wait_for(lambda: runtime.turn.active)
    assert runtime.turn.injected
    return runtime, process, clock


async def test_f36_an_injected_turn_without_a_result_is_let_go_and_the_queue_goes_out(db):
    """No `result` ever comes and the process does not answer an interrupt with one either. After the
    silence limit the chat is released and the waiting messages are sent, one per turn, in order."""
    async with Rig(db) as rig:
        _holding(rig)
        rig.engine.reply_to_interrupt = False
        runtime, process, clock = await _start_injected(rig)
        for n in range(10):
            await runtime.submit("send", text=f"q{n}", client_msg_id=f"c{n}")
        with pytest.raises(ChatCommandError) as refused:
            await runtime.submit("send", text="eleventh", client_msg_id="c11")
        assert refused.value.code == "queue_full"
        assert process.queries == [] and not runtime.idle

        clock.now += INJECTED_TURN_STALE_SECONDS + 1
        await _release(runtime)

        # The first waiting message is now a turn of the user's own (not injected), the rest still wait.
        assert process.queries == ["q0"] and runtime.turn.active and not runtime.turn.injected
        assert len(runtime.turn.queue) == 9
        await runtime.submit("send", text="eleventh", client_msg_id="c11")  # a slot is free again
        await _drain_all(rig, runtime, process, 11)
        row = await rig.store.get_chat_session(rig.session_key)

    assert process.queries == [f"q{n}" for n in range(10)] + ["eleventh"]
    assert row["status"] == "idle" and not runtime.turn.queue


async def test_f36_a_released_injected_turn_with_nothing_waiting_leaves_the_chat_idle(db):
    async with Rig(db) as rig:
        rig.engine.reply_to_interrupt = False
        runtime, process, clock = await _start_injected(rig)
        await runtime.submit("interrupt")
        assert runtime.turn.interrupting
        clock.now += INJECTED_TURN_STALE_SECONDS + 1
        await _release(runtime)
        row = await rig.store.get_chat_session(rig.session_key)
        assert not runtime.turn.active and not runtime.turn.interrupting
        assert not runtime.turn_running and row["status"] == "idle"


async def test_f36_the_silence_limit_is_not_reached_before_the_limit_and_a_message_restarts_it(db):
    async with Rig(db) as rig:
        runtime, process, clock = await _start_injected(rig)
        clock.now += INJECTED_TURN_STALE_SECONDS - 1
        await _release(runtime)
        assert runtime.turn.active  # not yet
        process.push(assistant_text("still working", message_id="m-2"))  # the process speaks: the silence restarts
        await asyncio.sleep(0.1)
        clock.now += INJECTED_TURN_STALE_SECONDS - 1
        await _release(runtime)
        assert runtime.turn.active
        clock.now += 2
        await _release(runtime)
        assert not runtime.turn_running


async def test_f36_a_turn_the_user_started_is_never_let_go_however_long_it_is_silent(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        clock = _Clock(runtime)
        await runtime.submit("send", text="a slow command")
        await rig.wait_for(lambda: process.queries == ["a slow command"])
        await runtime.submit("send", text="waits", client_msg_id="w")
        clock.now += 10 * INJECTED_TURN_STALE_SECONDS
        await _release(runtime)
        assert runtime.turn.active and not runtime.turn.injected and process.queries == ["a slow command"]
        await _drain_all(rig, runtime, process, 2)

    assert process.queries == ["a slow command", "waits"]


async def test_f36_an_injected_turn_waiting_for_an_approval_is_not_let_go(db):
    async with Rig(db) as rig:
        runtime, process, clock = await _start_injected(rig)
        runtime.pending["p1"] = SimpleNamespace(created=clock.now)  # an approval nobody answered yet
        clock.now += INJECTED_TURN_STALE_SECONDS + 1
        await _release(runtime)
        still_busy = runtime.turn.active
        runtime.pending.clear()

    assert still_busy


async def test_f36_the_result_of_a_released_turn_arriving_late_loses_and_duplicates_nothing(db):
    """The released turn was only slow: its `result` comes after the queue started again. Every message is
    still written exactly once, in order, and the chat ends idle."""
    async with Rig(db) as rig:
        _holding(rig)
        runtime, process, clock = await _start_injected(rig)
        await runtime.submit("send", text="a", client_msg_id="a")
        await runtime.submit("send", text="b", client_msg_id="b")
        clock.now += INJECTED_TURN_STALE_SECONDS + 1
        await _release(runtime)
        assert process.queries == ["a"]
        process.push(result_message())  # the late `result` of the injected turn
        await rig.wait_for(lambda: len(process.queries) == 2)
        process.push(result_message(), result_message())  # the real ones, for a and for b
        await rig.wait_for(lambda: not runtime.turn_running)
        await asyncio.sleep(0.1)
        dequeued = await rig.events("message.dequeued")
        row = await rig.store.get_chat_session(rig.session_key)
        assert process.queries == ["a", "b"] and len(dequeued) == 2
        assert row["status"] == "idle" and not runtime.turn.queue and not runtime.turn.active


async def test_f36_the_housekeeping_pass_releases_an_injected_turn(db):
    async with Rig(db) as rig:
        runtime, process, clock = await _start_injected(rig)
        manager = ChatManager(max_processes=2, idle_timeout=10**9, pending_ttl=10**9, clock=clock)
        manager._runtimes[rig.session_key] = runtime
        clock.now += INJECTED_TURN_STALE_SECONDS + 1
        await manager.sweep()
        await rig.wait_for(lambda: not runtime.turn_running)


async def test_f36_a_delta_glued_to_a_result_does_not_mark_a_phantom_turn(db):
    """A trailing top-level delta right after the `result` of the turn is the tail of that turn."""
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        clock = _Clock(runtime)
        await runtime.submit("send", text="a")
        process.push(result_message())
        await rig.wait_for(lambda: not runtime.turn_running)
        clock.now += LATE_DELTA_GRACE_SECONDS / 2
        process.push(EngineMessage(kind="text_delta", message_id="late", text="x"))
        await asyncio.sleep(0.1)
        phantom = runtime.turn.active
        row = await rig.store.get_chat_session(rig.session_key)

    assert phantom is False and row["status"] == "idle"


async def test_f36_an_assistant_right_after_a_result_and_a_delta_well_after_it_still_mark_an_injected_turn(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        clock = _Clock(runtime)
        await runtime.submit("send", text="a")
        process.push(result_message())
        await rig.wait_for(lambda: not runtime.turn_running)
        # An injected turn's own words come as an `assistant` message: marked even inside the window.
        clock.now += LATE_DELTA_GRACE_SECONDS / 2
        process.push(assistant_text("a background task finished", message_id="m-inj"))
        await rig.wait_for(lambda: runtime.turn.active and runtime.turn.injected)
        process.push(result_message())
        await rig.wait_for(lambda: not runtime.turn_running)
        # A delta outside the window is a turn of its own (and the silence limit is its way out).
        clock.now += LATE_DELTA_GRACE_SECONDS + 1
        process.push(EngineMessage(kind="text_delta", message_id="d", text="x"))
        await rig.wait_for(lambda: runtime.turn.active and runtime.turn.injected)


async def test_f36_an_interrupt_that_the_process_answers_with_a_result_frees_an_injected_turn(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(init_message(SESSION_UUID), assistant_text("bg", message_id="m-inj"))
        await rig.wait_for(lambda: runtime.turn.active)
        await runtime.submit("interrupt")
        await rig.wait_for(lambda: not runtime.turn_running)
