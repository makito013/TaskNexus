"""What is checked when a run that already used a try opens again: the column and due date checks belong to the first
opening only. A resumed run is skipped when its card was deleted, or (column and due date runs) reached a done column
after it fired. Injected clock: nothing here sleeps for a wait."""
from __future__ import annotations

import asyncio

import pytest
import pytest_asyncio

from app.automation.executors.base import RateLimited, StartError
from app.automation.models import TriggerContext
from tests.automation_event_rig import make_rig
from tests.automation_schedule_rig import SP, local, make_schedule_rig

pytestmark = pytest.mark.asyncio

ENTERED = {"event": "entered_column", "column": "em_revisao"}
MOVED = {"event": "moved"}
CREATED_IN = {"event": "created", "column": "em_revisao"}
LEFT = {"event": "left_column", "column": "a_fazer"}


@pytest_asyncio.fixture
async def rig(tmp_path):
    r = await make_rig(tmp_path)
    yield r
    await r.stop()


async def until(rig, run_id: str, *statuses: str) -> dict:
    for _ in range(400):
        run = await rig.store.get_run(run_id)
        if run["status"] in statuses:
            return run
        await asyncio.sleep(0.005)
    raise AssertionError(f"run {run_id} never reached {statuses}: {run['status']}")


async def opened(rig, number: int) -> None:
    for _ in range(400):
        if len(rig.executor.sinks) >= number:
            return
        await asyncio.sleep(0.005)
    raise AssertionError(f"attempt {number} never opened")


async def event_run(rig, config: dict, *, card_status: str = "a_fazer", to: str = "em_revisao") -> tuple[int, dict]:
    """A queued run of an event trigger: `created` fires on the creation in `to`, the others on the move to `to`."""
    automation = await rig.automation(trigger_config=config, retry_max=3)
    if config["event"] == "created":
        card = await rig.card(status=to)
    else:
        card = await rig.card(status=card_status)
        await rig.settle()
        await rig.move(card, to)
    await rig.settle()
    [run] = [r for r in await rig.runs(automation["id"]) if r["card_id"] == card]
    return card, run


async def fail_first_attempt(rig, run: dict) -> dict:
    await rig.open_due()
    await opened(rig, 1)
    rig.executor.sinks[-1](RateLimited(resets_at=None))
    return await until(rig, run["id"], "waiting_retry")


async def resume(rig, waiting: dict) -> dict:
    rig.clock.now = max(rig.clock.now, waiting["next_attempt_at"])
    rig.runner.wake()
    return await until(rig, waiting["id"], "running", "skipped")


async def move_and_settle(rig, card: int, column: str) -> None:
    await rig.move(card, column)
    await rig.settle()


@pytest.mark.parametrize("config", [ENTERED, MOVED, CREATED_IN], ids=["entered_column", "moved", "created"])
async def test_a_resumed_run_opens_with_the_card_in_another_column(rig, config):
    card, run = await event_run(rig, config)
    waiting = await fail_first_attempt(rig, run)
    await move_and_settle(rig, card, "em_andamento")

    resumed = await resume(rig, waiting)

    assert (resumed["status"], resumed["attempt_count"], resumed["failure_kind"]) == ("running", 2, None)


async def test_a_resumed_left_column_run_opens_with_the_card_back(rig):
    card, run = await event_run(rig, LEFT, to="em_andamento")
    waiting = await fail_first_attempt(rig, run)
    await move_and_settle(rig, card, "a_fazer")

    assert (await resume(rig, waiting))["status"] == "running"


@pytest.mark.parametrize("config,to", [(ENTERED, "em_revisao"), (LEFT, "em_andamento")], ids=["entered", "left"])
async def test_a_resumed_column_run_is_skipped_when_the_card_was_done_after_it_fired(rig, config, to):
    card, run = await event_run(rig, config, to=to)
    waiting = await fail_first_attempt(rig, run)
    await move_and_settle(rig, card, "feito")

    skipped = await resume(rig, waiting)

    assert (skipped["status"], skipped["failure_kind"], skipped["attempt_count"]) == ("skipped", "card_done", 1)
    assert len(rig.executor.specs) == 1 and len(await rig.store.attempts_of(run["id"])) == 1


async def test_a_run_fired_in_a_done_column_resumes_while_the_card_stays_there(rig):
    _card, run = await event_run(rig, {"event": "entered_column", "column": "feito"}, to="feito")
    waiting = await fail_first_attempt(rig, run)

    assert (await resume(rig, waiting))["status"] == "running"


async def test_a_resumed_run_of_a_deleted_card_is_skipped(rig):
    card, run = await event_run(rig, ENTERED)
    waiting = await fail_first_attempt(rig, run)
    await rig.cards.soft_delete(card)
    await rig.settle()

    skipped = await resume(rig, waiting)

    assert (skipped["status"], skipped["failure_kind"]) == ("skipped", "card_gone")
    assert len(rig.executor.specs) == 1


@pytest.mark.parametrize("source", ["manual", "created"])
async def test_a_run_without_a_column_check_resumes_on_a_done_card_and_skips_a_deleted_one(rig, source):
    async def fired() -> tuple[int, dict]:
        if source == "created":
            return await event_run(rig, {"event": "created"}, to="a_fazer")
        automation = await rig.automation(trigger_type="manual", retry_max=3)
        card = await rig.card()
        return card, await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=card))

    card, run = await fired()
    waiting = await fail_first_attempt(rig, run)
    await move_and_settle(rig, card, "feito")
    resumed = await resume(rig, waiting)
    assert resumed["status"] == "running"

    await opened(rig, 2)
    rig.executor.sinks[-1](RateLimited(resets_at=None))
    waiting = await until(rig, run["id"], "waiting_retry")
    await rig.cards.soft_delete(card)
    await rig.settle()

    skipped = await resume(rig, waiting)
    assert (skipped["status"], skipped["failure_kind"]) == ("skipped", "card_gone")


async def test_retry_now_follows_the_resume_rule(rig):
    card, run = await event_run(rig, ENTERED)
    await fail_first_attempt(rig, run)
    await move_and_settle(rig, card, "em_andamento")

    await rig.runner.retry_now(run["id"])

    assert (await until(rig, run["id"], "running", "skipped"))["status"] == "running"


async def test_a_switched_agent_follows_the_resume_rule(rig):
    automation = await rig.automation(retry_max=3, permission_mode="default", allowed_tools=[])
    card = await rig.card()
    await move_and_settle(rig, card, "em_revisao")
    [run] = await rig.runs(automation["id"])
    waiting = await fail_first_attempt(rig, run)
    await move_and_settle(rig, card, "em_andamento")

    switched = await rig.runner.switch_agent(run["id"], "codex")

    assert switched["status"] == "waiting_retry"
    assert (await resume(rig, waiting))["status"] == "running"


async def test_a_restart_during_the_attempt_does_not_bring_the_column_check_back(rig):
    card, run = await event_run(rig, ENTERED)
    await rig.open_due()
    await opened(rig, 1)
    await rig.runner.shutdown()
    await move_and_settle(rig, card, "em_andamento")

    rig.runner._stopping = False  # the same object stands for the runner of the next boot
    await rig.runner.reconcile_on_boot()
    await rig.runner.start_after_boot()
    waiting = await rig.store.get_run(run["id"])
    assert waiting["status"] == "waiting_retry"

    assert (await resume(rig, waiting))["status"] == "running"


async def test_an_abandoned_try_after_a_failure_is_still_a_resume(rig):
    card, run = await event_run(rig, ENTERED)
    waiting = await fail_first_attempt(rig, run)
    await move_and_settle(rig, card, "em_andamento")
    rig.executor.start_errors = [StartError("capacity", "no slot", retry_later=True)]
    rig.clock.now = waiting["next_attempt_at"]
    rig.runner.wake()
    queued = await until(rig, run["id"], "queued", "skipped")
    assert (queued["status"], queued["attempt_count"]) == ("queued", 1)

    rig.runner._hold_until = 0.0
    rig.runner.wake()

    assert (await until(rig, run["id"], "running", "skipped"))["status"] == "running"


async def test_an_abandoned_first_try_keeps_the_first_opening_checks(rig):
    card, run = await event_run(rig, ENTERED)
    rig.executor.start_errors = [StartError("capacity", "no slot", retry_later=True)]
    rig.clock.advance(5.0)
    rig.runner.wake()
    for _ in range(400):
        if await rig.store.attempts_of(run["id"]) and not rig.runner._queues:
            break
        await asyncio.sleep(0.005)
    await move_and_settle(rig, card, "em_andamento")

    rig.runner._hold_until = 0.0
    rig.runner.wake()

    skipped = await until(rig, run["id"], "running", "skipped")
    assert (skipped["status"], skipped["failure_kind"], skipped["attempt_count"]) == ("skipped", "card_left_column", 0)


async def test_a_cancel_while_waiting_wins_with_the_card_in_another_column(rig):
    card, run = await event_run(rig, ENTERED)
    waiting = await fail_first_attempt(rig, run)
    await move_and_settle(rig, card, "em_andamento")

    cancelled = await rig.runner.cancel(run["id"])
    rig.clock.now = waiting["next_attempt_at"]
    rig.runner.wake()
    await rig.idle()

    assert cancelled["status"] == "cancelled" and len(rig.executor.specs) == 1


# -- due date runs ----------------------------------------------------------------------------------------------------

START = local(SP, 2027, 1, 15, 8, 0)
NINE = local(SP, 2027, 1, 15, 9, 0)
DUE = "2027-01-16"


@pytest_asyncio.fixture
async def due_rig(tmp_path):
    r = await make_schedule_rig(tmp_path, start=START)
    await r.warm_up()
    yield r
    await r.stop()


async def failed_due_run(rig, **overrides) -> tuple[int, dict]:
    automation = await rig.schedule(
        {"kind": "before_due", "days_before": 1, "at": "09:00", "columns": ["a_fazer"]},
        agent="claude", command="Review {{card.title}}", use_card_folder=True, retry_max=3,
        **overrides,
    )
    card = await rig.card(prazo=DUE)
    await rig.tick(NINE)
    [run] = await rig.runs(automation["id"])
    await opened(rig, 1)
    rig.executor.sinks[-1](RateLimited(resets_at=None))
    return card, await until(rig, run["id"], "waiting_retry")


@pytest.mark.parametrize("change", [
    {"prazo": "2027-02-01"}, {"prazo": ""}, {"status": "em_andamento"}, {"projeto_id": "elsewhere"},
], ids=["due_changed", "due_removed", "out_of_column_filter", "out_of_folder"])
async def test_a_resumed_due_date_run_ignores_the_first_opening_checks(due_rig, change):
    card, waiting = await failed_due_run(due_rig)
    await due_rig.cards.update(card, ultima_atualizacao_por="bruno", **change)
    changed = await due_rig.cards.get(card)
    assert all((changed[name] or "") == value for name, value in change.items())  # the change really happened

    assert (await resume(due_rig, waiting))["status"] == "running"


async def test_a_resumed_due_date_run_of_a_done_card_is_skipped(due_rig):
    card, waiting = await failed_due_run(due_rig)
    await due_rig.cards.update(card, ultima_atualizacao_por="bruno", status="feito")

    skipped = await resume(due_rig, waiting)

    assert (skipped["status"], skipped["failure_kind"]) == ("skipped", "card_done")


async def test_a_resumed_due_date_run_goes_on_where_its_start_step_left_the_card(due_rig):
    """Card 465: the start column became the done one while the run waited."""
    card, waiting = await failed_due_run(due_rig, on_start={"move_to_column": "em_andamento"})
    assert (await due_rig.cards.get(card))["status"] == waiting["card_column"] == "em_andamento"
    await due_rig.cards.set_done_column("em_andamento")

    assert (await resume(due_rig, waiting))["status"] == "running"
