"""The rules of `card_moves.py` (card 465): which column a run sends its card to, where the card is expected, and the
moves themselves over a real `CardStore` and a real `AutomationStore`."""
from __future__ import annotations

import dataclasses

import pytest
import pytest_asyncio

from app.automation.card_moves import CardMoves, configured_columns, expected_column, finish_destination, has_new_steps
from app.automation.models import OnFinishInput
from app.automation.on_finish import configured_steps
from tests.automation_event_rig import Rig

BY_QUESTIONS = {"move_by_questions": {"open": "em_revisao", "none": "feito"}}


# -- the pure rules ------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("on_finish,with_open,without", [
    ({"move_to_column": "feito"}, "feito", "feito"),
    (BY_QUESTIONS, "em_revisao", "feito"),
    ({"move_by_questions": {"open": "em_revisao"}}, "em_revisao", None),
    ({"move_by_questions": {"none": "feito"}}, None, "feito"),
    ({"move_by_questions": {}}, None, None),
    ({"move_by_questions": {}, "move_to_column": "feito"}, "feito", "feito"),
    ({"move_on_failure": "a_fazer"}, None, None),
    ({"custom": "old step"}, None, None),
    ({}, None, None),
    (None, None, None),
    ("edited by hand", None, None),
])
def test_finish_destination_reads_both_formats(on_finish, with_open, without):
    snapshot = {"on_finish": on_finish}

    assert (finish_destination(snapshot, True), finish_destination(snapshot, False)) == (with_open, without)


@pytest.mark.parametrize("snapshot,expected", [
    ({}, False),
    ({"on_start": {}, "on_finish": {"move_to_column": "feito", "notify": True, "custom": "x"}}, False),
    ({"on_start": None, "on_finish": {"move_by_questions": {}}}, False),
    ({"on_start": {"move_to_column": "em_andamento"}}, True),
    ({"on_finish": BY_QUESTIONS}, True),
    ({"on_finish": {"move_on_failure": "a_fazer"}}, True),
])
def test_only_what_the_card_added_counts_as_a_new_step(snapshot, expected):
    assert has_new_steps(snapshot) is expected


def test_only_the_steps_of_a_success_open_the_final_step():
    assert configured_steps({"on_finish": {"move_on_failure": "a_fazer"}}) == {}
    assert configured_steps({"on_finish": BY_QUESTIONS}) == BY_QUESTIONS
    assert configured_steps({"on_finish": {"move_by_questions": {}, "notify": True}}) == {"notify": True}


@pytest.mark.parametrize("value", [{}, {"open": None}, {"open": None, "none": None}, None])
def test_a_choice_without_destinations_is_stored_as_absent(value):
    assert OnFinishInput(move_by_questions=value).model_dump(exclude_defaults=True) == {}


def test_configured_columns_names_every_field():
    config = {
        "on_start": {"move_to_column": "a"},
        "on_finish": {"move_to_column": "b", "move_by_questions": {"open": "c", "none": "d"}, "move_on_failure": "e"},
    }

    assert dict(configured_columns(config)) == {
        "on_start.move_to_column": "a", "on_finish.move_to_column": "b", "on_finish.move_by_questions.open": "c",
        "on_finish.move_by_questions.none": "d", "on_finish.move_on_failure": "e",
    }
    assert list(configured_columns({"on_start": None, "on_finish": []})) == []


@pytest.mark.parametrize("recorded,attempts,start,card_status,expected", [
    ("em_revisao", 1, "em_andamento", "em_andamento", "em_revisao"),  # what was recorded wins
    (None, 1, "em_andamento", "em_andamento", "em_andamento"),  # the server stopped between the move and its record
    (None, 0, "em_andamento", "em_andamento", "a_fazer"),  # no attempt began: this run did not move it
    (None, 1, "em_andamento", "feito", "a_fazer"),
    (None, 1, None, "em_andamento", "a_fazer"),
])
def test_expected_column(recorded, attempts, start, card_status, expected):
    run = {
        "card_column": recorded, "attempt_count": attempts, "context": {"values": {"card.column": "a_fazer"}},
        "automation_snapshot": {"on_start": {"move_to_column": start} if start else {}},
    }

    assert expected_column(run, {"status": card_status}) == expected


# -- the moves --------------------------------------------------------------------------------------------------------


@pytest_asyncio.fixture
async def rig(tmp_path):
    rig = await Rig(tmp_path).start()
    await rig.runner.shutdown()  # the moves are called by hand here
    yield rig
    await rig.stop()


async def running(rig, *, on_start=None, on_finish=None, card_id=None, **fields) -> dict:
    """A `running` run of its first attempt, fired with its card in `a_fazer`."""
    card_id = card_id or await rig.card()
    await rig.store.insert_run({
        "id": "run-1", "automation_id": 1, "automation_name": "A",
        "automation_snapshot": {"on_start": on_start or {}, "on_finish": on_finish or {}}, "trigger_source": "manual",
        "card_id": card_id, "project_ref": "proj", "context": {"values": {"card.column": "a_fazer"}},
    })
    await rig.store.update_run("run-1", status="running", attempt_count=1, **fields)
    return await rig.store.get_run("run-1")


def moves(rig, **deps) -> CardMoves:
    return CardMoves(deps=dataclasses.replace(rig.deps, **deps), store=rig.store)


async def status_of(rig, run) -> str:
    return (await rig.cards.get(run["card_id"]))["status"]


async def boom(*_args, **_kwargs):
    raise RuntimeError("database is locked")


START = {"move_to_column": "em_andamento"}


@pytest.mark.asyncio
async def test_start_moves_the_card_and_records_the_column(rig):
    run = await running(rig, on_start=START)

    await moves(rig).on_start(run)

    row = await rig.store.get_run(run["id"])
    assert await status_of(rig, run) == "em_andamento"
    assert row["card_column"] == "em_andamento" and row["warnings"] == []


@pytest.mark.asyncio
async def test_start_with_the_card_already_there_only_records_it(rig):
    """The server stopped between the move and its record, or the agent moved the card itself."""
    run = await running(rig, on_start=START)
    await rig.move(run["card_id"], "em_andamento")
    before = await rig.cards.get(run["card_id"])

    await moves(rig).on_start(run)

    row = await rig.store.get_run(run["id"])
    assert row["card_column"] == "em_andamento" and row["warnings"] == []
    assert await rig.cards.get(run["card_id"]) == before


@pytest.mark.asyncio
async def test_start_warns_once_for_each_reason(rig):
    run = await running(rig, on_start=START)
    await rig.move(run["card_id"], "em_revisao")

    for _ in range(3):
        await moves(rig).on_start(run)
    await moves(rig, move_card_if_in=boom).on_start(run)

    row = await rig.store.get_run(run["id"])
    assert row["warnings"] == [
        {"code": "start_move_skipped", "reason": "not_in_column"}, {"code": "start_move_skipped", "reason": "step_failed"},
    ]
    assert row["card_column"] is None and await status_of(rig, run) == "em_revisao"


@pytest.mark.asyncio
async def test_start_does_nothing_after_a_cancel(rig):
    run = await running(rig, on_start=START)
    await rig.store.update_run(run["id"], cancel_requested_at=1.0)

    await moves(rig).on_start(run)

    assert await status_of(rig, run) == "a_fazer" and (await rig.store.get_run(run["id"]))["warnings"] == []


@pytest.mark.asyncio
async def test_a_subcard_is_never_moved(rig):
    parent = await rig.card()
    subcard = await rig.card(parent_id=parent, status="a_fazer")
    run = await running(rig, on_start=START, card_id=subcard)

    await moves(rig).on_start(run)

    row = await rig.store.get_run(run["id"])
    assert row["warnings"] == [{"code": "start_move_skipped", "reason": "not_in_column"}]


@pytest.mark.asyncio
@pytest.mark.parametrize("has_question,column", [(True, "em_revisao"), (False, "feito")])
async def test_success_follows_the_open_questions(rig, has_question, column):
    run = await running(rig, on_finish=BY_QUESTIONS)
    [answered] = await rig.cards.add_questions(run["card_id"], ["Old?"], "agente:a")
    await rig.cards.answer_question(run["card_id"], answered["id"], "yes")
    if has_question:
        await rig.cards.add_questions(run["card_id"], ["Which one?"], "agente:a")

    assert await moves(rig).on_success(run) == []

    assert await status_of(rig, run) == column
    assert (await rig.store.get_run(run["id"]))["card_column"] == column


@pytest.mark.asyncio
async def test_a_question_of_a_subcard_does_not_change_the_destination(rig):
    run = await running(rig, on_finish=BY_QUESTIONS)
    subcard = await rig.card(parent_id=run["card_id"])
    await rig.cards.add_questions(subcard, ["Which one?"], "agente:a")

    assert await moves(rig).on_success(run) == []

    assert await status_of(rig, run) == "feito"


@pytest.mark.asyncio
async def test_an_empty_destination_does_not_move(rig):
    run = await running(rig, on_finish={"move_by_questions": {"open": "em_revisao"}})

    assert await moves(rig).on_success(run) == []

    assert await status_of(rig, run) == "a_fazer" and (await rig.store.get_run(run["id"]))["card_column"] is None


@pytest.mark.asyncio
async def test_questions_that_cannot_be_read_never_move_the_card(rig):
    run = await running(rig, on_finish=BY_QUESTIONS)

    assert await moves(rig, count_open_questions=boom).on_success(run) == [
        {"code": "on_finish_failed", "step": "move", "reason": "step_failed"},
    ]
    assert await moves(rig, count_open_questions=None).on_success(run) == [
        {"code": "move_skipped", "reason": "unavailable"},
    ]
    assert await status_of(rig, run) == "a_fazer"


@pytest.mark.asyncio
@pytest.mark.parametrize("on_finish,warnings", [
    ({"move_by_questions": {"none": "feito"}}, []),
    # An automation from before card 465 keeps telling it, as it always did.
    ({"move_to_column": "feito"}, [{"code": "move_skipped", "reason": "not_in_column"}]),
])
async def test_a_card_the_agent_already_took_to_the_destination(rig, on_finish, warnings):
    run = await running(rig, on_finish=on_finish)
    await rig.move(run["card_id"], "feito")

    assert await moves(rig).on_success(run) == warnings


@pytest.mark.asyncio
async def test_a_deleted_column_and_a_missing_card_are_told(rig):
    run = await running(rig, on_finish={"move_by_questions": {"none": "nowhere"}, "move_on_failure": "nowhere"})
    gone = [{"code": "move_skipped", "reason": "column_gone"}]

    assert await moves(rig).on_success(run) == gone
    assert await moves(rig).on_failure(run, only_if=("running",)) == gone
    without_card = {**run, "card_id": None}
    # The order of the reasons: no card before a board that is not available.
    assert await moves(rig, move_card_if_in=None).on_success(without_card) == [{"code": "move_skipped", "reason": "no_card"}]


@pytest.mark.asyncio
async def test_failure_moves_from_the_column_of_the_last_move(rig):
    run = await running(rig, on_start=START, on_finish={"move_on_failure": "a_fazer"})
    await moves(rig).on_start(run)

    assert await moves(rig).on_failure(run, only_if=("running",)) == []  # the caller's row is older than the move

    assert await status_of(rig, run) == "a_fazer" and (await rig.store.get_run(run["id"]))["card_column"] == "a_fazer"


@pytest.mark.asyncio
@pytest.mark.parametrize("change", [{"status": "succeeded"}, {"cancel_requested_at": 1.0}])
async def test_failure_leaves_the_card_of_a_run_somebody_else_ended(rig, change):
    run = await running(rig, on_finish={"move_on_failure": "em_revisao"})
    await rig.store.update_run(run["id"], **change)

    assert await moves(rig).on_failure(run, only_if=("running",)) == []

    assert await status_of(rig, run) == "a_fazer"


@pytest.mark.asyncio
async def test_a_move_whose_record_fails_still_counts(rig, monkeypatch):
    run = await running(rig, on_start=START, on_finish={"move_on_failure": "em_revisao"})
    original = rig.store.update_run
    monkeypatch.setattr(rig.store, "update_run", boom)
    await moves(rig).on_start(run)
    monkeypatch.setattr(rig.store, "update_run", original)
    assert (await rig.store.get_run(run["id"]))["card_column"] is None

    assert await moves(rig).on_failure(run, only_if=("running",)) == []

    assert await status_of(rig, run) == "em_revisao"
