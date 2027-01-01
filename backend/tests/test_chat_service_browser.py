"""`ChatService` and browser access (card 349): who asks the CLI for it, the prompt that goes with it, and the start that
is tried again without it only for the failures it may have caused. Real app, scripted engine."""
from __future__ import annotations

import asyncio
import logging

import pytest

from app.background_notice import KEEP_RUNNING_INSTRUCTION
from app.chat import browser
from app.chat.config import ChatConfig
from app.chat.engine import ResumeFailed, SpawnFailed, StartCancelled
from tests.chat_fakes import Rig
from tests.test_chat_endpoints import env, wait_until  # noqa: F401  (fixture)
from tests.test_chat_service_unattended import _create as create_unattended

CONNECTOR = {"name": "claude.ai Claude Docs", "scope": "claudeai", "status": "connected"}
WITH_BROWSER = f"{KEEP_RUNNING_INSTRUCTION} {browser.SYSTEM_PROMPT}"
WITHOUT_BROWSER = f"{KEEP_RUNNING_INSTRUCTION} {browser.SYSTEM_PROMPT_OFF}"


@pytest.fixture(autouse=True)
def _no_switch_from_this_machine(monkeypatch):
    monkeypatch.delenv(browser.SWITCH_ENV, raising=False)


def attempts(env) -> list[tuple[bool, bool]]:  # noqa: F811
    return [(spec.chrome, spec.strict_mcp) for spec in env.engine.specs]


def finished(env, key):  # noqa: F811
    return wait_until(lambda: (s := env.session(key))["status"] in ("failed", "idle") and s)


def open_chat(env, key) -> dict:  # noqa: F811
    return env.client.portal.call(env.main.chat_service.open, key)


# -- who asks for it --------------------------------------------------------------------------------------------


@pytest.mark.parametrize("agent", [
    {"id": "claude"},
    {"id": "zz-9", "nome": "Any Name", "env": {"CLAUDE_CONFIG_DIR": "C:/profiles/other"}},
    {"id": "own-endpoint", "env": {"ANTHROPIC_BASE_URL": "http://127.0.0.1:1", "ANTHROPIC_API_KEY": "x"}},
])
def test_any_claude_agent_asks_for_browser_access_in_a_chat_with_a_person(env, agent):  # noqa: F811
    if agent["id"] != "claude":
        env.add_agent(**agent)
    key = env.create(agent_id=agent["id"])
    finished(env, key)

    (spec,) = env.engine.specs
    assert spec.chrome is True and spec.chrome_off_reason is None
    assert spec.system_prompt_append == WITH_BROWSER


def test_the_general_switch_turns_it_off_for_every_chat_and_its_tools_are_denied(env):  # noqa: F811
    env.main.chat_service.config.chrome_enabled = False
    key = env.create()
    finished(env, key)

    (spec,) = env.engine.specs
    assert spec.chrome is False and spec.chrome_off_reason == "disabled"
    assert spec.system_prompt_append == WITHOUT_BROWSER
    assert env.engine.last.callbacks.browser_gate(browser.LIST_TOOL, {}, None)[0] == "deny"


def test_the_switch_of_an_agent_turns_it_off_only_there(env):  # noqa: F811
    env.add_agent(id="quiet", env={browser.SWITCH_ENV: "0"})
    for agent_id in ("quiet", "claude"):
        finished(env, env.create(agent_id=agent_id))

    assert [spec.chrome for spec in env.engine.specs] == [False, True]
    assert env.engine.processes[0].callbacks.browser_gate(browser.LIST_TOOL, {}, None)[0] == "deny"
    assert env.engine.processes[1].callbacks.browser_gate(browser.LIST_TOOL, {}, None)[0] == "pass"


@pytest.mark.parametrize("mode", ["approve_all", "tool_list"])
def test_an_automation_never_asks_for_it_and_its_prompt_does_not_change(env, mode):  # noqa: F811
    create_unattended(env, mode=mode, tools=(browser.LIST_TOOL,))

    spec = env.engine.specs[-1]
    assert spec.chrome is False and spec.chrome_off_reason is None and spec.system_prompt_append is None


@pytest.mark.parametrize("value,enabled", [
    (None, True), ("", True), ("1", True), (" On ", True), ("0", False), ("FALSE", False), ("maybe", False),
])
def test_the_general_switch_is_read_from_the_environment_of_the_backend(value, enabled):
    assert ChatConfig().chrome_enabled is True
    assert ChatConfig.from_env({} if value is None else {browser.SWITCH_ENV: value}).chrome_enabled is enabled


# -- the start that fails ----------------------------------------------------------------------------------------


def test_a_start_that_fails_with_the_browser_is_tried_again_without_it(env, caplog):  # noqa: F811
    env.engine.fail_with = lambda spec: SpawnFailed("process_error", "boom") if spec.chrome else None
    with caplog.at_level(logging.WARNING):
        key = env.create(first_message="hi")
        wait_until(lambda: "turn.ended" in env.kinds(key))

    assert attempts(env) == [(True, False), (False, False)]
    spec = env.engine.specs[-1]
    assert spec.chrome_off_reason == "start_failed" and spec.system_prompt_append == WITHOUT_BROWSER
    assert spec.session_id == env.engine.specs[0].session_id
    assert env.session(key)["last_error"] is None
    assert any(browser.SWITCH_ENV in r.getMessage() and "boom" in r.getMessage() for r in caplog.records)


def _resumable(env) -> str:  # noqa: F811
    key = env.create(first_message="hi")
    wait_until(lambda: "turn.ended" in env.kinds(key))
    env.client.portal.call(env.main.chat_service.close, key)
    env.engine.specs.clear()
    return key


def test_a_resumed_chat_is_tried_again_without_the_browser_and_keeps_its_conversation(env):  # noqa: F811
    key = _resumable(env)
    env.engine.fail_with = lambda spec: ResumeFailed("connect timed out") if spec.chrome else None

    assert open_chat(env, key) == {"status": "idle"}
    first, second = env.engine.specs
    assert (first.chrome, second.chrome) == (True, False) and first.resume == second.resume is not None


def test_a_refused_resume_is_not_tried_again(env):  # noqa: F811
    key = _resumable(env)
    env.engine.fail_with = ResumeFailed("No conversation found with session ID x")

    assert open_chat(env, key)["last_error"]["code"] == "resume_failed"
    assert attempts(env) == [(True, False)]


@pytest.mark.parametrize("reason", ["cli_not_found", "cli_version_unsupported", "folder_unavailable"])
def test_a_failure_the_browser_cannot_have_caused_is_not_tried_again(env, reason):  # noqa: F811
    env.engine.fail_with = SpawnFailed(reason, "x")
    key = env.create()

    assert finished(env, key)["last_error"]["reason"] == reason
    assert attempts(env) == [(True, False)]


def test_when_the_second_try_fails_too_its_own_error_is_the_one_reported(env):  # noqa: F811
    env.engine.fail_with = lambda spec: SpawnFailed("process_error", "with" if spec.chrome else "without")
    key = env.create()

    assert finished(env, key)["last_error"]["detail"] == "without"
    assert attempts(env) == [(True, False), (False, False)]


def test_with_the_switch_off_a_failed_start_is_not_tried_again(env):  # noqa: F811
    env.main.chat_service.config.chrome_enabled = False
    env.engine.fail_with = SpawnFailed("process_error", "boom")
    finished(env, env.create())

    assert attempts(env) == [(False, False)]


def test_exposed_connectors_never_cost_the_browser(env):  # noqa: F811
    env.engine.mcp_status = {"mcpServers": [CONNECTOR]}
    key = env.create()

    assert finished(env, key)["last_error"]["reason"] == "connector_exposed"
    assert attempts(env) == [(True, False), (True, True)]


@pytest.mark.parametrize("fails,expected", [
    # The browser fails first; without it the connectors show up.
    (lambda spec: spec.chrome, [(True, False), (False, False), (False, True)]),
    # The connectors show up first; the strict start fails with the browser.
    (lambda spec: spec.chrome and spec.strict_mcp, [(True, False), (True, True), (False, True)]),
])
def test_each_step_back_is_taken_once_in_either_order(env, fails, expected):  # noqa: F811
    original = env.engine.spawn

    async def spawn(spec, callbacks):
        env.engine.mcp_status = {"mcpServers": [] if spec.strict_mcp else [CONNECTOR]}
        return await original(spec, callbacks)

    env.engine.spawn = spawn
    env.engine.fail_with = lambda spec: SpawnFailed("process_error", "boom") if fails(spec) else None
    key = env.create(first_message="hi")
    wait_until(lambda: "turn.ended" in env.kinds(key))

    assert attempts(env) == expected and env.engine.specs[-1].chrome_off_reason == "start_failed"


def test_a_cancelled_start_is_not_tried_again(env):  # noqa: F811
    env.engine.hang = True
    key = env.create()
    wait_until(lambda: env.engine.specs)

    async def cancel_the_owner():
        (owner,) = [task for task in asyncio.all_tasks() if task.get_name() == f"chat-owner:{key}"]
        owner.cancel()

    env.client.portal.call(cancel_the_owner)

    assert finished(env, key)["last_error"]["reason"] == "process_error"
    assert attempts(env) == [(True, False)]


@pytest.mark.asyncio
async def test_a_cancelled_start_has_its_own_error_with_the_same_reason(tmp_path):
    async with Rig(tmp_path / "chat.db") as rig:
        rig.engine.hang = True
        runtime = rig.build()
        starting = asyncio.ensure_future(runtime.start())
        await rig.wait_for(lambda: rig.engine.spawns == 1)
        runtime._owner.cancel()
        with pytest.raises(StartCancelled) as cancelled:
            await starting

    assert cancelled.value.reason == "process_error"
