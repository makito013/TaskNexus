"""The card moves of a run from end to end (card 465): at the start, at the end by the open questions, and on a final
failure. Real stores, runner and dispatcher, fake executors, an injected clock."""
from __future__ import annotations

import asyncio
import dataclasses

import pytest
import pytest_asyncio

from app.automation import runner as runner_module
from app.automation.executors.base import Closed, Failed, RateLimited, StartError, TurnEnded
from app.automation.models import TriggerContext
from tests.automation_event_rig import make_rig

pytestmark = pytest.mark.asyncio

DAY = 86400
START = {"move_to_column": "em_andamento"}
BY_QUESTIONS = {"move_by_questions": {"open": "em_revisao", "none": "feito"}}
ON_ENTER = {"event": "entered_column", "column": "em_revisao"}


@pytest_asyncio.fixture
async def rig(tmp_path):
    rig = await make_rig(tmp_path)
    for label in ("Falhou", "Pronto"):
        await rig.cards.create_column(label)
    slugs = {column["label"]: column["slug"] for column in await rig.cards.list_columns()}
    rig.failed, rig.ready = slugs["Falhou"], slugs["Pronto"]
    rig.moved = []
    original = rig.cards.move_if_status

    async def spy(card_id, **kwargs):
        outcome = await original(card_id, **kwargs)
        rig.moved.append((kwargs["status"], outcome))
        return outcome

    rig.runner.deps = dataclasses.replace(rig.deps, move_card_if_in=spy)
    rig.written = []  # the columns a run really wrote: a repeated move to the same column writes nothing
    rig.cards.add_change_listener(
        lambda change: rig.written.append(change.to_column) if change.kind == "moved" and change.cause_run_id else None,
    )
    yield rig
    await rig.stop()


async def until(predicate):
    for _ in range(600):
        value = predicate()
        if asyncio.iscoroutine(value):
            value = await value
        if value:
            return value
        await asyncio.sleep(0.005)
    raise AssertionError("condition not reached in time")


async def reaches(rig, run, *statuses) -> dict:
    async def check():
        row = await rig.store.get_run(run["id"])
        return row if row["status"] in statuses else None
    return await until(check)


async def column_of(rig, card) -> str:
    return (await rig.cards.get(card))["status"]


async def working(rig, run) -> None:
    """The newest attempt of the run is past its start move: the runner listens to it."""
    opened = len(rig.executor.sinks)

    async def check():
        rows = await rig.store.attempts_of(run["id"])
        return rows and rows[-1]["status"] == "running"
    await until(lambda: len(rig.executor.sinks) >= max(opened, 1))
    await until(check)


async def fire(rig, **automation) -> tuple[int, dict]:
    """A manual run with its first attempt open."""
    created = await rig.automation(trigger_type="manual", **automation)
    card = await rig.card()
    opened = len(rig.executor.sinks)
    run = await rig.runner.enqueue(created["id"], TriggerContext(source="manual", card_id=card))
    await until(lambda: len(rig.executor.sinks) > opened)
    await working(rig, run)
    return card, run


def end(rig, event=None) -> None:
    rig.executor.sinks[-1](event or TurnEnded("ok"))


async def reopen(rig, run, waiting) -> None:
    opened = len(rig.executor.sinks)
    rig.clock.now = max(rig.clock.now, waiting["next_attempt_at"])
    rig.runner.wake()
    await until(lambda: len(rig.executor.sinks) > opened)
    await working(rig, run)


# -- the start (CA01-CA03) -----------------------------------------------------------------------------------------


async def test_start_and_end_moves_without_the_agent(rig):
    card, run = await fire(rig, on_start=START, on_finish={"move_to_column": rig.ready})
    await until(lambda: rig.moved)
    assert await column_of(rig, card) == "em_andamento"

    end(rig)
    row = await reaches(rig, run, "succeeded")

    assert await column_of(rig, card) == rig.ready and row["warnings"] == [] and row["card_column"] == rig.ready
    assert rig.moved == [("em_andamento", "moved"), (rig.ready, "moved")]


async def test_no_slot_leaves_the_card_until_the_work_begins(rig, monkeypatch):
    monkeypatch.setattr(runner_module, "CAPACITY_RETRY_SECONDS", 0.05)
    automation = await rig.automation(trigger_config=ON_ENTER, on_start=START)
    card = await rig.card()
    await rig.move(card, "em_revisao")
    await rig.settle()
    rig.executor.start_errors = [StartError("capacity", "no slot", retry_later=True)]
    rig.clock.advance(5)
    rig.runner.wake()
    [run] = await rig.runs(automation["id"])
    await until(lambda: rig.runner._hold_until > 0)
    assert rig.moved == [] and await column_of(rig, card) == "em_revisao"

    row = await reaches(rig, run, "running", "skipped")
    await until(lambda: rig.moved)

    assert row["status"] == "running" and rig.moved == [("em_andamento", "moved")]


async def test_a_refused_start_leaves_the_card_where_it_was(rig):
    automation = await rig.automation(trigger_type="manual", on_start=START)
    card = await rig.card()
    rig.executor.start_errors = [StartError("spawn_failed", "no")]

    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=card))
    await reaches(rig, run, "failed")

    assert rig.moved == [] and await column_of(rig, card) == "a_fazer"


async def test_a_retry_goes_on_when_the_start_column_became_a_done_one(rig):
    """The card is where the automation left it: that is never the sign of a finished card. And it moves only once."""
    automation = await rig.automation(trigger_config=ON_ENTER, on_start=START, retry_max=2)
    card = await rig.card()
    await rig.move(card, "em_revisao")
    await rig.settle()
    await rig.open_due()
    [run] = await rig.runs(automation["id"])
    await until(lambda: rig.moved)
    await rig.cards.set_done_column("em_andamento")
    end(rig, Closed(1))
    waiting = await reaches(rig, run, "waiting_retry")
    assert await column_of(rig, card) == "em_andamento"

    await reopen(rig, run, waiting)
    end(rig)
    row = await reaches(rig, run, "succeeded", "skipped")

    assert row["status"] == "succeeded" and row["warnings"] == []
    assert await column_of(rig, card) == "em_andamento" and rig.written == ["em_andamento"]


async def test_a_card_somebody_moved_is_never_pulled_back(rig):
    card, run = await fire(rig, on_start=START, on_finish={**BY_QUESTIONS, "move_on_failure": rig.failed}, retry_max=1)
    await until(lambda: rig.moved)
    await rig.move(card, "a_fazer")
    end(rig, Closed(1))
    waiting = await reaches(rig, run, "waiting_retry")

    await reopen(rig, run, waiting)
    await until(lambda: len(rig.moved) == 2)
    end(rig)
    row = await reaches(rig, run, "succeeded")

    assert await column_of(rig, card) == "a_fazer"
    assert row["warnings"] == [
        {"code": "start_move_skipped", "reason": "not_in_column"}, {"code": "move_skipped", "reason": "not_in_column"},
    ]


async def test_a_start_move_that_fails_does_not_cost_the_attempt(rig):
    async def refuse(*_args, **_kwargs):
        raise RuntimeError("no board")

    rig.runner.deps = dataclasses.replace(rig.runner.deps, move_card_if_in=refuse)
    _card, run = await fire(rig, on_start=START)
    end(rig)
    row = await reaches(rig, run, "succeeded", "failed")

    assert row["status"] == "succeeded" and row["warnings"] == [{"code": "start_move_skipped", "reason": "step_failed"}]


async def test_the_start_move_fires_other_automations_and_takes_the_card_from_who_waited_for_it(rig):
    chained = await rig.automation(name="Chained", trigger_config={"event": "entered_column", "column": "em_andamento"})
    waiting = await rig.automation(name="Waiting", trigger_config=ON_ENTER)
    mover = await rig.automation(name="Mover", trigger_type="manual", on_start=START)
    card = await rig.card()
    await rig.move(card, "em_revisao")
    await rig.settle()

    run = await rig.runner.enqueue(mover["id"], TriggerContext(source="manual", card_id=card))
    await until(lambda: rig.moved)
    await rig.settle()
    [fired] = await rig.runs(chained["id"])
    await rig.open_due()

    [skipped] = await rig.runs(waiting["id"])
    assert fired["parent_run_id"] == run["id"] and fired["chain_depth"] == 1
    assert (skipped["status"], skipped["failure_kind"]) == ("skipped", "card_left_column")
    assert len(await rig.runs(mover["id"])) == 1


@pytest.mark.parametrize("trigger,on_finish", [
    ({"event": "moved"}, {}),
    # The failure destination is the very column that fires it.
    (ON_ENTER, {"move_on_failure": "em_revisao"}),
])
async def test_an_automation_never_fires_itself_by_its_own_moves(rig, trigger, on_finish):
    automation = await rig.automation(trigger_config=trigger, on_start=START, on_finish=on_finish)
    card = await rig.card()
    await rig.move(card, "em_revisao")
    await rig.settle()
    await rig.open_due()
    [run] = await rig.runs(automation["id"])
    await until(lambda: rig.written)
    end(rig, Closed(1))
    await reaches(rig, run, "failed")
    await rig.settle()
    await rig.open_due()

    assert rig.written == ["em_andamento", *on_finish.values()]
    assert [row["id"] for row in await rig.runs(automation["id"])] == [run["id"]]


# -- the end by the questions (CA04, CA05) -----------------------------------------------------------------------------


@pytest.mark.parametrize("asked", ["before", "during", None])
async def test_the_open_questions_choose_the_destination(rig, asked):
    automation = await rig.automation(trigger_type="manual", on_start=START, on_finish=BY_QUESTIONS)
    card = await rig.card()
    if asked == "before":
        await rig.cards.add_questions(card, ["Old one?"], "agente:other")
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=card))
    await until(lambda: rig.moved)
    if asked == "during":
        await rig.cards.add_questions(card, ["Which one?"], "agente:claude")

    end(rig)
    row = await reaches(rig, run, "succeeded")

    assert await column_of(rig, card) == ("em_revisao" if asked else "feito")
    assert row["warnings"] == [] and row["on_finish_state"] == "done"


async def test_questions_that_cannot_be_read_keep_the_card_and_the_success(rig):
    async def refuse(_card_id):
        raise RuntimeError("database is locked")

    rig.runner.deps = dataclasses.replace(rig.runner.deps, count_open_questions=refuse)
    card, run = await fire(rig, on_finish=BY_QUESTIONS)
    end(rig)
    row = await reaches(rig, run, "succeeded", "failed")

    assert row["status"] == "succeeded" and row["on_finish_state"] == "failed"
    assert row["warnings"] == [{"code": "on_finish_failed", "step": "move", "reason": "step_failed"}]
    assert await column_of(rig, card) == "a_fazer"


async def test_a_failure_destination_alone_gives_a_success_no_final_step(rig):
    card, run = await fire(rig, on_finish={"move_on_failure": rig.failed})
    end(rig)
    row = await reaches(rig, run, "succeeded")

    assert row["main_outcome"] is None and row["on_finish_state"] is None and rig.moved == []
    assert await column_of(rig, card) == "a_fazer"


async def test_a_cancel_right_before_the_final_move_keeps_the_card(rig):
    card, run = await fire(rig, on_finish=BY_QUESTIONS)

    async def cancel_then_count(card_id):
        await rig.store.update_run(run["id"], cancel_requested_at=rig.clock())
        return await rig.cards.count_open_questions(card_id)

    rig.runner.deps = dataclasses.replace(rig.runner.deps, count_open_questions=cancel_then_count)
    end(rig)
    row = await reaches(rig, run, "succeeded")

    assert row["on_finish_state"] == "skipped" and row["warnings"] == [{"code": "move_skipped", "reason": "user_cancelled"}]
    assert rig.moved == [] and await column_of(rig, card) == "a_fazer"


# -- the failure (CA15) --------------------------------------------------------------------------------------------------


async def test_only_the_final_failure_moves_the_card(rig):
    card, run = await fire(rig, on_start=START, on_finish={"move_on_failure": rig.failed}, retry_max=1)
    await until(lambda: rig.moved)
    end(rig, Closed(1))
    waiting = await reaches(rig, run, "waiting_retry")
    assert await column_of(rig, card) == "em_andamento"

    await reopen(rig, run, waiting)
    end(rig, Closed(1))
    row = await reaches(rig, run, "failed")

    assert await column_of(rig, card) == rig.failed and row["card_column"] == rig.failed
    assert row["warnings"] == [{"code": "retries_exhausted", "attempts": 2}]


async def test_the_warning_of_the_start_survives_a_failure(rig):
    created = await rig.automation(trigger_type="manual", on_start=START, on_finish={"move_on_failure": rig.failed})
    card = await rig.card()
    rig.executor.capacity = False
    run = await rig.runner.enqueue(created["id"], TriggerContext(source="manual", card_id=card))
    await rig.move(card, "em_revisao")
    rig.executor.capacity = True
    rig.runner.wake()
    await until(lambda: rig.executor.sinks)
    await until(lambda: rig.moved)
    end(rig, Closed(1))
    row = await reaches(rig, run, "failed")

    assert row["warnings"] == [
        {"code": "start_move_skipped", "reason": "not_in_column"}, {"code": "move_skipped", "reason": "not_in_column"},
    ]
    assert await column_of(rig, card) == "em_revisao"


async def test_a_cancelled_run_leaves_the_card_in_the_start_column(rig):
    card, run = await fire(rig, on_start=START, on_finish={"move_on_failure": rig.failed, **BY_QUESTIONS})
    await until(lambda: rig.moved)

    await rig.runner.cancel(run["id"])
    await reaches(rig, run, "cancelled")

    assert await column_of(rig, card) == "em_andamento"


async def test_a_usage_limit_moves_the_card_only_when_the_wait_expires(rig):
    card, run = await fire(rig, on_start=START, on_finish={"move_on_failure": rig.failed})
    await until(lambda: rig.moved)
    end(rig, RateLimited(resets_at=rig.clock() + 3600))
    waiting = await reaches(rig, run, "waiting_retry")
    assert await column_of(rig, card) == "em_andamento"

    await reopen(rig, run, waiting)
    end(rig, RateLimited(resets_at=rig.clock() + 9 * DAY))
    row = await reaches(rig, run, "failed")

    assert row["failure_kind"] == "limit_wait_expired" and await column_of(rig, card) == rig.failed


async def test_a_busy_conversation_moves_the_card_only_when_the_wait_expires(rig):
    card, run = await fire(rig, on_start=START, on_finish={"move_on_failure": rig.failed}, retry_max=1)
    await until(lambda: rig.moved)
    end(rig, Closed(1))
    waiting = await reaches(rig, run, "waiting_retry")
    rig.executor.busy_keys.add("chat-1")
    rig.clock.now = waiting["next_attempt_at"]
    rig.runner.wake()
    await until(lambda: rig.runner.waits_for_chat(run["id"]))
    assert await column_of(rig, card) == "em_andamento"

    rig.clock.advance(9 * DAY)
    rig.runner.wake()
    row = await reaches(rig, run, "failed")

    assert row["failure_kind"] == "chat_busy_expired" and await column_of(rig, card) == rig.failed


async def test_a_run_that_goes_on_in_a_new_conversation_moves_the_card_once(rig):
    card, run = await fire(rig, on_start=START, on_finish=BY_QUESTIONS, retry_max=1)
    await until(lambda: rig.moved)
    end(rig, Closed(1))
    waiting = await reaches(rig, run, "waiting_retry")
    rig.executor.start_errors = [StartError("resume_unavailable", "gone")]

    await reopen(rig, run, waiting)
    end(rig)
    row = await reaches(rig, run, "succeeded")

    assert row["warnings"] == [{"code": "conversation_restarted", "reason": "resume_unavailable"}]
    assert rig.written == ["em_andamento", "feito"] and await column_of(rig, card) == "feito"


async def test_an_agent_without_an_executor_moves_only_a_run_that_had_begun(rig):
    steps = {"on_start": START, "on_finish": {"move_on_failure": rig.failed}, "retry_max": 1}
    begun, run = await fire(rig, **steps)
    await until(lambda: rig.moved)
    end(rig, Closed(1))
    waiting = await reaches(rig, run, "waiting_retry")
    rig.executor.capacity = False
    fresh = await rig.card()
    automation = await rig.automation(trigger_type="manual", **steps)
    never = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=fresh))
    del rig.runner.registry._by_kind["claude"]

    rig.clock.now = waiting["next_attempt_at"]
    rig.runner.wake()

    assert (await reaches(rig, run, "failed"))["failure_kind"] == "agent_kind_unsupported"
    await reaches(rig, never, "failed")
    await until(lambda: len(rig.moved) == 2)
    await asyncio.sleep(0.05)
    assert await column_of(rig, begun) == rig.failed and await column_of(rig, fresh) == "a_fazer"


async def test_a_claim_that_breaks_sends_the_card_to_the_failure_destination(rig, monkeypatch):
    async def broken(*_args, **_kwargs):
        raise RuntimeError("database is locked")

    monkeypatch.setattr(rig.store, "insert_attempt", broken)
    automation = await rig.automation(trigger_type="manual", on_finish={"move_on_failure": rig.failed})
    card = await rig.card()
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=card))

    assert (await reaches(rig, run, "failed"))["failure_kind"] == "spawn_failed"
    await until(lambda: rig.moved)
    assert await column_of(rig, card) == rig.failed


# -- an error while the run ends ----------------------------------------------------------------------------------------


def break_once(rig, monkeypatch, when):
    """The first write of a run that `when(fields)` picks raises, as a locked database would."""
    original, broken = rig.store.update_run, []

    async def update_run(run_id, only_if=None, **fields):
        if not broken and when(fields):
            broken.append(fields)
            raise RuntimeError("database is locked")
        return await original(run_id, only_if=only_if, **fields)

    monkeypatch.setattr(rig.store, "update_run", update_run)
    return broken


@pytest.mark.parametrize("new_steps", [True, False])
async def test_an_error_before_the_final_step_moves_only_a_run_with_the_new_steps(rig, monkeypatch, new_steps):
    on_finish = BY_QUESTIONS if new_steps else {"move_to_column": "feito"}
    card, run = await fire(rig, on_finish=on_finish)
    broken = break_once(rig, monkeypatch, lambda fields: "main_outcome" in fields)
    end(rig)
    row = await reaches(rig, run, "succeeded")

    assert broken and row["warnings"] == []
    assert await column_of(rig, card) == ("feito" if new_steps else "a_fazer")


async def test_an_error_while_a_failure_is_written_still_moves_the_card_and_keeps_its_warning(rig, monkeypatch):
    card, run = await fire(rig, on_start=START, on_finish={"move_on_failure": rig.failed})
    await until(lambda: rig.moved)
    await rig.move(card, "feito")
    broken = break_once(rig, monkeypatch, lambda fields: fields.get("status") == "failed")
    end(rig, Failed("turn_failed"))
    row = await reaches(rig, run, "failed")

    assert broken and row["warnings"] == [{"code": "move_skipped", "reason": "not_in_column"}]
    assert await column_of(rig, card) == "feito"


# -- compatibility (CA11) ----------------------------------------------------------------------------------------------


async def test_a_snapshot_from_before_the_card_behaves_as_it_did(rig):
    automation = await rig.automation(trigger_type="manual", on_finish={"move_to_column": "feito"})
    card = await rig.card()
    await rig.cards.add_questions(card, ["Open?"], "agente:a")
    rig.executor.capacity = False
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=card))
    snapshot = dict(run["automation_snapshot"])
    del snapshot["on_start"]
    await rig.store.update_run(run["id"], automation_snapshot=snapshot)
    rig.executor.capacity = True
    rig.runner.wake()
    await until(lambda: rig.executor.sinks)
    await working(rig, run)

    end(rig)
    row = await reaches(rig, run, "succeeded")

    assert rig.moved == [("feito", "moved")] and await column_of(rig, card) == "feito" and row["warnings"] == []
