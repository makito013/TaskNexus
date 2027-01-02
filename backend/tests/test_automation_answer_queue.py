"""The queue while runs wait for answers (card 465, CA26 and CA27): the owner's example A, B, C, D, the slot an answered
run keeps, and what never holds the others. Real stores and runner, fake executors, an injected clock."""
from __future__ import annotations

import dataclasses

import pytest
import pytest_asyncio

from app.automation.executors.base import Closed, RateLimited, StartError
from app.automation import runner as runner_module
from tests.automation_answer_rig import (
    PAUSE, advance, answer, ask, end, enqueue, make_answer_rig, paused_with, quiet, reaches, status_of, until, working,
)

pytestmark = pytest.mark.asyncio


@pytest_asyncio.fixture
async def rig(tmp_path, monkeypatch):
    rig = await make_answer_rig(tmp_path, monkeypatch)
    yield rig
    await rig.stop()


async def automation_of(rig, limit=1, **values):
    return await rig.automation(trigger_type="manual", on_finish=PAUSE, max_concurrent_runs=limit, **values)


async def queue_of(rig, automation, count):
    runs = []
    for _ in range(count):
        runs.append(await enqueue(rig, automation))
        rig.clock.advance(1)
    return runs


async def open_order(rig, runs) -> list[int]:
    return [next(i for i, run in enumerate(runs) if run["id"] == spec.run_id) for spec in rig.executor.specs]


@pytest.mark.parametrize("answered", ["before", "just_before", "during"])
async def test_the_example_of_the_owner(rig, answered):
    a, b, c, d = runs = await queue_of(rig, await automation_of(rig), 4)
    await working(rig, a)
    [question] = await paused_with(rig, a)
    await working(rig, b)
    assert await status_of(rig, *runs) == ["waiting_answers", "running", "queued", "queued"]

    if answered == "before":
        await answer(rig, a, question)
        await advance(rig, 90)
        assert await status_of(rig, *runs) == ["queued", "running", "queued", "queued"]  # B is never interrupted
        end(rig, b)
    elif answered == "just_before":
        await answer(rig, a, question)
        end(rig, b)
    else:  # the answer lands while B is being closed
        closing = rig.executor.handles[-1]
        original = closing.close

        async def close():
            await rig.cards.answer_question(a["card_id"], question, "This one")
            await original()
        closing.close = close
        end(rig, b)
    await reaches(rig, b, "succeeded")
    await quiet(rig)
    if answered != "before":
        assert await status_of(rig, *runs) == ["waiting_answers", "succeeded", "queued", "queued"]  # C does not pass
        await advance(rig, 90)

    resumed = await working(rig, a, 2)
    assert resumed.resume_session_key == "chat-1" and await status_of(rig, c, d) == ["queued", "queued"]
    for run in (a, c, d):
        end(rig, run)
        await reaches(rig, run, "succeeded")
        await quiet(rig)
    assert await open_order(rig, runs) == [0, 1, 0, 2, 3]


async def test_a_run_tried_again_before_its_pause_still_goes_first(rig):
    a, b, c = runs = await queue_of(rig, await automation_of(rig, retry_max=1), 3)
    await working(rig, a)
    end(rig, a, Closed(1))
    waiting = await reaches(rig, a, "waiting_retry")
    await working(rig, b)
    rig.clock.now = waiting["next_attempt_at"]
    end(rig, b)
    await working(rig, c)  # queued before the retry came due
    end(rig, c)
    await working(rig, a, 2)
    e, f = await queue_of(rig, {"id": a["automation_id"]}, 2)
    [question] = await paused_with(rig, a)
    await working(rig, e)
    await answer(rig, a, question)
    await advance(rig, 90)
    end(rig, e)

    await working(rig, a, 3)
    assert await status_of(rig, f) == ["queued"]


async def test_two_answered_runs_open_in_the_order_they_were_answered(rig):
    a, b, c, d = await queue_of(rig, await automation_of(rig), 4)
    await working(rig, a)
    [first] = await paused_with(rig, a)
    await working(rig, b)
    [second] = await paused_with(rig, b)
    await working(rig, c)
    await answer(rig, b, second)
    await answer(rig, a, first)
    await advance(rig, 90)
    end(rig, c)

    await working(rig, b, 2)
    assert await status_of(rig, a, d) == ["queued", "queued"]
    end(rig, b)
    await working(rig, a, 2)
    assert await status_of(rig, d) == ["queued"]


async def test_an_edit_keeps_the_place_and_a_new_question_loses_it(rig):
    a, b, c = await queue_of(rig, await automation_of(rig), 3)
    await working(rig, a)
    [question] = await paused_with(rig, a)
    await working(rig, b)
    await answer(rig, a, question)
    await quiet(rig)
    place = (await rig.store.get_run(a["id"]))["resume_priority_at"]
    await advance(rig, 60)
    await answer(rig, a, question, "Another one")
    end(rig, b)
    await reaches(rig, b, "succeeded")
    await advance(rig, 60)
    row = await rig.store.get_run(a["id"])
    assert row["status"] == "waiting_answers" and row["resume_priority_at"] == place  # the 90 seconds started over
    assert await status_of(rig, c) == ["queued"]

    await ask(rig, a, "And this?")
    await quiet(rig)
    row = await rig.store.get_run(a["id"])
    assert row["resume_priority_at"] is None and row["next_attempt_at"] is None
    await working(rig, c)


async def test_a_question_reopened_with_the_resume_in_the_queue_goes_back_to_wait(rig):
    a, b, c = await queue_of(rig, await automation_of(rig), 3)
    await working(rig, a)
    [question] = await paused_with(rig, a)
    await working(rig, b)
    await answer(rig, a, question)
    await advance(rig, 90)
    assert await status_of(rig, a) == ["queued"]
    await rig.cards.answer_question(a["card_id"], question, "")
    end(rig, b)

    await working(rig, c)
    row = await rig.store.get_run(a["id"])
    assert row["status"] == "waiting_answers" and row["resume_priority_at"] is None
    await answer(rig, a, question)
    await advance(rig, 90)
    end(rig, c)
    await working(rig, a, 2)


async def test_free_slots_open_a_new_card_during_the_90_seconds(rig):
    automation = await automation_of(rig, limit=3)
    a = await enqueue(rig, automation)
    await working(rig, a)
    [question] = await paused_with(rig, a)
    await answer(rig, a, question)
    await quiet(rig)

    b, c, d = await queue_of(rig, automation, 3)
    await working(rig, b)
    await working(rig, c)
    await quiet(rig)
    assert await status_of(rig, a, d) == ["waiting_answers", "queued"]  # the third slot is kept for A
    await advance(rig, 90)
    await working(rig, a, 2)


async def test_without_a_limit_of_its_own_the_slot_is_kept_within_the_global_one(rig):
    mine, other = await automation_of(rig, limit=None), await automation_of(rig, limit=None, name="Other")
    a = await enqueue(rig, mine)
    await working(rig, a)
    [question] = await paused_with(rig, a)
    x, y = await queue_of(rig, other, 2)
    await working(rig, x)
    await working(rig, y)
    await answer(rig, a, question)
    b = await enqueue(rig, mine)
    await quiet(rig)
    assert await status_of(rig, b) == ["queued"]

    z = await enqueue(rig, other)  # the others are never held
    await working(rig, z)
    await advance(rig, 90)
    end(rig, z)
    await working(rig, a, 2)
    assert await status_of(rig, b) == ["queued"]


async def test_an_answered_run_at_the_limit_of_its_automation_does_not_hold_the_others(rig):
    mine, other = await automation_of(rig), await automation_of(rig, limit=None, name="Other")
    a, b = await queue_of(rig, mine, 2)
    await working(rig, a)
    [question] = await paused_with(rig, a)
    await working(rig, b)
    await answer(rig, a, question)
    await advance(rig, 90)

    x = await enqueue(rig, other)
    await working(rig, x)
    assert await status_of(rig, a, b) == ["queued", "running"]


async def test_twenty_paused_runs_never_fill_the_queue(rig):
    automation = await automation_of(rig, limit=None)
    runs = []
    for _ in range(20):
        run = await enqueue(rig, automation)
        runs.append(run)
        await working(rig, run)
        question = (await paused_with(rig, run))[0]
    assert await rig.store.count_backlog(automation["id"]) == 0
    await answer(rig, run, question)
    rig.executor.capacity = False
    await advance(rig, 90)
    assert await status_of(rig, run) == ["queued"] and await rig.store.count_backlog(automation["id"]) == 0


async def test_a_busy_conversation_keeps_the_place_and_holds_nobody(rig):
    a, b, c = await queue_of(rig, await automation_of(rig), 3)
    await working(rig, a)
    [question] = await paused_with(rig, a)
    await working(rig, b)
    await advance(rig, 9 * 86400)  # the pause has no deadline, and it is not time spent waiting for the chat
    await answer(rig, a, question)
    rig.executor.busy_keys = {"chat-1"}
    await advance(rig, 90)
    end(rig, b)
    await working(rig, c)
    row = await rig.store.get_run(a["id"])
    assert row["status"] == "waiting_retry" and row["resume_priority_at"] is not None

    rig.executor.busy_keys = set()
    d = await enqueue(rig, {"id": a["automation_id"]})
    await advance(rig, 60)
    end(rig, c)
    await working(rig, a, 2)
    assert await status_of(rig, d) == ["queued"]


async def test_no_slot_for_the_chat_keeps_the_place(rig, monkeypatch):
    monkeypatch.setattr(runner_module, "CAPACITY_RETRY_SECONDS", 0.05)
    a, b = await queue_of(rig, await automation_of(rig), 2)
    await working(rig, a)
    [question] = await paused_with(rig, a)
    await working(rig, b)
    await answer(rig, a, question)
    await advance(rig, 90)
    c = await enqueue(rig, {"id": a["automation_id"]})
    rig.executor.start_errors = [StartError("capacity", "no slot", retry_later=True)]
    end(rig, b)

    await working(rig, a, 2)
    row = await rig.store.get_run(a["id"])
    assert await status_of(rig, c) == ["queued"] and row["attempt_count"] == 2
    await until(lambda: _without_place(rig, a))  # it had its turn


async def _without_place(rig, run):
    return (await rig.store.get_run(run["id"]))["resume_priority_at"] is None


async def test_a_usage_limit_after_the_resume_gives_the_place_up_and_takes_the_answers_again(rig):
    a, b = await queue_of(rig, await automation_of(rig), 2)
    await working(rig, a)
    [question] = await paused_with(rig, a)
    await working(rig, b)
    await answer(rig, a, question, "Blue, please")
    await advance(rig, 90)
    end(rig, b)
    await working(rig, a, 2)
    await until(lambda: _without_place(rig, a))
    end(rig, a, RateLimited(resets_at=rig.clock() + 100))
    waiting = await reaches(rig, a, "waiting_retry")
    assert waiting["resume_priority_at"] is None

    await rig.store.update_run(a["id"], automation_snapshot={**waiting["automation_snapshot"], "agent_id": "claude-2"})
    rig.runner.deps = dataclasses.replace(rig.deps, get_agent=lambda _id: None)
    rig.clock.now = waiting["next_attempt_at"]
    rig.runner.wake()
    spec = await working(rig, a, 3)
    assert spec.resume_session_key is None and "Blue, please" in spec.prompt  # another agent, a chat of its own


async def test_a_run_whose_questions_cannot_be_read_holds_neither_the_answered_ones_nor_the_queue(rig):
    automation = await automation_of(rig)
    a, b, c = await queue_of(rig, automation, 3)
    await working(rig, a)
    [first] = await paused_with(rig, a)
    await working(rig, b)
    [second] = await paused_with(rig, b)
    await working(rig, c)
    await answer(rig, a, first)
    await quiet(rig)

    async def broken(card_ids):
        if a["card_id"] in card_ids:
            raise RuntimeError("locked")
        return await rig.cards.questions_state(card_ids)
    rig.runner.deps = dataclasses.replace(rig.deps, questions_state=broken)
    await answer(rig, b, second)
    await advance(rig, 90)
    end(rig, c)
    await working(rig, b, 2)
    end(rig, b)
    d = await enqueue(rig, automation)
    await working(rig, d)
    assert await status_of(rig, a) == ["waiting_answers"]


@pytest.mark.parametrize("broken", ["get_card", "list_questions"])
async def test_an_error_when_the_resume_opens_waits_a_minute_without_a_loop_nor_a_slot(rig, broken):
    a, b, c = await queue_of(rig, await automation_of(rig), 3)
    await working(rig, a)
    [question] = await paused_with(rig, a)
    await working(rig, b)
    await answer(rig, a, question)
    await advance(rig, 90)
    calls = []
    original = getattr(rig.deps, broken)

    async def fails(card_id):
        if card_id != a["card_id"]:
            return await original(card_id)
        calls.append(card_id)
        raise RuntimeError("locked")
    rig.runner.deps = dataclasses.replace(rig.deps, **{broken: fails})
    end(rig, b)
    await working(rig, c)
    await quiet(rig)
    row = await rig.store.get_run(a["id"])
    assert len(calls) == 1 and row["status"] == "waiting_answers" and row["attempt_count"] == 1
    assert row["next_attempt_at"] > rig.clock() and row["resume_priority_at"] is not None

    rig.runner.deps = rig.deps
    await advance(rig, 60)
    end(rig, c)
    await working(rig, a, 2)
