"""Adversarial QA of phase C (retry, actions on a waiting run, boot): boundaries of the wait, a cancel that meets a
slow close, a switch across kinds, the boot at the edge of the try counter, and the timer that must never spin."""
from __future__ import annotations

import asyncio
import math

import pytest

from app.automation import retry_policy, runner as runner_module
from app.automation.executors.base import Closed, Failed, RateLimited
from tests.test_automation_boot_reconcile import boot_rig, restart, running_run  # noqa: F401 - `boot_rig` is a fixture
from tests.test_automation_runner_retry import (  # noqa: F401 - `retry_rig` is a fixture used below
    attempt_opened, fail_last, reach_due, retry_rig, run_now, status_is, until,
)
from tests.test_automation_waiting_actions import refused, waiting_run

NOW = 1_000_000.0
DAY = 24 * 3600
WEEK = 7 * DAY


# -- resets_at boundaries (CA15) ----------------------------------------------------------------------------------


@pytest.mark.parametrize("resets_at,expected", [
    (NOW, NOW + 60),                      # equal to now: not in the future, table wait of retry 1
    (NOW + 0.001, NOW + 0.001 + 60),
    (NOW + WEEK, NOW + WEEK + 60),
    (NOW + 30 * DAY + 1, NOW + 60),       # more than 30 days away is not trusted: table (card 443, C10)
    (NOW - 5, NOW + 60),
    (math.inf, NOW + 60),
    (-math.inf, NOW + 60),
    (math.nan, NOW + 60),
    (None, NOW + 60),
])
def test_resets_at_boundaries(resets_at, expected):
    attempt = {"status": "failed", "agent_kind": "claude", "error_kind": "rate_limited", "resets_at": resets_at,
               "started_at": NOW, "ended_at": NOW}
    decision = retry_policy.decide_failure("claude", [attempt], 1, 1, "rate_limited", 429, NOW)
    assert decision.next_attempt_at == expected


@pytest.mark.parametrize("n,wait", [(0, 60), (-3, 60), (1, 60), (2, 300), (3, 900), (4, 3600), (5, 3600), (500, 3600)])
def test_backoff_clamps_out_of_range_counters(n, wait):
    assert retry_policy.backoff_seconds(n) == wait


@pytest.mark.parametrize("status,expected", [(None, False), (0, False), (428, False), (429, True), (499, False), (500, True), (599, True), (True, False)])
def test_claude_turn_failed_only_with_429_or_5xx(status, expected):
    assert retry_policy.is_retryable("claude", "turn_failed", status) is expected


@pytest.mark.parametrize("kind", ["", None, "Process_Exited", "process_exited ", "claude"])
def test_failure_kind_must_match_exactly(kind):
    assert retry_policy.is_retryable("terminal", kind) is False


@pytest.mark.parametrize("agent_kind", ["", "unknown", "Claude", None])
def test_unknown_agent_kind_never_retries(agent_kind):
    assert retry_policy.is_retryable(agent_kind or "", "process_exited") is False


# -- the runner on the real flow ----------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_claude_turn_failed_with_5xx_waits_and_without_status_does_not(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=2)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    waiting = await fail_last(rig, run["id"], Failed("turn_failed", api_error_status=503))
    assert waiting["status"] == "waiting_retry"
    await reach_due(rig, waiting)
    await attempt_opened(rig, rig.executor, 2)

    final = await fail_last(rig, run["id"], Failed("turn_failed", api_error_status=None))

    assert final["status"] == "failed" and final["failure_kind"] == "turn_failed" and final["warnings"] == []


@pytest.mark.asyncio
async def test_rate_limit_with_resets_beyond_thirty_days_uses_the_table(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=2)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    start = rig.clock()

    row = await fail_last(rig, run["id"], RateLimited(resets_at=start + 30 * DAY + 10))

    assert row["status"] == "waiting_retry" and row["next_attempt_at"] == start + 60


@pytest.mark.asyncio
async def test_cancel_that_meets_a_slow_close_of_a_retryable_failure_ends_cancelled(retry_rig, monkeypatch):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=3)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    gate = asyncio.Event()

    async def slow_close():
        await gate.wait()

    rig.executor.handles[0].close = slow_close
    rig.executor.sinks[-1](Closed(1))
    await until(lambda: _attempt_failed(rig, run["id"]))
    assert (await rig.store.get_run(run["id"]))["status"] == "running"  # closing, not waiting yet

    await rig.runner.cancel(run["id"])
    gate.set()

    final = await status_is(rig, run["id"], "cancelled", "waiting_retry", "failed")
    assert final["status"] == "cancelled" and final["failure_kind"] == "user_cancelled"
    await rig.idle()
    assert len(rig.executor.sinks) == 1


async def _attempt_failed(rig, run_id):
    rows = await rig.store.attempts_of(run_id)
    return rows and rows[-1]["status"] == "failed"


@pytest.mark.asyncio
async def test_a_close_that_hangs_does_not_keep_the_run_running_forever(retry_rig, monkeypatch):
    rig = retry_rig
    monkeypatch.setattr(runner_module, "CLOSE_TIMEOUT_SECONDS", 0.2)
    automation = await rig.automation(trigger_type="manual", retry_max=1)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)

    async def never():
        await asyncio.sleep(3600)

    rig.executor.handles[0].close = never
    rig.executor.sinks[-1](Closed(1))

    row = await status_is(rig, run["id"], "waiting_retry")
    assert row["attempt_count"] == 1


@pytest.mark.asyncio
async def test_cancel_after_success_changes_nothing(retry_rig):
    rig = retry_rig
    from app.automation.executors.base import TurnEnded

    automation = await rig.automation(trigger_type="manual", retry_max=2)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    rig.executor.sinks[-1](TurnEnded("ok"))
    await status_is(rig, run["id"], "succeeded")

    from app.automation.errors import AutomationError

    with pytest.raises(AutomationError) as caught:
        await rig.runner.cancel(run["id"])
    assert caught.value.code == "run_already_finished"


@pytest.mark.asyncio
async def test_timer_is_not_armed_for_a_due_run_waiting_for_a_slot(retry_rig):
    """A queued run already due, with every slot taken, must not arm a 0 s timer (no spin)."""
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=1)
    for n in range(4):
        await run_now(rig, automation, await rig.card(title=f"C{n}"))
    await attempt_opened(rig, rig.executor, 3)
    await rig.idle()
    rig.wakes.clear()

    for _ in range(5):
        await rig.runner._arm_wake()

    assert rig.wakes == []


@pytest.mark.asyncio
async def test_timer_targets_the_waiting_run_and_nothing_else(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig)
    rig.wakes.clear()

    await rig.runner._arm_wake()

    assert len(rig.wakes) == 1 and rig.wakes[0][0] == pytest.approx(run["next_attempt_at"] - rig.clock())


# -- switching the agent across kinds ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_switch_claude_to_codex_drops_the_model_and_keeps_the_time(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig, model="haiku", permission_mode="default", allowed_tools=[])

    switched = await rig.runner.switch_agent(run["id"], "codex")

    snapshot = switched["automation_snapshot"]
    assert (snapshot["agent_id"], snapshot["agent_kind"], snapshot["model"]) == ("codex", "codex", None)
    assert switched["next_attempt_at"] == run["next_attempt_at"] and switched["status"] == "waiting_retry"
    assert rig.codex.preflighted[-1].model is None
    await reach_due(rig, switched)
    await attempt_opened(rig, rig.codex, 1)
    assert rig.executor.sinks and len(rig.executor.sinks) == 1  # only the first claude attempt


@pytest.mark.asyncio
async def test_after_a_switch_the_new_kinds_table_decides(retry_rig):
    """A rate limit retries on claude but not on codex: the attempt row carries the new kind."""
    rig = retry_rig
    _, _, run = await waiting_run(rig, permission_mode="default", allowed_tools=[], retry_max=3)
    switched = await rig.runner.switch_agent(run["id"], "codex")
    await reach_due(rig, switched)
    await attempt_opened(rig, rig.codex, 1)

    final = await fail_last(rig, run["id"], RateLimited(resets_at=None), rig.codex, "failed", "waiting_retry")

    attempts = await rig.store.attempts_of(run["id"])
    assert attempts[-1]["agent_kind"] == "codex"
    assert final["status"] == "failed" and final["failure_kind"] == "rate_limited"


@pytest.mark.asyncio
async def test_switch_refused_for_unknown_run_and_for_a_running_one(retry_rig):
    rig = retry_rig
    error = await refused(rig.runner.switch_agent("nope", "codex"))
    assert error.code == "run_not_found"
    automation = await rig.automation(trigger_type="manual", retry_max=1)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    error = await refused(rig.runner.switch_agent(run["id"], "codex"))
    assert error.code == "run_not_waiting"
    error = await refused(rig.runner.retry_now(run["id"]))
    assert error.code == "run_not_waiting" and error.status == 409


@pytest.mark.asyncio
async def test_retry_now_then_second_retry_now_is_409(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig)
    await rig.runner.retry_now(run["id"])
    error = await refused(rig.runner.retry_now(run["id"]))
    assert error.code == "run_not_waiting"


@pytest.mark.asyncio
async def test_cancel_after_retry_now_while_still_queued_wins(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig)
    other = await rig.automation(trigger_type="manual", name="Other")
    for n in range(3):
        await run_now(rig, other, await rig.card(title=f"B{n}"))
    await attempt_opened(rig, rig.executor, 4)
    await rig.runner.retry_now(run["id"])

    await rig.runner.cancel(run["id"])
    rig.executor.sinks[1](Closed(0))
    await rig.idle()

    assert (await rig.store.get_run(run["id"]))["status"] == "cancelled"


# -- the boot at the edge of the counter -------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("retry_max,attempt_count,status", [
    (3, 3, "waiting_retry"),      # attempt_count - 1 = 2 < 3: one retry left
    (3, 4, "interrupted"),        # 4th try used: the cap is reached
    (1, 1, "waiting_retry"),
    (1, 2, "interrupted"),
    (0, 1, "interrupted"),
    (0, 0, "interrupted"),
    (1, 0, "waiting_retry"),      # a counter of 0 on a running row counts as 1 try
])
async def test_boot_cap_boundary(boot_rig, retry_max, attempt_count, status):
    rig = boot_rig
    run = await running_run(rig, retry_max=retry_max, attempt_count=attempt_count)

    await restart(rig)

    assert (await rig.store.get_run(run["id"]))["status"] == status


@pytest.mark.asyncio
async def test_boot_never_retries_a_run_with_cancel_requested_even_with_tries_left(boot_rig):
    rig = boot_rig
    run = await running_run(rig, retry_max=5)
    await rig.store.update_run(run["id"], cancel_requested_at=rig.clock())

    await restart(rig)

    row = await rig.store.get_run(run["id"])
    assert row["status"] == "cancelled" and row["ended_at"] == rig.clock()


@pytest.mark.asyncio
async def test_boot_of_a_codex_run_waits_like_any_agent(boot_rig):
    rig = boot_rig
    run = await running_run(rig, retry_max=2, snapshot_edit=lambda snap: {**snap, "agent_kind": "codex"})

    await restart(rig)

    assert (await rig.store.get_run(run["id"]))["status"] == "waiting_retry"


@pytest.mark.asyncio
async def test_boot_with_a_garbage_retry_max_does_not_crash(boot_rig):
    """A snapshot that a hand edit or a bug left with a non-numeric cap: the boot must still finish."""
    rig = boot_rig
    run = await running_run(rig, retry_max=2, snapshot_edit=lambda snap: {**snap, "retry_max": "many"})

    await restart(rig)

    row = await rig.store.get_run(run["id"])
    assert row["status"] == "interrupted" and row["failure_kind"] == "server_restart"  # a cap that is not a number is 0
