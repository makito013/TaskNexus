"""Helpers of the tests of the pause for answers (card 465): the event rig with the questions of a card dated by the
injected clock, so the 90 seconds pass when a test says so."""
from __future__ import annotations

import asyncio
from types import SimpleNamespace

from app import card_store as card_store_module
from app.automation import runner as runner_module
from app.automation.executors.base import TurnEnded
from app.automation.models import TriggerContext
from tests.automation_event_rig import make_rig

PAUSE = {"pause_on_questions": True}


async def make_answer_rig(tmp_path, monkeypatch):
    rig = await make_rig(tmp_path)
    monkeypatch.setattr(card_store_module, "time", SimpleNamespace(time=rig.clock))
    monkeypatch.setattr(runner_module, "QUESTIONS_READ_DELAYS", (0.0, 0.0))
    return rig


async def until(predicate):
    for _ in range(800):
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


async def status_of(rig, *runs) -> list[str]:
    return [(await rig.store.get_run(run["id"]))["status"] for run in runs]


async def quiet(rig) -> None:
    """The pump looked at the table and went back to sleep: what did not open by now does not open at this time."""
    for _ in range(2):
        runner = getattr(rig, "fresh", None) or rig.runner
        runner.wake()
        await asyncio.sleep(0.08)


async def advance(rig, seconds) -> None:
    rig.clock.advance(seconds)
    await quiet(rig)


async def enqueue(rig, automation, card=None) -> dict:
    card = card if card is not None else await rig.card()
    return await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=card))


def specs_of(rig, run) -> list:
    return [spec for spec in rig.executor.specs if spec.run_id == run["id"]]


async def working(rig, run, attempts=1):
    """Attempt number `attempts` that reached the agent is under way; its spec."""
    async def check():
        rows = await rig.store.attempts_of(run["id"])
        return len(specs_of(rig, run)) == attempts and rows[-1]["status"] == "running"
    await until(check)
    return specs_of(rig, run)[-1]


def end(rig, run, event=None) -> None:
    last = max(index for index, spec in enumerate(rig.executor.specs) if spec.run_id == run["id"])
    rig.executor.sinks[last](event or TurnEnded("ok"))


async def ask(rig, run, *texts) -> list[int]:
    rig.clock.advance(1)
    return [row["id"] for row in await rig.cards.add_questions(run["card_id"], list(texts) or ["Which one?"], "agente:claude")]


async def answer(rig, run, question_id, text="This one") -> None:
    """What the route does: save, then wake the runner."""
    rig.clock.advance(1)
    await rig.cards.answer_question(run["card_id"], question_id, text)
    (getattr(rig, "fresh", None) or rig.runner).wake()


async def paused_with(rig, run, *texts) -> list[int]:
    """The turn under way asks and ends: the run pauses."""
    ids = await ask(rig, run, *texts)
    end(rig, run)
    await reaches(rig, run, "waiting_answers")
    return ids
