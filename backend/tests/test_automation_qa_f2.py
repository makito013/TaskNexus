"""QA of lot 3.5, F2: the gaps the Dev reported or left. A codex project that loses its trust between the admission and a
retry fails at the attempt's own preflight (contract C98); `promote` leaves every non-success state alone; `GET /commands`
keeps its edges with the optional folder."""
from __future__ import annotations

import sys

import pytest

from app.automation.executors.base import Closed, PreflightError
from app.automation.runner import merge_warnings, promote
from tests.test_automation_commands_api import commands_env  # noqa: F401 - fixture
from tests.test_chat_endpoints import env  # noqa: F401 - fixture of `commands_env`
from tests.test_automation_pty_executor import executors, host, spec, world  # noqa: F401 - fixtures and helpers
from tests.test_automation_runner_retry import (  # noqa: F401 - `retry_rig` is a fixture used below
    attempt_opened, reach_due, retry_rig, run_now, status_is,
)


# -- the real codex executor ------------------------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.skipif(
    sys.platform != "win32",
    reason="the trust fixture writes the folder in lower case with backslashes, which only Windows reads as the same folder",
)
async def test_codex_preflight_passes_with_trust_then_refuses_after_the_trust_is_lost(world, host):  # noqa: F811
    _, codex, _ = executors(world, host)
    attempt = spec(world, agent_id="codex", prompt="hi")

    assert await codex.preflight(attempt) == ()  # no warning of its own (contract C20)
    (world.home / "config.toml").write_text("", encoding="utf-8")  # the trust is gone, as if edited between attempts

    with pytest.raises(PreflightError) as caught:
        await codex.preflight(attempt)
    assert caught.value.code == "codex_project_not_trusted"


@pytest.mark.asyncio
async def test_terminal_preflight_returns_an_explicit_empty_tuple(world, host):  # noqa: F811
    terminal, _, _ = executors(world, host)

    assert await terminal.preflight(spec(world, agent_id="pwsh", script="Write-Output hi")) == ()


# -- the runner: the preflight of each attempt ------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_codex_that_loses_trust_between_admission_and_retry_fails_without_opening(retry_rig):
    rig = retry_rig
    automation = await rig.automation(
        trigger_type="manual", agent_id="codex", agent_kind="codex", retry_max=2, command="Do {{card.title}}",
    )
    run_row = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.codex, 1)
    rig.codex.sinks[-1](Closed(1))
    waiting = await status_is(rig, run_row["id"], "waiting_retry")

    rig.codex.preflight_error = PreflightError("codex_project_not_trusted", "trust the folder first")
    await reach_due(rig, waiting)
    row = await status_is(rig, run_row["id"], "failed")

    assert row["failure_kind"] == "codex_project_not_trusted"
    assert len(rig.codex.sinks) == 1  # the second attempt never started
    assert all(w.get("code") != "slash_command_unknown" for w in row["warnings"])


# -- promote: only a success is promoted ------------------------------------------------------------------------------


@pytest.mark.parametrize("status", ["failed", "cancelled", "timed_out", "waiting_retry", "running", "queued"])
def test_promote_never_changes_a_state_that_is_not_a_success(status):
    warnings = [{"code": "slash_command_unknown", "command": "x"}, {"code": "tools_denied", "tools": ["Bash"]}]

    assert promote(status, warnings) == status


@pytest.mark.parametrize("warnings", [None, [], [{"code": "retries_exhausted", "attempts": 3}], ["not a dict"]])
def test_promote_keeps_a_success_without_a_promoting_warning(warnings):
    assert promote("succeeded", warnings) == "succeeded"


def test_promote_is_idempotent_on_with_warnings():
    assert promote("succeeded_with_warnings", [{"code": "tools_denied", "tools": []}]) == "succeeded_with_warnings"


def test_merge_keeps_the_same_command_of_another_step_and_other_warnings():
    stored = [{"code": "slash_command_unknown", "command": "x", "step": "main"}, {"code": "tools_denied", "tools": ["a"]}]

    merged = merge_warnings(stored, [
        {"code": "slash_command_unknown", "command": "x", "step": "custom"},
        {"code": "tools_denied", "tools": ["a"]},
    ])

    assert [(w["code"], w.get("step")) for w in merged] == [
        ("slash_command_unknown", "main"), ("tools_denied", None), ("slash_command_unknown", "custom"),
        ("tools_denied", None),
    ]
    assert len(stored) == 2


# -- GET /commands: edges of the optional folder ----------------------------------------------------------------------


def test_commands_without_agent_and_folder_answers_the_globals(commands_env):
    response = commands_env.client.get("/api/automations/commands")

    assert response.status_code == 200, response.text
    assert any(item["name"] == "model" and item["handling"] == "ui" for item in response.json())


def test_commands_with_an_empty_folder_ref_is_the_same_as_without_one(commands_env):
    bare = commands_env.client.get("/api/automations/commands", params={"agent_id": "claude"}).json()
    empty = commands_env.client.get("/api/automations/commands", params={"agent_id": "claude", "folder_ref": ""}).json()

    assert empty == bare


def test_commands_never_repeat_a_name(commands_env):
    names = [item["name"].lower() for item in commands_env.client.get(
        "/api/automations/commands", params={"agent_id": "claude"},
    ).json()]

    assert len(names) == len(set(names))
