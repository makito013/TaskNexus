"""The retry of a failed attempt (ADR-AUT-15, contract C13; CA14, CA15, CA16, CA19): a retryable failure with a try
left waits in `waiting_retry` and the pump opens the next attempt in a new chat or terminal when it is due. Fake
executors and an injected clock (no real wait); the stores are real. The PTY cases go through the real `PtyExecutor`
and host with a fake process."""
from __future__ import annotations

import asyncio
import sqlite3
import sys
import time
from types import SimpleNamespace

import pytest
import pytest_asyncio

from app.automation.executors.base import Closed, Failed, RateLimited, StartError, TurnEnded
from app.automation.executors.chat import _Observer
from app.automation.models import TriggerContext
from app.automation.notify_registry import prompt_sha256
from tests.automation_event_rig import make_rig
from tests.test_automation_pty_executor import (  # noqa: F401 - `world`, `host` and `rig` are fixtures used below
    FakeProcess, _automation, _final_run, _shrink_wait_for, _started, _wait, host, rig, world,
)

needs_windows_folder_keys = pytest.mark.skipif(
    sys.platform != "win32",
    reason="the trust fixture writes the folder in lower case with backslashes, which only Windows reads as the same folder",
)


async def until(predicate, timeout=5.0):
    """Poll `predicate` (sync, or returning an awaitable) until it gives a truthy value."""
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        value = predicate()
        if asyncio.iscoroutine(value):
            value = await value
        if value:
            return value
        await asyncio.sleep(0.01)
    raise AssertionError("condition not reached in time")


@pytest_asyncio.fixture
async def retry_rig(tmp_path):
    rig = await make_rig(tmp_path)
    rig.wakes = []  # (delay, callback) of every timer the runner armed
    rig.runner._schedule = lambda delay, callback: rig.wakes.append((delay, callback)) or SimpleNamespace(cancel=lambda: None)
    rig.runner._clock_monotonic = rig.clock  # the hold after a capacity refusal ends when the test moves the clock
    yield rig
    await rig.stop()


async def run_now(rig, automation, card_id):
    return await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=card_id))


async def status_is(rig, run_id, *statuses):
    async def check():
        run = await rig.store.get_run(run_id)
        return run if run["status"] in statuses else None
    return await until(check)


async def attempt_opened(rig, executor, count):
    await until(lambda: len(executor.sinks) >= count)


async def fail_last(rig, run_id, event, executor=None, *expect):
    executor = executor or rig.executor
    executor.sinks[-1](event)
    return await status_is(rig, run_id, *(expect or ("waiting_retry", "failed")))


async def reach_due(rig, run):
    """Move the clock to the run's next attempt and let the pump open it."""
    rig.clock.now = run["next_attempt_at"]
    rig.runner.wake()
    await rig.idle()


# -- the count of tries (CA14) ------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_retry_max_six_gives_seven_attempts_then_retries_exhausted(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=6)
    card = await rig.card()
    run = await run_now(rig, automation, card)
    waits = []
    for number in range(1, 8):
        await attempt_opened(rig, rig.executor, number)
        failed_at = rig.clock()
        row = await fail_last(rig, run["id"], Closed(1))
        if number < 7:
            assert row["status"] == "waiting_retry" and row["failure_kind"] is None
            waits.append(row["next_attempt_at"] - failed_at)
            await reach_due(rig, row)

    final = await status_is(rig, run["id"], "failed")
    attempts = await rig.store.attempts_of(run["id"])
    assert waits == [60, 300, 900, 3600, 3600, 3600]
    assert final["failure_kind"] == "process_exited" and final["attempt_count"] == 7
    assert final["warnings"] == [{"code": "retries_exhausted", "attempts": 7}]
    assert [a["attempt_no"] for a in attempts] == [1, 2, 3, 4, 5, 6, 7]
    assert {a["status"] for a in attempts} == {"failed"} and {a["error_kind"] for a in attempts} == {"process_exited"}


@pytest.mark.asyncio
async def test_retry_max_zero_fails_on_first(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=0)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)

    final = await fail_last(rig, run["id"], Closed(1))

    assert final["status"] == "failed" and final["failure_kind"] == "process_exited"
    assert final["warnings"] == []  # no retry was allowed: nothing was exhausted
    assert final["next_attempt_at"] is None and len(rig.executor.sinks) == 1


@pytest.mark.asyncio
async def test_a_failure_outside_the_table_never_waits_even_with_tries_left(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=3)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)

    final = await fail_last(rig, run["id"], Failed("turn_failed", detail="subtype=error"))

    assert final["status"] == "failed" and final["failure_kind"] == "turn_failed"
    assert final["warnings"] == []  # not retryable: no `retries_exhausted`


# -- the same chat on every attempt, from the snapshot (CA16, card 443) ------------------------------------------------------------


@pytest.mark.asyncio
async def test_each_retry_goes_on_in_the_same_chat_closed_before_the_wait(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=2)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    status_at_close = []
    first = rig.executor.handles[0]
    original_close = first.close

    async def close():
        status_at_close.append((await rig.store.get_run(run["id"]))["status"])
        await original_close()

    first.close = close
    waiting = await fail_last(rig, run["id"], Closed(1))
    assert waiting["status"] == "waiting_retry"
    # The chat of attempt 1 was closed while the run was still running: never a waiting run with a live chat.
    assert status_at_close == ["running"] and first.closed == 1

    await reach_due(rig, waiting)
    await attempt_opened(rig, rig.executor, 2)
    attempts = await until(lambda: _two_attempts(rig, run["id"]))
    assert [a["chat_session_key"] for a in attempts] == ["chat-1", "chat-1"]
    assert [spec.resume_session_key for spec in rig.executor.specs] == [None, "chat-1"]
    assert rig.executor.specs[1].resume_ended_at == attempts[0]["ended_at"]
    assert rig.executor.specs[1].attempt_id != rig.executor.specs[0].attempt_id
    assert rig.executor.specs[1].attempt_no == 2


async def _two_attempts(rig, run_id):
    rows = await rig.store.attempts_of(run_id)
    return rows if len(rows) == 2 and rows[1]["chat_session_key"] else None


@pytest.mark.asyncio
async def test_retry_uses_snapshot_command_after_automation_edit(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=1, command="Original {{card.title}}")
    run = await run_now(rig, automation, await rig.card(title="T1"))
    await attempt_opened(rig, rig.executor, 1)
    waiting = await fail_last(rig, run["id"], Closed(1))

    await rig.store.update_automation(automation["id"], {"command": "Edited {{card.title}}", "agent_id": "codex"})
    await reach_due(rig, waiting)
    await attempt_opened(rig, rig.executor, 2)

    # The same command and card; only the random nonce of the data delimiters changes from one render to the next.
    assert rig.executor.specs[0].prompt.startswith("Original <card_data_")
    assert rig.executor.specs[1].prompt.startswith("Original <card_data_") and 'field="title">T1<' in rig.executor.specs[1].prompt
    assert rig.codex.specs == []  # the edit of the agent does not reach a run that already fired


# -- the slots and the pair (CA19) -------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_waiting_run_does_not_hold_a_slot(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=2)
    cards = [await rig.card(title=f"C{n}") for n in range(6)]
    waiting = []
    for card in cards[:3]:
        waiting.append(await run_now(rig, automation, card))
    await attempt_opened(rig, rig.executor, 3)
    for sink in list(rig.executor.sinks):
        sink(Closed(1))
    for run in waiting:
        await status_is(rig, run["id"], "waiting_retry")

    fresh = [await run_now(rig, automation, card) for card in cards[3:]]
    await attempt_opened(rig, rig.executor, 6)

    for run in fresh:
        assert (await status_is(rig, run["id"], "running"))["status"] == "running"
    assert len(rig.runner._queues) == 3


@pytest.mark.asyncio
async def test_waiting_run_keeps_pair_busy(retry_rig):
    rig = retry_rig
    automation = await rig.automation(retry_max=2)  # entered_column em_revisao
    card = await rig.card(status="a_fazer")
    await rig.move(card, "em_revisao")
    await rig.settle()
    await rig.open_due()
    [run] = await rig.runs(automation["id"])
    await attempt_opened(rig, rig.executor, 1)
    await fail_last(rig, run["id"], Closed(1))

    await rig.move(card, "a_fazer")
    await rig.move(card, "em_revisao")
    await rig.settle()

    assert [r["id"] for r in await rig.runs(automation["id"])] == [run["id"]]
    assert (await rig.store.get_automation(automation["id"]))["dedup_discarded_count"] == 1
    with pytest.raises(Exception) as refused:
        await run_now(rig, automation, card)
    assert getattr(refused.value, "code", None) == "run_already_active"


@pytest.mark.asyncio
async def test_abandoned_attempt_does_not_count(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=1)
    rig.executor.start_errors = [StartError("capacity_exceeded", retry_later=True)]
    run = await run_now(rig, automation, await rig.card())
    await until(lambda: _first_abandoned(rig, run["id"]))
    await until(lambda: rig.runner._hold_until > 0)  # the requeue finished and set its hold

    rig.clock.advance(6)  # past the hold after the capacity refusal
    rig.runner.wake()
    await attempt_opened(rig, rig.executor, 1)
    waiting = await fail_last(rig, run["id"], Closed(1))
    assert waiting["status"] == "waiting_retry" and waiting["attempt_count"] == 1

    await reach_due(rig, waiting)
    await attempt_opened(rig, rig.executor, 2)
    final = await fail_last(rig, run["id"], Closed(1), None, "failed")
    attempts = await rig.store.attempts_of(run["id"])
    assert [a["status"] for a in attempts] == ["abandoned", "failed", "failed"]
    assert final["attempt_count"] == 2 and final["warnings"] == [{"code": "retries_exhausted", "attempts": 2}]


async def _first_abandoned(rig, run_id):
    rows = await rig.store.attempts_of(run_id)
    return rows and rows[0]["status"] == "abandoned"


# -- the wait after a limit (CA15) -------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_rate_limited_with_resets_at_schedules_resets_plus_60(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=2)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    resets = rig.clock() + 2 * 3600

    waiting = await fail_last(rig, run["id"], RateLimited(resets_at=resets))

    assert waiting["status"] == "waiting_retry" and waiting["next_attempt_at"] == resets + 60
    attempt = (await rig.store.attempts_of(run["id"]))[0]
    assert attempt["error_kind"] == "rate_limited" and attempt["resets_at"] == resets
    await until(lambda: rig.wakes)
    assert rig.wakes[-1][0] == pytest.approx(2 * 3600 + 60)


@pytest.mark.asyncio
async def test_overage_rejected_with_status_allowed_is_not_rate_limit(retry_rig):
    """Regression of CA12 of phase 1 through the real chat observer: an overage refused while the plan still allows
    the turn is not a limit, so the run does not wait for any reset."""
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=2)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    observer = _Observer(rig.executor.sinks[-1])

    observer.on_live_event("rate_limit", {"detail": {"rate_limit_info": {"status": "allowed", "overage_status": "rejected"}}})
    observer.on_settled({"is_error": False, "permission_denials": []})

    final = await status_is(rig, run["id"], "succeeded", "waiting_retry", "failed")
    assert final["status"] == "succeeded" and final["next_attempt_at"] is None


# -- the timer of the pump (decision T6, carry-over of the phase B review) ---------------------------------------


@pytest.mark.asyncio
async def test_pump_wakes_at_next_attempt_without_tick(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=1)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    await fail_last(rig, run["id"], Closed(1))
    await until(lambda: rig.wakes)
    delay, callback = rig.wakes[-1]
    assert delay == 60

    rig.clock.advance(delay)
    callback()  # the timer the runner armed fires: no `wake()` from the test, no 15 s tick

    await attempt_opened(rig, rig.executor, 2)
    assert (await status_is(rig, run["id"], "running"))["attempt_count"] == 2


@pytest.mark.asyncio
async def test_two_interleaved_arm_wakes_keep_the_timer_of_the_freshest_read(retry_rig):
    """Carry-over of the phase B review: two `_arm_wake` racing around the query. The second one reads the newer,
    sooner due time; the older read must not overwrite its timer when it finishes last."""
    rig = retry_rig
    await rig.runner.shutdown()  # the pump stays out of it: only the two calls below arm timers
    rig.runner._stopping = False
    reads = iter([(asyncio.Event(), 3600.0), (None, 60.0)])
    gate_of_first = None
    real_next_wake_at = rig.store.next_wake_at

    async def next_wake_at(after):
        nonlocal gate_of_first
        gate, delay = next(reads)
        if gate is not None:
            gate_of_first = gate
            await gate.wait()
        return after + delay

    rig.store.next_wake_at = next_wake_at
    rig.wakes.clear()
    cancelled = []

    def schedule(delay, callback):
        rig.wakes.append((delay, callback))
        return SimpleNamespace(cancel=lambda: cancelled.append(delay))

    rig.runner._schedule = schedule
    first = asyncio.ensure_future(rig.runner._arm_wake())
    await until(lambda: gate_of_first is not None)
    second = asyncio.ensure_future(rig.runner._arm_wake())
    await asyncio.sleep(0.01)
    gate_of_first.set()
    await asyncio.gather(first, second)
    rig.store.next_wake_at = real_next_wake_at

    # Serialized: the first armed 3600, the second (the fresher read) replaced it with 60; 60 is the timer left.
    assert [delay for delay, _ in rig.wakes] == [3600.0, 60.0] and cancelled == [3600.0]


# -- codex and terminal through the real PTY executor (fake process) ---------------------------------------------


async def _retry_pty(rig, run_id):
    await rig.runner.retry_now(run_id)
    return await _wait(lambda: _attempts_of(rig, run_id, 2))


async def _attempts_of(rig, run_id, count):
    rows = await rig.store.attempts_of(run_id)
    return rows if len(rows) >= count and rows[count - 1]["status"] == "running" else None


@pytest.mark.asyncio
@needs_windows_folder_keys
async def test_codex_process_exited_and_no_turn_end_retry_in_new_pty(rig):
    automation = await _automation(rig.store, "codex", "reply ok")
    await rig.store.update_automation(automation["id"], {"retry_max": 2, "idle_end_seconds": 1})
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    await _started(rig.store, run["id"])
    FakeProcess.instances[-1].exit(1)  # process_exited
    waiting = await _final_run(rig.store, run["id"])
    assert waiting["status"] == "waiting_retry"

    attempts = await _retry_pty(rig, run["id"])
    assert len(FakeProcess.instances) == 2  # a new PTY, a new key
    assert attempts[0]["pty_key"] != attempts[1]["pty_key"]
    second = FakeProcess.instances[-1]
    token = next(iter(rig.notify._entries))
    rig.notify.deliver(token, {"thread_id": "th", "input_count": 1, "last_input_sha256": prompt_sha256("other")})
    second.tee.publish(b"tui frame")
    second.tee.last_byte_at = time.monotonic() - 5  # silent past the inactivity limit, with no turn end
    waiting = await _wait(lambda: _status_after(rig, run["id"], 2))
    assert waiting["status"] == "waiting_retry"
    assert [a["error_kind"] for a in await rig.store.attempts_of(run["id"])] == ["process_exited", "no_turn_end"]


async def _status_after(rig, run_id, attempts):
    run = await rig.store.get_run(run_id)
    return run if run["attempt_count"] >= attempts and run["status"] not in ("queued", "running") else None


@pytest.mark.asyncio
@needs_windows_folder_keys
async def test_codex_project_not_trusted_never_retries(rig, world):
    automation = await _automation(rig.store, "codex", "reply ok")
    await rig.store.update_automation(automation["id"], {"retry_max": 3})
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    await _started(rig.store, run["id"])
    FakeProcess.instances[-1].exit(1)
    waiting = await _final_run(rig.store, run["id"])
    (world.home / "config.toml").write_text("", encoding="utf-8")  # the folder is no longer trusted

    await rig.runner.retry_now(run["id"])
    final = await _wait(lambda: _status_after(rig, run["id"], 2))

    assert waiting["status"] == "waiting_retry"
    assert final["status"] == "failed" and final["failure_kind"] == "codex_project_not_trusted"
    assert final["warnings"] == []  # a refusal is not a retryable failure: nothing was exhausted
    assert len(FakeProcess.instances) == 1


@pytest.mark.asyncio
async def test_terminal_nonzero_exit_retries(rig):
    automation = await _automation(rig.store, "pwsh", "exit 3")
    await rig.store.update_automation(automation["id"], {"retry_max": 1})
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    await _started(rig.store, run["id"])
    FakeProcess.instances[-1].exit(3)
    waiting = await _final_run(rig.store, run["id"])
    assert waiting["status"] == "waiting_retry"

    await _retry_pty(rig, run["id"])
    FakeProcess.instances[-1].exit(3)
    final = await _wait(lambda: _status_after(rig, run["id"], 2))

    assert final["status"] == "failed" and final["failure_kind"] == "nonzero_exit"
    assert final["warnings"] == [{"code": "retries_exhausted", "attempts": 2}]
    assert [a["exit_code"] for a in await rig.store.attempts_of(run["id"])] == [3, 3]


@pytest.mark.asyncio
async def test_terminal_timeout_does_not_retry(rig, monkeypatch):
    automation = await _automation(rig.store, "pwsh", "cmd /c pause", max_duration=60)
    await rig.store.update_automation(automation["id"], {"retry_max": 2})
    monkeypatch.setattr(asyncio, "wait_for", _shrink_wait_for(asyncio.wait_for, 60, 0.05))
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))

    final = await _final_run(rig.store, run["id"])

    assert final["status"] == "failed" and final["failure_kind"] == "timeout"
    assert final["warnings"] == [] and final["attempt_count"] == 1 and len(FakeProcess.instances) == 1


# -- a store error after the attempt was written (the end stands, no retry) --------------------------------------


def lock_run_writes_after_the_attempt_is_written(rig, times=1):
    """The next `times` run writes raise `database is locked` once the attempt has its final state (the store shares
    `sessions.db` with the chat store)."""
    state = {"armed": False, "left": times}
    write_attempt, write_run = rig.store.update_attempt, rig.store.update_run

    async def update_attempt(attempt_id, **fields):
        result = await write_attempt(attempt_id, **fields)
        if fields.get("status") in ("succeeded", "failed", "cancelled"):
            state["armed"] = True
        return result

    async def update_run(run_id, **fields):
        if state["armed"] and state["left"] > 0:
            state["left"] -= 1
            raise sqlite3.OperationalError("database is locked")
        return await write_run(run_id, **fields)

    rig.store.update_attempt, rig.store.update_run = update_attempt, update_run
    return state


@pytest.mark.asyncio
async def test_a_store_error_after_a_success_is_written_ends_succeeded_and_never_runs_again(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=3)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    lock = lock_run_writes_after_the_attempt_is_written(rig)

    rig.executor.sinks[-1](TurnEnded("ok"))
    final = await status_is(rig, run["id"], "succeeded", "failed", "waiting_retry")
    await until(lambda: run["id"] not in rig.runner._tasks)

    attempts = await rig.store.attempts_of(run["id"])
    assert lock["left"] == 0  # the error did happen
    assert final["status"] == "succeeded" and final["next_attempt_at"] is None
    assert [(a["status"], a["error_kind"]) for a in attempts] == [("succeeded", None)]  # not rewritten
    assert rig.executor.handles[0].closed == 1 and len(rig.executor.sinks) == 1


@pytest.mark.asyncio
async def test_a_store_error_after_a_non_retryable_failure_is_written_ends_failed_without_retry(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=3)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    lock_run_writes_after_the_attempt_is_written(rig)

    rig.executor.sinks[-1](Failed("turn_failed", detail="subtype=error"))
    final = await status_is(rig, run["id"], "failed", "waiting_retry")
    await until(lambda: run["id"] not in rig.runner._tasks)

    attempts = await rig.store.attempts_of(run["id"])
    assert final["status"] == "failed" and final["failure_kind"] == "turn_failed"
    assert [(a["status"], a["error_kind"]) for a in attempts] == [("failed", "turn_failed")]  # never spawn_failed
    assert rig.executor.handles[0].closed == 1 and len(rig.executor.sinks) == 1


@pytest.mark.asyncio
async def test_a_store_error_after_a_retryable_failure_is_written_ends_failed_and_closes_the_chat(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=3)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    lock_run_writes_after_the_attempt_is_written(rig)

    rig.executor.sinks[-1](Closed(1))
    final = await status_is(rig, run["id"], "failed", "waiting_retry")
    await until(lambda: run["id"] not in rig.runner._tasks)

    assert final["status"] == "failed" and final["failure_kind"] == "process_exited"
    assert rig.executor.handles[0].closed == 1


@pytest.mark.asyncio
async def test_when_no_end_can_be_written_the_run_stays_running_for_the_boot_and_the_chat_closes(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=3)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    lock_run_writes_after_the_attempt_is_written(rig, times=10)

    rig.executor.sinks[-1](TurnEnded("ok"))
    await until(lambda: run["id"] not in rig.runner._tasks)

    row = await rig.store.get_run(run["id"])
    attempts = await rig.store.attempts_of(run["id"])
    assert row["status"] == "running"  # the next boot reconciles it
    assert [(a["status"], a["error_kind"]) for a in attempts] == [("succeeded", None)]
    assert rig.executor.handles[0].closed == 1


# -- card 413: the name of the conversation is the same on every try ------------------------------------------------


@pytest.mark.asyncio
async def test_every_attempt_carries_the_same_name_for_a_new_chat(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=1, command="check the build")
    run = await run_now(rig, automation, None)
    await attempt_opened(rig, rig.executor, 1)
    row = await fail_last(rig, run["id"], Closed(1))

    await reach_due(rig, row)
    await attempt_opened(rig, rig.executor, 2)

    assert [spec.title for spec in rig.executor.specs] == ["On review 1", "On review 1"]
