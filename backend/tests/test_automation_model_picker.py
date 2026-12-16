"""Lot 3.5, F3 (ADR-AUT-33, contract C21): the model picker. `/capabilities` lists the enabled models of the chat
catalog in its order (null when the read fails, the rest of the answer intact), a saved model that left the catalog is
flagged as a problem and refused on save but never stops the switch, the run refuses it before opening a chat, and the
snapshot's model follows the retries and is dropped by a switch to another agent kind. The HTTP tests use the app with
the scripted chat engine; the run tests use fake executors over the real runner and stores."""
from __future__ import annotations

import dataclasses
from types import SimpleNamespace

import pytest

from app.automation.executors.base import Closed, PreflightError
from tests.test_automation_api import BASE, create
from tests.test_automation_runner_retry import (  # noqa: F401 - `retry_rig` is a fixture used below
    attempt_opened, reach_due, retry_rig, run_now, status_is,
)
from tests.test_automation_waiting_actions import waiting_run
from tests.test_chat_endpoints import env  # noqa: F401  (fixture)

CATALOG_ORDER = ["fable", "opus", "sonnet", "haiku"]


def disable(env, *values: str) -> None:
    response = env.client.put("/api/chat/models", json={"models": [{"value": value, "enabled": False} for value in values]})
    assert response.status_code == 200, response.text


def capabilities(env) -> dict:
    response = env.client.get("/api/automations/capabilities")
    assert response.status_code == 200, response.text
    return response.json()


# -- F3.1: `/capabilities` -----------------------------------------------------------------------------------------------


def test_capabilities_lists_enabled_models_in_catalog_order(env):
    models = capabilities(env)["models"]

    assert [item["value"] for item in models] == CATALOG_ORDER
    assert all(set(item) == {"value", "display_name"} and item["display_name"] for item in models)

    disable(env, "opus")
    assert [item["value"] for item in capabilities(env)["models"]] == ["fable", "sonnet", "haiku"]


def test_capabilities_models_null_when_catalog_read_fails(env):
    healthy = capabilities(env)

    async def broken():
        raise RuntimeError("database is locked")

    env.main.automation_service._list_models = broken
    body = capabilities(env)

    assert body["models"] is None
    assert {key: value for key, value in body.items() if key != "models"} == {
        key: value for key, value in healthy.items() if key != "models"
    }


def test_capabilities_models_is_an_empty_list_when_every_model_is_disabled(env):
    disable(env, *CATALOG_ORDER)

    body = capabilities(env)

    assert body["models"] == []  # a successful read of an empty catalog is not the same as a failed read (null)


def test_empty_catalog_flags_every_saved_model_and_still_lets_the_default_through(env):
    saved = create(env, name="Pinned", model="haiku")
    default = create(env, name="Default", model=None)
    disable(env, *CATALOG_ORDER)

    rows = {row["id"]: row for row in env.client.get("/api/automations").json()}

    assert {"code": "model_not_allowed", "field": "model"} in rows[saved["id"]]["problems"]
    assert rows[default["id"]]["problems"] == []
    assert env.client.post("/api/automations", json={**BASE, "model": None}).status_code == 201


def test_editing_an_automation_to_a_non_claude_agent_with_a_model_is_refused(env):
    env.add_agent(id="bash", ia="terminal", cmd=["powershell"])
    saved = create(env, model="haiku")

    response = env.client.put(f"/api/automations/{saved['id']}", json={
        **BASE, "agent_id": "bash", "model": "haiku", "permission_mode": "tool_list", "allowed_tools": [],
        "max_duration_seconds": 600,
    })

    assert response.status_code == 422, response.text
    assert (response.json()["code"], response.json()["field"]) == ("capability_unsupported", "model")


# -- F3.2: save and the list ----------------------------------------------------------------------------------------------


def test_save_valid_model(env):
    created = create(env, model="haiku")

    assert created["model"] == "haiku" and created["problems"] == []
    assert env.client.get(f"/api/automations/{created['id']}").json()["model"] == "haiku"
    cleared = env.client.put(f"/api/automations/{created['id']}", json={**BASE, "model": None})
    assert cleared.status_code == 200 and cleared.json()["model"] is None


@pytest.mark.parametrize("disabled", [False, True])
def test_save_unknown_or_disabled_model_is_model_not_allowed(env, disabled):
    model = "haiku" if disabled else "no-such-model"
    if disabled:
        disable(env, "haiku")

    response = env.client.post("/api/automations", json={**BASE, "model": model})

    assert response.status_code == 422, response.text
    assert (response.json()["code"], response.json()["field"]) == ("model_not_allowed", "model")


def test_save_model_on_non_claude_agent_is_refused(env):
    env.add_agent(id="bash", ia="terminal", cmd=["powershell"])

    response = env.client.post("/api/automations", json={
        **BASE, "agent_id": "bash", "model": "haiku", "permission_mode": "tool_list", "allowed_tools": [],
        "max_duration_seconds": 600,
    })

    assert response.status_code == 422, response.text
    assert (response.json()["code"], response.json()["field"]) == ("capability_unsupported", "model")


def test_list_problems_flag_model_not_allowed(env):
    flagged = create(env, name="Flagged", model="haiku")
    default = create(env, name="Default", model=None)
    assert flagged["problems"] == []

    disable(env, "haiku")
    rows = {row["id"]: row for row in env.client.get("/api/automations").json()}

    assert {"code": "model_not_allowed", "field": "model"} in rows[flagged["id"]]["problems"]
    assert rows[default["id"]]["problems"] == []
    assert {"code": "model_not_allowed", "field": "model"} in env.client.get(f"/api/automations/{flagged['id']}").json()["problems"]


def test_list_flags_nothing_when_the_catalog_cannot_be_read(env):
    saved = create(env, model="haiku")

    async def broken():
        raise RuntimeError("database is locked")

    env.main.automation_service._list_models = broken
    listed = env.client.get("/api/automations")

    assert listed.status_code == 200
    assert next(row for row in listed.json() if row["id"] == saved["id"])["problems"] == []


def test_disable_with_unavailable_model_still_works(env):
    saved = create(env, model="haiku")
    disable(env, "haiku")

    toggled = env.client.patch(f"/api/automations/{saved['id']}", json={"enabled": False})

    assert toggled.status_code == 200, toggled.text
    assert toggled.json()["enabled"] is False and toggled.json()["model"] == "haiku"
    again = env.client.patch(f"/api/automations/{saved['id']}", json={"enabled": True})
    assert again.status_code == 200  # the switch never validates the model: it only edits `enabled`
    assert env.client.put(f"/api/automations/{saved['id']}", json={**BASE, "model": "haiku"}).status_code == 422


# -- F3.3: the run --------------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_run_with_disabled_model_fails_before_chat(retry_rig):
    """The model is disabled between the admission and the attempt's own preflight: the run ends `failed`, nothing opens."""
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", model="haiku", retry_max=2)
    run_row = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    rig.executor.sinks[-1](Closed(1))
    waiting = await status_is(rig, run_row["id"], "waiting_retry")

    rig.executor.preflight_error = PreflightError("model_not_allowed", "the model is not in the catalog")
    await reach_due(rig, waiting)
    row = await status_is(rig, run_row["id"], "failed")

    assert row["failure_kind"] == "model_not_allowed"
    assert len(rig.executor.sinks) == 1  # the second attempt never opened a chat


@pytest.mark.asyncio
async def test_retry_and_custom_step_use_snapshot_model(retry_rig):
    """The run keeps the model it was admitted with: a retry opens with it even after the automation was edited."""
    rig = retry_rig
    automation, _, waiting = await waiting_run(rig, model="haiku")
    assert waiting["automation_snapshot"]["model"] == "haiku"

    await rig.store.update_automation(automation["id"], {"model": "opus"}, None)
    await reach_due(rig, waiting)
    await attempt_opened(rig, rig.executor, 2)

    assert [spec.model for spec in rig.executor.specs] == ["haiku", "haiku"]
    # The custom step is sent into the chat of the attempt (same handle): it carries no model of its own.
    stored = await rig.store.get_run(waiting["id"])
    assert stored["automation_snapshot"]["model"] == "haiku"


def test_custom_step_is_sent_to_the_chat_opened_with_the_chosen_model(env):
    """Lot 3.5 F4 (F3 review note 3): the custom step of "Ao finalizar" goes into the same chat process, which the
    real executor opened with the automation's model; nothing respawns it or changes its model on the way. `sonnet`,
    not the fake engine's default (`haiku`), so a dropped model would show."""
    from app.automation.executors.base import AttemptSpec, TurnEnded
    from app.automation.executors.chat import ChatExecutor
    from tests.test_chat_endpoints import wait_until
    from tests.test_chat_service_unattended import PROJECT

    executor = ChatExecutor(chat_service=env.main.chat_service, get_agent=lambda agent_id: None)
    events = []
    spec = AttemptSpec(
        attempt_id="a1", run_id="run-model", attempt_no=1, agent_id="claude", project_ref=PROJECT, cwd="", add_dirs=(),
        prompt="Responda só OK.", script=None, extra_env={}, policy={"mode": "tool_list", "allowed_tools": []},
        model="sonnet", max_duration_seconds=300, idle_end_seconds=None,
    )
    handle = env.client.portal.call(executor.start, spec, events.append)
    wait_until(lambda: any(isinstance(event, TurnEnded) for event in events))

    assert env.client.portal.call(handle.send, "Responda só FEITO.") == 1
    wait_until(lambda: sum(isinstance(event, TurnEnded) for event in events) == 2)

    process = env.engine.last
    assert env.engine.spawns == 1 and env.engine.specs[-1].model == "sonnet"
    assert process.queries == ["Responda só OK.", "Responda só FEITO."]
    assert process.model == "sonnet" and not any(call[0] == "set_model" for call in process.calls)
    [(model,)] = env.sql("SELECT model FROM chat_sessions WHERE session_key = ?", (handle.refs["chat_session_key"],))
    assert model == "sonnet"


@pytest.mark.asyncio
async def test_switch_agent_drops_model(retry_rig):
    """A model only travels to a claude target: a snapshot that somehow holds one loses it on a switch to another kind
    (a claude run never switches kinds, so the case is a row edited by hand)."""
    rig = retry_rig
    rig.runner.deps = dataclasses.replace(
        rig.runner.deps,
        get_agent=lambda agent_id: SimpleNamespace(id=agent_id, ia={"codex": "codex", "codex-alt": "codex", "claude": "claude"}[agent_id]),
    )
    _, _, waiting = await waiting_run(
        rig, rig.codex, name="Codex run", agent_id="codex", agent_kind="codex", allowed_tools=[], max_duration_seconds=600,
        idle_end_seconds=180,
    )
    snapshot = {**waiting["automation_snapshot"], "model": "haiku"}
    await rig.store.update_run(waiting["id"], automation_snapshot=snapshot)

    switched = await rig.runner.switch_agent(waiting["id"], "codex-alt")

    assert switched["automation_snapshot"]["agent_id"] == "codex-alt"
    assert switched["automation_snapshot"]["model"] is None
