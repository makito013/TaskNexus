"""The pause for answers through the real app (card 465): what the API accepts and says, and a run that goes on in the
chat it already has, over the scripted engine that stands in for the CLI."""
from __future__ import annotations

import logging

import pytest

from app.chat.service import MAX_SEND_CHARS, RESUME_MESSAGE, ChatError
from tests.automation_answer_rig import PAUSE
from tests.chat_fakes import assistant_text, default_on_query, init_message, result_message
from tests.test_automation_api import create, get_run, make_card, run, wait_status
from tests.test_automation_trigger_config import EVENT, SCHEDULE, post, put, refusal
from tests.test_chat_endpoints import env, wait_until  # noqa: F401  (fixture)

FIELD = "on_finish.pause_on_questions"
SECRET = "the-secret-answer"


# -- what can be saved (T2.6) --------------------------------------------------------------------------------------


def test_the_pause_round_trips_and_a_put_that_does_not_mention_it_keeps_it(env):
    saved = create(env, **{**EVENT, "on_finish": {**PAUSE, "move_by_questions": {"none": "feito"}}})

    kept = put(env, saved, name="Renamed").json()

    assert saved["on_finish"]["pause_on_questions"] is True and saved["problems"] == []
    assert kept["name"] == "Renamed" and kept["on_finish"] == saved["on_finish"]


def test_an_automation_that_does_not_pause_is_stored_as_before(env):
    assert "pause_on_questions" not in create(env, **{**EVENT, "on_finish": {"notify": True}})["on_finish"]


@pytest.mark.parametrize("value", ["maybe", 2, None, {}])
def test_the_pause_is_on_or_off(env, value):
    response = post(env, on_finish={"pause_on_questions": value})

    assert response.status_code == 422 and response.json()["field"] == FIELD


def test_the_pause_needs_a_card_and_no_destination_for_open_questions(env):
    assert refusal(post(env, command="go", on_finish=PAUSE, **SCHEDULE)) == ("on_finish_requires_card", FIELD)
    both = {**PAUSE, "move_by_questions": {"open": "em_revisao", "none": "feito"}}
    assert refusal(post(env, on_finish=both)) == (
        "pause_open_destination_conflict", "on_finish.move_by_questions.open",
    )


def test_only_an_agent_that_goes_on_in_its_conversation_can_pause(env):
    env.add_agent(id="codex-agent", ia="codex", cmd=["codex"])
    assert refusal(post(env, agent_id="codex-agent", allowed_tools=[], on_finish=PAUSE)) == (
        "capability_unsupported", FIELD,
    )


def test_a_stored_pause_is_checked_against_the_new_agent_and_the_new_trigger(env):
    env.add_agent(id="codex-agent", ia="codex", cmd=["codex"])
    saved = create(env, **{**EVENT, "on_finish": PAUSE})

    to_codex = put(env, saved, agent_id="codex-agent", allowed_tools=[])
    to_schedule = put(env, saved, command="go", **SCHEDULE)

    assert refusal(to_codex) == ("capability_unsupported", FIELD)
    # Like the other final steps, a stored one never makes a trigger without a card impossible to save.
    if to_schedule.status_code == 200:
        assert not to_schedule.json()["on_finish"].get("pause_on_questions")
    else:
        assert refusal(to_schedule) == ("on_finish_requires_card", FIELD)


# -- a run that pauses and goes on ---------------------------------------------------------------------------------


def _asks(env, card, worked=True):
    """The first turn of the run asks a question; every later one answers."""
    async def on_query(process, text):
        env.engine.on_query = default_on_query
        await env.main.card_store.add_questions(card, ["Which colour?"], "agente:claude")
        work = [assistant_text("I need to know")] if worked else []
        process.push(init_message(process.session_id, model=process.model), *work, result_message())
    return on_query


def _paused(env):
    card = make_card(env)
    env.engine.on_query = _asks(env, card)
    automation = create(env, command="go", on_finish=PAUSE)
    started = run(env, automation["id"], card_id=card)
    assert started.status_code in (200, 201, 202), started.text
    row = wait_status(env, started.json()["id"], "waiting_answers", "succeeded", "failed")
    assert row["status"] == "waiting_answers"
    question = env.client.portal.call(env.main.card_store.list_questions, card)[0]["id"]
    return automation, card, question, row


def _answer(env, card, question, text=SECRET):
    response = env.client.patch(f"/api/cards/{card}/questions/{question}", json={"answer": text})
    assert response.status_code == 200, response.text


def _continue(env, run_id):
    return env.client.post(f"/api/automations/runs/{run_id}/continue")


def test_the_run_goes_on_in_its_chat_with_the_answers_and_never_logs_them(env, caplog):
    caplog.set_level(logging.DEBUG)
    caplog.set_level(logging.INFO, logger="aiosqlite")  # at DEBUG the driver itself writes the values of every query
    automation, card, question, row = _paused(env)
    first = env.engine.specs[-1]
    assert row["pause"]["pending_count"] == 1 and row["pause"]["resume_at"] is None and row["pause"]["paused_at"]
    assert (row["resumed_at"], row["resumes_next"], row["ended_at"]) == (None, False, None)
    refused = _continue(env, row["id"])
    assert (refused.status_code, refused.json()["code"]) == (409, "questions_pending")

    _answer(env, card, question)  # the route wakes the runner: nobody else does before its next tick
    settling = wait_until(lambda: (r := get_run(env, row["id"]))["resumes_next"] and r)
    assert settling["status"] == "waiting_answers" and settling["pause"]["pending_count"] == 0
    assert settling["pause"]["resume_at"] > settling["pause"]["paused_at"]

    accepted = _continue(env, row["id"])
    assert accepted.status_code == 202 and accepted.json()["id"] == row["id"]
    final = wait_status(env, row["id"], "succeeded", "succeeded_with_warnings", "failed")

    spec, sent = env.engine.specs[-1], env.engine.last.queries[0]
    assert final["status"] == "succeeded" and final["pause"] is None and final["resumed_at"]
    assert final["resumes_next"] is False and final["tries_used"] == 1
    assert spec.resume == first.session_id and spec.unattended == first.unattended
    assert SECRET in sent and "Which colour?" in sent and RESUME_MESSAGE not in sent
    assert len({a["chat_session_key"] for a in final["attempts"]}) == 1
    assert SECRET not in caplog.text and SECRET not in env.client.get(f"/api/automations/runs/{row['id']}").text


def test_deleting_the_only_question_wakes_the_run_too(env):
    _, card, question, row = _paused(env)

    assert env.client.delete(f"/api/cards/{card}/questions/{question}").status_code == 200

    wait_until(lambda: get_run(env, row["id"])["resumes_next"])


def test_continue_refuses_what_is_not_paused(env):
    missing = _continue(env, "nope")
    assert missing.status_code == 404
    _, _, _, row = _paused(env)
    cancelled = env.client.post(f"/api/automations/runs/{row['id']}/cancel")
    assert cancelled.status_code in (200, 202) and get_run(env, row["id"])["status"] == "cancelled"

    refused = _continue(env, row["id"])

    assert (refused.status_code, refused.json()["code"]) == (409, "run_not_paused")


def test_an_automation_with_a_paused_run_is_not_deleted_and_says_why(env):
    automation, _, _, _ = _paused(env)

    refused = env.client.delete(f"/api/automations/{automation['id']}")

    assert (refused.status_code, refused.json()["code"]) == (409, "automation_has_active_run")
    assert "waits for the answers" in refused.json()["detail"]


def test_a_second_run_of_the_card_is_refused_while_the_first_one_is_paused(env):
    automation, card, _, _ = _paused(env)

    assert run(env, automation["id"], card_id=card).status_code == 409


@pytest.mark.parametrize("text", ["", "x" * (MAX_SEND_CHARS + 1)], ids=["empty", "too-long"])
def test_a_resume_message_the_chat_cannot_send_is_refused_before_anything_opens(env, text):
    _, _, _, row = _paused(env)
    spawns = env.engine.spawns

    with pytest.raises(ChatError) as refused:
        env.client.portal.call(lambda: env.main.chat_service.resume_unattended(
            row["chat_session_key"], policy=env.engine.specs[-1].unattended, original_message="go", model=None,
            run_id=row["id"], last_ended_at=0.0, observer=None, resume_message=text))

    assert refused.value.code == "first_message_too_long" and env.engine.spawns == spawns
