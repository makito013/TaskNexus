"""Lot 3.5, F2 (contracts C19.7 and C20, ADR-AUT-32): a slash command nobody has is a warning, not a refusal. The
classification, the save of the command and of the custom step, the run that ends "with warnings" naming the command
and its step, the one rule that promotes a success (`promote`), the recovery that reads the stored warnings, the
monitor's real code and the preview that never refuses. Fake executors over the real runner and stores; the HTTP
tests use the app with the scripted chat engine."""
from __future__ import annotations

import asyncio
import dataclasses
from types import SimpleNamespace

import pytest
import pytest_asyncio

from app.automation import catalog
from app.automation.executors.base import AttemptSpec, Closed, PreflightError, TurnEnded
from app.automation.executors.chat import ChatExecutor
from app.automation.models import TriggerContext
from app.automation.runner import merge_warnings, promote
from tests.automation_event_rig import Rig
from tests.test_automation_api import BASE, create, run, slash_review, wait_status  # noqa: F401 - fixture
from tests.test_automation_on_finish import FollowupExecutor, Notices, end_main, final, fire, in_final_step, until
from tests.test_automation_runner_retry import (  # noqa: F401 - `retry_rig` is a fixture used below
    attempt_opened, reach_due, retry_rig, run_now, status_is,
)
from tests.test_chat_endpoints import PROJECT, env  # noqa: F401  (fixture)

AVAILABLE = [
    {"name": "review", "handling": "dispatch"},
    {"name": "model", "handling": "ui"},
]
KNOWN = {"review"}


def unknown_warning(name: str) -> dict:
    return {"code": "slash_command_unknown", "command": name}


def warn_on_unknown_slash(executor) -> list:
    """The executor's preflight answers like the chat one: a `/name` outside `KNOWN` is a warning. Returns the list of
    the attempt ids it was called for."""
    original = executor.preflight
    calls = []

    async def preflight(spec):
        calls.append(spec.attempt_id)
        await original(spec)
        name = catalog.slash_name(spec.prompt or "")
        return (unknown_warning(name),) if name and name not in KNOWN else ()

    executor.preflight = preflight
    return calls


@pytest_asyncio.fixture
async def rig(tmp_path):
    rig = Rig(tmp_path)
    rig.executor, rig.codex, rig.terminal = (FollowupExecutor(kind) for kind in ("claude", "codex", "terminal"))
    await rig.start()
    rig.notices = Notices()
    rig.runner.deps = dataclasses.replace(rig.deps, move_card_if_in=rig.cards.move_if_status, notify_run=rig.notices)
    rig.of = {"claude": rig.executor, "codex": rig.codex, "terminal": rig.terminal}
    yield rig
    await rig.stop()


# -- C19.7: the classification ----------------------------------------------------------------------------------------


@pytest.mark.parametrize("prompt,verdict", [
    ("plain text", "none"),
    ("", "none"),
    ("/review 12", "dispatch"),
    ("/REVIEW 12", "dispatch"),
    ("/model opus", "not_dispatchable"),
    ("/login", "not_dispatchable"),  # terminal-only: never in the list, still refused
    ("/nao-existe now", "unknown"),
    ("  /nao-existe", "unknown"),
])
def test_classify_matrix(prompt, verdict):
    assert catalog.classify_slash_command(prompt, AVAILABLE) == verdict


def test_promote_is_the_only_rule_of_with_warnings():
    unknown = [{"code": "slash_command_unknown", "command": "x", "step": "main"}]
    denied = [{"code": "tools_denied", "tools": ["Bash"]}]
    assert promote("succeeded", unknown) == "succeeded_with_warnings"
    assert promote("succeeded", denied) == "succeeded_with_warnings"
    assert promote("succeeded", []) == "succeeded" and promote("succeeded", None) == "succeeded"
    for status in ("failed", "cancelled", "interrupted", "succeeded_with_warnings"):
        assert promote(status, unknown) == status  # never a failure turned into a success, nor the reverse


def test_move_skipped_alone_does_not_promote():
    for code in ("move_skipped", "on_finish_failed", "notify_unavailable", "retries_exhausted", "agent_switched",
                 "on_finish_tools_denied"):
        assert promote("succeeded", [{"code": code}]) == "succeeded", code


def test_merge_never_repeats_the_same_unknown_command_of_the_same_step():
    stored = [{"code": "agent_switched", "from": "a", "to": "b"}, {**unknown_warning("x"), "step": "main"}]
    merged = merge_warnings(stored, [{**unknown_warning("x"), "step": "main"}, {**unknown_warning("x"), "step": "custom"}])
    assert merged == [*stored, {**unknown_warning("x"), "step": "custom"}]


# -- C19.7: the save ----------------------------------------------------------------------------------------------------


def test_save_unknown_command_is_accepted_in_main_and_custom(slash_review):
    env = slash_review
    for card_folder in (False, True):
        response = env.client.post("/api/automations", json={
            **BASE, "use_card_folder": card_folder, "command": "/nao-existe {{card.id}}",
            "on_finish": {"custom": "/outro-inexistente agora"},
        })
        assert response.status_code == 201, response.text


@pytest.mark.parametrize("field,body", [
    ("command", {"command": "/model opus"}),
    ("command", {"command": "/login"}),
    ("on_finish.custom", {"on_finish": {"custom": "/model opus"}}),
    ("on_finish.custom", {"on_finish": {"custom": "  /login"}}),
])
def test_save_ui_command_is_refused(slash_review, field, body):
    env = slash_review
    for card_folder in (False, True):
        response = env.client.post("/api/automations", json={**BASE, "use_card_folder": card_folder, **body})
        assert response.status_code == 422, response.text
        assert (response.json()["code"], response.json()["field"]) == ("command_not_dispatchable", field)


def test_save_variable_in_custom_command_name_is_refused(slash_review):
    env = slash_review
    response = env.client.post("/api/automations", json={**BASE, "on_finish": {"custom": " /{{card.title}} now"}})

    assert response.status_code == 422, response.text
    assert (response.json()["code"], response.json()["field"]) == (
        "variable_not_allowed_in_command_name", "on_finish.custom",
    )


# -- C20: the chat executor's preflight ---------------------------------------------------------------------------------


def chat_executor(available):
    store = SimpleNamespace(model_enabled=lambda model: _true())
    executor = ChatExecutor(chat_service=SimpleNamespace(chat_store=store), get_agent=lambda agent_id: None)

    async def commands(cwd, add_dirs, agent_id):
        return available

    executor.commands = commands
    return executor


async def _true():
    return True


def spec_of(prompt: str) -> AttemptSpec:
    return AttemptSpec(
        attempt_id="a", run_id="r", attempt_no=1, agent_id="claude", project_ref="proj", cwd="C:/work/proj",
        add_dirs=(), prompt=prompt, script=None, extra_env={}, policy=None, model=None, max_duration_seconds=60,
        idle_end_seconds=None,
    )


@pytest.mark.asyncio
async def test_chat_preflight_warns_on_unknown_refuses_not_dispatchable_and_passes_the_rest():
    executor = chat_executor(AVAILABLE)

    assert await executor.preflight(spec_of("plain text")) == ()
    assert await executor.preflight(spec_of("/review 12")) == ()
    assert await executor.preflight(spec_of("/nao-existe now")) == (unknown_warning("nao-existe"),)
    long_name = "x" * 100
    assert (await executor.preflight(spec_of(f"/{long_name}")))[0]["command"] == long_name[:64]
    for prompt in ("/model opus", "/login"):
        with pytest.raises(PreflightError) as caught:
            await executor.preflight(spec_of(prompt))
        assert caught.value.code == "command_not_dispatchable"


# -- C20 / ADR-AUT-32: the run --------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_run_unknown_command_ends_succeeded_with_warnings(rig):
    calls = warn_on_unknown_slash(rig.executor)
    automation = await rig.automation(trigger_type="manual", command="/nao-existe {{card.title}}")
    card = await rig.card()
    run_row = await run_now(rig, automation, card)
    await until(lambda: rig.executor.sinks)

    started = await rig.store.get_run(run_row["id"])
    assert started["warnings"] == [{**unknown_warning("nao-existe"), "step": "main"}]  # written before the end
    end_main(rig.executor)
    row = await final(rig, run_row["id"])

    assert row["status"] == "succeeded_with_warnings"
    assert row["warnings"] == [{**unknown_warning("nao-existe"), "step": "main"}]
    attempts = await rig.store.attempts_of(run_row["id"])
    assert [a["status"] for a in attempts] == ["succeeded"]  # A1 = A: only the run is promoted
    assert "preflight" in calls and attempts[0]["id"] in calls  # admission and the attempt itself


@pytest.mark.asyncio
async def test_custom_unknown_command_promotes_and_marks_custom_step(rig):
    warn_on_unknown_slash(rig.executor)
    run_row, _card, executor = await fire(rig, {"custom": "/outro-inexistente agora"}, command="Review {{card.title}}")
    handle = executor.handles[-1]

    end_main(executor)
    running = await in_final_step(rig, run_row["id"])
    assert running["main_outcome"] == "succeeded" and running["warnings"] == []
    await until(lambda: handle.sent)
    assert handle.sent == ["/outro-inexistente agora"]
    end_main(executor, TurnEnded("ok", generation=1))
    row = await final(rig, run_row["id"])

    assert row["status"] == "succeeded_with_warnings" and row["on_finish_state"] == "done"
    assert row["warnings"] == [{**unknown_warning("outro-inexistente"), "step": "custom"}]


@pytest.mark.asyncio
async def test_custom_step_never_sent_keeps_no_unknown_warning(rig):
    """A2 = A: the warning of the custom step stands only once its text reached the agent."""
    warn_on_unknown_slash(rig.executor)
    run_row, _card, executor = await fire(rig, {"custom": "/outro-inexistente agora"}, command="Review {{card.title}}")
    handle = executor.handles[-1]
    handle.takes_followup = False  # the send fails

    end_main(executor)
    row = await final(rig, run_row["id"])

    assert row["status"] == "succeeded" and row["on_finish_state"] == "failed"
    assert row["warnings"] == [{"code": "on_finish_failed", "step": "custom", "reason": "step_failed"}]


@pytest.mark.asyncio
async def test_unknown_plus_tools_denied_keeps_both_warnings(rig):
    warn_on_unknown_slash(rig.executor)
    run_row, _card, executor = await fire(rig, {"custom": "/outro-inexistente"}, command="/nao-existe {{card.title}}")

    end_main(executor, TurnEnded("warnings", denials=("Bash",)))
    running = await in_final_step(rig, run_row["id"])
    assert running["main_outcome"] == "succeeded_with_warnings"
    await until(lambda: executor.handles[-1].sent)
    end_main(executor, TurnEnded("ok", generation=1))
    row = await final(rig, run_row["id"])

    assert row["status"] == "succeeded_with_warnings"
    assert row["warnings"] == [
        {**unknown_warning("nao-existe"), "step": "main"},
        {"code": "tools_denied", "tools": ["Bash"]},
        {**unknown_warning("outro-inexistente"), "step": "custom"},
    ]


@pytest.mark.asyncio
async def test_failed_run_with_unknown_command_stays_failed(rig):
    warn_on_unknown_slash(rig.executor)
    automation = await rig.automation(trigger_type="manual", command="/nao-existe {{card.title}}")
    run_row = await run_now(rig, automation, await rig.card())
    await until(lambda: rig.executor.sinks)

    rig.executor.sinks[-1](Closed(1))
    row = await final(rig, run_row["id"])

    assert row["status"] == "failed" and row["failure_kind"] == "process_exited"
    assert row["warnings"] == [{**unknown_warning("nao-existe"), "step": "main"}]


@pytest.mark.asyncio
async def test_retry_does_not_duplicate_warning(retry_rig):
    rig = retry_rig
    warn_on_unknown_slash(rig.executor)
    automation = await rig.automation(trigger_type="manual", command="/nao-existe {{card.title}}", retry_max=2)
    run_row = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    rig.executor.sinks[-1](Closed(1))
    waiting = await status_is(rig, run_row["id"], "waiting_retry")

    await reach_due(rig, waiting)
    await attempt_opened(rig, rig.executor, 2)
    rig.executor.sinks[-1](TurnEnded("ok"))
    row = await status_is(rig, run_row["id"], "succeeded_with_warnings")

    assert row["warnings"] == [{**unknown_warning("nao-existe"), "step": "main"}]
    assert row["attempt_count"] == 2


@pytest.mark.asyncio
async def test_recover_settlement_promotes_from_stored_warnings(rig):
    warn_on_unknown_slash(rig.executor)
    automation = await rig.automation(trigger_type="manual", command="/nao-existe {{card.title}}")
    run_row = await run_now(rig, automation, await rig.card())
    await until(lambda: rig.executor.sinks)
    real_update = rig.store.update_run
    failed = []

    async def flaky_update(run_id, **fields):
        # The end of the run raises once (`database is locked`): the recovery writes the end from the stored row.
        if "ended_at" in fields and "warnings" in fields and not failed:
            failed.append(fields["status"])
            raise RuntimeError("database is locked")
        return await real_update(run_id, **fields)

    rig.store.update_run = flaky_update
    end_main(rig.executor)
    row = await final(rig, run_row["id"])

    assert failed == ["succeeded_with_warnings"]
    assert row["status"] == "succeeded_with_warnings"
    assert row["warnings"] == [{**unknown_warning("nao-existe"), "step": "main"}]
    published = [payload for topic, payload in rig.published if topic == "run.finished"]
    assert published[-1]["status"] == "succeeded_with_warnings"


@pytest.mark.asyncio
async def test_preflight_returning_none_is_tolerated(rig):
    # The fakes written before lot 3.5 return None (the old signature): no warning, nothing breaks.
    automation = await rig.automation(trigger_type="manual", command="/nao-existe {{card.title}}")
    run_row = await run_now(rig, automation, await rig.card())
    await until(lambda: rig.executor.sinks)

    end_main(rig.executor)
    row = await final(rig, run_row["id"])

    assert row["status"] == "succeeded" and row["warnings"] == []


@pytest.mark.asyncio
async def test_slow_preflight_fails_the_attempt_instead_of_hanging(rig, monkeypatch):
    """The preflight shares the start's ceiling: one that never answers ends the run `failed spawn_failed`, nothing opens."""
    from app.automation import runner as runner_module

    monkeypatch.setattr(runner_module, "START_TIMEOUT_SECONDS", 0.2)

    calls = []

    async def never_answers(spec):
        calls.append(spec.attempt_id)
        if len(calls) > 1:  # the admission's own preflight answers; the attempt's never does
            await asyncio.sleep(3600)

    rig.executor.preflight = never_answers
    automation = await rig.automation(trigger_type="manual", command="Review {{card.title}}")
    run_row = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=await rig.card()))

    row = await final(rig, run_row["id"])

    assert (row["status"], row["failure_kind"]) == ("failed", "spawn_failed")
    assert rig.executor.handles == []  # no chat was opened


@pytest.mark.asyncio
async def test_attempt_open_refuses_not_dispatchable_as_failed(retry_rig):
    """A command that became one the app does not run while the run waited: the attempt's own preflight refuses it,
    the run ends `failed` with the code and no attempt opens."""
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", command="/ok {{card.title}}", retry_max=2)
    run_row = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    rig.executor.sinks[-1](Closed(1))
    waiting = await status_is(rig, run_row["id"], "waiting_retry")

    rig.executor.preflight_error = PreflightError("command_not_dispatchable", "/ok is not a command the app runs")
    await reach_due(rig, waiting)
    row = await status_is(rig, run_row["id"], "failed")

    assert row["failure_kind"] == "command_not_dispatchable"
    assert len(rig.executor.sinks) == 1  # the second attempt never started


# -- the monitor and the preview (HTTP) -------------------------------------------------------------------------------


def test_monitor_warning_is_the_real_code(slash_review):
    env = slash_review
    automation = create(env, use_card_folder=False, command="/nao-existe agora")
    started = run(env, automation["id"])
    assert started.status_code == 201, started.text
    wait_status(env, started.json()["id"], "succeeded_with_warnings")

    rows = env.client.get("/api/monitor/activity?source=automations").json()["rows"]

    row = next(r for r in rows if r["id"] == started.json()["id"])
    assert row["warning"] == "slash_command_unknown"


@pytest.mark.parametrize("stored,expected", [
    ([{"code": "tools_denied", "tools": ["Bash"]}, {"code": "slash_command_unknown", "command": "x", "step": "main"}], "tools_denied"),
    ([{"code": "slash_command_unknown", "command": "x", "step": "main"}, {"code": "tools_denied", "tools": ["Bash"]}], "slash_command_unknown"),
    ([{"code": "move_skipped"}, {"code": "slash_command_unknown", "command": "x", "step": "custom"}], "slash_command_unknown"),
    ([{"code": "move_skipped"}], "tools_denied"),  # a run "with warnings" from before lot 3.5 was always a denied tool
    ([], "tools_denied"),
])
def test_monitor_warning_follows_the_stored_order_of_the_promoting_warnings(slash_review, stored, expected):
    import json
    import sqlite3

    env = slash_review
    automation = create(env, use_card_folder=False, command="/nao-existe agora")
    started = run(env, automation["id"])
    run_id = started.json()["id"]
    wait_status(env, run_id, "succeeded_with_warnings")
    with sqlite3.connect(str(env.db)) as connection:
        connection.execute("UPDATE automation_runs SET warnings = ? WHERE id = ?", (json.dumps(stored), run_id))

    rows = env.client.get("/api/monitor/activity?source=automations").json()["rows"]

    assert next(r for r in rows if r["id"] == run_id)["warning"] == expected


def test_preview_does_not_refuse_unknown_command(slash_review):
    env = slash_review
    response = env.client.post("/api/automations/preview", json={"agent_id": "claude", "command": "/nao-existe agora"})

    assert response.status_code == 200, response.text
    assert response.json()["text"] == "/nao-existe agora" and response.json()["problems"] == []
