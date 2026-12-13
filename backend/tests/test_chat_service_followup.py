"""`ChatService.send_unattended_followup` (ADR-AUT-16, contract C11): the internal way the runner sends the custom
text of "Ao finalizar" to its own chat. Only while the run's policy is on and the runtime is alive, never through a
route, and with the same refusals as a client's message (size, a command the app handles). Real app, scripted engine."""
from __future__ import annotations

import pytest

from app.chat.runtime import MAX_SEND_CHARS
from tests.test_chat_endpoints import env, wait_until  # noqa: F401  (fixture)
from tests.test_chat_service_unattended import _call, _code, _create


def test_followup_unavailable_without_policy(env):
    key, observer = _create(env)
    wait_until(lambda: observer.settled)
    service = env.main.chat_service
    _call(env, service.end_unattended, key, "run_finished")

    assert _code(lambda: _call(env, service.send_unattended_followup, key, "again")) == "followup_unavailable"
    plain = env.create()
    assert _code(lambda: _call(env, service.send_unattended_followup, plain, "again")) == "followup_unavailable"
    assert _code(lambda: _call(env, service.send_unattended_followup, "nope::claude::zzzzzz", "x")) == "followup_unavailable"


def test_followup_unavailable_without_runtime(env):
    key, observer = _create(env)
    wait_until(lambda: observer.settled)
    service = env.main.chat_service
    spawns = env.engine.spawns
    env.client.portal.call(env.engine.last.die)
    wait_until(lambda: service.manager.get(key) is None)

    assert _code(lambda: _call(env, service.send_unattended_followup, key, "again")) == "followup_unavailable"
    assert env.engine.spawns == spawns  # never a spawn nor a resume to send it


def test_followup_rejects_ui_command(env):
    key, observer = _create(env)
    wait_until(lambda: observer.settled)

    code = _code(lambda: _call(env, env.main.chat_service.send_unattended_followup, key, "/model opus"))

    assert code == "invalid_frame" and env.engine.last.queries == ["run the automation"]


@pytest.mark.parametrize("size", [0, MAX_SEND_CHARS + 1])
def test_followup_rejects_over_max_chars(env, size):
    key, observer = _create(env)
    wait_until(lambda: observer.settled)

    code = _code(lambda: _call(env, env.main.chat_service.send_unattended_followup, key, "x" * size))

    assert code == "invalid_frame" and env.engine.last.queries == ["run the automation"]


def test_followup_has_no_route(env):
    paths = [getattr(route, "path", "") for route in env.main.app.routes]
    assert not [path for path in paths if "followup" in path.lower() or "follow-up" in path.lower()]
    # The client's way in stays closed during the run (the custom step uses the internal path only).
    key, observer = _create(env)
    wait_until(lambda: observer.settled)
    assert _code(lambda: _call(env, env.main.chat_service.send, key, "again")) == "automation_running"
