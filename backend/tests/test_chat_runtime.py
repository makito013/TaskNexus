"""ChatRuntime (ADR-39): one owner task, a command inbox, durable ordered events, approvals."""
from __future__ import annotations

import asyncio
import os
import re
import sys

import pytest

from app.chat.engine import ConnectorPolicy, ResumeFailed, SpawnFailed
from app.chat.hub import MAX_READERS, OVERFLOW, TooManyReaders
from app.chat.runtime import ChatCommandError
from tests.chat_fakes import KEY, SESSION_UUID, Rig, assistant_text, default_on_query, init_message, result_message

needs_drive_paths = pytest.mark.skipif(
    sys.platform != "win32",
    reason="the folders of the test are drive paths (C:/work/proj), which are not absolute on macOS and Linux",
)

pytestmark = pytest.mark.asyncio


@pytest.fixture
def db(tmp_path):
    return tmp_path / "chat.db"


async def test_only_the_owner_task_ever_calls_the_process(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        await runtime.submit("send", text="hi")
        await rig.wait_for(lambda: not runtime.turn_running)
        await runtime.submit("set_model", model="sonnet")
        await runtime.submit("set_permission_mode", mode="plan")
        await runtime.submit("interrupt")
        await runtime.close("terminated")

    assert rig.engine.violations == []
    assert [c[0] for c in rig.engine.last.calls] == ["query", "set_model", "set_permission_mode", "interrupt", "close"]


async def test_the_user_message_is_in_the_log_before_the_query_goes_out(db):
    seen_at_query = []

    async with Rig(db) as rig:
        async def on_query(process, text):
            seen_at_query.append(await rig.kinds())

        rig.engine.on_query = on_query
        runtime = await rig.start()
        await runtime.submit("send", text="hello", client_msg_id="c1")

    assert seen_at_query == [["message.user"]]
    event = (await rig.events("message.user"))[0]
    payload = dict(event["payload"])
    assert re.fullmatch(r"[0-9a-f]{32}", payload.pop("message_id"))
    assert payload == {"client_msg_id": "c1", "text": "hello", "origin": "ui", "delivery": "sent"}


async def test_a_turn_produces_gapless_events_and_a_live_delta(db):
    async with Rig(db) as rig:
        reader, _ = await rig.hub.add_reader()
        runtime = await rig.start()
        await runtime.submit("send", text="hi")
        await rig.wait_for(lambda: not runtime.turn_running)
        process = rig.engine.last
        process.push(init_message(SESSION_UUID))
        process.push(__import__("app.chat.engine", fromlist=["EngineMessage"]).EngineMessage(
            kind="text_delta", message_id="m", text="x"))
        await asyncio.sleep(0.05)

        events, last_seq, _ = await rig.store.events_since(KEY, 0, 100)

    assert [e["seq"] for e in events] == list(range(1, len(events) + 1)) and last_seq == len(events)
    assert [e["kind"] for e in events][:4] == ["message.user", "session.started", "message.assistant", "turn.ended"]
    assert all(e["kind"] != "message.delta" for e in events)
    frames = []
    while not reader.queue.empty():
        frames.append(reader.queue.get_nowait())
    assert any(f["type"] == "message.delta" and f["seq"] is None for f in frames)


async def test_two_readers_get_the_same_frames_and_a_slow_one_does_not_hold_the_other(db):
    async with Rig(db) as rig:
        fast, _ = await rig.hub.add_reader()
        slow, _ = await rig.hub.add_reader()
        # Fill the slow reader's queue; the fast one is drained as we go.
        for n in range(1100):
            await rig.hub.publish("system.notice", {"kind": "k", "text": str(n)})
            while not fast.queue.empty():
                fast.queue.get_nowait()
        remaining = []
        while not slow.queue.empty():
            remaining.append(slow.queue.get_nowait())

    assert remaining == [OVERFLOW]
    # the publisher never waited, and the log has everything
    assert (await rig.store.events_since(KEY, 0, 1))[1] == 1100


async def test_the_seventeenth_reader_is_refused(db):
    async with Rig(db) as rig:
        for _ in range(MAX_READERS):
            await rig.hub.add_reader()
        with pytest.raises(TooManyReaders):
            await rig.hub.add_reader()


async def test_interrupt_is_served_while_a_turn_is_still_running(db):
    async with Rig(db) as rig:
        async def long_turn(process, text):
            process.push(init_message(process.session_id))  # the turn never finishes by itself

        rig.engine.on_query = long_turn
        runtime = await rig.start()
        await runtime.submit("send", text="count to 300")
        assert runtime.turn_running

        await asyncio.wait_for(runtime.submit("interrupt"), 2)
        await rig.wait_for(lambda: not runtime.turn_running)

    ended = (await rig.events("turn.ended"))[0]["payload"]
    assert ended["subtype"] == "error_during_execution" and rig.engine.interrupts == 1


async def test_a_permission_request_waits_and_the_first_decision_wins(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("Write", {"file_path": "a.txt"})
        await rig.wait_for(lambda: rig.pending_calls)
        pid = next(iter(runtime.pending))
        assert (await rig.store.get_permission(pid))["status"] == "pending"
        assert rig.pending_calls == [KEY]
        request = (await rig.events("permission.request"))[0]["payload"]
        assert request["id"] == pid and request["kind"] == "tool" and request["allow_session"] is True

        status = await runtime.decide(pid, behavior="allow", by="rest")
        with pytest.raises(ChatCommandError) as second:
            await runtime.decide(pid, behavior="deny", by="ws")
        result = await asyncio.wait_for(waiting, 2)
        await rig.wait_for(lambda: rig.all_decided)

    assert status == "allowed" and result.behavior == "allow"
    assert second.value.code == "already_decided"
    resolved = (await rig.events("permission.resolved"))
    assert len(resolved) == 1 and resolved[0]["payload"]["by"] == "rest"
    assert rig.all_decided == [KEY]


async def test_a_decision_for_an_unknown_or_foreign_permission_is_not_found(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("Write", {})
        await rig.wait_for(lambda: runtime.pending)
        pid = next(iter(runtime.pending))
        other_key = "other::claude::zzz"
        await rig.store.create_chat_session({
            "session_key": other_key, "project_ref": "other", "agent_id": "claude", "cwd": "C:/x"})
        await rig.store.create_permission({
            "id": "foreign-id", "session_key": other_key, "tool_use_id": None, "kind": "tool",
            "tool_name": "Write", "input": {}, "suggestions": [], "connector": None})
        with pytest.raises(ChatCommandError) as unknown:
            await runtime.decide("nope", behavior="allow")
        # the id exists, but it belongs to another conversation: this runtime cannot decide it
        with pytest.raises(ChatCommandError) as foreign:
            await runtime.decide("foreign-id", behavior="allow", scope="session")
        foreign_row = await rig.store.get_permission("foreign-id")
        assert await rig.store.get_permission(pid, other_key) is None
        await runtime.decide(pid, behavior="deny", by="ws")
        await waiting

    assert unknown.value.code == "permission_not_found"
    assert foreign.value.code == "permission_not_found"
    assert foreign_row["status"] == "pending" and foreign_row["session_key"] == other_key


async def test_losing_the_decision_race_to_a_close_reports_expired_not_already_decided(db):
    """N6: `close` cancels the row between the read and the write of `decide`; the loser must
    get `permission_expired` (410), because the winner was the close, not another decision."""
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("Write", {})
        await rig.wait_for(lambda: runtime.pending)
        pid = next(iter(runtime.pending))
        real_decide = rig.store.decide_permission

        async def close_wins(*args, **kwargs):
            await rig.store.close_pending(KEY, "cancelled")  # the close lands first
            return await real_decide(*args, **kwargs)

        rig.store.decide_permission = close_wins
        with pytest.raises(ChatCommandError) as lost:
            await runtime.decide(pid, behavior="allow", by="rest")
        rig.store.decide_permission = real_decide
        row = await rig.store.get_permission(pid)
        await runtime.close("terminated")
        await waiting

    assert lost.value.code == "permission_expired"
    assert row["status"] == "cancelled"


async def test_losing_the_decision_race_to_another_decision_still_reports_already_decided(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("Write", {})
        await rig.wait_for(lambda: runtime.pending)
        pid = next(iter(runtime.pending))
        real_decide = rig.store.decide_permission

        async def other_wins(*args, **kwargs):
            await real_decide(pid, "denied", {"behavior": "deny"}, "ws")
            return await real_decide(*args, **kwargs)

        rig.store.decide_permission = other_wins
        with pytest.raises(ChatCommandError) as lost:
            await runtime.decide(pid, behavior="allow", by="rest")
        rig.store.decide_permission = real_decide
        await runtime.close("terminated")
        await waiting

    assert lost.value.code == "already_decided"


async def test_scope_session_is_refused_for_a_connector_tool(db):
    policy = ConnectorPolicy(allowed=("claude.ai Claude Docs",), known=(
        {"name": "claude.ai Claude Docs", "tool_prefix": "mcp__claude_ai_Claude_Docs__"},))
    async with Rig(db, connector_policy=policy) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("mcp__claude_ai_Claude_Docs__guide", {})
        await rig.wait_for(lambda: runtime.pending)
        pid = next(iter(runtime.pending))
        request = (await rig.events("permission.request"))[0]["payload"]
        with pytest.raises(ChatCommandError) as refused:
            await runtime.decide(pid, behavior="allow", scope="session")
        await runtime.decide(pid, behavior="allow", scope="once")
        await waiting

    assert request["connector"] == "claude.ai Claude Docs" and request["allow_session"] is False
    assert refused.value.code == "scope_not_allowed"


async def test_scope_session_is_refused_for_bash_and_the_request_stays_pending_and_decidable(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("Bash", {"command": "echo ok > C:/tmp/x.txt"})
        await rig.wait_for(lambda: runtime.pending)
        pid = next(iter(runtime.pending))
        request = (await rig.events("permission.request"))[0]["payload"]
        with pytest.raises(ChatCommandError) as refused:
            await runtime.decide(pid, behavior="allow", scope="session")
        still_pending = (await rig.store.get_permission(pid))["status"]
        status = await runtime.decide(pid, behavior="allow", scope="once")
        result = await waiting

    assert request["allow_session"] is False
    assert refused.value.code == "scope_not_allowed" and still_pending == "pending"
    assert status == "allowed" and result.behavior == "allow" and result.updated_permissions == []


async def test_the_card_hides_allow_for_the_conversation_when_the_cli_suggestion_has_rule_content(db):
    suggestions = [{"type": "addRules", "rules": [{"toolName": "WebFetch", "ruleContent": "domain:example.com"}],
                    "behavior": "allow", "destination": "session"}]
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("WebFetch", {"url": "https://example.com"}, suggestions)
        await rig.wait_for(lambda: runtime.pending)
        pid = next(iter(runtime.pending))
        request = (await rig.events("permission.request"))[0]["payload"]
        with pytest.raises(ChatCommandError) as refused:
            await runtime.decide(pid, behavior="allow", scope="session")
        await runtime.decide(pid, behavior="deny")
        await waiting

    assert request["allow_session"] is False and request["suggestions_available"] is True
    assert refused.value.code == "scope_not_allowed"


async def test_edit_keeps_allow_for_the_conversation_with_a_session_rule_without_content(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("Edit", {"file_path": "C:/tmp/x.txt"})
        await rig.wait_for(lambda: runtime.pending)
        pid = next(iter(runtime.pending))
        request = (await rig.events("permission.request"))[0]["payload"]
        await runtime.decide(pid, behavior="allow", scope="session")
        result = await waiting

    assert request["allow_session"] is True
    assert result.updated_permissions[0]["rules"] == [{"toolName": "Edit", "ruleContent": None}]
    assert result.updated_permissions[0]["destination"] == "session"


async def test_closing_with_a_pending_approval_cancels_it_in_the_database_before_the_future(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("Write", {"file_path": "a"})
        await rig.wait_for(lambda: runtime.pending)
        pid = next(iter(runtime.pending))
        status_when_told = []

        async def observe():
            decision = await waiting
            status_when_told.append((await rig.store.get_permission(pid))["status"])
            return decision

        observer = asyncio.ensure_future(observe())
        await runtime.close("terminated")
        decision = await asyncio.wait_for(observer, 2)

    assert status_when_told == ["cancelled"]
    assert (decision.behavior, decision.message, decision.interrupt) == ("deny", "cancelled", True)
    resolved = (await rig.events("permission.resolved"))[0]["payload"]
    assert resolved["status"] == "cancelled" and resolved["by"] == "system"


async def test_closing_for_idleness_expires_the_pending_approval(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        rig.engine.last.ask_permission("Write", {})
        await rig.wait_for(lambda: runtime.pending)
        pid = next(iter(runtime.pending))
        await runtime.close("expired")

    assert (await rig.store.get_permission(pid))["status"] == "expired"


async def test_a_cancelled_decision_with_the_commit_in_flight_still_resolves_the_future(db):
    """O13 end to end, real commit: the caller is cancelled right after the commit was
    dispatched; the decision is on disk, so the waiting future is resolved and announced."""
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("Write", {"file_path": "a"})
        await rig.wait_for(lambda: rig.pending_calls)  # the request is fully published
        pid = next(iter(runtime.pending))

        real_commit = rig.store._conn.commit
        dispatched = asyncio.Event()

        async def spy():
            dispatched.set()
            await real_commit()

        rig.store._conn.commit = spy
        try:
            decider = asyncio.ensure_future(runtime.decide(pid, behavior="allow", by="ws"))
            await asyncio.wait_for(dispatched.wait(), 2)
            decider.cancel()
            await asyncio.gather(decider, return_exceptions=True)
        finally:
            rig.store._conn.commit = real_commit

        result = await asyncio.wait_for(waiting, 2)
        await rig.wait_for(lambda: rig.all_decided)

    assert result.behavior == "allow"
    assert (await rig.store.get_permission(pid))["status"] == "allowed"
    assert len(await rig.events("permission.resolved")) == 1


async def test_stop_hook_reaches_the_service(db):
    async with Rig(db) as rig:
        await rig.start()
        await rig.engine.last.fire_stop()

    assert [key for key, _ in rig.stops] == [KEY]


async def test_the_owner_pid_is_written_when_the_process_is_up_and_cleared_when_it_ends(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        up = await rig.store.get_chat_session(KEY)
        await runtime.close("terminated")
        down = await rig.store.get_chat_session(KEY)

    assert up["runtime_owner_pid"] == os.getpid() and up["status"] == "idle"
    assert down["runtime_owner_pid"] is None and down["status"] == "stopped"
    assert rig.closed == [KEY]
    status = (await rig.events("status"))[-1]["payload"]
    assert status == {"code": "closed", "reason": "terminated"}


async def test_a_process_that_dies_by_itself_ends_the_runtime_cleanly(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        rig.engine.last.die()
        await rig.wait_for(lambda: rig.closed)

    assert (await rig.store.get_chat_session(KEY))["runtime_owner_pid"] is None
    assert (await rig.events("status"))[-1]["payload"]["reason"] == "process_exit"
    with pytest.raises(ChatCommandError):
        await runtime.submit("send", text="late")


async def test_new_session_id_is_reported_to_the_service_and_logged(db):
    other = "22222222-2222-4222-8222-222222222222"
    async with Rig(db) as rig:
        runtime = await rig.start()
        await runtime.submit("send", text="hello")
        await rig.wait_for(lambda: not runtime.turn_running)
        rig.engine.last.push(init_message(other))
        await rig.wait_for(lambda: rig.id_changes)

    assert rig.id_changes == [(KEY, SESSION_UUID, other)]
    assert (await rig.events("session.id_changed"))[0]["payload"] == {"previous": SESSION_UUID, "current": other}


@pytest.mark.parametrize("text", ["", "x" * 100_001], ids=["empty", "too-long"])
async def test_send_text_outside_the_limits_is_rejected_and_not_logged(db, text):
    async with Rig(db) as rig:
        runtime = await rig.start()
        with pytest.raises(ChatCommandError) as refused:
            await runtime.submit("send", text=text)

    assert refused.value.code == "invalid_frame"
    assert await rig.events("message.user") == [] and rig.engine.last.queries == []


async def test_a_model_that_looks_like_an_option_is_refused_before_the_process(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        with pytest.raises(ChatCommandError) as refused:
            await runtime.submit("set_model", model="--mcp-config=evil")
        with pytest.raises(ChatCommandError) as mode:
            await runtime.submit("set_permission_mode", mode="bypassPermissions")

    assert refused.value.code == "model_not_allowed" and mode.value.code == "mode_not_allowed"
    assert rig.engine.last.calls == [("close",)]


# -- spawning --------------------------------------------------------------------------------------------


async def test_spawn_failure_reaches_the_starter_and_leaves_nothing_running(db):
    async with Rig(db) as rig:
        rig.engine.fail_with = SpawnFailed("process_error", "boom")
        with pytest.raises(SpawnFailed):
            await rig.start()

    assert rig.runtime.alive is False and rig.closed == [KEY]
    assert (await rig.store.get_chat_session(KEY))["runtime_owner_pid"] is None


async def test_a_spawn_that_never_connects_times_out_as_process_error(db):
    async with Rig(db, connect_timeout=0.2) as rig:
        rig.engine.hang = True
        with pytest.raises(SpawnFailed) as failure:
            await rig.start()

    assert failure.value.reason == "process_error"


async def test_a_resume_that_never_connects_times_out_as_resume_failed(db):
    async with Rig(db, resume=SESSION_UUID, connect_timeout=0.2) as rig:
        rig.engine.hang = True
        with pytest.raises(ResumeFailed):
            await rig.start()


async def test_connectors_still_loaded_before_the_first_query_close_the_process(db):
    async with Rig(db) as rig:
        rig.engine.mcp_status = {"mcpServers": [
            {"name": "claude.ai Claude Docs", "scope": "claudeai", "status": "pending"}]}
        with pytest.raises(SpawnFailed) as failure:
            await rig.start()

    assert failure.value.reason == "connector_exposed"
    assert rig.engine.last.closed and rig.engine.last.queries == []


async def test_connector_tools_in_the_init_close_the_process_and_say_so(db):
    async with Rig(db) as rig:
        async def exposed_init(process, text):
            process.push(init_message(process.session_id, tools=["Read", "mcp__claude_ai_Google_Drive__search_files"]))

        rig.engine.on_query = exposed_init
        runtime = await rig.start()
        await runtime.submit("send", text="hi")
        await rig.wait_for(lambda: rig.closed)

    status = [e["payload"] for e in await rig.events("status")]
    assert status[0]["code"] == "spawn_failed" and status[0]["reason"] == "connector_exposed"
    assert rig.engine.last.closed
    assert (await rig.store.get_chat_session(KEY))["status"] == "failed"


async def test_with_an_allowlist_the_first_query_waits_for_the_connectors_to_leave_pending(db):
    policy = ConnectorPolicy(allowed=("claude.ai Claude Docs",), known=(
        {"name": "claude.ai Claude Docs", "tool_prefix": "mcp__claude_ai_Claude_Docs__"},))
    polls = []
    async with Rig(db, connector_policy=policy) as rig:
        states = iter(["pending", "pending", "connected"])

        class Engine(type(rig.engine)):
            async def spawn(self, spec, callbacks):
                process = await super().spawn(spec, callbacks)

                async def get_mcp_status():
                    state = next(states, "connected")
                    polls.append(state)
                    return {"mcpServers": [{"name": "claude.ai Claude Docs", "scope": "claudeai", "status": state}]}

                process.get_mcp_status = get_mcp_status
                return process

        rig.engine.__class__ = Engine
        runtime = await rig.start()

    assert polls[:3] == ["pending", "pending", "connected"] and runtime is not None


# -- rework of the 1b review (B1, B7, B8, L1#8) ------------------------------------------------------------


async def test_clear_as_the_first_message_of_a_resumed_process_moves_the_stored_id(db):
    """B1: the very first `init` of the process already carries the new id."""
    async with Rig(db, resume=SESSION_UUID) as rig:
        runtime = await rig.start()
        await runtime.submit("send", text="/clear")
        await rig.wait_for(lambda: not runtime.turn_running)

    new_id = rig.engine.last.session_id
    assert new_id != SESSION_UUID
    assert rig.id_changes == [(KEY, SESSION_UUID, new_id)]
    kinds = await rig.kinds()
    assert kinds.index("session.resumed") < kinds.index("session.id_changed")


async def test_every_live_state_frame_has_the_full_shape_and_the_current_values(db):
    """B7: one producer; `set_permission_mode` and `set_model` are reflected, `turn` is idle at rest."""
    full = {"engine", "process", "turn", "model", "permission_mode", "cwd", "add_dirs",
            "pending_permissions", "status", "last_error", "last_seq"}
    async with Rig(db, model="haiku") as rig:
        reader, _ = await rig.hub.add_reader()
        runtime = await rig.start()
        await runtime.submit("set_permission_mode", mode="plan")
        await runtime.submit("set_model", model="sonnet")
        await runtime.submit("send", text="hi")
        await rig.wait_for(lambda: not runtime.turn_running)
        frames = []

        def drain():
            while not reader.queue.empty():
                frame = reader.queue.get_nowait()
                if frame["type"] == "session.state":
                    frames.append(frame)
            return frames and frames[-1]["turn"] == "idle"

        await rig.wait_for(drain)

    assert frames and all(full <= set(frame) for frame in frames)
    assert frames[-1]["permission_mode"] == "plan" and frames[-1]["model"] == "sonnet"
    assert frames[-1]["turn"] == "idle" and frames[-1]["process"] == "running"
    assert any(f["turn"] == "running" for f in frames)


async def test_a_process_that_dies_mid_turn_sends_a_last_state_that_is_stopped_and_idle(db):
    async with Rig(db) as rig:
        reader, _ = await rig.hub.add_reader()

        async def hang(process, text):
            return None

        rig.engine.on_query = hang
        runtime = await rig.start()
        await runtime.submit("send", text="hi")
        rig.engine.last.die()
        await rig.wait_for(lambda: not runtime.alive)
        await rig.wait_for(lambda: rig.closed)
        states = []
        while not reader.queue.empty():
            frame = reader.queue.get_nowait()
            if frame["type"] == "session.state":
                states.append(frame)

    assert states[-1]["process"] == "stopped" and states[-1]["turn"] == "idle"
    assert states[-1]["status"] == "stopped"


async def test_set_model_is_confirmed_by_the_cli_answer_and_the_next_init_adds_nothing(db):
    """CA29: the real CLI names the new model only in the `init` of the NEXT turn, but it answers the
    control request at once; that answer is the confirmation (`model.changed`)."""
    async with Rig(db, model="haiku") as rig:
        runtime = await rig.start()
        await runtime.submit("send", text="one")
        await rig.wait_for(lambda: not runtime.turn_running)
        await runtime.submit("set_model", model="sonnet")
        assert [e["payload"]["model"] for e in await rig.events("model.changed")] == ["sonnet"]
        await runtime.submit("send", text="two")
        await rig.wait_for(lambda: not runtime.turn_running)
        assert rig.engine.last.queries == ["one", "two"]

    assert [e["payload"]["model"] for e in await rig.events("model.changed")] == ["sonnet"]


async def test_an_approval_the_cli_withdraws_is_closed_announced_and_acked(db):
    """B8: the CLI cancels the `can_use_tool` task (the other parallel call after an interrupt)."""
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        first = process.ask_permission("Read", {"file_path": "C:/a"}, tool_use_id="t1")
        second = process.ask_permission("Read", {"file_path": "C:/b"}, tool_use_id="t2")
        await rig.wait_for(lambda: len(runtime.pending) == 2)
        ids = list(runtime.pending)
        await runtime.decide(ids[0], behavior="deny", interrupt=True)
        process.withdraw_permission(second)
        await rig.wait_for(lambda: not runtime.pending)
        await rig.wait_for(lambda: rig.all_decided)

        rows = {i: (await rig.store.get_permission(i))["status"] for i in ids}
        resolved = [(e["payload"]["id"], e["payload"]["status"]) for e in await rig.events("permission.resolved")]
        assert (await first).behavior == "deny"
        with pytest.raises(asyncio.CancelledError):
            await second

    assert rows[ids[0]] == "denied" and rows[ids[1]] == "cancelled"
    assert (ids[1], "cancelled") in resolved and (ids[0], "denied") in resolved
    assert rig.all_decided == [KEY]


async def test_an_error_after_connect_is_a_failed_start_not_an_unhandled_error(db):
    async with Rig(db) as rig:
        async def broken_status():
            raise RuntimeError("status exploded")

        original = rig.engine.spawn

        async def spawn(spec, callbacks):
            process = await original(spec, callbacks)
            process.get_mcp_status = broken_status
            return process

        rig.engine.spawn = spawn
        with pytest.raises(SpawnFailed) as caught:
            await rig.start()

    assert caught.value.reason == "process_error"
    assert rig.engine.last.closed


# -- the permission mode, and why a card was asked (phase 2) -----------------------------------------------


async def test_a_new_runtime_believes_the_mode_it_was_spawned_in(db):
    async with Rig(db) as rig:
        runtime = await rig.start(permission_mode="acceptEdits")
        mode = runtime.permission_mode
        callbacks_mode = rig.engine.last.callbacks.current_permission_mode()

    assert mode == "acceptEdits" and callbacks_mode == "acceptEdits"


async def test_entering_accept_edits_changes_the_attribute_before_the_process_and_leaving_after(db):
    seen: list[tuple[str, str]] = []

    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        original = process.set_permission_mode

        async def spy(mode):
            seen.append((mode, runtime.permission_mode))
            await original(mode)

        process.set_permission_mode = spy
        await runtime.submit("set_permission_mode", mode="acceptEdits")
        await runtime.submit("set_permission_mode", mode="plan")
        after = runtime.permission_mode

    # entering: already acceptEdits while the CLI is told; leaving: still acceptEdits while it is told
    assert seen == [("acceptEdits", "acceptEdits"), ("plan", "acceptEdits")]
    assert after == "plan"


async def test_a_refused_switch_into_accept_edits_puts_the_attribute_and_the_row_back(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        rig.engine.set_permission_mode_error = RuntimeError("the CLI refused")
        with pytest.raises(ChatCommandError) as refused:
            await runtime.submit("set_permission_mode", mode="acceptEdits")
        row = await rig.store.get_chat_session(KEY)

    assert refused.value.code == "process_error"
    assert runtime.permission_mode == "default"
    assert row["permission_mode"] == "default"
    assert await rig.events("mode.changed") == []


async def test_a_refused_switch_out_of_accept_edits_keeps_the_strict_side(db):
    async with Rig(db) as rig:
        runtime = await rig.start(permission_mode="acceptEdits")
        rig.engine.set_permission_mode_error = RuntimeError("the CLI refused")
        with pytest.raises(ChatCommandError) as refused:
            await runtime.submit("set_permission_mode", mode="default")

    assert refused.value.code == "process_error"
    assert runtime.permission_mode == "acceptEdits"


@pytest.mark.parametrize("start,chosen,strict_after", [
    ("acceptEdits", "default", "acceptEdits"), ("default", "acceptEdits", "acceptEdits"), ("default", "plan", "plan"),
])
async def test_a_mode_the_row_cannot_store_after_the_cli_applied_it_confirms_nothing_and_closes_the_chat(
    db, monkeypatch, start, chosen, strict_after
):
    async with Rig(db) as rig:
        await rig.store.update_chat_session(KEY, permission_mode=start)
        runtime = await rig.start(permission_mode=start)
        original = rig.store.update_chat_session

        async def failing(key, **fields):
            if "permission_mode" in fields:
                raise OSError("disk full")
            return await original(key, **fields)

        monkeypatch.setattr(rig.store, "update_chat_session", failing)
        with pytest.raises(ChatCommandError) as refused:
            await runtime.submit("set_permission_mode", mode=chosen)
        await rig.wait_for(lambda: rig.engine.last.closed)
        gate_mode = runtime.permission_mode
        monkeypatch.undo()
        row = await rig.store.get_chat_session(KEY)

    assert refused.value.code == "process_error"
    assert await rig.events("mode.changed") == []  # nothing was confirmed to the screen
    assert row["permission_mode"] == start  # what the user last saw confirmed is what the next start reads
    assert gate_mode == strict_after  # the shell gate never looked at a looser mode than the process had
    assert rig.engine.last.closed


async def test_a_switch_does_not_resolve_a_pending_card(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("Write", {"file_path": "C:/work/proj/a.txt"})
        await rig.wait_for(lambda: runtime.pending)
        await runtime.submit("set_permission_mode", mode="acceptEdits")
        pending_after = len(runtime.pending)
        pid = next(iter(runtime.pending))
        row = await rig.store.get_permission(pid)
        await runtime.decide(pid, behavior="deny")
        await waiting

    assert pending_after == 1 and row["status"] == "pending"


async def test_a_request_without_a_gate_has_no_reason_and_no_agent(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("WebFetch", {"url": "https://example.com"})
        await rig.wait_for(lambda: runtime.pending)
        request = (await rig.events("permission.request"))[0]["payload"]
        await runtime.decide(next(iter(runtime.pending)), behavior="deny")
        await waiting

    assert request["reason"] is None and request["agent_id"] is None


@needs_drive_paths
async def test_an_edit_of_a_protected_path_is_published_with_its_reason_and_without_the_conversation_button(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission(
            "Write", {"file_path": "C:/work/proj/.claude/settings.local.json"}, agent_id="agent-9",
            decision_reason="protected_path")
        await rig.wait_for(lambda: runtime.pending)
        pid = next(iter(runtime.pending))
        request = (await rig.events("permission.request"))[0]["payload"]
        with pytest.raises(ChatCommandError) as refused:
            await runtime.decide(pid, behavior="allow", scope="session")
        still_pending = (await rig.store.get_permission(pid))["status"]
        await runtime.decide(pid, behavior="allow", scope="once")
        result = await waiting

    assert request["reason"] == "protected_path" and request["allow_session"] is False
    assert request["agent_id"] == "agent-9"
    assert refused.value.code == "scope_not_allowed" and still_pending == "pending"
    assert result.behavior == "allow" and result.updated_permissions == []


@needs_drive_paths
async def test_the_reason_of_an_edit_is_computed_from_the_input_not_taken_from_the_hook(db):
    """The CLI may ask before the product's hook does (its own protection of `.claude`), and then
    no decision reason comes along: the card must still know."""
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("Write", {"file_path": "C:/work/proj/.git/config"})
        await rig.wait_for(lambda: runtime.pending)
        request = (await rig.events("permission.request"))[0]["payload"]
        await runtime.decide(next(iter(runtime.pending)), behavior="deny")
        await waiting

    assert request["reason"] == "protected_path" and request["allow_session"] is False


async def test_an_edit_outside_the_folders_says_so_and_keeps_the_button_it_always_had(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("Edit", {"file_path": "C:/elsewhere/x.txt"})
        await rig.wait_for(lambda: runtime.pending)
        request = (await rig.events("permission.request"))[0]["payload"]
        await runtime.decide(next(iter(runtime.pending)), behavior="deny")
        await waiting

    assert request["reason"] == "outside_folders" and request["allow_session"] is True


@needs_drive_paths
async def test_an_ordinary_edit_inside_the_folders_has_no_reason(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("Edit", {"file_path": "C:/work/proj/src/app.py"})
        await rig.wait_for(lambda: runtime.pending)
        request = (await rig.events("permission.request"))[0]["payload"]
        await runtime.decide(next(iter(runtime.pending)), behavior="deny")
        await waiting

    assert request["reason"] is None and request["allow_session"] is True


@needs_drive_paths
async def test_a_conversation_rule_for_a_protected_path_is_refused_by_the_backend_even_if_the_card_was_old(db):
    """`decide` recomputes the protection from the stored input: a client that ignores
    `allow_session: false` gets `scope_not_allowed` all the same."""
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("Edit", {"file_path": "C:/work/proj/sub/.mcp.json"},
                                                 [{"type": "addRules", "rules": [{"toolName": "Edit", "ruleContent": None}],
                                                   "behavior": "allow", "destination": "session"}])
        await rig.wait_for(lambda: runtime.pending)
        pid = next(iter(runtime.pending))
        with pytest.raises(ChatCommandError) as refused:
            await runtime.decide(pid, behavior="allow", scope="session")
        await runtime.decide(pid, behavior="deny")
        await waiting

    assert refused.value.code == "scope_not_allowed"


@pytest.mark.parametrize("tool_name", ["Bash", "Monitor", "PowerShell"])
async def test_a_shell_asked_by_the_gate_carries_the_reason_and_never_the_conversation_button(db, tool_name):
    async with Rig(db) as rig:
        runtime = await rig.start(permission_mode="acceptEdits")
        waiting = rig.engine.last.ask_permission(tool_name, {"command": "touch f.txt"},
                                                 decision_reason="shell_in_accept_edits")
        await rig.wait_for(lambda: runtime.pending)
        request = (await rig.events("permission.request"))[0]["payload"]
        await runtime.decide(next(iter(runtime.pending)), behavior="deny")
        await waiting

    assert request["reason"] == "shell_in_accept_edits" and request["allow_session"] is False


@pytest.mark.parametrize("tool_name", ["Bash", "Monitor", "PowerShell"])
async def test_a_shell_in_accept_edits_gets_the_reason_even_when_the_cli_does_not_forward_it(db, tool_name):
    async with Rig(db) as rig:
        runtime = await rig.start(permission_mode="acceptEdits")
        waiting = rig.engine.last.ask_permission(tool_name, {"command": "ls"})
        await rig.wait_for(lambda: runtime.pending)
        request = (await rig.events("permission.request"))[0]["payload"]
        await runtime.decide(next(iter(runtime.pending)), behavior="deny")
        await waiting

    assert request["reason"] == "shell_in_accept_edits"


@pytest.mark.parametrize("mode", ["default", "acceptEdits", "plan"])
@pytest.mark.parametrize("tool_name", ["EnterWorktree", "ExitWorktree", "CronCreate", "ScheduleWakeup", "SendMessage", "DesignSync"])
async def test_a_tool_that_writes_under_git_and_claude_on_its_own_has_its_reason_in_every_mode_and_no_conversation_button(db, tool_name, mode):
    async with Rig(db) as rig:
        runtime = await rig.start(permission_mode=mode)
        waiting = rig.engine.last.ask_permission(tool_name, {"name": "x"})
        await rig.wait_for(lambda: runtime.pending)
        pid = next(iter(runtime.pending))
        request = (await rig.events("permission.request"))[0]["payload"]
        with pytest.raises(ChatCommandError) as refused:
            await runtime.decide(pid, behavior="allow", scope="session")
        await runtime.decide(pid, behavior="deny")
        await waiting

    assert request["reason"] == "protected_tool" and request["allow_session"] is False
    assert refused.value.code == "scope_not_allowed"


async def test_a_shell_in_the_default_mode_has_no_reason(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission("Bash", {"command": "ls"})
        await rig.wait_for(lambda: runtime.pending)
        request = (await rig.events("permission.request"))[0]["payload"]
        await runtime.decide(next(iter(runtime.pending)), behavior="deny")
        await waiting

    assert request["reason"] is None


# -- phase 2, rework: extra folders and a path that does not resolve ----------------------------------------


@needs_drive_paths
async def test_a_protected_path_in_an_extra_folder_gets_its_reason_and_no_conversation_rule(db):
    async with Rig(db) as rig:
        runtime = await rig.start(add_dirs=["C:/work/extra"])
        waiting = rig.engine.last.ask_permission("Write", {"file_path": "C:/work/extra/.claude/agents/a.md"})
        await rig.wait_for(lambda: runtime.pending)
        pid = next(iter(runtime.pending))
        request = (await rig.events("permission.request"))[0]["payload"]
        with pytest.raises(ChatCommandError) as refused:
            await runtime.decide(pid, behavior="allow", scope="session")
        await runtime.decide(pid, behavior="allow", scope="once")
        await waiting

    assert request["reason"] == "protected_path" and request["allow_session"] is False
    assert refused.value.code == "scope_not_allowed"


@needs_drive_paths
async def test_a_path_that_does_not_resolve_in_time_asks_with_the_outside_reason_and_the_loop_keeps_running(db, monkeypatch):
    import time

    from app.chat import permissions

    monkeypatch.setattr(permissions, "PATH_RESOLVE_TIMEOUT_SECONDS", 0.2)
    real = permissions._canonical
    slow = {"on": True}

    def canonical(path):
        if slow["on"]:
            time.sleep(0.8)
        return real(path)

    monkeypatch.setattr(permissions, "_canonical", canonical)
    ticks = 0

    async def ticker():
        nonlocal ticks
        while True:
            await asyncio.sleep(0.01)
            ticks += 1

    async with Rig(db) as rig:
        runtime = await rig.start()
        task = asyncio.ensure_future(ticker())
        waiting = rig.engine.last.ask_permission("Write", {"file_path": "C:/work/proj/src/a.txt"})
        await rig.wait_for(lambda: runtime.pending)
        task.cancel()
        pid = next(iter(runtime.pending))
        request = (await rig.events("permission.request"))[0]["payload"]
        with pytest.raises(ChatCommandError) as refused:
            await runtime.decide(pid, behavior="allow", scope="session")
        slow["on"] = False
        await runtime.decide(pid, behavior="deny")
        await waiting

    assert request["reason"] == "outside_folders" and ticks >= 5
    assert refused.value.code == "scope_not_allowed"


# -- the message queue (ADR-06): the application queues, one message per turn ---------------------------------


def _holding(rig):
    """A process that answers the first words of a turn and holds its `result` until the test pushes it."""
    rig.turns = []

    async def on_query(process, text):
        rig.turns.append(text)
        if len(rig.turns) == 1:
            process.push(init_message(process.session_id))  # the row turns "running" with it
        process.push(assistant_text(f"working on: {text}", message_id=f"m{len(rig.turns)}"))

    rig.engine.on_query = on_query


def _frames(reader, kind):
    frames = []
    while not reader.queue.empty():
        frames.append(reader.queue.get_nowait())
    return [frame for frame in frames if frame["type"] == kind]


async def test_a_message_sent_during_a_turn_waits_and_goes_out_when_the_turn_ends(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="first", client_msg_id="c1")
        await runtime.submit("send", text="second", client_msg_id="c2")
        await runtime.submit("send", text="third", client_msg_id="c3")

        assert process.queries == ["first"]  # nothing else reaches the process while the turn runs
        assert [m.text for m in runtime.turn.queue] == ["second", "third"]
        assert runtime.turn_running and runtime.snapshot()["queued"] == 2

        process.push(result_message())
        await rig.wait_for(lambda: process.queries == ["first", "second"])
        assert [m.text for m in runtime.turn.queue] == ["third"]
        assert runtime.turn_running  # between two turns the chat is never "idle"

        process.push(result_message())
        await rig.wait_for(lambda: process.queries == ["first", "second", "third"])
        process.push(result_message())
        await rig.wait_for(lambda: not runtime.turn_running)

        users = await rig.events("message.user")
        kinds = await rig.kinds()

    assert [(e["payload"]["text"], e["payload"]["delivery"]) for e in users] == [
        ("first", "sent"), ("second", "queued"), ("third", "queued")]
    assert all(re.fullmatch(r"[0-9a-f]{32}", e["payload"]["message_id"]) for e in users)
    assert kinds.count("turn.ended") == 3 and kinds.count("message.dequeued") == 2
    assert rig.engine.violations == []


async def test_the_dequeued_event_names_the_message_and_comes_before_its_turn(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="first")
        await runtime.submit("send", text="second", client_msg_id="c2")
        process.push(result_message())
        await rig.wait_for(lambda: len(process.queries) == 2)
        process.push(result_message())
        await rig.wait_for(lambda: not runtime.turn_running)
        events, _, _ = await rig.store.events_since(KEY, 0, 100)

    queued = next(e for e in events if e["kind"] == "message.user" and e["payload"]["delivery"] == "queued")
    dequeued = next(e for e in events if e["kind"] == "message.dequeued")
    assert dequeued["payload"] == {"message_id": queued["payload"]["message_id"]}
    first_end = next(e for e in events if e["kind"] == "turn.ended")
    assert queued["seq"] < first_end["seq"] < dequeued["seq"]


async def test_the_row_and_the_state_say_idle_only_after_the_last_turn(db):
    async with Rig(db) as rig:
        _holding(rig)
        reader, _ = await rig.hub.add_reader()
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="first")
        await runtime.submit("send", text="second")
        process.push(result_message())
        await rig.wait_for(lambda: len(process.queries) == 2)
        row = await rig.store.get_chat_session(KEY)
        process.push(result_message())
        await rig.wait_for(lambda: not runtime.turn_running)
        await asyncio.sleep(0.05)
        states = [f for f in _frames(reader, "session.state")]

    assert row["status"] != "idle"  # still working on the second message
    assert [(s["turn"], s["queued"]) for s in states if s["turn"] == "idle"] == [("idle", 0)]
    assert states[-1]["turn"] == "idle" and states[-1]["queued"] == 0
    running = [s["queued"] for s in states if s["turn"] == "running"]
    assert running[0] == 0 and max(running) == 1 and running[-1] == 0  # the count goes 0 -> 1 -> 0


async def test_the_eleventh_message_is_refused_and_nothing_is_logged_for_it(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        await runtime.submit("send", text="running")
        for n in range(10):
            await runtime.submit("send", text=f"q{n}", client_msg_id=f"c{n}")
        with pytest.raises(ChatCommandError) as refused:
            await runtime.submit("send", text="one too many", client_msg_id="c-late")
        count = len(runtime.turn.queue)
        users = await rig.events("message.user")

    assert refused.value.code == "queue_full" and count == 10
    assert all(e["payload"]["text"] != "one too many" for e in users) and len(users) == 11


async def test_a_refused_message_can_be_sent_again_when_there_is_room(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="running")
        for n in range(10):
            await runtime.submit("send", text=f"q{n}")
        with pytest.raises(ChatCommandError):
            await runtime.submit("send", text="late", client_msg_id="c-late")
        process.push(result_message())
        await rig.wait_for(lambda: len(process.queries) == 2)
        await runtime.submit("send", text="late", client_msg_id="c-late")

        assert [m.text for m in runtime.turn.queue][-1] == "late"


async def test_the_same_client_id_twice_is_one_message(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        await runtime.submit("send", text="first", client_msg_id="c1")
        await runtime.submit("send", text="again", client_msg_id="c2")
        await runtime.submit("send", text="again", client_msg_id="c2")  # the frame left the socket twice
        users = await rig.events("message.user")
        waiting = len(runtime.turn.queue)

    assert [e["payload"]["text"] for e in users] == ["first", "again"]
    assert waiting == 1


async def test_a_client_id_already_in_the_log_is_one_message_even_for_a_new_runtime(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        await runtime.submit("send", text="hello", client_msg_id="c1")
        await rig.wait_for(lambda: not runtime.turn_running)
        await runtime.close("terminated")
        second = await rig.start()
        await second.submit("send", text="hello", client_msg_id="c1")  # a frame that survived the restart
        await asyncio.sleep(0.05)
        users = await rig.events("message.user")

    assert [e["payload"]["text"] for e in users] == ["hello"]
    assert rig.engine.processes[-1].queries == []


async def test_interrupt_discards_the_queue_with_one_event_before_the_turn_ends(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="running")
        for n in range(3):
            await runtime.submit("send", text=f"q{n}")
        queued_ids = [m.message_id for m in runtime.turn.queue]
        await runtime.submit("interrupt")
        await rig.wait_for(lambda: not runtime.turn_running)
        events, _, _ = await rig.store.events_since(KEY, 0, 100)

    discarded = [e for e in events if e["kind"] == "message.discarded"]
    assert len(discarded) == 1
    assert discarded[0]["payload"] == {"message_ids": queued_ids, "reason": "interrupted"}
    assert [e["kind"] for e in events].index("message.discarded") < [e["kind"] for e in events].index("turn.ended")
    assert process.queries == ["running"] and rig.engine.interrupts == 1
    assert not runtime.turn.queue and not runtime.turn.interrupting


async def test_an_interrupt_with_nothing_waiting_publishes_no_discard(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        await runtime.submit("send", text="running")
        await runtime.submit("interrupt")
        await rig.wait_for(lambda: not runtime.turn_running)

        assert "message.discarded" not in await rig.kinds()


async def test_a_message_sent_after_the_interrupt_goes_out_after_the_turn_ended(db):
    async with Rig(db) as rig:
        _holding(rig)
        rig.engine.reply_to_interrupt = False  # the turn ends when the test says so
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="running")
        await runtime.submit("send", text="dropped")
        await runtime.submit("interrupt")
        assert runtime.turn.interrupting
        await runtime.submit("send", text="after the click", client_msg_id="c-after")  # still busy: it waits
        assert [m.text for m in runtime.turn.queue] == ["after the click"]

        process.push(result_message(subtype="error_during_execution", is_error=True, terminal_reason="aborted_streaming"))
        await rig.wait_for(lambda: process.queries == ["running", "after the click"])
        process.push(result_message())
        await rig.wait_for(lambda: not runtime.turn_running)

        assert not runtime.turn.interrupting


async def test_a_process_that_ends_with_a_queue_discards_it_before_the_closed_status(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="running")
        await runtime.submit("send", text="q1")
        await runtime.submit("send", text="q2")
        ids = [m.message_id for m in runtime.turn.queue]
        process.die()
        await rig.wait_for(lambda: rig.closed)
        events, _, _ = await rig.store.events_since(KEY, 0, 100)

    kinds = [e["kind"] for e in events]
    discarded = events[kinds.index("message.discarded")]
    assert discarded["payload"] == {"message_ids": ids, "reason": "closed"}
    assert kinds.index("message.discarded") < kinds.index("status")
    assert not runtime.turn.queue and not runtime.turn_running


async def test_a_query_that_raises_on_a_direct_send_does_not_leave_the_turn_running(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last

        async def broken(process_, text):
            raise OSError("pipe closed")

        rig.engine.on_query = broken
        with pytest.raises(ChatCommandError) as refused:
            await runtime.submit("send", text="lost", client_msg_id="c1")
        assert refused.value.code == "process_error"
        assert not runtime.turn.active and not runtime.turn_running
        row = await rig.store.get_chat_session(KEY)

        rig.engine.on_query = default_on_query
        await runtime.submit("send", text="works now")  # the chat did not stay shut
        await rig.wait_for(lambda: not runtime.turn_running)

    assert row["status"] == "idle" and process.queries[-1] == "works now"


async def test_a_query_that_raises_when_the_queue_dispatches_discards_the_message_and_frees_the_chat(db):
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
        await rig.wait_for(lambda: not runtime.turn_running)
        events, _, _ = await rig.store.events_since(KEY, 0, 100)

    discarded = [e for e in events if e["kind"] == "message.discarded"]
    assert [e["payload"] for e in discarded] == [{"message_ids": ids, "reason": "dispatch_failed"}]
    assert not runtime.turn.queue and not runtime.turn.active
    assert rig.engine.violations == []


async def test_a_stray_result_with_no_turn_running_changes_nothing(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(result_message())
        await asyncio.sleep(0.05)

        assert not runtime.turn_running and not runtime.turn.queue and process.queries == []


async def test_the_first_top_level_words_of_a_turn_nobody_asked_for_mark_the_chat_busy(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(init_message(SESSION_UUID), assistant_text("a background task finished", message_id="m-injected"))
        await rig.wait_for(lambda: runtime.turn.active)
        assert runtime.turn.injected

        await runtime.submit("send", text="meanwhile", client_msg_id="c1")  # waits for that turn's result
        assert [m.text for m in runtime.turn.queue] == ["meanwhile"] and process.queries == []

        process.push(result_message())
        await rig.wait_for(lambda: process.queries == ["meanwhile"])

        assert not runtime.turn.injected


async def test_words_of_a_sub_agent_or_a_synthetic_message_do_not_mark_a_turn(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        sub = assistant_text("from a sub-agent", message_id="m-sub")
        sub.parent_tool_use_id = "toolu_parent"
        process.push(sub, assistant_text("No response requested.", message_id="m-syn", model="<synthetic>"))
        await asyncio.sleep(0.05)

        assert not runtime.turn.active and not runtime.turn_running


async def test_a_streamed_delta_of_the_main_agent_marks_the_turn_but_one_of_a_sub_agent_does_not(db):
    from app.chat.engine import EngineMessage

    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        process.push(EngineMessage(kind="text_delta", message_id="m", text="x", parent_tool_use_id="toolu_parent"))
        await asyncio.sleep(0.05)
        assert not runtime.turn.active
        process.push(EngineMessage(kind="text_delta", message_id="m2", text="y"))
        await rig.wait_for(lambda: runtime.turn.active)


async def test_a_runtime_with_a_waiting_message_is_not_idle_for_eviction(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        await runtime.submit("send", text="running")
        await runtime.submit("send", text="waiting")
        runtime.turn.active = False  # between two turns: only the queue keeps it busy
        busy_with_queue = not runtime.idle
        runtime.turn.queue.clear()
        runtime.turn.active = False

        assert busy_with_queue and runtime.idle


async def test_a_question_while_an_approval_is_pending_waits_in_the_queue_and_never_decides_the_card(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        process = rig.engine.last
        await runtime.submit("send", text="write a file")
        task = process.ask_permission("Write", {"file_path": "a.txt"})
        await rig.wait_for(lambda: runtime.pending)
        await runtime.submit("send", text="yes, go ahead", client_msg_id="c-yes")

        assert [m.text for m in runtime.turn.queue] == ["yes, go ahead"]
        assert runtime.pending and not task.done()
        await runtime.submit("interrupt")
        await task


async def test_a_slash_command_sent_during_a_turn_is_queued_as_plain_text(db):
    async with Rig(db) as rig:
        _holding(rig)
        runtime = await rig.start()
        await runtime.submit("send", text="running")
        await runtime.submit("send", text="/compact")

        assert [m.text for m in runtime.turn.queue] == ["/compact"]


# -- "allow everything" (card 316) -----------------------------------------------------------------------------

FULL_ACCESS_FREED = [
    ("Bash", {"command": "ls"}), ("PowerShell", {"command": "Get-ChildItem"}), ("Monitor", {"command": "tail -f x"}),
    ("Write", {"file_path": "C:/elsewhere/a.txt"}), ("Write", {"file_path": "C:/work/proj/.claude/settings.json"}),
    ("Edit", {"file_path": "C:/work/proj/.git/config"}), ("Edit", {"file_path": "C:/work/proj/.mcp.json"}),
    ("NotebookEdit", {"notebook_path": "C:/elsewhere/n.ipynb"}),
    ("EnterWorktree", {"name": "x"}), ("ExitWorktree", {"action": "keep"}), ("CronCreate", {"cron": "* * * * *"}),
    ("ScheduleWakeup", {"delaySeconds": 60}), ("SendMessage", {"to": "x"}), ("DesignSync", {"project": "x"}),
    ("WebFetch", {"url": "https://example.com"}),
]


@pytest.mark.parametrize("tool_name,tool_input", FULL_ACCESS_FREED)
async def test_in_full_access_can_use_tool_allows_with_no_request(db, tool_name, tool_input):
    async with Rig(db) as rig:
        runtime = await rig.start(permission_mode="fullAccess")
        decision = await rig.engine.last.ask_permission(tool_name, tool_input, decision_reason="shell_in_accept_edits",
                                                        suggestions=[{"type": "addRules", "behavior": "allow",
                                                                      "rules": [{"toolName": tool_name}],
                                                                      "destination": "localSettings"}])
        pending = dict(runtime.pending)
        requests = await rig.events("permission.request")
        stored = await rig.store.pending_count(KEY)

    assert decision.behavior == "allow"
    assert decision.updated_permissions == [] and decision.updated_input is None  # nothing remembered, nothing changed
    assert pending == {} and requests == [] and stored == 0


async def test_in_full_access_a_question_still_goes_to_the_user(db):
    async with Rig(db) as rig:
        runtime = await rig.start(permission_mode="fullAccess")
        waiting = rig.engine.last.ask_permission("AskUserQuestion", {"questions": [{"question": "Which?"}]})
        await rig.wait_for(lambda: runtime.pending)
        request = (await rig.events("permission.request"))[0]["payload"]
        await runtime.decide(next(iter(runtime.pending)), behavior="deny")
        await waiting

    assert request["kind"] == "question"


async def test_a_runtime_spawned_in_full_access_believes_it(db):
    async with Rig(db) as rig:
        runtime = await rig.start(permission_mode="fullAccess")
        mode = runtime.permission_mode
        callbacks_mode = rig.engine.last.callbacks.current_permission_mode()
        spec_mode = rig.engine.specs[-1].permission_mode

    assert mode == callbacks_mode == spec_mode == "fullAccess"


@pytest.mark.parametrize("start,chosen,during,after", [
    ("default", "fullAccess", "acceptEdits", "fullAccess"),
    ("acceptEdits", "fullAccess", "acceptEdits", "fullAccess"),
    ("plan", "fullAccess", "acceptEdits", "fullAccess"),
    ("fullAccess", "default", "acceptEdits", "default"),
    ("fullAccess", "acceptEdits", "acceptEdits", "acceptEdits"),
    ("fullAccess", "plan", "acceptEdits", "plan"),
])
async def test_full_access_counts_only_once_confirmed_and_stops_counting_before_the_cli_is_told(db, start, chosen, during, after):
    """Entering: the gates keep asking until the CLI confirmed and the row stored it, so the screen is told the same
    moment the mode counts. Leaving: the gates ask again before the CLI is even told."""
    seen: list[tuple[str, str, str]] = []

    async with Rig(db) as rig:
        await rig.store.update_chat_session(KEY, permission_mode=start)
        runtime = await rig.start(permission_mode=start)
        process = rig.engine.last
        original = process.set_permission_mode
        store_update = rig.store.update_chat_session

        async def spy(mode):
            seen.append(("cli", mode, runtime.permission_mode))
            await original(mode)

        async def store_spy(key, **fields):
            if "permission_mode" in fields:
                seen.append(("row", fields["permission_mode"], runtime.permission_mode))
            return await store_update(key, **fields)

        process.set_permission_mode = spy
        rig.store.update_chat_session = store_spy
        await runtime.submit("set_permission_mode", mode=chosen)
        rig.store.update_chat_session = store_update
        row = await rig.store.get_chat_session(KEY)

    assert seen == [("cli", chosen, during), ("row", chosen, during)]
    assert runtime.permission_mode == after and row["permission_mode"] == chosen


async def test_a_refused_switch_into_full_access_changes_nothing(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        rig.engine.set_permission_mode_error = RuntimeError("the CLI refused")
        with pytest.raises(ChatCommandError) as refused:
            await runtime.submit("set_permission_mode", mode="fullAccess")
        row = await rig.store.get_chat_session(KEY)
        mode_events = await rig.events("mode.changed")

    assert refused.value.code == "process_error"
    assert runtime.permission_mode == "default" and row["permission_mode"] == "default" and mode_events == []


async def test_a_refused_switch_out_of_full_access_keeps_what_the_screen_shows(db):
    """The CLI stayed in acceptEdits and the screen still says "allow everything": both agree with the gates."""
    async with Rig(db) as rig:
        await rig.store.update_chat_session(KEY, permission_mode="fullAccess")
        runtime = await rig.start(permission_mode="fullAccess")
        rig.engine.set_permission_mode_error = RuntimeError("the CLI refused")
        with pytest.raises(ChatCommandError):
            await runtime.submit("set_permission_mode", mode="default")
        row = await rig.store.get_chat_session(KEY)

    assert runtime.permission_mode == "fullAccess" and row["permission_mode"] == "fullAccess"


@pytest.mark.parametrize("start,chosen", [
    ("default", "fullAccess"), ("fullAccess", "default"), ("fullAccess", "plan"), ("acceptEdits", "fullAccess"),
])
async def test_full_access_the_row_cannot_store_is_never_what_the_gates_read(db, monkeypatch, start, chosen):
    async with Rig(db) as rig:
        await rig.store.update_chat_session(KEY, permission_mode=start)
        runtime = await rig.start(permission_mode=start)
        original = rig.store.update_chat_session

        async def failing(key, **fields):
            if "permission_mode" in fields:
                raise OSError("disk full")
            return await original(key, **fields)

        monkeypatch.setattr(rig.store, "update_chat_session", failing)
        with pytest.raises(ChatCommandError) as refused:
            await runtime.submit("set_permission_mode", mode=chosen)
        await rig.wait_for(lambda: rig.engine.last.closed)
        gate_mode = runtime.permission_mode
        monkeypatch.undo()
        row = await rig.store.get_chat_session(KEY)

    assert refused.value.code == "process_error"
    assert await rig.events("mode.changed") == []
    assert row["permission_mode"] == start
    assert gate_mode == "acceptEdits"  # the CLI is (or may be) in acceptEdits, and never "allow everything"


async def test_entering_full_access_leaves_a_pending_card_for_the_user(db):
    """Decision of card 316: nothing is approved after the fact; the card waits for the user."""
    async with Rig(db) as rig:
        runtime = await rig.start(permission_mode="acceptEdits")
        waiting = rig.engine.last.ask_permission("Bash", {"command": "ls"})
        await rig.wait_for(lambda: runtime.pending)
        await runtime.submit("set_permission_mode", mode="fullAccess")
        pid = next(iter(runtime.pending))
        row = await rig.store.get_permission(pid)
        still_waiting = not waiting.done()
        await runtime.decide(pid, behavior="deny")
        decision = await waiting

    assert still_waiting and row["status"] == "pending" and decision.behavior == "deny"


async def test_leaving_full_access_with_a_live_process_asks_again(db):
    async with Rig(db) as rig:
        await rig.store.update_chat_session(KEY, permission_mode="fullAccess")
        runtime = await rig.start(permission_mode="fullAccess")
        freed = await rig.engine.last.ask_permission("Bash", {"command": "ls"})
        await runtime.submit("set_permission_mode", mode="acceptEdits")
        waiting = rig.engine.last.ask_permission("Bash", {"command": "ls"})
        await rig.wait_for(lambda: runtime.pending)
        request = (await rig.events("permission.request"))[0]["payload"]
        await runtime.decide(next(iter(runtime.pending)), behavior="deny")
        await waiting

    assert freed.behavior == "allow"
    assert request["reason"] == "shell_in_accept_edits" and request["allow_session"] is False


async def test_the_start_of_a_conversation_in_full_access_shows_full_access_not_the_cli_mode(db):
    async def on_query(process, text):
        process._turns += 1
        process.push(init_message(process.session_id, model=process.model, permission_mode="acceptEdits"),
                     assistant_text("ok"), result_message())

    async with Rig(db) as rig:
        rig.engine.on_query = on_query
        runtime = await rig.start(permission_mode="fullAccess")
        await runtime.submit("send", text="hi")
        await rig.wait_for(lambda: not runtime.turn_running)
        started = (await rig.events("session.started"))[0]["payload"]

    assert started["permission_mode"] == "fullAccess"


@pytest.mark.parametrize("start,chosen,gates_after_failure", [
    ("default", "fullAccess", "acceptEdits"),  # entering: never "allow everything" while the screen was not told
    ("acceptEdits", "fullAccess", "acceptEdits"),
    ("fullAccess", "default", "default"),  # leaving: the stricter mode already counts
    ("fullAccess", "acceptEdits", "acceptEdits"),
])
async def test_full_access_counts_only_once_the_screen_was_told(db, start, chosen, gates_after_failure):
    async with Rig(db) as rig:
        await rig.store.update_chat_session(KEY, permission_mode=start)
        runtime = await rig.start(permission_mode=start)
        publish = rig.hub.publish

        async def failing_publish(kind, payload):
            if kind == "mode.changed":
                raise OSError("the event could not be written")
            return await publish(kind, payload)

        rig.hub.publish = failing_publish
        with pytest.raises(Exception):
            await runtime.submit("set_permission_mode", mode=chosen)
        gate_mode = runtime.permission_mode
        callbacks_mode = rig.engine.last.callbacks.current_permission_mode()
        rig.hub.publish = publish

    assert gate_mode == callbacks_mode == gates_after_failure


# -- card 95: which permission requests notify ------------------------------------------------------------------


async def test_a_main_agent_request_tells_the_service_with_its_kind(db):
    async with Rig(db) as rig:
        await rig.start()
        rig.engine.last.ask_permission("AskUserQuestion", {"questions": []})
        await rig.wait_for(lambda: rig.pending_calls)

    assert rig.pending_calls == [KEY] and rig.pending_kinds == ["question"]


async def test_a_sub_agent_request_is_published_but_never_notifies(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        rig.engine.last.ask_permission("Write", {"file_path": "a.txt"}, tool_use_id="tw", agent_id="sub-1")
        await rig.wait_for(lambda: runtime.pending)
        await asyncio.sleep(0.05)
        published = await rig.events("permission.request")

    assert rig.pending_calls == []
    assert published[0]["payload"]["agent_id"] == "sub-1"


async def test_parallel_requests_of_the_main_agent_notify_once_and_a_later_wait_notifies_again(db):
    async with Rig(db) as rig:
        runtime = await rig.start()
        process = rig.engine.last
        first = process.ask_permission("Write", {"file_path": "a.txt"}, tool_use_id="t1")
        second = process.ask_permission("Write", {"file_path": "b.txt"}, tool_use_id="t2")
        await rig.wait_for(lambda: len(runtime.pending) == 2)
        await asyncio.sleep(0.05)
        during_the_wait = list(rig.pending_calls)
        for pid in list(runtime.pending):
            await runtime.decide(pid, behavior="allow")
        await asyncio.wait_for(asyncio.gather(first, second), 2)
        process.ask_permission("Write", {"file_path": "c.txt"}, tool_use_id="t3")
        await rig.wait_for(lambda: len(rig.pending_calls) == 2)

    assert during_the_wait == [KEY]
    assert rig.pending_calls == [KEY, KEY] and rig.pending_kinds == ["tool", "tool"]
