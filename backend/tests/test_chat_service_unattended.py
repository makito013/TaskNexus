"""`ChatService` and the automation chat (ADR-AUT-01, contract C2): created only by `create_unattended`, refused
on every client command while the run is active (`automation_running`), never marking attention, and back to a
plain `default` chat after `end_unattended`. Real app, scripted engine."""
from __future__ import annotations

import json
from functools import partial
from unittest.mock import AsyncMock

import pytest

from app.chat.engine import UnattendedPolicy
from app.chat.errors import ChatError
from tests.chat_fakes import result_message
from tests.test_chat_endpoints import PROJECT, env, wait_until  # noqa: F401  (fixture)
from tests.test_chat_ws import open_ws, read_until


class Observer:
    def __init__(self):
        self.settled, self.live, self.closed = [], [], []

    def on_settled(self, summary):
        self.settled.append(summary)

    def on_live_event(self, kind, payload):
        self.live.append((kind, payload))

    def on_closed(self, reason):
        self.closed.append(reason)


def _create(env, mode="tool_list", tools=("Read",), first_message="run the automation", observer=None,
            run_id="run-1"):
    observer = observer or Observer()
    policy = UnattendedPolicy(mode=mode, allowed_tools=tuple(tools), run_id=run_id)
    key = env.client.portal.call(partial(
        env.main.chat_service.create_unattended, project_ref=PROJECT, agent_id="claude", model=None,
        policy=policy, run_id=run_id, first_message=first_message, observer=observer,
    ))
    return key, observer


def _row(env, key):
    rows = env.sql("SELECT origin, automation_run_id, unattended_policy, permission_mode FROM chat_sessions "
                   "WHERE session_key = ?", (key,))
    return rows[0] if rows else None


def _call(env, fn, *args):
    return env.client.portal.call(fn, *args)


def _code(fn):
    with pytest.raises(ChatError) as raised:
        fn()
    return raised.value.code


# -- creation -------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("mode,cli_mode", [("tool_list", "default"), ("approve_all", "acceptEdits")])
def test_create_unattended_stores_the_policy_and_starts_the_first_turn_in_line(env, mode, cli_mode):
    key, observer = _create(env, mode=mode, tools=("Read", "Agent"))

    origin, run_id, policy, permission_mode = _row(env, key)
    assert (origin, run_id, permission_mode) == ("automation", "run-1", cli_mode)
    assert json.loads(policy) == {"mode": mode, "allowed_tools": ["Read", "Agent"], "run_id": "run-1"}
    spec = env.engine.specs[-1]
    assert spec.unattended == UnattendedPolicy(mode=mode, allowed_tools=("Read", "Agent"), run_id="run-1")
    assert spec.permission_mode == cli_mode
    # An automation notifies nothing, so it is not taught the keep-running marker (card 95).
    assert spec.system_prompt_append is None
    assert env.engine.last.queries == ["run the automation"]  # sent before create_unattended returned
    wait_until(lambda: observer.settled)
    assert observer.settled[0]["is_error"] is False


def test_the_rest_create_still_refuses_full_access(env):
    """CA01 regression: the chat REST create never takes `fullAccess`, nor an automation policy."""
    response = env.client.post("/api/chat/sessions", json={
        "project_ref": PROJECT, "agent_id": "claude", "permission_mode": "fullAccess"})
    assert response.status_code == 422 and response.json()["detail"]["code"] == "mode_not_allowed"
    for mode in ("tool_list", "approve_all"):
        response = env.client.post("/api/chat/sessions", json={
            "project_ref": PROJECT, "agent_id": "claude", "permission_mode": mode})
        assert response.status_code == 422 and response.json()["detail"]["code"] == "mode_not_allowed"


def test_capacity_is_reported_as_its_own_code_and_leaves_no_policy_behind(env):
    env.main.chat_service.manager.max_processes = 0
    code = _code(lambda: _create(env))
    assert code == "capacity_exceeded"
    # Phase C decision (2) of the review of phase B: a try that never started (the runner queues it again) leaves no
    # conversation behind, so a retry never adds a failed chat to the lists.
    assert env.sql("SELECT session_key FROM chat_sessions WHERE origin = 'automation'") == []


def test_a_first_message_that_fails_leaves_no_policy_behind(env):
    async def broken(process, text):
        raise RuntimeError("the CLI refused the query")

    env.engine.on_query = broken
    with pytest.raises(ChatError):
        _create(env)
    rows = env.sql("SELECT unattended_policy, permission_mode FROM chat_sessions WHERE origin = 'automation'")
    assert rows == [(None, "default")]


def test_a_ui_command_is_never_the_first_message(env):
    assert _code(lambda: _create(env, first_message="/model opus")) == "invalid_frame"


# -- refusals while the run is active ----------------------------------------------------------------------------


def test_every_client_command_is_refused_with_automation_running(env):
    key, _ = _create(env)
    service = env.main.chat_service
    wait_until(lambda: "turn.ended" in env.kinds(key))

    assert _code(lambda: _call(env, service.send, key, "hello")) == "automation_running"
    assert _code(lambda: _call(env, service.set_permission_mode, key, "fullAccess")) == "automation_running"
    assert _code(lambda: _call(env, service.set_permission_mode, key, "default")) == "automation_running"
    assert _code(lambda: _call(env, service.interrupt, key)) == "automation_running"
    assert _code(lambda: _call(env, service.close, key)) == "automation_running"
    assert _code(lambda: _call(env, service.switch_engine, key, "pty", True)) == "automation_running"
    # A permission row of this chat (it never gets one; made by hand to prove the refusal).
    _call(env, env.main.chat_service.chat_store.create_permission, {
        "id": "perm-1", "session_key": key, "tool_use_id": "t", "kind": "tool", "tool_name": "Bash",
        "input": {}, "suggestions": [], "connector": None})
    assert _code(lambda: _call(env, partial(service.decide, "perm-1", behavior="allow"))) == "automation_running"

    assert _row(env, key)[3] == "default"
    assert env.engine.last.queries == ["run the automation"]


def test_the_refusals_reach_rest_as_409(env):
    key, _ = _create(env)
    for url, body in [(f"/api/chat/sessions/{key}/close", None),
                      (f"/api/chat/sessions/{key}/switch-engine", {"engine": "pty", "confirm": True})]:
        response = env.client.post(url, json=body)
        assert response.status_code == 409, url
        assert response.json()["detail"]["code"] == "automation_running"


def test_the_v2_terminate_and_reset_routes_are_refused_while_the_run_is_active(env):
    key, _ = _create(env)
    wait_until(lambda: "turn.ended" in env.kinds(key))

    for action in ("terminate", "reset"):
        response = env.client.post(f"/api/sessions/{key}/{action}")
        assert response.status_code == 409, (action, response.text)
        assert response.json()["detail"]["code"] == "automation_running"


def test_the_refusals_reach_the_socket_as_command_rejected(env):
    key, _ = _create(env)
    wait_until(lambda: "turn.ended" in env.kinds(key))
    with open_ws(env, key, since=env.events(key)["last_seq"]) as ws:
        read_until(ws, "replay.complete")
        for frame in ({"type": "set_permission_mode", "mode": "fullAccess"}, {"type": "send", "text": "hi"},
                      {"type": "interrupt"}):
            ws.send_json({**frame, "request_id": frame["type"]})
            rejected = read_until(ws, "command.rejected")[-1]
            assert (rejected["code"], rejected["request_id"]) == ("automation_running", frame["type"])


def test_open_never_spawns_nor_resumes_during_the_run(env):
    key, observer = _create(env)
    wait_until(lambda: "turn.ended" in env.kinds(key))
    spawns = env.engine.spawns
    live = env.client.post(f"/api/chat/sessions/{key}/open")
    env.client.portal.call(env.engine.last.die)  # on the app's loop: the fake's queue is not thread-safe
    wait_until(lambda: observer.closed)
    after_crash = env.client.post(f"/api/chat/sessions/{key}/open")

    assert live.status_code == 200 and live.json() == {"status": "idle"}
    assert after_crash.status_code == 200 and after_crash.json()["status"] in ("idle", "failed")
    assert env.engine.spawns == spawns
    assert observer.closed == ["process_exit"]


def test_a_resume_of_the_row_stays_bound_to_its_policy(env):
    key, _ = _create(env, mode="tool_list")
    wait_until(lambda: "turn.ended" in env.kinds(key))
    env.client.portal.call(env.engine.last.die)
    wait_until(lambda: env.main.chat_service.manager.get(key) is None)
    conn_update = "UPDATE chat_sessions SET permission_mode = 'fullAccess' WHERE session_key = ?"
    import sqlite3
    with sqlite3.connect(env.db) as conn:
        conn.execute(conn_update, (key,))
    _call(env, env.main.chat_service.ensure_runtime, key)
    spec = env.engine.specs[-1]
    assert spec.unattended is not None and spec.unattended.mode == "tool_list"
    assert spec.permission_mode == "default"


# -- the end of the run ----------------------------------------------------------------------------------------


def test_end_unattended_frees_the_chat_and_is_idempotent(env):
    key, observer = _create(env, mode="approve_all")
    wait_until(lambda: observer.settled)
    service = env.main.chat_service
    _call(env, service.end_unattended, key, "succeeded")
    _call(env, service.end_unattended, key, "succeeded")

    origin, run_id, policy, mode = _row(env, key)
    assert (origin, run_id, policy, mode) == ("automation", "run-1", None, "default")
    assert service.manager.get(key) is None
    assert observer.closed == []  # the observer was removed before the close
    # A plain chat from now on, with cards: the client commands work again.
    _call(env, service.set_permission_mode, key, "acceptEdits")
    assert _row(env, key)[3] == "acceptEdits"
    _call(env, service.send, key, "a human follow-up")
    assert env.engine.specs[-1].unattended is None


def test_end_unattended_of_an_unknown_key_does_nothing(env):
    _call(env, env.main.chat_service.end_unattended, "nope::claude::zzzzzz", "succeeded")


def test_boot_reconciliation_clears_policies_left_by_a_previous_run(env):
    key, observer = _create(env)
    wait_until(lambda: observer.settled)
    import sqlite3
    with sqlite3.connect(env.db) as conn:
        conn.execute("UPDATE chat_sessions SET unattended_policy = ?, permission_mode = 'acceptEdits' "
                     "WHERE session_key = ?", (json.dumps({"mode": "approve_all", "allowed_tools": [],
                                                           "run_id": "run-1"}), key))
    _call(env, env.main.chat_service.manager.close, key, "shutdown")
    result = _call(env, env.main.chat_service.reconcile_on_boot)
    assert result["unattended_cleared"] == 1
    assert _row(env, key)[2:] == (None, "default")


# -- attention and push -------------------------------------------------------------------------------------------


def test_the_stop_of_an_automation_chat_marks_nothing_and_a_plain_chat_marks(env):
    """CA19."""
    service = env.main.chat_service
    service.mark_needs_attention = AsyncMock()
    service.dispatch_push = AsyncMock()
    key, observer = _create(env)
    wait_until(lambda: observer.settled)
    _call(env, service.on_stop, key, {})
    assert service.mark_needs_attention.await_count == 0 and service.dispatch_push.await_count == 0

    _call(env, service.end_unattended, key, "succeeded")
    _call(env, service.on_stop, key, {})
    assert service.mark_needs_attention.await_count == 1 and service.dispatch_push.await_count == 1


# -- what the lists and the state say -----------------------------------------------------------------------------


def test_lists_and_state_carry_the_run_and_the_policy_mode(env):
    key, observer = _create(env, mode="approve_all")
    plain = env.create()
    wait_until(lambda: observer.settled)

    listed = {s["session_key"]: s for s in env.sessions()}
    assert listed[key]["automation_run_id"] == "run-1"
    assert listed[key]["unattended"] == {"mode": "approve_all"}
    assert listed[plain]["automation_run_id"] is None and listed[plain]["unattended"] is None
    state = _call(env, env.main.chat_service.state_payload, key)
    assert state["automation_run_id"] == "run-1" and state["unattended"] == {"mode": "approve_all"}

    _call(env, env.main.chat_service.end_unattended, key, "succeeded")
    state = _call(env, env.main.chat_service.state_payload, key)
    assert state["automation_run_id"] == "run-1" and state["unattended"] is None


# -- the observer --------------------------------------------------------------------------------------------------


def test_the_observer_hears_settled_and_the_live_rate_limit(env):
    from app.chat.engine import EngineMessage

    key, observer = _create(env)
    wait_until(lambda: observer.settled)
    data = {"rate_limit_info": {"status": "rejected", "resets_at": 1765300000}}
    env.client.portal.call(env.engine.last.push, EngineMessage(kind="rate_limit", data=data))
    wait_until(lambda: observer.live)
    assert observer.live == [("rate_limit", {"detail": data})]
    assert len(observer.settled) == 1


def test_a_settled_run_with_a_denial_reports_it(env):
    async def denied_turn(process, text):
        process.push(result_message(permission_denials=[{"tool_name": "Bash", "tool_use_id": "t",
                                                         "tool_input": {"command": "x"}}]))

    env.engine.on_query = denied_turn
    key, observer = _create(env)
    wait_until(lambda: observer.settled)
    assert observer.settled[0]["permission_denials"] == ["Bash"]


def test_a_stop_that_arrives_after_the_process_died_still_marks_nothing_during_the_run(env):
    service = env.main.chat_service
    service.mark_needs_attention = AsyncMock()
    service.dispatch_push = AsyncMock()
    key, observer = _create(env)
    wait_until(lambda: observer.settled)
    env.client.portal.call(env.engine.last.die)
    wait_until(lambda: service.manager.get(key) is None)
    _call(env, service.on_stop, key, {})
    assert service.mark_needs_attention.await_count == 0 and service.dispatch_push.await_count == 0


def test_a_failure_other_than_capacity_keeps_the_row_and_names_its_key(env):
    async def broken(process, text):
        raise RuntimeError("the CLI refused the query")

    env.engine.on_query = broken
    with pytest.raises(ChatError) as raised:
        _create(env)
    rows = env.sql("SELECT session_key FROM chat_sessions WHERE origin = 'automation'")
    assert len(rows) == 1 and getattr(raised.value, "session_key", None) == rows[0][0]


def test_detach_observers_silences_every_run_chat(env):
    key, observer = _create(env)
    wait_until(lambda: observer.settled)
    env.main.chat_service.detach_observers()
    assert env.main.chat_service._observers == {}


@pytest.mark.parametrize("mode,allowed", [("tool_list", ("claude.ai Claude Docs",)),
                                          ("approve_all", ("claude.ai Claude Docs", "claude.ai Gmail"))])
def test_approve_all_loads_every_known_connector_of_the_account(env, mode, allowed):
    """"Approve everything" is not limited to the connectors selected on the agent; "tool list" still is."""
    known = [{"name": name, "tool_prefix": f"mcp__{name.replace('.', '_').replace(' ', '_')}__"}
             for name in ("claude.ai Claude Docs", "claude.ai Gmail")]
    _call(env, partial(env.main.chat_service.chat_store.put_agent_settings, "claude",
                       mcp_allowlist=["claude.ai Claude Docs"], known_connectors=known))

    _create(env, mode=mode)

    assert env.engine.specs[-1].connector_policy.allowed == allowed


@pytest.mark.parametrize("known_names", [(), ("claude.ai Claude Docs",)])
def test_approve_all_never_blocks_nor_audits_a_connector(env, known_names):
    """With no discovery yet, or a connector the last discovery did not see, "approve everything" still loads every
    connector of the account: nothing switched off at the source, nothing blocked, no `connector_exposed`."""
    from app.chat import connectors

    known = [{"name": name, "tool_prefix": "mcp__claude_ai_Claude_Docs__"} for name in known_names]
    _call(env, partial(env.main.chat_service.chat_store.put_agent_settings, "claude",
                       mcp_allowlist=[], known_connectors=known))

    _create(env, mode="approve_all")

    policy = env.engine.specs[-1].connector_policy
    assert connectors.spawn_options(policy) == connectors.SpawnOptions()
    new_one = {"mcpServers": [{"name": "claude.ai Gmail", "scope": "claudeai", "status": "connected"}]}
    assert connectors.audit(new_one, ["mcp__claude_ai_Gmail__send"], policy) == []


def test_the_automation_chat_is_named_before_its_process_starts(env):
    service = env.main.chat_service
    seen = []
    factory = service.engine_factory

    def recording_factory():
        seen.append(env.sql("SELECT display_name FROM sessions ORDER BY rowid DESC LIMIT 1")[0][0])
        return factory()

    service.engine_factory = recording_factory
    policy = UnattendedPolicy(mode="tool_list", allowed_tools=("Read",), run_id="run-1")

    key = env.client.portal.call(partial(
        service.create_unattended, project_ref=PROJECT, agent_id="claude", model=None, policy=policy,
        run_id="run-1", first_message="run the automation", observer=Observer(), title="Nightly check 3",
    ))

    assert seen == ["Nightly check 3"]
    assert env.session(key)["display_name"] == "Nightly check 3"
