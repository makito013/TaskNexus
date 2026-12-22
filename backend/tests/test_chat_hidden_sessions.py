"""Card 413: `GET /api/chat/hidden-sessions` lists the automation chats that left the lists (`hidden_at`), so a client can
tell them apart even when a chat only shows up in the V2 sources (it went to the terminal). Additive: the existing list
endpoints keep their shape. Real app, scripted engine."""
from __future__ import annotations

from tests.test_chat_endpoints import env  # noqa: F401  (fixture)
from tests.test_chat_service_hidden import _call, _create_automation_chat


def _hidden(env):
    response = env.client.get("/api/chat/hidden-sessions")
    assert response.status_code == 200, response.text
    return {row["session_key"]: row for row in response.json()}


def _listed(env):
    return {row["session_key"]: row for row in env.sessions()}


def test_a_chat_hidden_at_the_end_of_the_run_moves_from_the_list_to_the_hidden_list(env):
    plain = env.create()
    key = _create_automation_chat(env)
    before = _listed(env)[key]
    assert _hidden(env) == {}

    _call(env, env.main.chat_service.end_unattended, key, "run_finished")

    hidden = _hidden(env)
    assert set(hidden) == {key}
    assert hidden[key]["automation_run_id"] == "run-1" and hidden[key]["origin"] == "automation"
    assert hidden[key].keys() == before.keys()  # the same shape as a row of /api/chat/sessions
    assert set(_listed(env)) == {plain}


def test_a_person_writing_in_it_takes_it_out_of_the_hidden_list(env):
    key = _create_automation_chat(env)
    _call(env, env.main.chat_service.end_unattended, key, "run_finished")

    _call(env, env.main.chat_service.send, key, "a human follow-up")

    assert _hidden(env) == {}
    assert key in _listed(env)


def test_a_hidden_chat_switched_to_the_terminal_stays_in_the_hidden_list(env):
    key = _create_automation_chat(env)
    _call(env, env.main.chat_service.end_unattended, key, "run_finished")

    response = env.client.post(f"/api/chat/sessions/{key}/switch-engine", json={"engine": "pty"})
    assert response.status_code == 200, response.text

    assert _hidden(env)[key]["engine"] == "pty"
    assert key not in _listed(env)
    assert key in env.client.get("/api/sessions/persisted").json()  # the V2 source carries no origin of it
    assert "origin" not in env.client.get("/api/sessions/persisted").json()[key]
