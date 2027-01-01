"""Card 443, the gaps left by `test_automation_resume_chat.py`: another claude process in the conversation seen by the
real runner (not only by the chat service), a restart while a run is already waiting, runs written before the feature
existed, the timer that makes a limit go on by itself, and what the lists of the screens count."""
from __future__ import annotations

import time

import pytest

from app.automation import retry_policy
from app.automation.executors.base import Closed, RateLimited
from app.chat.engine import EngineMessage
from app.chat.service import RESUME_MESSAGE
from tests.chat_fakes import assistant_text, default_on_query, init_message, result_message
from tests.test_automation_boot_reconcile import boot_rig, restart  # noqa: F401 - `boot_rig` is a fixture
from tests.test_automation_resume_chat import (
    DAY, HOUR, NOTIFY, _attempts, _reaches, _run, _start_run, attempts, count_notices, finished, left, postponed,
    waiting_run_of,
)
from tests.test_automation_runner_retry import (  # noqa: F401 - `retry_rig` is a fixture used below
    attempt_opened, fail_last, reach_due, retry_rig, run_now, status_is, until,
)
from tests.test_chat_endpoints import env, wait_until  # noqa: F401 - `env` is a fixture
from tests.test_chat_external_session import write_record
from tests.test_chat_service_resume import profile  # noqa: F401 - a fixture


async def _limit_with_an_end(process, text):
    info = {"rate_limit_info": {"status": "rejected", "resets_at": time.time() + HOUR}}
    process.push(init_message(process.session_id), assistant_text("half of it"),
                 EngineMessage(kind="rate_limit", data=info), result_message(is_error=True, api_error_status=429))


def _limited_run(env, **overrides):
    """A run of the whole app that hit the limit and waits: `(run id, chat key, id of the claude conversation)`."""
    env.engine.on_query = _limit_with_an_end
    run_id = _start_run(env, **overrides)
    assert _reaches(env, run_id, "waiting_retry", "failed")["status"] == "waiting_retry"
    env.engine.on_query = default_on_query
    key = _attempts(env, run_id)[0]["chat_session_key"]
    return run_id, key, env.client.portal.call(env.main.chat_service.store.get, key)


def _retry_now(env, run_id):
    env.client.portal.call(env.main.automation_runner.retry_now, run_id)


# -- another process in the conversation, through the real runner, executor and chat service (CA19, CA20) ----------


def test_a_run_waits_for_another_claude_process_and_then_goes_on_in_the_same_chat(env, profile):
    run_id, key, claude_id = _limited_run(env, retry_max=0)
    record = write_record(profile, session_id=claude_id, status="busy")
    spawns, last_seq = env.engine.spawns, env.events(key)["last_seq"]

    _retry_now(env, run_id)
    wait_until(lambda: env.main.automation_runner.waits_for_chat(run_id))
    row = _run(env, run_id)
    assert row["status"] == "waiting_retry" and 50 < row["next_attempt_at"] - time.time() <= 60
    assert row["attempt_count"] == 1 and len(_attempts(env, run_id)) == 1
    assert env.engine.spawns == spawns and env.events(key)["last_seq"] == last_seq  # nothing opened, nothing sent
    assert record.exists()

    record.unlink()
    _retry_now(env, run_id)
    final = _reaches(env, run_id, "succeeded", "failed")
    assert final["status"] == "succeeded" and final["warnings"] == []
    assert {attempt["chat_session_key"] for attempt in _attempts(env, run_id)} == {key}
    assert env.engine.last.queries[0] == RESUME_MESSAGE


def test_a_process_that_takes_the_conversation_at_the_last_moment_costs_the_run_no_try(env, profile):
    run_id, key, claude_id = _limited_run(env, retry_max=0)
    spawn = env.engine.spawn

    async def spawn_with_company(spec, callbacks):
        write_record(profile, session_id=claude_id, status="busy")
        return await spawn(spec, callbacks)

    env.engine.spawn = spawn_with_company
    _retry_now(env, run_id)
    wait_until(lambda: env.main.automation_runner.waits_for_chat(run_id))
    row = _reaches(env, run_id, "waiting_retry", "failed")

    assert row["status"] == "waiting_retry" and row["attempt_count"] == 1 and row["warnings"] == []
    assert [(a["status"], a["error_kind"]) for a in _attempts(env, run_id)] == [
        ("failed", "rate_limited"), ("abandoned", "conversation_busy")]
    assert env.engine.last.queries == [] and env.engine.last.closed

    env.engine.spawn = spawn
    next((profile / "sessions").glob("*.json")).unlink()
    _retry_now(env, run_id)
    assert _reaches(env, run_id, "succeeded", "failed")["status"] == "succeeded"
    assert {attempt["chat_session_key"] for attempt in _attempts(env, run_id)} == {key}


@pytest.mark.parametrize("leave", ["idle", "unreadable", "no_folder"])
def test_what_does_not_prove_somebody_is_working_does_not_hold_the_run(env, profile, leave):
    run_id, key, claude_id = _limited_run(env, retry_max=0)
    if leave == "idle":
        write_record(profile, session_id=claude_id, status="idle")
    elif leave == "unreadable":
        (profile / "sessions" / "1.json").write_text("{half", "utf-8")
    else:
        (profile / "sessions").rmdir()

    _retry_now(env, run_id)
    assert _reaches(env, run_id, "succeeded", "failed")["status"] == "succeeded"
    assert [attempt["chat_session_key"] for attempt in _attempts(env, run_id)] == [key, key]


# -- the limit goes on by itself, and is never an error meanwhile (CA02, CA03) -------------------------------------


@pytest.mark.asyncio
async def test_the_timer_of_the_runner_opens_the_run_a_minute_after_the_limit_ends(retry_rig):
    rig = retry_rig
    run = await run_now(rig, await rig.automation(trigger_type="manual", retry_max=0), await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    await fail_last(rig, run["id"], RateLimited(resets_at=rig.clock() + 2 * HOUR))
    await left(rig, run)
    await until(lambda: rig.wakes and rig.wakes[-1][0] == 2 * HOUR + 60)
    _, fire = rig.wakes[-1]

    rig.clock.advance(2 * HOUR + 59)
    rig.runner.wake()
    await rig.idle()
    assert len(rig.executor.specs) == 1  # not a second before

    rig.clock.advance(1)
    fire()  # the timer alone: nobody asked for the retry
    await attempt_opened(rig, rig.executor, 2)
    assert rig.executor.specs[1].resume_session_key == "chat-1"


def test_a_run_waiting_for_the_limit_is_active_and_in_no_list_of_problems(env, profile):
    run_id, _, _ = _limited_run(env, retry_max=0)

    def ids(view):
        return [run["id"] for run in env.client.get(f"/api/automations/runs?view={view}").json()["runs"]]

    assert ids("active") == [run_id] and ids("errors") == ids("attention") == ids("done") == []
    summary = env.client.get("/api/automations/runs?summary=1").json()["summary"]
    assert (summary["active"], summary["attention"]) == (1, 0)


# -- the deadline counts from the first limit, whatever the run waits for at the end (CA13, CA18) ------------------


@pytest.mark.asyncio
async def test_a_busy_chat_after_two_limits_expires_eight_days_after_the_first_one(retry_rig):
    rig = retry_rig
    notices = count_notices(rig)
    run = await run_now(rig, await rig.automation(trigger_type="manual", retry_max=0, **NOTIFY), await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    first_limit = rig.clock()
    waiting = await fail_last(rig, run["id"], RateLimited(resets_at=rig.clock() + 3 * DAY))
    await reach_due(rig, waiting)
    await attempt_opened(rig, rig.executor, 2)
    waiting = await fail_last(rig, run["id"], RateLimited(resets_at=rig.clock() + 3 * DAY))
    await left(rig, run, 2)
    rig.executor.busy_keys.add("chat-1")

    await reach_due(rig, waiting)
    row = await postponed(rig, run)
    assert notices == []
    rig.clock.now = first_limit + 8 * DAY - 1
    rig.runner.wake()
    row = await postponed(rig, run)  # one second before the deadline it still waits
    assert row["next_attempt_at"] == rig.clock() + 60

    await reach_due(rig, row)
    final = await status_is(rig, run["id"], "failed")
    await rig.idle()
    assert final["failure_kind"] == "chat_busy_expired"
    assert notices == [(run["id"], "failed")] and finished(rig, run) == ["failed"]


# -- a restart while the run is already waiting, and the runs of before the feature (CA09, CA16) -------------------


@pytest.mark.asyncio
async def test_a_restart_keeps_the_time_and_the_chat_of_a_run_waiting_for_its_limit(boot_rig):
    rig = boot_rig
    run = await run_now(rig, await rig.automation(trigger_type="manual", retry_max=0), await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    waiting = await fail_last(rig, run["id"], RateLimited(resets_at=rig.clock() + 2 * HOUR))
    await left(rig, run)

    assert (await restart(rig))["reconciled"] == 0  # nothing was cut: the run is only found where it was
    row = await rig.store.get_run(run["id"])
    assert (row["status"], row["next_attempt_at"]) == ("waiting_retry", waiting["next_attempt_at"])

    rig.clock.now = waiting["next_attempt_at"]
    rig.fresh.wake()
    await attempt_opened(rig, rig.executor, 2)
    assert rig.executor.specs[1].resume_session_key == "chat-1"


@pytest.mark.asyncio
async def test_a_restart_loses_the_mark_of_a_busy_chat_only_until_the_next_look(boot_rig):
    rig = boot_rig
    _, _, run = await waiting_run_of(rig)
    rig.executor.busy_keys.add("chat-1")
    await rig.runner.retry_now(run["id"])
    await until(lambda: rig.runner.waits_for_chat(run["id"]))
    row = await postponed(rig, run)

    await restart(rig)
    assert not rig.fresh.waits_for_chat(run["id"])
    assert (await rig.store.get_run(run["id"]))["next_attempt_at"] == row["next_attempt_at"] == rig.clock() + 60

    rig.clock.now = row["next_attempt_at"]
    rig.fresh.wake()
    await until(lambda: rig.fresh.waits_for_chat(run["id"]))
    await postponed(rig, run)
    assert len(await attempts(rig, run)) == 1


@pytest.mark.asyncio
async def test_a_run_left_waiting_by_the_version_before_goes_on_in_its_last_chat(boot_rig):
    """It opened a chat for each attempt and counted every limit as a try; a snapshot of phase 1 has no `retry_max`."""
    rig = boot_rig
    automation = await rig.automation(trigger_type="manual", retry_max=6)
    run = await run_now(rig, automation, await rig.card())
    await attempt_opened(rig, rig.executor, 1)
    rig.executor.sinks[-1](Closed(1))
    await status_is(rig, run["id"], "waiting_retry")
    await until(lambda: run["id"] not in rig.runner._tasks)
    for number in (2, 3):
        attempt = await rig.store.insert_attempt(run["id"], number, "claude", "claude")
        await rig.store.update_attempt(
            attempt["id"], status="failed", error_kind="rate_limited", resets_at=rig.clock() + HOUR,
            chat_session_key=f"old-chat-{number}", ended_at=rig.clock(),
        )
    snapshot = {name: value for name, value in run["automation_snapshot"].items() if name != "retry_max"}
    due = rig.clock() + HOUR + 60
    await rig.store.update_run(run["id"], attempt_count=3, next_attempt_at=due, automation_snapshot=snapshot)

    await restart(rig)
    rows = await rig.store.attempts_of(run["id"])
    assert (await rig.store.get_run(run["id"]))["next_attempt_at"] == due
    assert retry_policy.tries_used(3, rows) == 1 and retry_policy.limit_waits(rows) == 2

    rig.clock.now = due
    rig.fresh.wake()
    await attempt_opened(rig, rig.executor, 2)
    assert rig.executor.specs[1].resume_session_key == "old-chat-3"
    assert (await status_is(rig, run["id"], "running"))["attempt_count"] == 4
