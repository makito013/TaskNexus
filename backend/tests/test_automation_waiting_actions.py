"""The actions on a run waiting for a retry (RF10, CA18, ADR-AUT-15): cancel, retry now, switch the agent; and the
races of each of them against the promotion of the pump (decision T12 with contingency C46: a cancel always wins, the
other two answer 409 `run_not_waiting` when they lose). Also the cancel that meets a retryable failure (C45)."""
from __future__ import annotations

import dataclasses
from types import SimpleNamespace

import pytest

from app.automation.errors import AutomationError
from app.automation.executors.base import Closed, PreflightError, TurnEnded
from tests.automation_event_rig import AGENT_KINDS
from tests.test_automation_runner_retry import (  # noqa: F401 - `retry_rig` is a fixture used below
    attempt_opened, fail_last, reach_due, retry_rig, run_now, status_is, until,
)

AGENTS = {**AGENT_KINDS, "claude-alt": "claude"}


def with_agents(rig) -> None:
    """A second claude account (`claude-alt`) besides the agents of the rig."""
    rig.runner.deps = dataclasses.replace(
        rig.runner.deps,
        get_agent=lambda agent_id: SimpleNamespace(id=agent_id, ia=AGENTS[agent_id]) if agent_id in AGENTS else None,
    )


async def waiting_run(rig, executor=None, **overrides):
    """A manual run whose first attempt failed (process_exited) and now waits for retry 2."""
    executor = executor or rig.executor
    overrides.setdefault("retry_max", 2)
    automation = await rig.automation(trigger_type="manual", **overrides)
    card = await rig.card()
    run = await run_now(rig, automation, card)
    await attempt_opened(rig, executor, 1)
    executor.sinks[-1](Closed(1))
    row = await status_is(rig, run["id"], "waiting_retry")
    await until(lambda: run["id"] not in rig.runner._tasks)  # the attempt's task ended (its last wake is out)
    await rig.idle()
    return automation, card, row


async def refused(call) -> AutomationError:
    with pytest.raises(AutomationError) as caught:
        await call
    return caught.value


# -- cancel -----------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_cancel_waiting_frees_pair(retry_rig):
    rig = retry_rig
    automation, card, run = await waiting_run(rig)

    await rig.runner.cancel(run["id"])

    row = await rig.store.get_run(run["id"])
    assert row["status"] == "cancelled" and row["failure_kind"] == "user_cancelled"
    assert row["ended_at"] == rig.clock() and row["cancel_requested_at"] == rig.clock()
    again = await run_now(rig, automation, card)  # the pair is free again
    assert again["status"] == "queued"


@pytest.mark.asyncio
async def test_a_cancelled_waiting_run_never_opens_when_it_would_have_been_due(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig)
    await rig.runner.cancel(run["id"])

    await reach_due(rig, run)

    assert len(rig.executor.sinks) == 1 and (await rig.store.get_run(run["id"]))["status"] == "cancelled"


# -- retry now --------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_retry_now_queues_before_original_time(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig)
    rig.clock.advance(1)  # 59 s before the attempt was due

    queued = await rig.runner.retry_now(run["id"])
    assert queued["status"] == "queued" and queued["next_attempt_at"] == rig.clock() == queued["queued_at"]
    await rig.idle()

    await attempt_opened(rig, rig.executor, 2)
    assert rig.clock() < run["next_attempt_at"]


@pytest.mark.asyncio
async def test_retry_now_respects_concurrency_limit(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig)
    other = await rig.automation(trigger_type="manual", name="Other")
    for title in ("B1", "B2", "B3"):
        await run_now(rig, other, await rig.card(title=title))
    await attempt_opened(rig, rig.executor, 4)  # the three others hold every slot

    await rig.runner.retry_now(run["id"])
    await rig.idle()
    assert (await rig.store.get_run(run["id"]))["status"] == "queued" and len(rig.executor.sinks) == 4

    rig.executor.sinks[1](TurnEnded("ok"))  # one of the others ends: its slot goes to the retried run
    await attempt_opened(rig, rig.executor, 5)
    assert (await status_is(rig, run["id"], "running"))["attempt_count"] == 2


@pytest.mark.asyncio
async def test_retry_now_keeps_attempt_count(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig)

    queued = await rig.runner.retry_now(run["id"])
    assert queued["attempt_count"] == 1
    await rig.idle()
    await attempt_opened(rig, rig.executor, 2)
    running = await status_is(rig, run["id"], "running")
    assert running["attempt_count"] == 2 and running["started_at"] == run["started_at"]


# -- switch the agent -------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_switch_agent_next_attempt_uses_new_agent(retry_rig):
    rig = retry_rig
    with_agents(rig)
    _, _, run = await waiting_run(rig, model="haiku")

    switched = await rig.runner.switch_agent(run["id"], "claude-alt")
    assert switched["automation_snapshot"]["agent_id"] == "claude-alt"
    assert switched["automation_snapshot"]["model"] == "haiku"  # claude to claude keeps the model
    await reach_due(rig, switched)
    await attempt_opened(rig, rig.executor, 2)

    attempts = await until(lambda: _attempts(rig, run["id"], 2))
    assert [a["agent_id"] for a in attempts] == ["claude", "claude-alt"]
    assert rig.executor.specs[1].agent_id == "claude-alt"


async def _attempts(rig, run_id, count):
    rows = await rig.store.attempts_of(run_id)
    return rows if len(rows) == count else None


@pytest.mark.asyncio
async def test_switch_agent_keeps_next_attempt_at(retry_rig):
    rig = retry_rig
    with_agents(rig)
    _, _, run = await waiting_run(rig)

    switched = await rig.runner.switch_agent(run["id"], "claude-alt")

    assert switched["status"] == "waiting_retry" and switched["next_attempt_at"] == run["next_attempt_at"]


@pytest.mark.asyncio
async def test_switch_claude_with_tool_list_to_codex_refused(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig, permission_mode="tool_list", allowed_tools=["Read"])

    error = await refused(rig.runner.switch_agent(run["id"], "codex"))

    assert (error.code, error.field, error.status) == ("capability_unsupported", "allowed_tools", 422)
    assert (await rig.store.get_run(run["id"]))["automation_snapshot"]["agent_id"] == "claude"
    assert rig.codex.preflighted == []  # refused before any preflight


@pytest.mark.asyncio
async def test_switch_to_or_from_terminal_refused(retry_rig):
    rig = retry_rig
    _, _, claude_run = await waiting_run(rig)
    _, _, terminal_run = await waiting_run(
        rig, rig.terminal, name="Script", agent_id="bash", agent_kind="terminal", command="exit 3", allowed_tools=[],
    )

    to_terminal = await refused(rig.runner.switch_agent(claude_run["id"], "bash"))
    from_terminal = await refused(rig.runner.switch_agent(terminal_run["id"], "claude"))

    assert (to_terminal.code, to_terminal.field) == ("capability_unsupported", "agent_id")
    assert (from_terminal.code, from_terminal.field) == ("capability_unsupported", "agent_id")


@pytest.mark.asyncio
async def test_switch_with_custom_step_to_terminal_refused(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig, on_finish={"custom": "Reply DONE."})

    error = await refused(rig.runner.switch_agent(run["id"], "bash"))

    assert error.code == "capability_unsupported"
    snapshot = (await rig.store.get_run(run["id"]))["automation_snapshot"]
    assert snapshot["agent_id"] == "claude" and snapshot["on_finish"] == {"custom": "Reply DONE."}


@pytest.mark.asyncio
async def test_switch_runs_new_agent_preflight(retry_rig):
    rig = retry_rig
    with_agents(rig)
    _, _, run = await waiting_run(rig)
    rig.executor.preflight_error = PreflightError("model_not_allowed", "not for this account")
    before = len(rig.executor.preflighted)

    error = await refused(rig.runner.switch_agent(run["id"], "claude-alt"))

    assert (error.code, error.field) == ("model_not_allowed", "agent_id")
    assert rig.executor.preflighted[before].agent_id == "claude-alt"
    row = await rig.store.get_run(run["id"])
    assert row["automation_snapshot"]["agent_id"] == "claude" and row["warnings"] == []


@pytest.mark.asyncio
async def test_switch_to_an_unknown_agent_is_agent_unavailable(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig)

    error = await refused(rig.runner.switch_agent(run["id"], "nobody"))

    assert (error.code, error.field) == ("agent_unavailable", "agent_id")


@pytest.mark.asyncio
async def test_switch_writes_agent_switched_warning_and_the_final_state_keeps_it(retry_rig):
    rig = retry_rig
    with_agents(rig)
    _, _, run = await waiting_run(rig, retry_max=1)

    switched = await rig.runner.switch_agent(run["id"], "claude-alt")
    assert switched["warnings"] == [{"code": "agent_switched", "from": "claude", "to": "claude-alt"}]
    await reach_due(rig, switched)
    await attempt_opened(rig, rig.executor, 2)
    final = await fail_last(rig, run["id"], Closed(1), None, "failed")

    assert final["warnings"] == [
        {"code": "agent_switched", "from": "claude", "to": "claude-alt"},
        {"code": "retries_exhausted", "attempts": 2},
    ]


@pytest.mark.asyncio
async def test_switch_to_the_same_agent_changes_nothing(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig)

    same = await rig.runner.switch_agent(run["id"], "claude")

    assert same["warnings"] == [] and same["automation_snapshot"] == run["automation_snapshot"]


# -- only a waiting run takes the actions -----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_actions_on_non_waiting_run_409(retry_rig):
    rig = retry_rig
    with_agents(rig)
    automation = await rig.automation(trigger_type="manual", retry_max=0)
    running = await run_now(rig, automation, await rig.card(title="R"))
    await attempt_opened(rig, rig.executor, 1)
    rig.executor.capacity = False
    queued = await run_now(rig, automation, await rig.card(title="Q"))

    for run in (running, queued):
        for call in (rig.runner.retry_now(run["id"]), rig.runner.switch_agent(run["id"], "claude-alt")):
            error = await refused(call)
            assert (error.code, error.status) == ("run_not_waiting", 409)
    rig.executor.sinks[0](Closed(1))
    await status_is(rig, running["id"], "failed")
    error = await refused(rig.runner.retry_now(running["id"]))
    assert (error.code, error.status) == ("run_not_waiting", 409)
    error = await refused(rig.runner.cancel(running["id"]))
    assert (error.code, error.status) == ("run_already_finished", 409)
    error = await refused(rig.runner.retry_now("f" * 32))
    assert (error.code, error.status) == ("run_not_found", 404)


# -- races against the promotion (T12, C46) ---------------------------------------------------------------------


async def _due(rig, run):
    """The run is due and the pump cannot open it (no slot of the executor): only the promotion moves it."""
    rig.executor.capacity = False
    rig.clock.now = run["next_attempt_at"]


@pytest.mark.asyncio
@pytest.mark.parametrize("promote_first", [True, False])
async def test_cancel_races_promote_always_cancels(retry_rig, promote_first):
    rig = retry_rig
    _, _, run = await waiting_run(rig)
    await _due(rig, run)

    if promote_first:
        assert await rig.store.promote_due_retries(rig.clock()) == 1
        await rig.runner.cancel(run["id"])
    else:
        await rig.runner.cancel(run["id"])
        assert await rig.store.promote_due_retries(rig.clock()) == 0

    rig.executor.capacity = True
    rig.runner.wake()
    await rig.idle()
    row = await rig.store.get_run(run["id"])
    assert row["status"] == "cancelled" and row["failure_kind"] == "user_cancelled"
    assert len(rig.executor.sinks) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("promote_first", [True, False])
async def test_retry_now_races_promote_only_one_wins(retry_rig, promote_first):
    rig = retry_rig
    _, _, run = await waiting_run(rig)
    await _due(rig, run)

    if promote_first:
        assert await rig.store.promote_due_retries(rig.clock()) == 1
        error = await refused(rig.runner.retry_now(run["id"]))
        assert error.code == "run_not_waiting"
        assert (await rig.store.get_run(run["id"]))["queued_at"] == run["next_attempt_at"]
    else:
        await rig.runner.retry_now(run["id"])
        assert await rig.store.promote_due_retries(rig.clock()) == 0
    assert (await rig.store.get_run(run["id"]))["status"] == "queued"


@pytest.mark.asyncio
@pytest.mark.parametrize("promote_first", [True, False])
async def test_switch_races_promote_only_one_wins(retry_rig, promote_first):
    rig = retry_rig
    with_agents(rig)
    _, _, run = await waiting_run(rig)
    await _due(rig, run)

    if promote_first:
        assert await rig.store.promote_due_retries(rig.clock()) == 1
        error = await refused(rig.runner.switch_agent(run["id"], "claude-alt"))
        assert error.code == "run_not_waiting"
        expected = "claude"
    else:
        await rig.runner.switch_agent(run["id"], "claude-alt")
        assert await rig.store.promote_due_retries(rig.clock()) == 1
        expected = "claude-alt"
    row = await rig.store.get_run(run["id"])
    assert row["status"] == "queued" and row["automation_snapshot"]["agent_id"] == expected


@pytest.mark.asyncio
async def test_a_switch_that_loses_after_its_preflight_is_409_and_writes_nothing(retry_rig):
    rig = retry_rig
    with_agents(rig)
    _, _, run = await waiting_run(rig)
    await _due(rig, run)
    original = rig.executor.preflight

    async def preflight_then_promote(spec):
        await original(spec)
        await rig.store.promote_due_retries(rig.clock())  # the pump wins while the switch checks the agent

    rig.executor.preflight = preflight_then_promote
    error = await refused(rig.runner.switch_agent(run["id"], "claude-alt"))

    row = await rig.store.get_run(run["id"])
    assert error.code == "run_not_waiting"
    assert row["automation_snapshot"]["agent_id"] == "claude" and row["warnings"] == []


# -- a cancel that meets a retryable failure (contingency C45) --------------------------------------------------


@pytest.mark.asyncio
async def test_a_retryable_failure_that_meets_a_cancel_ends_cancelled(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=2)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    # The cancel was written but its token has not reached the attempt when the failure arrives.
    await rig.store.update_run(run["id"], only_if=("running",), cancel_requested_at=rig.clock())

    final = await fail_last(rig, run["id"], Closed(1), None, "cancelled", "waiting_retry", "failed")

    assert final["status"] == "cancelled" and final["failure_kind"] == "user_cancelled"
    assert final["next_attempt_at"] is None


@pytest.mark.asyncio
async def test_a_cancel_landing_while_the_run_starts_waiting_still_cancels(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=2)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    original = rig.store.update_run

    async def update_run(run_id, only_if=None, **fields):
        if fields.get("status") == "waiting_retry":
            # The user's cancel lands between the settle's read and its write: only `cancel_requested_at` on a
            # running run, which the settle never saw.
            await original(run_id, only_if=("running",), cancel_requested_at=rig.clock())
        return await original(run_id, only_if=only_if, **fields)

    rig.store.update_run = update_run
    final = await fail_last(rig, run["id"], Closed(1), None, "cancelled")
    rig.store.update_run = original

    assert final["failure_kind"] == "user_cancelled"
    await reach_due(rig, {"next_attempt_at": rig.clock() + 3600})
    assert len(rig.executor.sinks) == 1


@pytest.mark.asyncio
async def test_a_cancel_that_misses_both_states_looks_again(retry_rig):
    """The run is running when the cancel reads it, and its attempt fails into `waiting_retry` between the cancel's
    two writes: the cancel must not answer for a write that changed nothing."""
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=2)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    original = rig.store.update_run
    moved = []

    async def update_run(run_id, only_if=None, **fields):
        if only_if == ("running",) and set(fields) == {"cancel_requested_at"} and not moved:
            moved.append(True)
            await original(run_id, only_if=("running",), status="waiting_retry", next_attempt_at=rig.clock() + 60)
        return await original(run_id, only_if=only_if, **fields)

    rig.store.update_run = update_run
    result = await rig.runner.cancel(run["id"])
    rig.store.update_run = original

    assert moved and result["status"] == "cancelled" and result["failure_kind"] == "user_cancelled"
