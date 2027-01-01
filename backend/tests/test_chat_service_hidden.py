"""Card 415, `ChatService`: an automation chat leaves the lists at the end of its run (`hidden_at`), stays readable by its
key, comes back when a person writes in it, and is erased by `purge_session`. `is_session_busy` says when the retention
must leave a key alone. Real app, scripted engine."""
from __future__ import annotations

import sqlite3
from functools import partial
from functools import partial

import pytest

from app.chat.availability import CliInfo
from app.chat.engine import UnattendedPolicy
from app.chat.errors import ChatCommandError, ChatError
from app.chat.runtime import MAX_SEND_CHARS
from tests.test_chat_endpoints import PROJECT, env, wait_until  # noqa: F401  (fixture)
from tests.test_chat_service_unattended import Observer
from tests.test_chat_ws import open_ws, read_until


def _call(env, fn, *args):
    return env.client.portal.call(fn, *args)


def _create_automation_chat(env, run_id="run-1"):
    observer = Observer()
    policy = UnattendedPolicy(mode="tool_list", allowed_tools=("Read",), run_id=run_id)
    key = env.client.portal.call(partial(
        env.main.chat_service.create_unattended, project_ref=PROJECT, agent_id="claude", model=None,
        policy=policy, run_id=run_id, first_message="run the automation", observer=observer,
    ))
    wait_until(lambda: observer.settled)
    return key


def _hidden_at(env, key):
    return env.sql("SELECT hidden_at FROM chat_sessions WHERE session_key = ?", (key,))[0][0]


def _listed(env):
    return {row["session_key"] for row in env.sessions()}


def test_the_end_of_the_run_hides_the_automation_chat_once(env):
    key = _create_automation_chat(env)
    assert key in _listed(env) and _hidden_at(env, key) is None  # visible while the run is active

    _call(env, env.main.chat_service.end_unattended, key, "run_finished")
    first = _hidden_at(env, key)
    _call(env, env.main.chat_service.end_unattended, key, "run_finished")  # cancel then close: twice

    assert first is not None and _hidden_at(env, key) == first
    assert key not in _listed(env)


def test_a_manual_chat_is_never_hidden_and_stays_listed(env):
    plain = env.create()
    key = _create_automation_chat(env)
    _call(env, env.main.chat_service.end_unattended, key, "run_finished")
    _call(env, env.main.chat_service.end_unattended, plain, "run_finished")  # not an automation chat

    assert _hidden_at(env, plain) is None
    assert plain in _listed(env) and key not in _listed(env)


def test_a_hidden_chat_still_opens_by_its_key(env):
    key = _create_automation_chat(env)
    _call(env, env.main.chat_service.end_unattended, key, "run_finished")

    state = _call(env, env.main.chat_service.state_payload, key)
    assert state["automation_run_id"] == "run-1"
    events = env.events(key)
    assert "message.user" in [event["kind"] for event in events["events"]]
    with open_ws(env, key) as ws:
        frames = read_until(ws, "replay.complete")
    assert frames[0]["type"] == "session.state" and frames[-1]["type"] == "replay.complete"


def test_a_person_writing_in_a_hidden_chat_brings_it_back(env):
    key = _create_automation_chat(env)
    _call(env, env.main.chat_service.end_unattended, key, "run_finished")

    _call(env, env.main.chat_service.send, key, "a human follow-up")

    assert _hidden_at(env, key) is None
    assert key in _listed(env)


def test_the_follow_up_of_the_run_does_not_unhide(env):
    """The `followup` command is the run talking, never a person (it is only possible while the policy is on)."""
    key = _create_automation_chat(env)
    conn = sqlite3.connect(env.db)
    with conn:
        conn.execute("UPDATE chat_sessions SET hidden_at = 1.0 WHERE session_key = ?", (key,))
    conn.close()

    env.client.portal.call(partial(env.main.chat_service.manager.get(key).submit, "followup", text="go on"))

    assert _hidden_at(env, key) == 1.0


def test_the_project_monitor_lists_no_hidden_chat_even_with_include_all(env):
    plain = env.create()
    key = _create_automation_chat(env)
    workspace = env.main.scope_workspace_key(PROJECT, env.main.workspace_store.snapshot)

    def chat_ids(params):
        response = env.client.get("/api/monitor/activity", params={"source": "project", "workspace_key": workspace,
                                                                    **params})
        assert response.status_code == 200, response.text
        return {row["id"] for row in response.json()["rows"] if row["kind"] == "chat"}

    assert {plain, key} <= chat_ids({}) and {plain, key} <= chat_ids({"include": "all"})
    _call(env, env.main.chat_service.end_unattended, key, "run_finished")
    assert key not in chat_ids({}) and key not in chat_ids({"include": "all"})
    assert plain in chat_ids({}) and plain in chat_ids({"include": "all"})


def test_purge_session_erases_the_chat_data_and_tells_a_reader(env):
    key = _create_automation_chat(env)
    service = env.main.chat_service
    _call(env, service.end_unattended, key, "run_finished")
    _call(env, service.chat_store.create_permission, {
        "id": "perm-1", "session_key": key, "tool_use_id": "t", "kind": "tool", "tool_name": "Bash", "input": {},
        "suggestions": [], "connector": None})
    reader, _cutoff = _call(env, service.attach, key)

    _call(env, service.purge_session, key)

    for table in ("chat_events", "permission_requests", "chat_sessions"):
        assert env.sql(f"SELECT COUNT(*) FROM {table} WHERE session_key = ?", (key,)) == [(0,)], table
    frames = []
    while not reader.queue.empty():
        frames.append(reader.queue.get_nowait())
    assert any(frame.get("type") == "status" and frame.get("code") == "closed" and frame.get("reason") == "purged"
               for frame in frames)
    assert env.client.get(f"/api/chat/sessions/{key}/events").status_code == 404


def test_is_session_busy_while_alive_and_free_after_the_run(env):
    key = _create_automation_chat(env)
    service = env.main.chat_service
    assert _call(env, service.is_session_busy, key) is True  # the runtime of the run is alive

    _call(env, service.end_unattended, key, "run_finished")

    assert _call(env, service.is_session_busy, key) is False


def test_a_key_that_went_to_the_terminal_is_busy(env):
    key = _create_automation_chat(env)
    service = env.main.chat_service
    _call(env, service.end_unattended, key, "run_finished")

    conn = sqlite3.connect(env.db)
    with conn:
        conn.execute("UPDATE chat_sessions SET status = 'switched_to_pty' WHERE session_key = ?", (key,))
    conn.close()
    assert _call(env, service.is_session_busy, key) is True

    with sqlite3.connect(env.db) as conn:
        conn.execute("UPDATE chat_sessions SET status = 'stopped' WHERE session_key = ?", (key,))
        conn.execute("INSERT INTO session_was_chat (session_key) VALUES (?)", (key,))
    assert _call(env, service.is_session_busy, key) is True

    with sqlite3.connect(env.db) as conn:
        conn.execute("DELETE FROM session_was_chat WHERE session_key = ?", (key,))
        conn.execute("UPDATE sessions SET engine = 'pty' WHERE session_key = ?", (key,))
    assert _call(env, service.is_session_busy, key) is True

    service.pty_is_alive = lambda _key: True
    with sqlite3.connect(env.db) as conn:
        conn.execute("UPDATE sessions SET engine = 'chat' WHERE session_key = ?", (key,))
    assert _call(env, service.is_session_busy, key) is True


# -- card 413: a message that is refused leaves the chat hidden ------------------------------------------------


def _hidden_automation_chat(env):
    key = _create_automation_chat(env)
    _call(env, env.main.chat_service.end_unattended, key, "run_finished")
    return key


@pytest.mark.parametrize("text", ["", "x" * (MAX_SEND_CHARS + 1)], ids=["empty", "too-long"])
def test_a_message_of_a_refused_size_leaves_the_chat_hidden(env, text):
    key = _hidden_automation_chat(env)
    before = _hidden_at(env, key)

    with pytest.raises(ChatCommandError) as raised:
        _call(env, env.main.chat_service.send, key, text)

    assert raised.value.code == "invalid_frame" and _hidden_at(env, key) == before is not None


def test_a_chat_that_is_in_the_terminal_stays_hidden_when_the_message_is_refused(env):
    key = _hidden_automation_chat(env)
    before = _hidden_at(env, key)
    _call(env, env.main.store.set_engine, key, "pty")

    with pytest.raises(ChatError) as raised:
        _call(env, env.main.chat_service.send, key, "a human follow-up")

    assert raised.value.code == "engine_conflict" and _hidden_at(env, key) == before is not None


def test_a_chat_that_cannot_start_stays_hidden(env):
    key = _hidden_automation_chat(env)
    before = _hidden_at(env, key)
    env.resolver.resolve = lambda agent=None: CliInfo(None, None, False, "cli_invalid", "no binary")

    with pytest.raises(ChatError) as raised:
        _call(env, env.main.chat_service.send, key, "a human follow-up")

    assert raised.value.code == "spawn_failed" and _hidden_at(env, key) == before is not None
