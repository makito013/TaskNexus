"""Card 443: a run goes on in the chat it already has, waits for a usage limit without using a try, and never touches a
conversation somebody is working in. The runner over a fake executor and an injected clock; the last section is the
whole app (real chat service, store and executor) over a scripted engine, with the real clock."""
from __future__ import annotations

import asyncio
import dataclasses
import sqlite3
import time
from types import SimpleNamespace

import pytest

from app.automation.executors.base import Closed, Failed, RateLimited, StartError, TurnEnded
from app.automation.models import TriggerContext
from app.automation.service import AutomationService
from app.chat.engine import EngineMessage, SpawnFailed
from app.chat.service import RESUME_MESSAGE
from tests.automation_event_rig import automation_values
from tests.chat_fakes import assistant_text, default_on_query, init_message, result_message, task_message
from tests.test_automation_boot_reconcile import boot_rig, restart, running_run  # noqa: F401 - `boot_rig` is a fixture
from tests.test_automation_runner_retry import (  # noqa: F401 - `retry_rig` is a fixture used below
    attempt_opened, fail_last, reach_due, retry_rig, run_now, status_is, until,
)
from tests.test_automation_waiting_actions import waiting_run, with_agents
from tests.test_chat_endpoints import PROJECT, env, wait_until  # noqa: F401 - `env` is a fixture
from tests.test_chat_service_resume import _clear_command, _reset_and_write, profile  # noqa: F401 - a fixture

HOUR = 3600
DAY = 24 * HOUR


def count_notices(rig) -> list:
    """The notices of "Ao finalizar" that were sent, for automations created with `NOTIFY`."""
    sent = []

    async def notify_run(run, status):
        sent.append((run["id"], status))
        return "sent"

    rig.runner.deps = rig.deps = dataclasses.replace(rig.runner.deps, notify_run=notify_run)
    return sent


NOTIFY = {"on_finish": {"notify": True}}


def finished(rig, run) -> list[str]:
    return [payload["status"] for topic, payload in rig.published if topic == "run.finished" and payload["run_id"] == run["id"]]


async def left(rig, run, rows=1):
    """Attempt number `rows` of the run ended and left the runner: the run as it was left, waiting or finished."""
    async def check():
        row = await rig.store.get_run(run["id"])
        over = len(await rig.store.attempts_of(run["id"])) == rows and run["id"] not in rig.runner._tasks
        return row if over and row["status"] not in ("queued", "running") else None
    return await until(check)


async def postponed(rig, run):
    """The pump looked at the run and sent it back to wait."""
    async def check():
        row = await rig.store.get_run(run["id"])
        return row if row["status"] == "waiting_retry" and row["next_attempt_at"] > rig.clock() else None
    return await until(check)


async def attempts(rig, run) -> list[tuple]:
    return [(a["status"], a["error_kind"], a["chat_session_key"]) for a in await rig.store.attempts_of(run["id"])]


# -- the usage limit (CA02, CA03, CA04, CA13, CA18) ----------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_limit_waits_without_any_retry_allowed_and_goes_on_in_the_same_chat(retry_rig):
    rig = retry_rig
    notices = count_notices(rig)
    automation = await rig.automation(trigger_type="manual", retry_max=0, **NOTIFY)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    for number in (1, 2):  # a new limit right after the resume waits again
        waiting = await fail_last(rig, run["id"], RateLimited(resets_at=rig.clock() + 2 * HOUR))
        assert waiting["status"] == "waiting_retry" and waiting["next_attempt_at"] == rig.clock() + 2 * HOUR + 60
        await left(rig, run, number)
        assert notices == [] and not rig.runner.waits_for_chat(run["id"])
        await reach_due(rig, waiting)
        await attempt_opened(rig, rig.executor, number + 1)
    rig.executor.sinks[-1](TurnEnded("ok"))
    final = await status_is(rig, run["id"], "succeeded", "failed")

    assert final["status"] == "succeeded" and final["warnings"] == []
    assert {key for _, _, key in await attempts(rig, run)} == {"chat-1"}


@pytest.mark.asyncio
async def test_a_limit_keeps_the_tries_for_the_real_failures(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=1)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    for number, event in ((2, RateLimited(resets_at=rig.clock() + HOUR)), (3, Closed(1))):
        waiting = await fail_last(rig, run["id"], event)
        assert waiting["status"] == "waiting_retry"
        await reach_due(rig, waiting)
        await attempt_opened(rig, rig.executor, number)

    final = await fail_last(rig, run["id"], Closed(1))
    assert final["status"] == "failed" and final["warnings"] == [{"code": "retries_exhausted", "attempts": 2}]


@pytest.mark.asyncio
async def test_the_runs_of_a_card_tell_the_tries_without_the_waits_for_the_limit(retry_rig):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=1)
    card = await rig.card()
    run = await run_now(rig, automation, card)
    await attempt_opened(rig, rig.executor, 1)
    waiting = await fail_last(rig, run["id"], RateLimited(resets_at=rig.clock() + HOUR))
    await reach_due(rig, waiting)
    await attempt_opened(rig, rig.executor, 2)
    await fail_last(rig, run["id"], Closed(1))

    [listed] = (await AutomationService.card_runs(SimpleNamespace(
        store=rig.store, _card_run_out=AutomationService._card_run_out), card, 10))["runs"]

    assert (listed["attempt_count"], listed["tries_used"]) == (2, 1)


@pytest.mark.asyncio
async def test_limits_that_go_past_eight_days_end_the_run_with_one_notice(retry_rig):
    rig = retry_rig
    notices = count_notices(rig)
    automation = await rig.automation(trigger_type="manual", retry_max=6, **NOTIFY)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    waiting = await fail_last(rig, run["id"], RateLimited(resets_at=rig.clock() + 5 * DAY))
    await reach_due(rig, waiting)
    await attempt_opened(rig, rig.executor, 2)

    rig.executor.sinks[-1](RateLimited(resets_at=rig.clock() + 5 * DAY))
    final = await left(rig, run, 2)

    assert final["status"] == "failed" and final["failure_kind"] == "limit_wait_expired"
    assert final["warnings"] == [] and notices == [(run["id"], "failed")] and finished(rig, run) == ["failed"]


# -- a busy conversation, before the attempt opens (CA12, CA13, CA19, C5, C6) --------------------------------------


@pytest.mark.asyncio
async def test_a_busy_conversation_postpones_the_run_without_an_attempt_and_the_others_go_on(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig, max_concurrent_runs=1)
    rig.executor.busy_keys.add("chat-1")
    for _ in range(2):  # as many times as it takes
        await reach_due(rig, await rig.store.get_run(run["id"]))
        row = await postponed(rig, run)
        assert row["next_attempt_at"] == rig.clock() + 60 and row["attempt_count"] == 1
        assert rig.runner.waits_for_chat(run["id"])
    assert len(await attempts(rig, run)) == 1 and rig.runner._queues == {} and rig.runner._hold_until == 0
    assert rig.published[-1] == ("run.waiting", {
        "run_id": run["id"], "next_attempt_at": rig.clock() + 60, "waiting_for_chat": True})

    other = await rig.automation(trigger_type="manual", name="Other")
    await run_now(rig, other, await rig.card(title="Other"))
    await attempt_opened(rig, rig.executor, 2)
    assert rig.executor.specs[1].resume_session_key is None

    rig.executor.busy_keys.clear()
    await reach_due(rig, row)
    await attempt_opened(rig, rig.executor, 3)
    assert rig.executor.specs[2].resume_session_key == "chat-1" and not rig.runner.waits_for_chat(run["id"])
    assert (await status_is(rig, run["id"], "running"))["attempt_count"] == 2


@pytest.mark.asyncio
async def test_a_conversation_busy_for_eight_days_ends_the_run_with_one_notice(retry_rig):
    rig = retry_rig
    notices = count_notices(rig)
    _, _, run = await waiting_run(rig, **NOTIFY)
    rig.executor.busy_keys.add("chat-1")
    rig.clock.advance(8 * DAY)
    rig.runner.wake()

    final = await status_is(rig, run["id"], "failed")
    await rig.idle()

    assert final["failure_kind"] == "chat_busy_expired" and final["ended_at"] == rig.clock()
    assert notices == [(run["id"], "failed")] and finished(rig, run) == ["failed"]
    assert rig.runner._queues == {} and len(await attempts(rig, run)) == 1 and not rig.runner.waits_for_chat(run["id"])


@pytest.mark.asyncio
async def test_a_question_about_the_conversation_that_fails_opens_the_attempt(retry_rig):
    """C6: an error there would leave the run at the head of the queue for good."""
    rig = retry_rig
    _, _, run = await waiting_run(rig)

    async def broken(key):
        raise RuntimeError("boom")

    rig.executor.conversation_busy = broken
    await reach_due(rig, run)
    await attempt_opened(rig, rig.executor, 2)

    assert rig.executor.specs[1].resume_session_key == "chat-1"


@pytest.mark.asyncio
async def test_the_first_attempt_asks_nothing_about_a_conversation(retry_rig):
    rig = retry_rig
    await run_now(rig, await rig.automation(trigger_type="manual"), await rig.card())
    await attempt_opened(rig, rig.executor, 1)

    assert rig.executor.busy_asked == []


@pytest.mark.parametrize("action", ["cancel", "retry_now", "switch_agent"])
@pytest.mark.asyncio
async def test_every_action_on_a_run_waiting_for_its_chat_takes_the_mark_off(retry_rig, action):
    rig = retry_rig
    with_agents(rig)
    _, _, run = await waiting_run(rig)
    rig.executor.busy_keys.add("chat-1")
    await reach_due(rig, run)
    await postponed(rig, run)
    assert rig.runner.waits_for_chat(run["id"])
    rig.executor.busy_keys.clear()

    await getattr(rig.runner, action)(run["id"], *(["claude-alt"] if action == "switch_agent" else []))

    assert not rig.runner.waits_for_chat(run["id"])


@pytest.mark.parametrize("late", [0, 8 * DAY])  # within the deadline, and past it
@pytest.mark.asyncio
async def test_a_cancel_during_the_question_wins_over_the_postponement(retry_rig, late):
    rig = retry_rig
    _, _, run = await waiting_run(rig)
    run["next_attempt_at"] += late

    async def cancelled_meanwhile(key):
        await rig.runner.cancel(run["id"])
        return True

    rig.executor.conversation_busy = cancelled_meanwhile
    await reach_due(rig, run)
    await status_is(rig, run["id"], "cancelled")
    await until(lambda: rig.runner._queues == {})

    assert finished(rig, run) == ["cancelled"]
    assert not rig.runner.waits_for_chat(run["id"])


@pytest.mark.asyncio
async def test_another_agent_opens_a_chat_of_its_own(retry_rig):
    rig = retry_rig
    with_agents(rig)
    _, _, run = await waiting_run(rig)
    await rig.runner.switch_agent(run["id"], "claude-alt")
    await reach_due(rig, run)
    await attempt_opened(rig, rig.executor, 2)

    assert rig.executor.specs[1].resume_session_key is None and rig.executor.busy_asked == []


# -- an attempt that could not go on in the conversation (CA05, CA19, C4, C7) --------------------------------------


@pytest.mark.asyncio
async def test_a_conversation_taken_at_the_last_moment_uses_no_try(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig, retry_max=1)
    rig.executor.start_errors = [StartError("conversation_busy", "another process")]
    await reach_due(rig, run)
    row = await left(rig, run, 2)

    assert row["status"] == "waiting_retry" and row["next_attempt_at"] == rig.clock() + 60 and row["attempt_count"] == 1
    assert rig.runner.waits_for_chat(run["id"]) and rig.runner._hold_until == 0
    assert (await attempts(rig, run))[1] == ("abandoned", "conversation_busy", "chat-1")

    await reach_due(rig, row)
    await attempt_opened(rig, rig.executor, 2)
    assert rig.executor.specs[1].resume_session_key == "chat-1"
    # The person's words are judged from the end of the attempt that ran, not of the one that did not.
    assert rig.executor.specs[1].resume_ended_at == (await rig.store.attempts_of(run["id"]))[0]["ended_at"]
    final = await fail_last(rig, run["id"], Closed(1), None, "failed")
    assert final["attempt_count"] == 2 and final["warnings"] == [{"code": "retries_exhausted", "attempts": 2}]


@pytest.mark.asyncio
async def test_a_conversation_taken_at_the_last_moment_past_the_deadline_ends_the_run(retry_rig):
    rig = retry_rig
    notices = count_notices(rig)
    _, _, run = await waiting_run(rig, **NOTIFY)
    rig.executor.start_errors = [StartError("conversation_busy", "another process")]
    rig.clock.advance(8 * DAY)
    rig.runner.wake()
    final = await left(rig, run, 2)

    assert (final["status"], final["failure_kind"]) == ("failed", "chat_busy_expired")
    assert notices == [(run["id"], "failed")] and finished(rig, run) == ["failed"]


@pytest.mark.asyncio
async def test_a_lost_conversation_gives_way_to_a_new_one_at_once_with_one_warning(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig, retry_max=1)
    rig.executor.start_errors = [StartError("resume_unavailable", "No conversation found")]
    await reach_due(rig, run)
    await attempt_opened(rig, rig.executor, 2)
    running = await status_is(rig, run["id"], "running")

    assert rig.executor.specs[1].resume_session_key is None and running["attempt_count"] == 2
    assert running["warnings"] == [{"code": "conversation_restarted", "reason": "resume_unavailable"}]
    rig.executor.sinks[-1](TurnEnded("ok"))
    final = await status_is(rig, run["id"], "succeeded", "succeeded_with_warnings")
    assert final["status"] == "succeeded" and final["warnings"] == running["warnings"]
    assert await attempts(rig, run) == [
        ("failed", "process_exited", "chat-1"), ("abandoned", "resume_unavailable", "chat-1"), ("succeeded", None, "chat-2")]


@pytest.mark.asyncio
async def test_a_conversation_the_api_refuses_is_closed_before_the_new_one_opens(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig, retry_max=1)
    await reach_due(rig, run)
    await attempt_opened(rig, rig.executor, 2)

    rig.executor.sinks[-1](Failed("resume_rejected", api_error_status=400))
    await attempt_opened(rig, rig.executor, 3)

    assert rig.executor.handles[1].closed == 1 and rig.executor.specs[2].resume_session_key is None
    assert (await attempts(rig, run))[1] == ("abandoned", "resume_rejected", "chat-1")
    assert (await status_is(rig, run["id"], "running"))["attempt_count"] == 2


@pytest.mark.asyncio
async def test_only_the_second_failed_resume_in_a_row_opens_a_new_conversation(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig, retry_max=1)
    rig.executor.start_errors = [StartError("resume_failed", "connect timed out")]
    await reach_due(rig, run)
    row = await left(rig, run, 2)
    assert row["status"] == "waiting_retry" and row["next_attempt_at"] == rig.clock() + 60 and row["warnings"] == []
    assert not rig.runner.waits_for_chat(run["id"])  # nobody is using it: it just did not come up

    rig.executor.start_errors = [StartError("resume_failed", "connect timed out")]
    await reach_due(rig, row)
    await attempt_opened(rig, rig.executor, 2)
    running = await status_is(rig, run["id"], "running")

    assert rig.executor.specs[1].resume_session_key is None and running["attempt_count"] == 2
    assert running["warnings"] == [{"code": "conversation_restarted", "reason": "resume_failed"}]


@pytest.mark.parametrize("code", ["conversation_busy", "resume_failed", "resume_unavailable"])
@pytest.mark.asyncio
async def test_a_cancel_asked_while_the_resume_was_failing_ends_the_run(retry_rig, code):
    rig = retry_rig
    _, _, run = await waiting_run(rig)

    async def start(spec, sink):
        await rig.runner.cancel(run["id"])
        raise StartError(code)

    rig.executor.start = start
    await reach_due(rig, run)
    row = await left(rig, run, 2)

    assert row["status"] == "cancelled" and row["warnings"] == [] and not rig.runner.waits_for_chat(run["id"])
    assert finished(rig, run) == ["cancelled"]


@pytest.mark.asyncio
async def test_no_slot_for_the_resume_keeps_the_conversation_for_the_next_attempt(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig)
    rig.executor.start_errors = [StartError("capacity", retry_later=True)]
    await reach_due(rig, run)
    await until(lambda: rig.runner._hold_until > 0)
    rig.clock.advance(6)
    rig.runner.wake()
    await attempt_opened(rig, rig.executor, 2)

    assert rig.executor.specs[1].resume_session_key == "chat-1"
    assert (await status_is(rig, run["id"], "running"))["attempt_count"] == 2


# -- the boot (CA09, C7) -------------------------------------------------------------------------------------------


async def cut_after_the_attempt_was_written(rig, **attempt_fields):
    """A run resumed once whose server stopped between the write of its second attempt and the write of the run."""
    run = await running_run(rig, retry_max=0)
    rows = await rig.store.attempts_of(run["id"])
    await rig.store.update_attempt(rows[0]["id"], status="failed", error_kind="process_exited", ended_at=rig.clock())
    second = await rig.store.insert_attempt(run["id"], 2, "claude", "claude")
    await rig.store.update_attempt(second["id"], chat_session_key="chat-1", ended_at=rig.clock(), **attempt_fields)
    await rig.store.update_run(run["id"], attempt_count=2)
    return run


@pytest.mark.asyncio
async def test_the_boot_gives_the_try_back_to_a_postponed_run(boot_rig):
    rig = boot_rig
    run = await cut_after_the_attempt_was_written(rig, status="abandoned", error_kind="conversation_busy")

    assert (await restart(rig))["waiting"] == 1
    row = await rig.store.get_run(run["id"])

    assert row["status"] == "waiting_retry" and row["attempt_count"] == 1 and row["next_attempt_at"] == rig.clock() + 60
    assert rig.fresh.waits_for_chat(run["id"])


@pytest.mark.asyncio
async def test_the_boot_sends_a_run_with_a_lost_conversation_to_a_new_one(boot_rig):
    rig = boot_rig
    run = await cut_after_the_attempt_was_written(rig, status="abandoned", error_kind="resume_unavailable")

    assert (await restart(rig))["queued"] == 1
    await until(lambda: len(rig.executor.specs) == 2)
    row = await rig.store.get_run(run["id"])

    assert rig.executor.specs[1].resume_session_key is None and row["attempt_count"] == 2
    assert row["warnings"] == [{"code": "conversation_restarted", "reason": "resume_unavailable"}]


@pytest.mark.parametrize("late", [0, 9 * DAY])
@pytest.mark.asyncio
async def test_a_cancel_asked_before_the_stop_wins_over_the_postponement_at_the_boot(boot_rig, late):
    rig = boot_rig
    run = await cut_after_the_attempt_was_written(rig, status="abandoned", error_kind="conversation_busy")
    await rig.store.update_run(run["id"], cancel_requested_at=rig.clock())
    rig.clock.advance(late)

    await restart(rig)

    assert (await rig.store.get_run(run["id"]))["status"] == "cancelled"


@pytest.mark.parametrize("resets_in,status,failure", [(HOUR, "waiting_retry", None), (9 * DAY, "failed", "limit_wait_expired")])
@pytest.mark.asyncio
async def test_the_boot_keeps_the_end_of_the_limit(boot_rig, resets_in, status, failure):
    rig = boot_rig
    resets = rig.clock() + resets_in
    run = await cut_after_the_attempt_was_written(rig, status="failed", error_kind="rate_limited", resets_at=resets)

    await restart(rig)
    row = await rig.store.get_run(run["id"])

    assert (row["status"], row["failure_kind"]) == (status, failure)
    assert row["next_attempt_at"] == (resets + 60 if status == "waiting_retry" else None)


@pytest.mark.parametrize("attempt,late,failure", [
    ({"status": "failed", "error_kind": "rate_limited"}, 0, "limit_wait_expired"),
    ({"status": "abandoned", "error_kind": "conversation_busy"}, 8 * DAY, "chat_busy_expired"),
])
@pytest.mark.asyncio
async def test_a_deadline_past_at_the_boot_ends_the_run_with_one_notice(boot_rig, attempt, late, failure):
    rig = boot_rig
    notices = count_notices(rig)
    resets_at = rig.clock() + 9 * DAY if failure == "limit_wait_expired" else None
    run = await cut_after_the_attempt_was_written(rig, resets_at=resets_at, **attempt)
    await rig.store.update_run(run["id"], automation_snapshot={**run["automation_snapshot"], **NOTIFY})
    rig.clock.advance(late)

    await restart(rig)
    row = await rig.store.get_run(run["id"])

    assert (row["status"], row["failure_kind"], row["ended_at"]) == ("failed", failure, rig.clock())
    assert notices == [(run["id"], "failed")] and row["attention_at"] == rig.clock()


@pytest.mark.asyncio
async def test_a_stop_in_the_middle_of_a_resume_ends_the_chat_at_the_boot_and_resumes_it_again(boot_rig):
    rig = boot_rig
    _, _, run = await waiting_run_of(rig)
    started, closed = asyncio.Event(), []
    real_start, real_reconcile = rig.executor.start, rig.executor.reconcile

    async def hangs(spec, sink):
        started.set()
        await asyncio.sleep(3600)

    async def reconcile(attempt):
        closed.append(attempt["chat_session_key"])
        await real_reconcile(attempt)

    rig.executor.start, rig.executor.reconcile = hangs, reconcile
    await rig.runner.retry_now(run["id"])
    await started.wait()
    await restart(rig)
    row = await rig.store.get_run(run["id"])
    assert closed == ["chat-1"] and row["status"] == "waiting_retry" and row["attempt_count"] == 2

    rig.executor.start = real_start
    await rig.fresh.retry_now(run["id"])
    await until(lambda: len(rig.executor.specs) == 2)
    assert rig.executor.specs[1].resume_session_key == "chat-1"


async def waiting_run_of(rig):
    automation = await rig.automation(trigger_type="manual", retry_max=3)
    card = await rig.card()
    run = await run_now(rig, automation, card)
    await attempt_opened(rig, rig.executor, 1)
    rig.executor.sinks[-1](Closed(1))
    await status_is(rig, run["id"], "waiting_retry")
    await until(lambda: run["id"] not in rig.runner._tasks)
    return automation, card, run


# -- "Tentar agora" while the attempt before is still leaving (CA21) -----------------------------------------------


@pytest.mark.asyncio
async def test_a_retry_now_that_meets_the_end_of_the_attempt_keeps_its_slot_and_its_cancel(retry_rig, monkeypatch):
    rig = retry_rig
    automation = await rig.automation(trigger_type="manual", retry_max=2)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    old_task = rig.runner._tasks[run["id"]]
    leaving, go_on = asyncio.Event(), asyncio.Event()
    get_run = rig.store.get_run

    async def held_get_run(run_id):
        row = await get_run(run_id)
        if asyncio.current_task() is old_task and row["status"] == "waiting_retry":
            leaving.set()
            await go_on.wait()
        return row

    monkeypatch.setattr(rig.store, "get_run", held_get_run)
    rig.executor.sinks[-1](Closed(1))
    await leaving.wait()  # the run waits, and its first attempt did not leave the runner yet
    await rig.runner.retry_now(run["id"])
    await attempt_opened(rig, rig.executor, 2)
    await status_is(rig, run["id"], "running")
    go_on.set()
    await old_task

    assert set(rig.runner._queues) == {run["id"]} == set(rig.runner._tasks)  # the new attempt still counts
    await rig.runner.cancel(run["id"])
    await status_is(rig, run["id"], "cancelled")
    assert rig.executor.handles[1].cancelled == ["user"]  # the agent was told, not only the row
    await until(lambda: rig.runner._queues == {} and rig.runner._tasks == {})


# -- a write refused by a lock while the attempt ended -------------------------------------------------------------


def refuse_the_next_run_write(rig):
    """The next state written on a run, once its attempt is final, raises `database is locked`."""
    state = {"armed": False, "refused": 0}
    write_attempt, write_run = rig.store.update_attempt, rig.store.update_run

    async def update_attempt(attempt_id, **fields):
        await write_attempt(attempt_id, **fields)
        state["armed"] = state["armed"] or fields.get("status") in ("failed", "abandoned")

    async def update_run(run_id, **fields):
        if state["armed"] and not state["refused"]:
            state["refused"] = 1
            raise sqlite3.OperationalError("database is locked")
        return await write_run(run_id, **fields)

    rig.store.update_attempt, rig.store.update_run = update_attempt, update_run
    return state


@pytest.mark.parametrize("resets_in,status,failure", [(HOUR, "waiting_retry", None), (9 * DAY, "failed", "limit_wait_expired")])
@pytest.mark.asyncio
async def test_a_store_error_does_not_lose_the_wait_for_a_limit(retry_rig, resets_in, status, failure):
    rig = retry_rig
    run = await run_now(rig, await rig.automation(trigger_type="manual", retry_max=0), await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    state = refuse_the_next_run_write(rig)

    rig.executor.sinks[-1](RateLimited(resets_at=rig.clock() + resets_in))
    row = await left(rig, run, 1)

    assert state["refused"] == 1 and (row["status"], row["failure_kind"]) == (status, failure)


@pytest.mark.asyncio
async def test_a_store_error_does_not_turn_a_busy_conversation_into_a_failure(retry_rig):
    rig = retry_rig
    _, _, run = await waiting_run(rig, retry_max=1)
    state = {}

    async def start(spec, sink):
        state.update(refuse_the_next_run_write(rig))
        raise StartError("conversation_busy")

    rig.executor.start = start
    await reach_due(rig, run)
    row = await left(rig, run, 2)

    assert row["status"] == "waiting_retry" and row["attempt_count"] == 1 and rig.runner.waits_for_chat(run["id"])


# -- the whole app over a scripted engine --------------------------------------------------------------------------


def _start_run(env, **overrides):
    main = env.main
    automation = env.client.portal.call(lambda: main.automation_store.create_automation(automation_values(
        trigger_type="manual", trigger_config=None, folder_ref=PROJECT, command="do the work", **overrides)))
    return env.client.portal.call(main.automation_runner.enqueue, automation["id"], TriggerContext(source="manual"))["id"]


def _run(env, run_id):
    return env.client.portal.call(env.main.automation_store.get_run, run_id)


def _attempts(env, run_id):
    return env.client.portal.call(env.main.automation_store.attempts_of, run_id)


def _reaches(env, run_id, *statuses):
    wait_until(lambda: _run(env, run_id)["status"] in statuses)
    wait_until(lambda: run_id not in env.main.automation_runner._tasks)
    return _run(env, run_id)


def _limited(resets_at, worked):
    async def answer(process, text):
        work = [assistant_text("half of it")] if worked else []
        process.push(init_message(process.session_id), *work, result_message(is_error=True, api_error_status=429))

    return answer


@pytest.mark.parametrize("worked,message", [(True, RESUME_MESSAGE), (False, "do the work")])
def test_the_run_goes_on_in_its_chat_with_the_same_process_rules(env, profile, worked, message):
    env.engine.on_query = _limited(time.time() + HOUR, worked)
    run_id = _start_run(env, retry_max=1)
    assert _reaches(env, run_id, "waiting_retry", "failed")["status"] == "waiting_retry"
    first = env.engine.specs[-1]
    env.engine.on_query = default_on_query

    env.client.portal.call(env.main.automation_runner.retry_now, run_id)
    final = _reaches(env, run_id, "succeeded", "failed")

    spec = env.engine.specs[-1]
    assert final["status"] == "succeeded" and final["warnings"] == [] and env.engine.spawns == 2
    assert len({row["chat_session_key"] for row in _attempts(env, run_id)}) == 1
    assert spec.resume == first.session_id and spec.unattended == first.unattended
    assert spec.unattended.allowed_tools == ("Read",) and spec.permission_mode == first.permission_mode
    assert env.engine.last.queries[0] == message


def test_a_conversation_the_api_refuses_opens_a_new_chat_with_the_original_command(env, profile):
    env.engine.on_query = _limited(time.time() + HOUR, True)
    run_id = _start_run(env, retry_max=1)
    _reaches(env, run_id, "waiting_retry")

    async def refuse_the_history(process, text):
        if process.spec.resume:
            process.push(init_message(process.session_id), result_message(is_error=True, api_error_status=400))
        else:
            await default_on_query(process, text)

    env.engine.on_query = refuse_the_history
    env.client.portal.call(env.main.automation_runner.retry_now, run_id)
    final = _reaches(env, run_id, "succeeded", "failed")

    rows = _attempts(env, run_id)
    assert final["status"] == "succeeded" and final["attempt_count"] == 2
    assert final["warnings"] == [{"code": "conversation_restarted", "reason": "resume_rejected"}]
    assert [row["status"] for row in rows] == ["failed", "abandoned", "succeeded"]
    assert rows[1]["chat_session_key"] == rows[0]["chat_session_key"] != rows[2]["chat_session_key"]
    assert env.engine.last.queries[0] == "do the work" and env.events(rows[0]["chat_session_key"])["last_seq"] > 0


def _waiting_in_its_chat(env, retry_max):
    """A run that worked, failed and waits: `(run id, chat key)`."""
    env.engine.on_query = _limited(time.time() + HOUR, True)
    run_id = _start_run(env, retry_max=retry_max)
    assert _reaches(env, run_id, "waiting_retry", "failed")["status"] == "waiting_retry"
    env.engine.on_query = default_on_query
    return run_id, _attempts(env, run_id)[0]["chat_session_key"]


@pytest.mark.parametrize("clear", [_reset_and_write, _clear_command])
@pytest.mark.parametrize("later", ["another agent failed", "the server stopped"])
def test_a_chat_cleared_before_a_later_attempt_gives_way_to_a_new_one(env, profile, clear, later):
    """The attempt that ended after the clear never ran in the cleared chat, which lost the request of the run."""
    run_id, key = _waiting_in_its_chat(env, 4)
    clear(env, key)
    store, runner = env.main.automation_store, env.main.automation_runner

    async def another_attempt():
        if later == "another agent failed":
            attempt = await store.insert_attempt(run_id, 2, "gemini-main", "gemini")
            await store.update_attempt(
                attempt["id"], status="failed", error_kind="process_exited", ended_at=time.time())
            await store.update_run(run_id, attempt_count=2)
        else:  # between the write of the attempt and the look for a reset
            agent_id = (await store.attempts_of(run_id))[0]["agent_id"]
            attempt = await store.insert_attempt(run_id, 2, agent_id, "claude")
            await store.update_attempt(attempt["id"], chat_session_key=key)
            await store.update_run(run_id, status="running", attempt_count=2)
            await runner._reconcile_running(await store.get_run(run_id))

    env.client.portal.call(another_attempt)
    env.client.portal.call(runner.retry_now, run_id)
    final = _reaches(env, run_id, "succeeded", "failed")

    assert final["status"] == "succeeded"
    assert final["warnings"] == [{"code": "conversation_restarted", "reason": "resume_unavailable"}]
    assert _attempts(env, run_id)[-1]["chat_session_key"] != key and env.engine.last.queries == ["do the work"]


def test_a_chat_whose_process_never_came_up_is_not_promised_nor_warned_about(env, profile):
    env.engine.fail_with = SpawnFailed("process_error", "boom")
    run_id = _start_run(env, retry_max=2)
    for _ in range(2):
        assert _reaches(env, run_id, "waiting_retry", "failed")["status"] == "waiting_retry"
        assert _listed(env, run_id)["resumes_chat"] is False
        env.client.portal.call(env.main.automation_runner.retry_now, run_id)
    final = _reaches(env, run_id, "failed")

    assert final["warnings"] == [{"code": "retries_exhausted", "attempts": 3}]
    rows = _attempts(env, run_id)
    assert [row["error_kind"] for row in rows] == ["spawn_failed"] * 3
    assert len({row["chat_session_key"] for row in rows}) == 3


@pytest.mark.parametrize("broken", ["the process", "the process, then a task ends", "the store"])
def test_a_resume_message_that_waited_and_could_not_be_sent_fails_the_attempt(env, profile, monkeypatch, broken):
    """The CLI was in a turn of its own, so the message waited for its end; the process is alive when it is lost."""
    monkeypatch.setattr("app.chat.runtime.UNATTENDED_SETTLE_GRACE_SECONDS", 0.05)
    run_id, key = _waiting_in_its_chat(env, 2)
    service, spawn = env.main.chat_service, env.engine.spawn
    clear_hidden = service.chat_store.clear_hidden

    async def spawn_with_an_open_turn(spec, callbacks):
        process = await spawn(spec, callbacks)
        process.push(init_message(process.session_id), assistant_text("a task ended"))
        return process

    async def clear_once_the_turn_is_open(session_key):
        await clear_hidden(session_key)
        while not service.manager.get(session_key).turn.active:
            await asyncio.sleep(0.01)

    async def refuse(process, text):
        raise OSError("pipe")

    monkeypatch.setattr(env.engine, "spawn", spawn_with_an_open_turn)
    monkeypatch.setattr(service.chat_store, "clear_hidden", clear_once_the_turn_is_open)
    env.engine.on_query = refuse
    env.client.portal.call(env.main.automation_runner.retry_now, run_id)
    wait_until(lambda: (runtime := service.manager.get(key)) is not None and len(runtime.turn.queue) == 1)
    process, runtime = env.engine.last, service.manager.get(key)
    if broken == "the store":
        publish = runtime.hub.publish

        async def locked(kind, payload):
            if kind in ("message.dequeued", "message.discarded"):
                raise sqlite3.OperationalError("database is locked")
            return await publish(kind, payload)

        monkeypatch.setattr(runtime.hub, "publish", locked)
    tasks = [task_message("started", "a9", is_backgrounded=True),
             task_message("notification", "a9", status="completed")] if "task" in broken else []
    env.client.portal.call(process.push, result_message(), *tasks)
    row = _reaches(env, run_id, "waiting_retry", "succeeded", "failed")

    last = _attempts(env, run_id)[-1]
    assert (row["status"], last["status"], last["error_kind"]) == ("waiting_retry", "failed", "process_exited")
    assert process.closed and process.queries == ([] if broken == "the store" else [RESUME_MESSAGE])


def test_a_person_in_the_chat_makes_the_run_wait_and_is_never_cut(env, profile):
    env.engine.on_query = _limited(time.time() + HOUR, True)
    run_id = _start_run(env, retry_max=1)
    _reaches(env, run_id, "waiting_retry")
    key = _attempts(env, run_id)[0]["chat_session_key"]

    async def never_ends(process, text):
        process.push(init_message(process.session_id), assistant_text("working for the person"))

    env.engine.on_query = never_ends
    env.client.portal.call(env.main.chat_service.send, key, "a question of mine")
    process, spawns = env.engine.last, env.engine.spawns
    env.client.portal.call(env.main.automation_runner.retry_now, run_id)
    wait_until(lambda: env.main.automation_runner.waits_for_chat(run_id))

    row = _run(env, run_id)
    assert row["status"] == "waiting_retry" and row["attempt_count"] == 1 and len(_attempts(env, run_id)) == 1
    assert env.engine.spawns == spawns and not process.closed and process.queries == ["a question of mine"]

    env.client.portal.call(process.push, result_message())
    wait_until(lambda: not env.main.chat_service.manager.get(key).working)
    env.engine.on_query = default_on_query
    env.client.portal.call(env.main.automation_runner.retry_now, run_id)
    assert _reaches(env, run_id, "succeeded", "failed")["status"] == "succeeded"
    assert env.engine.last.queries[0] == RESUME_MESSAGE


# -- what the screens are told (T10) -------------------------------------------------------------------------------

_RESUME_FIELDS = ("tries_used", "limit_waits", "limit_wait", "waiting_for_chat", "chat_session_key", "resumes_chat")


def _listed(env, run_id) -> dict:
    return next(run for run in env.client.get("/api/automations/runs").json()["runs"] if run["id"] == run_id)


def _told(payload: dict) -> tuple:
    return tuple(payload[name] for name in _RESUME_FIELDS)


def test_the_screens_are_told_how_a_run_waits_and_where_it_goes_on(env, profile):
    async def limited_with_reset(process, text):
        info = {"rate_limit_info": {"status": "rejected", "resets_at": time.time() + HOUR}}
        process.push(init_message(process.session_id), assistant_text("half of it"),
                     EngineMessage(kind="rate_limit", data=info), result_message(is_error=True, api_error_status=429))

    env.engine.on_query = limited_with_reset
    run_id = _start_run(env, retry_max=0)
    assert _reaches(env, run_id, "waiting_retry", "failed")["status"] == "waiting_retry"
    first = _attempts(env, run_id)[0]
    key = first["chat_session_key"]

    expected = (0, 1, True, False, key, True)
    assert _told(_listed(env, run_id)) == expected
    assert _told(env.client.get(f"/api/automations/runs/{run_id}").json()) == expected
    row = next(row for row in env.client.get("/api/monitor/activity?source=automations").json()["rows"]
               if row["id"] == run_id)
    assert _told(row) == expected and row["refs"]["chat_session_key"] == key

    # An attempt that never got into the conversation is not what the run waits for, and one without a chat does not
    # take "Abrir chat" away.
    env.client.portal.call(env.main.automation_store.insert_attempt, run_id, 2, first["agent_id"], "claude")
    abandoned = _attempts(env, run_id)[1]
    env.client.portal.call(lambda: env.main.automation_store.update_attempt(
        abandoned["id"], status="abandoned", error_kind="conversation_busy", ended_at=time.time()))
    env.main.automation_runner._waiting_for_chat.add(run_id)

    assert _told(_listed(env, run_id)) == (0, 1, True, True, key, True)
    row = next(row for row in env.client.get("/api/monitor/activity?source=automations").json()["rows"]
               if row["id"] == run_id)
    assert row["refs"]["chat_session_key"] == key and row["refs"]["attempt_id"] == abandoned["id"]

    switched = {**_run(env, run_id)["automation_snapshot"], "agent_id": "codex-main", "agent_kind": "codex"}
    env.client.portal.call(lambda: env.main.automation_store.update_run(run_id, automation_snapshot=switched))
    told = _listed(env, run_id)
    assert (told["limit_wait"], told["resumes_chat"]) == (False, False)


def test_a_run_that_does_not_wait_never_says_it_waits_for_its_chat(env, profile):
    run_id = _start_run(env, retry_max=0)
    _reaches(env, run_id, "succeeded")
    env.main.automation_runner._waiting_for_chat.add(run_id)

    told = _listed(env, run_id)
    assert (told["tries_used"], told["limit_waits"], told["limit_wait"], told["waiting_for_chat"]) == (1, 0, False, False)
