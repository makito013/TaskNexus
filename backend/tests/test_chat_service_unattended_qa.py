"""QA: the V2 routes and `set_model` also refuse a client while an automation chat runs (phase B, ADR-AUT-01)."""
from __future__ import annotations

import pytest

from app.chat.errors import ChatError
from tests.test_chat_endpoints import env, wait_until  # noqa: F401  (fixture)
from tests.test_chat_service_unattended import _call, _create, _row


def test_set_model_is_refused_during_a_run(env):  # noqa: F811
    key, observer = _create(env)
    wait_until(lambda: observer.settled)
    with pytest.raises(ChatError) as caught:
        _call(env, env.main.chat_service.set_model, key, "haiku")
    assert caught.value.code == "automation_running"


def test_the_v2_terminate_route_is_refused_and_keeps_the_chat_during_a_run(env):  # noqa: F811
    key, observer = _create(env)
    wait_until(lambda: observer.settled)
    response = env.client.post(f"/api/sessions/{key}/terminate")
    assert response.status_code == 409, response.text
    assert response.json()["detail"]["code"] == "automation_running"
    assert env.main.chat_service.manager.get(key) is not None
    assert _row(env, key)[2]  # `unattended_policy`: the row, the policy and the run id survive


def test_the_v2_reset_route_is_refused_during_a_run(env):  # noqa: F811
    key, observer = _create(env)
    wait_until(lambda: observer.settled)
    response = env.client.post(f"/api/sessions/{key}/reset")
    assert response.status_code == 409, response.text
    assert response.json()["detail"]["code"] == "automation_running"
    assert env.main.chat_service.manager.get(key) is not None


def test_rename_is_not_refused_during_a_run(env):  # noqa: F811
    key, observer = _create(env)
    wait_until(lambda: observer.settled)
    response = env.client.patch(f"/api/sessions/{key}/rename", json={"display_name": "nightly"})
    assert response.status_code != 409, response.text
