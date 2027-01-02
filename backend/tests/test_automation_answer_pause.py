"""A run that pauses on the questions of its card and goes on in the same chat with the answers (card 465): the pause,
the resume, its end, and the server stopping at every step. Real stores and runner, fake executors, an injected clock."""
from __future__ import annotations

import asyncio
import dataclasses
import logging
import re
import sqlite3

import pytest
import pytest_asyncio

from app.automation import runner as runner_module
from app.automation.answer_wait import REMOVED_NOTICE
from app.automation.errors import AutomationError
from app.automation.executors.base import Closed, StartError, TurnEnded
from app.automation.models import TriggerContext
from app.automation.runner import AutomationRunner
from tests.automation_answer_rig import (
    PAUSE, advance, answer, ask, end, enqueue, make_answer_rig, paused_with, quiet, reaches, specs_of, status_of, until,
    working,
)

pytestmark = pytest.mark.asyncio

START = {"move_to_column": "em_andamento"}
TO_DONE = {**PAUSE, "move_by_questions": {"none": "feito"}}


@pytest_asyncio.fixture
async def rig(tmp_path, monkeypatch):
    rig = await make_answer_rig(tmp_path, monkeypatch)
    rig.fresh = None
    yield rig
    if rig.fresh is not None:
        await rig.fresh.shutdown()
    await rig.stop()


async def started(rig, **values) -> dict:
    """A run with its first attempt under way."""
    automation = await rig.automation(**{"trigger_type": "manual", "on_finish": PAUSE, **values})
    run = await enqueue(rig, automation)
    await working(rig, run)
    return run


async def column_of(rig, run) -> str:
    return (await rig.cards.get(run["card_id"]))["status"]


async def resumed(rig, run, question, text="This one", attempts=2):
    await answer(rig, run, question, text)
    await advance(rig, 90)
    return await working(rig, run, attempts)


# -- pause and resume (CA07, CA08, CA14) ---------------------------------------------------------------------------


async def test_a_run_pauses_and_goes_on_in_its_chat_with_every_answer(rig):
    notices = []

    async def notify_run(run, status):
        notices.append(status)
        return "sent"
    rig.runner.deps = rig.deps = dataclasses.replace(rig.deps, notify_run=notify_run)
    run = await started(rig, on_start=START, on_finish={**TO_DONE, "notify": True})
    await until(lambda: _in_column(rig, run, "em_andamento"))
    first, second = await ask(rig, run, "Which colour?", "Which size?")
    end(rig, run, TurnEnded("warnings", denials=("Bash",)))
    row = await reaches(rig, run, "waiting_answers")
    await until(lambda: not rig.runner._queues)  # its slot is free
    assert rig.executor.handles[0].closed and notices == []
    assert (row["main_outcome"], row["next_attempt_at"], row["ended_at"], row["attempt_count"]) == (None, None, None, 1)
    assert row["warnings"] == [{"code": "tools_denied", "tools": ["Bash"]}]

    await answer(rig, run, first, "Blue")
    await advance(rig, 1000)
    assert await status_of(rig, run) == ["waiting_answers"]
    await answer(rig, run, second, "Large")
    await advance(rig, 89)
    assert await status_of(rig, run) == ["waiting_answers"]
    await advance(rig, 1)
    spec = await working(rig, run, 2)
    assert spec.resume_session_key == "chat-1" and spec.policy == specs_of(rig, run)[0].policy
    assert "Blue" in spec.resume_message and "Large" in spec.resume_message and "interrompida" not in spec.resume_message
    command, again = (re.sub(r"_[0-9a-f]{16}", "", text) for text in (specs_of(rig, run)[0].prompt, spec.prompt))
    assert again.startswith(command) and "Blue" in again  # for a conversation that has to start over
    assert await column_of(rig, run) == "em_andamento"

    end(rig, run)
    row = await reaches(rig, run, "succeeded", "succeeded_with_warnings")
    assert await column_of(rig, run) == "feito" and notices == ["succeeded_with_warnings"]
    assert row["status"] == "succeeded_with_warnings"  # the denial of the first turn is not forgotten
    assert len(rig.executor.specs) == 2


async def _in_column(rig, run, column):
    return await column_of(rig, run) == column


async def test_without_questions_the_run_ends_as_ever(rig):
    run = await started(rig)
    end(rig, run)
    row = await reaches(rig, run, "succeeded")
    assert row["on_finish_state"] is None and row["warnings"] == []


async def test_with_the_pause_off_nothing_changes(rig):
    run = await started(rig, on_finish={})
    await ask(rig, run)
    end(rig, run)
    row = await reaches(rig, run, "succeeded")
    assert row["wait_state"] is None and row["resume_priority_at"] is None


async def test_a_run_without_a_card_never_pauses(rig):
    automation = await rig.automation(trigger_type="manual", on_finish=PAUSE, command="go")
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    await working(rig, run)
    end(rig, run)
    await reaches(rig, run, "succeeded")


async def test_only_the_questions_of_the_card_itself_count_even_the_old_ones(rig):
    card = await rig.card()
    child = await rig.cards.create(titulo="Child", projeto_id="proj", status="a_fazer", parent_id=card)
    await rig.cards.add_questions(child, ["Of the child"], "agente:claude")
    automation = await rig.automation(trigger_type="manual", on_finish=PAUSE)
    run = await enqueue(rig, automation, card)
    await working(rig, run)
    end(rig, run)
    await reaches(rig, run, "succeeded")

    [old] = await ask(rig, run, "From somebody else")
    run = await enqueue(rig, automation, card)
    await working(rig, run)
    end(rig, run)
    row = await reaches(rig, run, "waiting_answers")
    assert row["wait_state"]["question_ids"] == [old]


async def test_a_question_answered_during_the_turn_is_delivered_once(rig):
    run = await started(rig)
    [question] = await ask(rig, run)
    await answer(rig, run, question, "Blue")
    end(rig, run)
    await reaches(rig, run, "waiting_answers")
    await advance(rig, 90)
    spec = await working(rig, run, 2)
    assert "Blue" in spec.resume_message
    end(rig, run)
    await reaches(rig, run, "succeeded")


async def test_an_answer_corrected_during_the_resume_reaches_the_agent(rig):
    run = await started(rig)
    [question] = await paused_with(rig, run)
    await resumed(rig, run, question, "Blue")
    await answer(rig, run, question, "Green")
    end(rig, run)
    await reaches(rig, run, "waiting_answers")
    await advance(rig, 90)
    spec = await working(rig, run, 3)
    assert "Green" in spec.resume_message and "Blue" not in spec.resume_message
    end(rig, run)
    await reaches(rig, run, "succeeded")


async def test_an_answer_edited_while_the_resume_waits_for_a_slot_goes_as_it_is(rig):
    run = await started(rig, max_concurrent_runs=1)
    [question] = await paused_with(rig, run)
    other = await enqueue(rig, {"id": run["automation_id"]})
    await working(rig, other)
    await answer(rig, run, question, "Blue")
    await advance(rig, 90)
    await answer(rig, run, question, "Green")
    end(rig, other)
    spec = await working(rig, run, 2)
    assert "Green" in spec.resume_message and "Blue" not in spec.resume_message


async def test_every_question_deleted_goes_on_and_tells_the_agent(rig):
    run = await started(rig)
    for question in await paused_with(rig, run, "One?", "Two?"):
        await rig.cards.delete_question(run["card_id"], question)
        await quiet(rig)
    assert await status_of(rig, run) == ["waiting_answers"]
    await advance(rig, 90)
    spec = await working(rig, run, 2)
    assert "apagadas sem resposta" in spec.resume_message


async def test_the_agent_is_told_of_a_question_deleted_before_the_other_was_answered(rig):
    run = await started(rig)
    first, second = await paused_with(rig, run, "One?", "Two?")
    await rig.cards.delete_question(run["card_id"], first)
    await quiet(rig)
    spec = await resumed(rig, run, second, "Blue")
    assert REMOVED_NOTICE in spec.resume_message and "Blue" in spec.resume_message


async def test_two_pauses_and_a_lost_chat_give_the_new_chat_every_answer(rig):
    run = await started(rig)
    [first] = await paused_with(rig, run, "Which colour?")
    await resumed(rig, run, first, "Blue")
    [second] = await paused_with(rig, run, "Which size?")
    await answer(rig, run, second, "Large")
    rig.executor.start_errors = [StartError("resume_unavailable", "gone")]
    await advance(rig, 90)
    spec = await working(rig, run, 3)
    row = await rig.store.get_run(run["id"])
    assert spec.resume_session_key is None and spec.resume_message is None
    assert "Blue" in spec.prompt and "Large" in spec.prompt
    assert [w["code"] for w in row["warnings"]] == ["conversation_restarted"]


async def test_a_failure_after_the_resume_tries_again_with_the_answers_and_without_counting_the_pause(rig):
    run = await started(rig, retry_max=1, on_start=START, on_finish={**PAUSE, "move_on_failure": "em_revisao"})
    [question] = await paused_with(rig, run)
    await resumed(rig, run, question, "Blue")
    end(rig, run, Closed(1))
    waiting = await reaches(rig, run, "waiting_retry", "failed")
    assert waiting["status"] == "waiting_retry" and waiting["next_attempt_at"] == rig.clock() + 60  # the first try lost
    await advance(rig, 60)
    spec = await working(rig, run, 3)
    assert "Blue" in spec.resume_message and await column_of(rig, run) == "em_andamento"
    end(rig, run, Closed(1))
    row = await reaches(rig, run, "failed")
    assert {"code": "retries_exhausted", "attempts": 2} in row["warnings"]
    assert await column_of(rig, run) == "em_revisao"


@pytest.mark.parametrize("moved_to,final", [("a_fazer", "feito"), ("em_andamento", "feito"), ("em_revisao", "em_revisao")])
async def test_a_card_moved_during_the_pause_is_only_taken_from_the_columns_of_the_automation(rig, moved_to, final):
    run = await started(rig, on_start=START, on_finish=TO_DONE)
    await until(lambda: _in_column(rig, run, "em_andamento"))
    [question] = await paused_with(rig, run)
    await rig.move(run["card_id"], moved_to)
    await resumed(rig, run, question)
    assert await column_of(rig, run) == moved_to
    end(rig, run)
    await reaches(rig, run, "succeeded")
    assert await column_of(rig, run) == final


@pytest.mark.parametrize("moved_to,final", [(None, "feito"), ("a_fazer", "a_fazer"), ("feito", None)])
async def test_a_run_fired_by_a_column_resumes_wherever_its_card_is_but_done(rig, moved_to, final):
    automation = await rig.automation(on_start=START, on_finish=TO_DONE)  # fires when a card enters "em_revisao"
    card = await rig.card()
    await rig.move(card, "em_revisao")
    await rig.settle()
    await rig.open_due()
    [run] = await rig.runs(automation["id"])
    await until(lambda: _in_column(rig, run, "em_andamento"))
    [question] = await paused_with(rig, run)
    await rig.store.update_automation(automation["id"], {"enabled": False})
    if moved_to is not None:
        await rig.move(card, moved_to)

    await answer(rig, run, question)
    await advance(rig, 90)

    if final is None:
        row = await reaches(rig, run, "skipped")
        assert row["failure_kind"] == "card_done" and len(rig.executor.specs) == 1
        return
    assert (await working(rig, run, 2)).resume_session_key == "chat-1"
    end(rig, run)
    await reaches(rig, run, "succeeded", "succeeded_with_warnings")
    assert await column_of(rig, run) == final


# -- the end of a paused run (CA10) --------------------------------------------------------------------------------


@pytest.mark.parametrize("queued", [False, True])
async def test_a_cancel_ends_the_pause_for_good_and_frees_the_card(rig, queued):
    run = await started(rig, on_finish={**PAUSE, "move_on_failure": "em_revisao"})
    [question] = await paused_with(rig, run)
    with pytest.raises(AutomationError) as refused:
        await enqueue(rig, {"id": run["automation_id"]}, run["card_id"])
    assert refused.value.code == "run_already_active" and refused.value.extra["run_id"] == run["id"]
    if queued:
        rig.executor.capacity = False
        await answer(rig, run, question)
        await advance(rig, 90)
        assert await status_of(rig, run) == ["queued"]
    await rig.runner.cancel(run["id"])
    await answer(rig, run, question)
    await advance(rig, 90)
    assert await status_of(rig, run) == ["cancelled"] and await column_of(rig, run) == "a_fazer"
    rig.executor.capacity = True
    await working(rig, await enqueue(rig, {"id": run["automation_id"]}, run["card_id"]))


async def test_a_cancel_that_meets_the_pause_wins(rig):
    run = await started(rig)
    await ask(rig, run)
    handle = rig.executor.handles[-1]
    original = handle.close

    async def close():
        await rig.store.update_run(run["id"], cancel_requested_at=rig.clock())
        await original()
    handle.close = close
    end(rig, run)
    await reaches(rig, run, "cancelled")


async def test_a_deleted_card_ends_its_paused_run(rig):
    run = await started(rig)
    await paused_with(rig, run)
    await rig.cards.soft_delete(run["card_id"])
    await quiet(rig)
    row = await rig.store.get_run(run["id"])
    assert (row["status"], row["failure_kind"]) == ("skipped", "card_gone")


async def test_an_agent_gone_during_the_pause_fails_the_resume_and_moves_the_card(rig):
    run = await started(rig, on_finish={**PAUSE, "move_on_failure": "em_revisao"})
    [question] = await paused_with(rig, run)
    rig.executor.start_errors = [StartError("agent_unavailable", "gone")]
    await answer(rig, run, question)
    await advance(rig, 90)
    row = await reaches(rig, run, "failed")
    assert row["failure_kind"] == "agent_unavailable" and await column_of(rig, run) == "em_revisao"


async def test_an_automation_turned_off_still_resumes_its_paused_run(rig):
    run = await started(rig)
    [question] = await paused_with(rig, run)
    await rig.store.update_automation(run["automation_id"], {"enabled": False})
    await resumed(rig, run, question)


async def test_two_automations_paused_by_one_question_resume_once_each(rig):
    first = await started(rig)
    second = await enqueue(rig, await rig.automation(trigger_type="manual", on_finish=PAUSE, name="Other"), first["card_id"])
    await working(rig, second)
    [question] = await paused_with(rig, first)
    end(rig, second)
    await reaches(rig, second, "waiting_answers")
    await answer(rig, first, question)
    await advance(rig, 90)
    await working(rig, first, 2)
    await working(rig, second, 2)
    await advance(rig, 90)
    assert len(rig.executor.specs) == 4


# -- continue now (CA23) -------------------------------------------------------------------------------------------


async def test_continue_now_skips_the_wait_and_opens_one_resume(rig):
    run = await started(rig)
    first, second = await paused_with(rig, run, "One?", "Two?")
    await answer(rig, run, first)
    with pytest.raises(AutomationError) as pending:
        await rig.runner.continue_now(run["id"])
    await rig.cards.answer_question(run["card_id"], second, "Yes")
    results = await asyncio.gather(*(rig.runner.continue_now(run["id"]) for _ in range(3)), return_exceptions=True)
    await working(rig, run, 2)
    await advance(rig, 90)
    with pytest.raises(AutomationError) as running:
        await rig.runner.continue_now(run["id"])

    assert pending.value.code == "questions_pending" and running.value.code == "run_not_paused"
    assert sum(isinstance(result, dict) for result in results) == 1 and len(rig.executor.specs) == 2


# -- a store that fails --------------------------------------------------------------------------------------------


def failing(rig, times):
    calls = []

    async def questions_state(card_ids):
        calls.append(card_ids)
        if len(calls) <= times:
            raise RuntimeError("locked")
        return await rig.cards.questions_state(card_ids)
    rig.runner.deps = dataclasses.replace(rig.deps, questions_state=questions_state)
    return calls


async def test_a_passing_failure_to_read_the_questions_does_not_cost_the_pause(rig):
    run = await started(rig)
    await ask(rig, run)
    failing(rig, 2)
    end(rig, run)
    await reaches(rig, run, "waiting_answers")


@pytest.mark.parametrize("steps", [{}, {"move_to_column": "feito"}])
async def test_questions_that_cannot_be_read_neither_pause_nor_move(rig, steps):
    run = await started(rig, on_finish={**PAUSE, **steps})
    await ask(rig, run)
    calls = failing(rig, 99)
    end(rig, run)
    row = await reaches(rig, run, "succeeded")
    assert row["warnings"] == [{"code": "on_finish_failed", "step": "move", "reason": "step_failed"}]
    assert await column_of(rig, run) == "a_fazer" and len(calls) == 3


def refuse_once(rig, monkeypatch, when):
    original, refused = rig.store.update_run, []

    async def update_run(run_id, only_if=None, **fields):
        if not refused and when(fields):
            refused.append(fields)
            raise sqlite3.OperationalError("database is locked")
        return await original(run_id, only_if, **fields)
    monkeypatch.setattr(rig.store, "update_run", update_run)
    return refused


async def test_a_pause_that_could_not_be_written_is_written_again(rig, monkeypatch):
    run = await started(rig)
    await ask(rig, run)
    refused = refuse_once(rig, monkeypatch, lambda fields: fields.get("status") == "waiting_answers")
    end(rig, run)
    await reaches(rig, run, "waiting_answers")
    assert refused


async def test_answers_that_could_not_be_recorded_are_not_sent(rig, monkeypatch):
    run = await started(rig)
    [question] = await paused_with(rig, run)
    refused = refuse_once(rig, monkeypatch, lambda fields: "sent" in (fields.get("wait_state") or {}))
    await answer(rig, run, question)
    await advance(rig, 90)
    row = await rig.store.get_run(run["id"])
    assert refused and row["status"] == "waiting_answers" and row["resume_priority_at"] and len(rig.executor.specs) == 1
    await advance(rig, 60)
    await working(rig, run, 2)


def locked(rig, monkeypatch, name, run_id, before=None):
    """`store.<name>` of this run raises while `fault["on"]`; the number of times it did is `fault["calls"]`."""
    original, fault = getattr(rig.store, name), {"on": True, "calls": 0}

    async def method(first, *args, **kwargs):
        if first != run_id or not fault["on"]:
            return await original(first, *args, **kwargs)
        fault["calls"] += 1
        if before is not None:
            await before()
        raise sqlite3.OperationalError("database is locked")
    monkeypatch.setattr(rig.store, name, method)
    return fault


@pytest.mark.parametrize("name", ["attempts_of", "insert_attempt"])
async def test_a_resume_that_the_store_refuses_to_open_waits_a_minute_and_loses_nothing(rig, monkeypatch, name):
    run = await started(rig)  # no retry allowed: a try lost here would end the run
    [question] = await paused_with(rig, run)
    paused = await rig.store.get_run(run["id"])
    fault = locked(rig, monkeypatch, name, run["id"])
    await answer(rig, run, question, "Blue")
    await advance(rig, 90)
    row = await rig.store.get_run(run["id"])
    assert (row["status"], row["attempt_count"]) == ("waiting_answers", paused["attempt_count"])
    assert row["resume_priority_at"] and row["next_attempt_at"] == rig.clock() + 60 and "sent" not in row["wait_state"]
    assert fault["calls"] == 1 and len(rig.executor.specs) == 1 and not rig.runner._queues

    other = await enqueue(rig, {"id": run["automation_id"]})
    await working(rig, other)  # the others go on
    fault["on"] = False
    await advance(rig, 60)
    spec = await working(rig, run, 2)
    assert spec.resume_session_key == "chat-1" and "Blue" in spec.resume_message
    end(rig, run)
    await reaches(rig, run, "succeeded")


async def test_a_retry_after_a_resume_that_the_store_refuses_to_open_keeps_its_tries(rig, monkeypatch):
    run = await started(rig, retry_max=1)
    [question] = await paused_with(rig, run)
    await resumed(rig, run, question, "Blue")
    end(rig, run, Closed(1))
    waiting = await reaches(rig, run, "waiting_retry")
    fault = locked(rig, monkeypatch, "insert_attempt", run["id"])
    await advance(rig, 60)
    row = await rig.store.get_run(run["id"])
    assert (row["status"], row["attempt_count"], fault["calls"]) == ("waiting_retry", waiting["attempt_count"], 1)
    fault["on"] = False
    await advance(rig, 60)
    assert "Blue" in (await working(rig, run, 3)).resume_message


async def test_a_store_that_refuses_everything_is_not_asked_without_a_pause(rig, monkeypatch):
    run = await started(rig)
    [question] = await paused_with(rig, run)
    rig.executor.capacity = False
    await answer(rig, run, question, "Blue")
    await advance(rig, 90)
    assert await status_of(rig, run) == ["queued"]
    faults = [locked(rig, monkeypatch, name, run["id"]) for name in ("attempts_of", "update_run")]
    rig.executor.capacity = True
    await quiet(rig)  # two wakes of the pump
    assert 1 <= faults[0]["calls"] <= 2 and not rig.runner._queues
    for fault in faults:
        fault["on"] = False
    rig.runner.wake()
    assert "Blue" in (await working(rig, run, 2)).resume_message


async def test_a_cancel_that_meets_a_resume_that_failed_to_open_wins(rig, monkeypatch):
    run = await started(rig)
    [question] = await paused_with(rig, run)
    locked(rig, monkeypatch, "insert_attempt", run["id"], before=lambda: rig.runner.cancel(run["id"]))
    await answer(rig, run, question)
    await advance(rig, 90)
    assert await status_of(rig, run) == ["cancelled"] and not rig.runner._queues


async def test_a_run_that_never_paused_still_fails_when_the_store_refuses_its_attempt(rig, monkeypatch):
    original = rig.store.insert_attempt

    async def insert_attempt(*_args):
        raise sqlite3.OperationalError("database is locked")
    monkeypatch.setattr(rig.store, "insert_attempt", insert_attempt)
    run = await enqueue(rig, await rig.automation(trigger_type="manual", on_finish=PAUSE))
    row = await reaches(rig, run, "failed")
    monkeypatch.setattr(rig.store, "insert_attempt", original)
    assert row["failure_kind"] == "spawn_failed"


# -- the server stops (CA12) ---------------------------------------------------------------------------------------


async def restart(rig) -> None:
    await rig.runner.shutdown()
    rig.fresh = AutomationRunner(
        store=rig.store, registry=rig.runner.registry, deps=rig.deps, max_concurrent=3, clock=rig.clock,
        schedule=rig._schedule, wall_clock=rig.clock,
    )
    rig.dispatcher.runner = rig.fresh
    await rig.fresh.reconcile_on_boot()
    await rig.fresh.start_after_boot()
    await quiet(rig)


@pytest.mark.parametrize("when", ["paused", "answered", "settling", "queued"])
async def test_a_stop_during_the_pause_keeps_the_wait_the_place_and_the_answers(rig, when):
    run = await started(rig)
    [question] = await paused_with(rig, run)
    place = None
    if when == "answered":  # saved, and the server stopped before the runner looked
        rig.clock.advance(1)
        await rig.cards.answer_question(run["card_id"], question, "Blue")
    elif when != "paused":
        rig.executor.capacity = False
        await answer(rig, run, question, "Blue")
        await advance(rig, 90 if when == "queued" else 30)
        place = (await rig.store.get_run(run["id"]))["resume_priority_at"]
    await restart(rig)
    row = await rig.store.get_run(run["id"])
    assert row["status"] == ("queued" if when == "queued" else "waiting_answers") and row["attempt_count"] == 1
    assert place is None or row["resume_priority_at"] == place

    rig.executor.capacity = True
    if when == "paused":
        await answer(rig, run, question, "Blue")
    await advance(rig, 90)
    spec = await working(rig, run, 2)
    await advance(rig, 90)
    assert spec.resume_session_key == "chat-1" and "Blue" in spec.resume_message and len(rig.executor.specs) == 2


@pytest.mark.parametrize("resumed_before", [False, True])
async def test_a_stop_between_the_end_of_the_attempt_and_the_pause_still_pauses(rig, monkeypatch, resumed_before):
    """With `resumed_before`, the answers the attempt carried count as delivered although the pause was never written."""
    run = await started(rig)
    if resumed_before:
        [question] = await paused_with(rig, run)
        await resumed(rig, run, question, "Blue")
    [second] = await ask(rig, run, "And this?")
    stopped = asyncio.Event()

    async def never(*_args):
        stopped.set()
        await asyncio.sleep(3600)
    monkeypatch.setattr(rig.runner, "_pause_for_answers", never)
    end(rig, run, TurnEnded("warnings", denials=("Bash",)))
    await stopped.wait()
    await restart(rig)

    row = await rig.store.get_run(run["id"])
    last = (await rig.store.attempts_of(run["id"]))[-1]
    assert row["status"] == "waiting_answers" and row["wait_state"]["question_ids"] == [second]
    assert row["warnings"] == [{"code": "tools_denied", "tools": ["Bash"]}]
    assert last["id"] in rig.executor.reconciled  # its chat loses the policy
    await answer(rig, run, second, "Large")
    await advance(rig, 90)
    spec = await working(rig, run, 3 if resumed_before else 2)
    assert "Large" in spec.resume_message and "Blue" not in spec.resume_message


async def test_a_stop_after_a_resume_that_had_nothing_left_to_deliver_does_not_pause_again(rig, monkeypatch):
    run = await started(rig)
    [question] = await paused_with(rig, run)
    await resumed(rig, run, question)
    stopped = asyncio.Event()

    async def never(*_args):
        stopped.set()
        await asyncio.sleep(3600)
    monkeypatch.setattr(rig.runner, "_pause_for_answers", never)
    end(rig, run)
    await stopped.wait()
    await restart(rig)
    assert await status_of(rig, run) == ["interrupted"]  # as a run that succeeded and was not written ended before


@pytest.mark.parametrize("no_slot_first", [False, True])
async def test_a_stop_while_the_resume_opened_goes_back_to_the_queue_without_using_a_try(rig, monkeypatch, no_slot_first):
    monkeypatch.setattr(runner_module, "CAPACITY_RETRY_SECONDS", 0.01)
    run = await started(rig)  # no retry allowed: a try lost here would end the run
    [question] = await paused_with(rig, run)
    original, opening, calls = rig.store.insert_attempt, asyncio.Event(), []

    async def insert_attempt(*args):
        calls.append(args)
        if no_slot_first and len(calls) == 1:
            return await original(*args)
        opening.set()
        await asyncio.sleep(3600)
    monkeypatch.setattr(rig.store, "insert_attempt", insert_attempt)
    if no_slot_first:
        rig.executor.start_errors = [StartError("capacity", "no slot", retry_later=True)]
    await answer(rig, run, question, "Blue")
    await advance(rig, 90)
    await asyncio.wait_for(opening.wait(), 5)
    place = (await rig.store.get_run(run["id"]))["resume_priority_at"]
    monkeypatch.setattr(rig.store, "insert_attempt", original)
    rig.executor.capacity = False
    await restart(rig)
    row = await rig.store.get_run(run["id"])
    assert row["status"] == "queued" and row["attempt_count"] == 1 and row["resume_priority_at"] == place is not None

    rig.executor.capacity = True
    rig.fresh.wake()
    spec = await working(rig, run, 2)
    assert "Blue" in spec.resume_message
    end(rig, run)
    await reaches(rig, run, "succeeded")


@pytest.mark.parametrize("retry_max,status", [(0, "interrupted"), (1, "waiting_retry")])
async def test_a_stop_during_the_resume_follows_the_tries_left(rig, retry_max, status):
    run = await started(rig, retry_max=retry_max, on_finish={**PAUSE, "move_on_failure": "em_revisao"})
    [question] = await paused_with(rig, run)
    await resumed(rig, run, question, "Blue")
    await restart(rig)
    assert await status_of(rig, run) == [status]
    if status == "waiting_retry":
        await advance(rig, 60)
        assert "Blue" in (await working(rig, run, 3)).resume_message
    else:
        assert await column_of(rig, run) == "em_revisao"


# -- the log -------------------------------------------------------------------------------------------------------


async def test_the_log_never_holds_a_question_nor_an_answer(rig, caplog):
    caplog.set_level(logging.DEBUG)
    run = await started(rig)
    [question] = await paused_with(rig, run, "SECRET-QUESTION")
    await resumed(rig, run, question, "SECRET-ANSWER")
    end(rig, run, Closed(1))
    row = await reaches(rig, run, "failed")
    text = "\n".join(f"{record.getMessage()} {record.exc_text or ''}" for record in caplog.records if record.name.startswith("app."))
    assert "SECRET" not in text and run["id"] in text
    assert "SECRET" not in str(row["wait_state"]) and "SECRET" not in str(rig.published)
