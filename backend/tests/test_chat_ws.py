"""WebSocket `/ws/chat/{session_key}`: replay, live frames, commands, close codes."""
from __future__ import annotations

import asyncio
import json
import sqlite3
import threading
from pathlib import Path

import pytest
from starlette.websockets import WebSocketDisconnect

from app.chat.availability import SdkStatus
from app.chat.engine import SpawnFailed
from app.chat.hub import MAX_READERS
from tests.chat_fakes import KEY, Rig, init_message, result_message
from tests.test_chat_endpoints import PROJECT, StubResolver, env, wait_until  # noqa: F401 - fixtures

def read_until(ws, kind, limit=60, timeout=15.0):
    """Frames up to and including the first of `kind`. When none comes within `timeout` the test FAILS (a guard that
    regressed leaves the socket silent, and a blocking read would hang the whole run instead)."""
    frames = []  # the frames of a page of the replay (`subagent_detail=active`) count one by one
    timed_out = threading.Event()

    def give_up():
        timed_out.set()
        ws.close()  # the server sees a disconnect and ends the socket: the blocked read returns

    watchdog = threading.Timer(timeout, give_up)
    watchdog.start()
    try:
        for _ in range(limit):
            try:
                message = ws.receive_json()
            except WebSocketDisconnect:
                if timed_out.is_set():
                    raise AssertionError(f"no {kind} frame within {timeout:g}s: {[f['type'] for f in frames]}") from None
                raise
            frames.extend(message if isinstance(message, list) else [message])
            if frames[-1]["type"] == kind:
                return frames
    finally:
        watchdog.cancel()
    raise AssertionError(f"no {kind} frame in {limit} frames: {[f['type'] for f in frames]}")


def test_a_silent_socket_fails_the_read_instead_of_hanging_it(env):
    key = env.create()
    wait_until(lambda: env.session(key)["status"] != "new")

    with open_ws(env, key) as ws:
        read_until(ws, "replay.complete")
        with pytest.raises(AssertionError, match="no never.sent frame within 0.3s"):
            read_until(ws, "never.sent", timeout=0.3)


def closed_with(ws) -> int:
    with pytest.raises(WebSocketDisconnect) as closed:
        for _ in range(100):
            ws.receive_json()
    # checked at the moment of every close, so the result never depends on test order
    assert closed.value.code != 1008, "a socket was closed with 1008"
    return closed.value.code


def open_ws(env, key, since=0, **headers):
    return env.client.websocket_connect(f"/ws/chat/{key}?since={since}", headers=headers)


def test_connecting_never_spawns_and_the_first_frame_is_the_state(env):
    key = env.create()
    wait_until(lambda: env.session(key)["status"] != "new")
    env.client.post(f"/api/chat/sessions/{key}/close")
    spawns = env.engine.spawns

    with open_ws(env, key) as ws:
        frames = read_until(ws, "replay.complete")

    assert env.engine.spawns == spawns
    state = frames[0]
    assert state["type"] == "session.state" and state["seq"] is None and state["engine"] == "chat"
    assert state["process"] == "stopped" and state["permission_mode"] == "default"
    assert frames[-1]["last_seq"] == env.events(key)["last_seq"]


def test_replay_from_since_then_live_frames_without_gap_or_duplicate(env):
    key = env.create(first_message="first")
    wait_until(lambda: "turn.ended" in env.kinds(key))
    wait_until(lambda: env.session(key)["live_status"] == "idle")  # sent any sooner, a message may wait in the queue
    total = env.events(key)["last_seq"]

    with open_ws(env, key, since=2) as ws:
        replay = read_until(ws, "replay.complete")
        assert [f["seq"] for f in replay if f["seq"] is not None] == list(range(3, total + 1))
        ws.send_json({"type": "send", "client_msg_id": "c2", "text": "second"})
        live = read_until(ws, "turn.ended")

    assert [f["seq"] for f in live if f["seq"] is not None] == list(range(total + 1, total + 1 + len(
        [f for f in live if f["seq"] is not None])))
    assert live[0]["type"] == "message.user" and live[0]["text"] == "second" and live[0]["client_msg_id"] == "c2"
    assert env.engine.last.queries == ["first", "second"]


def test_two_sockets_see_the_same_live_frames(env):
    key = env.create(first_message="first")
    wait_until(lambda: "turn.ended" in env.kinds(key))
    last = env.events(key)["last_seq"]

    with open_ws(env, key, since=last) as one, open_ws(env, key, since=last) as two:
        read_until(one, "replay.complete")
        read_until(two, "replay.complete")
        one.send_json({"type": "send", "text": "hello"})
        a = read_until(one, "turn.ended")
        b = read_until(two, "turn.ended")

    assert [f["seq"] for f in a] == [f["seq"] for f in b]


def test_unknown_session_closes_4404_and_a_foreign_origin_4403(env):
    with env.client.websocket_connect("/ws/chat/nope::claude::zzzzzz") as ws:
        assert closed_with(ws) == 4404
    key = env.create()
    with open_ws(env, key, Origin="http://evil.example") as ws:
        assert closed_with(ws) == 4403


def test_the_seventeenth_reader_is_closed_with_4429(env):
    key = env.create()
    wait_until(lambda: env.session(key)["status"] != "new")
    sockets = []
    try:
        for _ in range(MAX_READERS):
            ws = open_ws(env, key).__enter__()
            read_until(ws, "replay.complete")
            sockets.append(ws)
        with open_ws(env, key) as extra:
            assert closed_with(extra) == 4429
    finally:
        for ws in sockets:
            ws.__exit__(None, None, None)


def test_a_key_with_slashes_and_double_colons_works_in_the_path(env):
    key = "Pessoal/tn-sandbox::claude::abc123"
    conn = sqlite3.connect(env.db)
    conn.execute("INSERT INTO sessions (session_key, claude_session_id, engine) VALUES (?, ?, 'chat')",
                 (key, "33333333-3333-4333-8333-333333333333"))
    conn.execute("INSERT INTO chat_sessions (session_key, project_ref, agent_id, cwd, created_at, updated_at) "
                 "VALUES (?, 'Pessoal/tn-sandbox', 'claude', 'x', 1, 1)", (key,))
    conn.commit()
    conn.close()

    with open_ws(env, key) as ws:
        assert read_until(ws, "replay.complete")[0]["session_key"] == key


def test_without_the_sdk_the_socket_says_engine_unavailable_and_stays_open(env):
    key = env.create()
    wait_until(lambda: env.session(key)["status"] != "new")
    env.client.post(f"/api/chat/sessions/{key}/close")  # no live process: a send would have to spawn
    env.main.chat_service.sdk_status = lambda: SdkStatus(False, None, "ImportError: x")

    with open_ws(env, key) as ws:
        frames = read_until(ws, "replay.complete")
        ws.send_json({"type": "send", "text": "hi"})
        rejected = read_until(ws, "status")

    assert any(f["type"] == "status" and f["code"] == "engine_unavailable" for f in frames)
    assert rejected[-1]["code"] == "engine_unavailable" and rejected[-1]["seq"] is None


def test_a_missing_binary_is_one_status_event_and_the_socket_never_reopens_it(env):
    env.resolver.resolve = lambda agent=None: __import__("app.chat.availability", fromlist=["CliInfo"]).CliInfo(
        None, None, False, "cli_not_found", "not found")
    key = env.create()
    wait_until(lambda: env.session(key)["status"] == "failed")

    with open_ws(env, key) as ws:
        read_until(ws, "replay.complete")
        ws.send_json({"type": "send", "text": "hi"})
        ws.send_json({"type": "send", "text": "again"})
        import time
        time.sleep(0.4)
        ws.send_json({"type": "ack"})
    statuses = [e for e in env.events(key)["events"] if e["kind"] == "status"]

    assert env.engine.spawns == 0
    assert len(statuses) >= 1 and all(s["payload"]["reason"] == "cli_not_found" for s in statuses)


@pytest.mark.parametrize("frame,code", [
    ({"type": "nonsense"}, "invalid_frame"),
    ({"type": "send"}, "invalid_frame"),
    ({"type": "send", "text": "hi", "attachments": [{"name": "a.png"}]}, "attachments_unsupported"),
    ({"type": "set_model", "model": "--mcp-config=evil"}, "model_not_allowed"),
    ({"type": "set_permission_mode", "mode": "bypassPermissions"}, "mode_not_allowed"),
    ({"type": "permission.decide", "id": "ghost", "behavior": "allow"}, "permission_not_found"),
])
def test_bad_commands_are_rejected_with_the_request_id(env, frame, code):
    key = env.create(first_message="hello")
    wait_until(lambda: "turn.ended" in env.kinds(key))

    with open_ws(env, key, since=env.events(key)["last_seq"]) as ws:
        read_until(ws, "replay.complete")
        ws.send_json({**frame, "request_id": "r1"})
        rejected = read_until(ws, "command.rejected")[-1]

    assert rejected["code"] == code and rejected["request_id"] == "r1" and rejected["seq"] is None


def test_a_frame_that_is_not_json_is_rejected_and_the_socket_lives_on(env):
    key = env.create()
    wait_until(lambda: env.session(key)["status"] != "new")

    with open_ws(env, key) as ws:
        read_until(ws, "replay.complete")
        ws.send_text("{nope")
        rejected = read_until(ws, "command.rejected")[-1]
        ws.send_json({"type": "ack"})

    assert rejected["code"] == "invalid_frame"


def test_decisions_by_ws_win_once_and_the_rest_endpoint_then_says_already_decided(env):
    async def on_query(process, text):
        process.push(init_message(process.session_id))
        process.ask_permission("Write", {"file_path": "C:/tmp/x"})

    env.engine.on_query = on_query
    key = env.create(first_message="go")
    wait_until(lambda: any(e["kind"] == "permission.request" for e in env.events(key)["events"]))

    with open_ws(env, key, since=env.events(key)["last_seq"]) as ws:
        read_until(ws, "replay.complete")
        pid = next(e["payload"]["id"] for e in env.events(key)["events"] if e["kind"] == "permission.request")
        ws.send_json({"type": "permission.decide", "id": pid, "behavior": "allow", "scope": "session"})
        resolved = read_until(ws, "permission.resolved")[-1]
        rest = env.client.post(f"/api/chat/permissions/{pid}/decide", json={"behavior": "deny"})

    assert resolved["status"] == "allowed" and resolved["by"] == "ws" and resolved["scope"] == "session"
    assert rest.status_code == 409


def test_a_socket_cannot_decide_an_approval_of_another_conversation(env):
    async def on_query(process, text):
        process.push(init_message(process.session_id))
        process.ask_permission("Write", {})

    env.engine.on_query = on_query
    victim = env.create(first_message="go")
    wait_until(lambda: any(e["kind"] == "permission.request" for e in env.events(victim)["events"]))
    pid = next(e["payload"]["id"] for e in env.events(victim)["events"] if e["kind"] == "permission.request")
    other = env.create()
    wait_until(lambda: env.session(other)["status"] != "new")

    with open_ws(env, other) as ws:
        read_until(ws, "replay.complete")
        ws.send_json({"type": "permission.decide", "id": pid, "behavior": "allow", "request_id": "x"})
        rejected = read_until(ws, "command.rejected")[-1]

    assert rejected["code"] == "permission_not_found"
    assert env.session(victim)["pending_permissions"] == 1


def test_interrupt_and_set_model_go_through_the_runtime_and_ack_clears_attention(env):
    key = env.create(first_message="hi")
    wait_until(lambda: "turn.ended" in env.kinds(key))
    env.client.post(f"/api/sessions/{key}/ack")

    with open_ws(env, key, since=env.events(key)["last_seq"]) as ws:
        read_until(ws, "replay.complete")
        ws.send_json({"type": "set_model", "model": "sonnet"})
        # The real CLI announces the new model in the `init` of the NEXT turn (the fake does too).
        ws.send_json({"type": "send", "text": "next turn"})
        read_until(ws, "model.changed")
        ws.send_json({"type": "set_permission_mode", "mode": "plan"})
        read_until(ws, "mode.changed")
        ws.send_json({"type": "interrupt"})
        ws.send_json({"type": "ack"})

    assert ("set_model", "sonnet") in env.engine.last.calls and ("set_permission_mode", "plan") in env.engine.last.calls
    wait_until(lambda: env.engine.interrupts == 1)


@pytest.mark.asyncio
async def test_an_event_published_while_a_reader_attaches_is_neither_lost_nor_duplicated(tmp_path):
    async with Rig(tmp_path / "chat.db") as rig:
        for n in range(5):
            await rig.hub.publish("system.notice", {"kind": "k", "text": f"old{n}"})

        async def producer():
            for n in range(40):
                await rig.hub.publish("system.notice", {"kind": "k", "text": f"new{n}"})
                await asyncio.sleep(0)

        task = asyncio.ensure_future(producer())
        await asyncio.sleep(0.001)
        reader, cutoff = await rig.hub.add_reader()
        await task

        replay, _, _ = await rig.store.events_since(KEY, 0, 1000)
        replayed = [e["seq"] for e in replay if e["seq"] <= cutoff]
        live = []
        while not reader.queue.empty():
            frame = reader.queue.get_nowait()
            if frame["seq"] > cutoff:
                live.append(frame["seq"])

    assert replayed + live == list(range(1, 46))


# -- the permission mode over the socket (phase 2) -----------------------------------------------------------


@pytest.mark.parametrize("mode", ["bypassPermissions", "dontAsk", "auto", "", "ACCEPTEDITS"])
def test_a_mode_that_would_release_everything_is_rejected_with_a_live_process(env, mode):
    key = env.create(first_message="hello")
    wait_until(lambda: "turn.ended" in env.kinds(key))
    calls_before = list(env.engine.last.calls)

    with open_ws(env, key, since=env.events(key)["last_seq"]) as ws:
        read_until(ws, "replay.complete")
        ws.send_json({"type": "set_permission_mode", "mode": mode, "request_id": "m1"})
        rejected = read_until(ws, "command.rejected")[-1]

    assert rejected["code"] == "mode_not_allowed" and rejected["request_id"] == "m1"
    assert env.engine.last.calls == calls_before
    assert env.session(key)["permission_mode"] == "default"


@pytest.mark.parametrize("mode", ["bypassPermissions", "dontAsk"])
def test_a_mode_that_would_release_everything_is_rejected_with_no_live_process_and_never_stored(env, mode):
    key = env.create()
    wait_until(lambda: env.session(key)["status"] != "new")
    env.client.post(f"/api/chat/sessions/{key}/close")
    wait_until(lambda: env.session(key)["status"] == "stopped")
    spawns = env.engine.spawns

    with open_ws(env, key) as ws:
        read_until(ws, "replay.complete")
        ws.send_json({"type": "set_permission_mode", "mode": mode, "request_id": "m0"})
        rejected = read_until(ws, "command.rejected")[-1]

    assert rejected["code"] == "mode_not_allowed" and rejected["request_id"] == "m0"
    assert env.session(key)["permission_mode"] == "default"
    assert "mode.changed" not in env.kinds(key)
    assert env.engine.spawns == spawns


def test_accept_edits_with_a_live_process_reaches_the_cli_is_announced_and_persisted(env):
    key = env.create(first_message="hello")
    wait_until(lambda: "turn.ended" in env.kinds(key))

    with open_ws(env, key, since=env.events(key)["last_seq"]) as ws:
        read_until(ws, "replay.complete")
        ws.send_json({"type": "set_permission_mode", "mode": "acceptEdits", "request_id": "m2"})
        changed = read_until(ws, "mode.changed")[-1]

    assert changed["permission_mode"] == "acceptEdits"
    assert ("set_permission_mode", "acceptEdits") in env.engine.last.calls
    assert env.session(key)["permission_mode"] == "acceptEdits"
    assert [e["payload"] for e in env.events(key)["events"] if e["kind"] == "mode.changed"] == [
        {"permission_mode": "acceptEdits"}]


def test_accept_edits_without_a_process_is_persisted_and_announced_without_spawning(env):
    key = env.create()
    wait_until(lambda: env.session(key)["status"] != "new")
    env.client.post(f"/api/chat/sessions/{key}/close")
    spawns, calls = env.engine.spawns, list(env.engine.last.calls)

    with open_ws(env, key) as ws:
        read_until(ws, "replay.complete")
        ws.send_json({"type": "set_permission_mode", "mode": "acceptEdits", "request_id": "m3"})
        changed = read_until(ws, "mode.changed")[-1]

    assert changed["permission_mode"] == "acceptEdits"
    assert env.session(key)["permission_mode"] == "acceptEdits"
    assert env.engine.spawns == spawns and env.engine.last.calls == calls


def test_a_conversation_rule_for_a_protected_path_is_refused_over_the_socket(env):
    protected = str(env.tmp_path / PROJECT / ".claude" / "settings.local.json")

    async def on_query(process, text):
        process.push(init_message(process.session_id))
        process.ask_permission("Write", {"file_path": protected})

    env.engine.on_query = on_query
    key = env.create(first_message="go")
    wait_until(lambda: any(e["kind"] == "permission.request" for e in env.events(key)["events"]))
    request = next(e["payload"] for e in env.events(key)["events"] if e["kind"] == "permission.request")

    with open_ws(env, key, since=env.events(key)["last_seq"]) as ws:
        read_until(ws, "replay.complete")
        ws.send_json({"type": "permission.decide", "id": request["id"], "behavior": "allow", "scope": "session",
                      "request_id": "d1"})
        rejected = read_until(ws, "command.rejected")[-1]

    assert request["reason"] == "protected_path" and request["allow_session"] is False
    assert rejected["code"] == "scope_not_allowed" and rejected["request_id"] == "d1"
    assert env.session(key)["pending_permissions"] == 1


def test_a_mode_switch_leaves_a_pending_card_pending(env):
    async def on_query(process, text):
        process.push(init_message(process.session_id))
        process.ask_permission("Write", {"file_path": str(env.tmp_path / PROJECT / "a.txt")})

    env.engine.on_query = on_query
    key = env.create(first_message="go")
    wait_until(lambda: any(e["kind"] == "permission.request" for e in env.events(key)["events"]))

    with open_ws(env, key, since=env.events(key)["last_seq"]) as ws:
        read_until(ws, "replay.complete")
        ws.send_json({"type": "set_permission_mode", "mode": "acceptEdits", "request_id": "m4"})
        read_until(ws, "mode.changed")

    assert env.session(key)["pending_permissions"] == 1
    assert not any(e["kind"] == "permission.resolved" for e in env.events(key)["events"])


# -- the message queue over the socket (ADR-06) ---------------------------------------------------------------


def _hold_the_turn_open(env):
    """The process answers `init` and never ends the turn: what the next messages find is a running turn."""
    async def on_query(process, text):
        process.push(init_message(process.session_id))

    env.engine.on_query = on_query


def test_a_frame_sent_during_a_turn_is_echoed_as_queued_and_the_state_counts_it(env):
    _hold_the_turn_open(env)
    key = env.create(first_message="first")
    wait_until(lambda: env.engine.processes and env.engine.last.queries == ["first"])

    with open_ws(env, key, since=env.events(key)["last_seq"]) as ws:
        read_until(ws, "replay.complete")
        ws.send_json({"type": "send", "text": "second", "client_msg_id": "c2", "request_id": "r2"})
        frames = read_until(ws, "session.state")

    echo = next(f for f in frames if f["type"] == "message.user")
    assert echo["delivery"] == "queued" and echo["client_msg_id"] == "c2" and echo["text"] == "second"
    assert len(echo["message_id"]) == 32 and echo["seq"] is not None
    assert (frames[-1]["turn"], frames[-1]["queued"]) == ("running", 1)
    assert env.engine.last.queries == ["first"]  # nothing reached the process


def test_a_reconnect_brings_the_queue_and_the_release_of_the_turn_sends_the_next_message(env):
    _hold_the_turn_open(env)
    key = env.create(first_message="first")
    wait_until(lambda: env.engine.processes and env.engine.last.queries == ["first"])
    with open_ws(env, key, since=env.events(key)["last_seq"]) as ws:
        read_until(ws, "replay.complete")
        ws.send_json({"type": "send", "text": "second", "client_msg_id": "c2"})
        read_until(ws, "session.state")

    with open_ws(env, key, since=0) as again:
        frames = read_until(again, "replay.complete")
        state = next(f for f in frames if f["type"] == "session.state")
        assert state["queued"] == 1 and state["turn"] == "running"
        queued = [f for f in frames if f["type"] == "message.user" and f.get("delivery") == "queued"]
        assert [f["text"] for f in queued] == ["second"]

        env.client.portal.call(env.engine.last.push, result_message())  # in the loop that owns the queue
        live = read_until(again, "message.dequeued")

    assert [f["type"] for f in live if f["type"] in ("turn.ended", "message.dequeued")] == ["turn.ended", "message.dequeued"]
    assert live[-1]["message_id"] == queued[0]["message_id"]
    wait_until(lambda: env.engine.last.queries == ["first", "second"])


def test_the_eleventh_waiting_message_is_rejected_with_its_request_id_and_nothing_is_logged_for_it(env):
    _hold_the_turn_open(env)
    key = env.create(first_message="running")
    wait_until(lambda: env.engine.processes and env.engine.last.queries == ["running"])

    with open_ws(env, key, since=env.events(key)["last_seq"]) as ws:
        read_until(ws, "replay.complete")
        for n in range(11):
            ws.send_json({"type": "send", "text": f"q{n}", "client_msg_id": f"c{n}", "request_id": f"r{n}"})
        frames = read_until(ws, "command.rejected", limit=200)

    rejected = frames[-1]
    assert rejected["code"] == "queue_full" and rejected["request_id"] == "r10"
    texts = [e["payload"]["text"] for e in env.events(key)["events"] if e["kind"] == "message.user"]
    assert texts == ["running", *[f"q{n}" for n in range(10)]]


def test_a_conversation_without_a_runtime_says_zero_waiting(env):
    key = env.create()
    wait_until(lambda: env.session(key)["status"] != "new")
    env.client.post(f"/api/chat/sessions/{key}/close")

    with open_ws(env, key) as ws:
        state = read_until(ws, "replay.complete")[0]

    assert state["type"] == "session.state" and state["queued"] == 0 and state["process"] == "stopped" and state["background_tasks"] == 0


def test_five_sub_agents_at_their_ceiling_replay_in_pages_without_closing_the_reader(env):
    """CA-C07/USC05: the most a conversation logs for sub-agents (5 at the ceiling) replays through the
    paginated replay and the bounded reader queue, with no 4408."""
    from app.chat.normalizer import SUBAGENT_MAX_EVENTS
    from tests.chat_fakes import subagent_tool_result, subagent_tool_use, task_message

    extra_pairs = 10

    async def on_query(process, text):
        process.push(init_message(process.session_id))
        for n in range(5):
            parent = f"toolu_agent_{n}"
            process.push(task_message("started", f"task{n}", tool_use_id=parent))
            for i in range(SUBAGENT_MAX_EVENTS // 2 + extra_pairs):
                process.push(subagent_tool_use(parent, f"t{n}_{i}"))
                process.push(subagent_tool_result(parent, f"t{n}_{i}", content="r" * 1024))
            process.push(task_message("notification", f"task{n}", tool_use_id=parent, status="completed", summary="s"))
        process.push(result_message())

    env.engine.on_query = on_query
    key = env.create(first_message="go")
    # the events endpoint pages: ask the database itself for the end of the turn
    wait_until(lambda: env.sql("SELECT COUNT(*) FROM chat_events WHERE session_key = ? AND kind = 'turn.ended'",
                               (key,))[0][0] == 1, timeout=60)

    with open_ws(env, key) as ws:
        frames = read_until(ws, "replay.complete", limit=2000, timeout=60)

    sub = [f for f in frames if f.get("parent_tool_use_id") and f["type"] in ("message.assistant", "tool.result")]
    ended = [f for f in frames if f["type"] == "subagent.ended"]
    assert len(sub) == 5 * SUBAGENT_MAX_EVENTS
    assert len([f for f in frames if f["type"] == "subagent.truncated"]) == 5
    assert [f["dropped"] for f in ended] == [2 * extra_pairs] * 5
    assert frames[-1]["type"] == "replay.complete"


# -- "allow everything" (card 316) -----------------------------------------------------------------------------


@pytest.mark.parametrize("mode", ["fullaccess", "FullAccess", "fullAccess "])
def test_full_access_is_accepted_only_by_its_exact_name(env, mode):
    key = env.create(first_message="hello")
    wait_until(lambda: "turn.ended" in env.kinds(key))
    calls_before = list(env.engine.last.calls)

    with open_ws(env, key, since=env.events(key)["last_seq"]) as ws:
        read_until(ws, "replay.complete")
        ws.send_json({"type": "set_permission_mode", "mode": mode, "request_id": "f0"})
        rejected = read_until(ws, "command.rejected")[-1]

    assert rejected["code"] == "mode_not_allowed"
    assert env.engine.last.calls == calls_before and env.session(key)["permission_mode"] == "default"


def test_full_access_with_a_live_process_reaches_the_engine_is_announced_and_persisted(env):
    key = env.create(first_message="hello")
    wait_until(lambda: "turn.ended" in env.kinds(key))

    with open_ws(env, key, since=env.events(key)["last_seq"]) as ws:
        read_until(ws, "replay.complete")
        ws.send_json({"type": "set_permission_mode", "mode": "fullAccess", "request_id": "f1"})
        changed = read_until(ws, "mode.changed")[-1]
        state = read_until(ws, "session.state")[-1]

    assert changed["permission_mode"] == "fullAccess" and state["permission_mode"] == "fullAccess"
    # The engine maps it for the CLI (`SdkProcess`, proved in test_chat_sdk_translate): the fake records the product's.
    assert ("set_permission_mode", "fullAccess") in env.engine.last.calls
    assert env.session(key)["permission_mode"] == "fullAccess"
    assert env.engine.last.callbacks.current_permission_mode() == "fullAccess"


def test_full_access_without_a_process_is_persisted_and_announced_without_spawning(env):
    key = env.create()
    wait_until(lambda: env.session(key)["status"] != "new")
    env.client.post(f"/api/chat/sessions/{key}/close")
    spawns = env.engine.spawns

    with open_ws(env, key) as ws:
        read_until(ws, "replay.complete")
        ws.send_json({"type": "set_permission_mode", "mode": "fullAccess", "request_id": "f2"})
        changed = read_until(ws, "mode.changed")[-1]

    assert changed["permission_mode"] == "fullAccess"
    assert env.session(key)["permission_mode"] == "fullAccess"
    assert env.engine.spawns == spawns


# -- the replay without what the ended sub-agents did, and the route that brings it back (card 423) ----------


def seed_log(env, events, key="Pessoal/tn-sandbox::claude::seeded"):
    """A conversation whose log is exactly `events` (`{seq, ts, kind, payload}`), written straight to the database."""
    conn = sqlite3.connect(env.db)
    conn.execute("INSERT INTO sessions (session_key, claude_session_id, engine) VALUES (?, ?, 'chat')",
                 (key, "44444444-4444-4444-8444-444444444444"))
    conn.execute("INSERT INTO chat_sessions (session_key, project_ref, agent_id, cwd, last_seq, created_at, updated_at) "
                 "VALUES (?, 'Pessoal/tn-sandbox', 'claude', 'x', ?, 1, 1)", (key, events[-1]["seq"]))
    conn.executemany("INSERT INTO chat_events (session_key, seq, ts, kind, payload) VALUES (?, ?, ?, ?, ?)",
                     [(key, e["seq"], e["ts"], e["kind"], json.dumps(e["payload"])) for e in events])
    conn.commit()
    conn.close()
    return key


def log_of(*events):
    return [{"seq": n, "ts": 1000.0 + n, "kind": kind, "payload": payload} for n, (kind, payload) in enumerate(events, 1)]


def replayed(env, key, query):
    """The persisted frames of a replay, and its `replay.complete`."""
    with env.client.websocket_connect(f"/ws/chat/{key}?{query}") as ws:
        frames = read_until(ws, "replay.complete", limit=5000)
    return [f for f in frames if f["seq"] is not None], frames[-1]


ENDED_LOG = log_of(
    ("message.user", {"text": "go"}),
    ("subagent.started", {"parent_tool_use_id": "p", "task_id": "a1"}),
    ("message.assistant", {"parent_tool_use_id": "p", "blocks": [{"type": "tool_use", "id": "t1", "name": "Read"}]}),
    ("permission.request", {"parent_tool_use_id": "p", "id": "perm", "tool_use_id": "t1"}),
    ("tool.result", {"parent_tool_use_id": "p", "tool_use_id": "t1"}),
    ("subagent.ended", {"parent_tool_use_id": "p", "task_id": "a1", "status": "completed"}),
    ("tool.result", {"tool_use_id": "p"}),
    ("message.assistant", {"parent_tool_use_id": "p", "blocks": [{"type": "tool_use", "id": "t2", "name": "Read"}]}),
    ("tool.result", {"parent_tool_use_id": "p", "tool_use_id": "t2"}),
)


def test_the_replay_of_active_sub_agents_leaves_out_only_the_calls_and_results_of_the_ended_ones(env):
    key = seed_log(env, ENDED_LOG)

    frames, complete = replayed(env, key, "since=0&subagent_detail=active")

    assert [f["seq"] for f in frames] == [1, 2, 4, 6, 7]
    assert complete["last_seq"] == 9  # the end of the log was left out, the cursor still covers it


def test_the_replay_of_active_sub_agents_keeps_the_calls_that_started_another_one(env):
    def call(*names):
        return ("message.assistant", {"parent_tool_use_id": "p", "blocks": [
            {"type": "tool_use", "id": f"{name}_id", "name": name} for name in names]})

    key = seed_log(env, log_of(
        ("subagent.started", {"parent_tool_use_id": "p", "task_id": "a1"}),
        call("Read"),
        call("Agent"),
        call("Task"),
        call("Read", "Agent"),
        ("message.assistant", {"parent_tool_use_id": "p", "blocks": [{"type": "text", "text": "Agent"}]}),
        ("message.assistant", {"parent_tool_use_id": "p"}),
        ("tool.result", {"parent_tool_use_id": "p", "tool_use_id": "Agent_id"}),
        ("subagent.ended", {"parent_tool_use_id": "p", "task_id": "a1", "status": "completed"}),
    ))

    frames, _ = replayed(env, key, "since=0&subagent_detail=active")

    assert [f["seq"] for f in frames] == [1, 3, 4, 5, 9]
    assert [block["name"] for block in frames[3]["blocks"]] == ["Read", "Agent"]  # as it was logged
    detail = env.client.get(f"/api/chat/sessions/{key}/subagent-events", params={"parent_tool_use_id": "p"}).json()
    assert [e["seq"] for e in detail["events"]] == [2, 3, 4, 5, 6, 7, 8]


@pytest.mark.parametrize("query", ["since=0", "since=0&subagent_detail=", "since=0&subagent_detail=all"])
def test_without_the_parameter_or_with_another_value_the_replay_is_the_whole_log(env, query):
    key = seed_log(env, ENDED_LOG)

    frames, complete = replayed(env, key, query)

    assert frames == [
        {"type": e["kind"], "session_key": key, "seq": e["seq"], "ts": e["ts"], **e["payload"]} for e in ENDED_LOG]
    assert complete["last_seq"] == 9


def test_a_page_with_nothing_to_send_does_not_stop_the_replay(env, monkeypatch):
    monkeypatch.setattr("app.chat.api.WS_REPLAY_PAGE", 1)
    key = seed_log(env, ENDED_LOG)

    frames, _ = replayed(env, key, "since=0&subagent_detail=active")

    assert [f["seq"] for f in frames] == [1, 2, 4, 6, 7]


def test_the_filtered_replay_sends_each_page_as_one_message_and_the_whole_log_frame_by_frame(env, monkeypatch):
    monkeypatch.setattr("app.chat.api.WS_REPLAY_PAGE", 4)
    key = seed_log(env, ENDED_LOG)

    def messages(query):
        received = []
        with env.client.websocket_connect(f"/ws/chat/{key}?{query}") as ws:
            while not received or isinstance(received[-1], list) or received[-1]["type"] != "replay.complete":
                received.append(ws.receive_json())
        return received

    state, *pages, complete = messages("since=0&subagent_detail=active")
    assert state["type"] == "session.state" and complete["last_seq"] == 9
    assert [[f["seq"] for f in page] for page in pages] == [[1, 2, 4], [6, 7]]  # the third page had nothing to send
    assert all(isinstance(message, dict) for message in messages("since=0"))


def test_an_opening_that_dropped_goes_on_filtered_from_where_it_stopped(env):
    key = seed_log(env, ENDED_LOG)

    frames, complete = replayed(env, key, "since=2&subagent_detail=active")

    assert [f["seq"] for f in frames] == [4, 6, 7] and complete["last_seq"] == 9


def test_what_comes_live_after_a_filtered_replay_is_never_left_out(env):
    key = seed_log(env, ENDED_LOG)
    late = {"parent_tool_use_id": "p", "tool_use_id": "t3"}

    with env.client.websocket_connect(f"/ws/chat/{key}?since=0&subagent_detail=active") as ws:
        read_until(ws, "replay.complete")
        env.client.portal.call(env.main.chat_service.hub(key).publish, "tool.result", late)
        frame = read_until(ws, "tool.result")[-1]

    assert (frame["seq"], frame["tool_use_id"]) == (10, "t3")


def test_the_events_route_is_not_filtered(env):
    key = seed_log(env, ENDED_LOG)

    assert [e["seq"] for e in env.events(key, subagent_detail="active")["events"]] == list(range(1, 10))


def test_the_sub_agent_route_brings_what_the_replay_left_out(env):
    key = seed_log(env, ENDED_LOG)

    def ask(**params):
        return env.client.get(f"/api/chat/sessions/{key}/subagent-events", params=params)

    page = ask(parent_tool_use_id="p").json()
    assert [e["seq"] for e in page["events"]] == [3, 5, 8, 9]
    assert page["events"][0] == {k: ENDED_LOG[2][k] for k in ("seq", "ts", "kind", "payload")}
    assert (page["last_seq"], page["has_more"]) == (9, False)
    assert [e["seq"] for e in ask(parent_tool_use_id="p", since=5).json()["events"]] == [8, 9]
    assert ask(parent_tool_use_id="ghost' OR 1=1").json() == {"events": [], "last_seq": 9, "has_more": False}


def test_the_sub_agent_route_never_answers_500(env):
    key = seed_log(env, ENDED_LOG)
    route = f"/api/chat/sessions/{key}/subagent-events"

    unknown = env.client.get("/api/chat/sessions/nope::claude::zzzzzz/subagent-events?parent_tool_use_id=p")
    assert unknown.status_code == 404 and unknown.json()["detail"]["code"] == "session_not_found"
    assert env.client.get(route).status_code == 422
    assert env.client.get(route, params={"parent_tool_use_id": "p", "since": -1}).status_code == 422
    assert env.client.get(route, params={"parent_tool_use_id": "p", "since": 10**30}).status_code == 422
    assert env.client.get(f"{route}?parent_tool_use_id=%ff%00&since={2**63 - 1}").json()["events"] == []


def test_the_sub_agent_route_says_when_there_is_more(env, monkeypatch):
    monkeypatch.setattr("app.chat.store.MAX_EVENTS_PAGE", 3)
    key = seed_log(env, ENDED_LOG)

    page = env.client.get(f"/api/chat/sessions/{key}/subagent-events", params={"parent_tool_use_id": "p"}).json()

    assert [e["seq"] for e in page["events"]] == [3, 5, 8] and page["has_more"] is True


def test_the_equivalence_fixture_is_what_the_server_leaves_out_and_brings_back(env):
    """The frontend reads the same file (chatEvents.replayEquivalence.test.js) to prove that the screen state of this
    filtered replay is the one of the whole log."""
    fixture = json.loads((Path(__file__).parent / "fixtures" / "chat_replay_equivalence.json").read_text("utf-8"))
    key = seed_log(env, fixture["events"])
    every_seq = [e["seq"] for e in fixture["events"]]

    whole, _ = replayed(env, key, "since=0")
    filtered, complete = replayed(env, key, "since=0&subagent_detail=active")

    assert [f["seq"] for f in whole] == every_seq
    assert filtered == [f for f in whole if f["seq"] not in fixture["omitted_seqs"]]
    assert [f["seq"] for f in filtered] == [seq for seq in every_seq if seq not in fixture["omitted_seqs"]]
    assert complete["last_seq"] == every_seq[-1]
    for parent, seqs in fixture["interior_seqs"].items():
        page = env.client.get(f"/api/chat/sessions/{key}/subagent-events", params={"parent_tool_use_id": parent}).json()
        assert page["events"] == [e for e in fixture["events"] if e["seq"] in seqs], parent


def test_the_equivalence_fixture_of_an_unflagged_nested_background_sub_agent(env):
    fixture = json.loads((Path(__file__).parent / "fixtures" / "chat_replay_equivalence.json").read_text("utf-8"))
    scenario = fixture["unflagged_nested_background"]
    key = seed_log(env, scenario["events"])

    filtered, _ = replayed(env, key, "since=0&subagent_detail=active")

    assert [f["seq"] for f in filtered] == [
        e["seq"] for e in scenario["events"] if e["seq"] not in scenario["omitted_seqs"]]
