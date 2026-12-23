"""A time automation whose saved model left the catalog (contract C25, ADR-AUT-42, CA25-CA27): every occurrence still
fires and is refused at the preflight, but a save writes at most one `failed model_not_allowed` row; the next refusals
only count `repeat_count` on it (and move its `ended_at`, decision A1 = B). The automation stays on, `next_fire_at`
moves on, and the first occurrence after the model is back runs for real without a save. Other preflight refusals keep
one row per occurrence. The real store, scheduler and runner of the schedule rig, with one injected clock."""
from __future__ import annotations

import pytest
import pytest_asyncio

from app.automation.errors import AutomationError
from app.automation.executors.base import PreflightError
from app.automation.service import AutomationService
from tests.automation_schedule_rig import SP, local, make_schedule_rig

pytestmark = pytest.mark.asyncio

START = local(SP, 2027, 1, 15, 8, 0)  # a Friday, 08:00 in São Paulo
NINE = local(SP, 2027, 1, 15, 9, 0)
MINUTE = 60.0
DAY = 86400.0
EVERY = 10  # the shortest interval a schedule accepts, in minutes
INTERVAL = {"kind": "interval", "every_minutes": EVERY}
DAILY = {"kind": "daily", "at": "09:00"}
WEEKLY = {"kind": "weekly", "weekdays": [5], "at": "09:00"}  # Fridays
DUE = "2027-01-16"  # a card due here fires "1 day before at 09:00" at NINE


def blocked() -> PreflightError:
    return PreflightError("model_not_allowed", "the model is not in the catalog")


@pytest_asyncio.fixture
async def rig(tmp_path):
    r = await make_schedule_rig(tmp_path, start=START)
    await r.warm_up()
    yield r
    await r.stop()


def service_of(rig) -> AutomationService:
    async def nothing(*args, **kwargs):
        return []

    return AutomationService(
        store=rig.store, runner=rig.runner, deps=rig.deps, list_agents=lambda: [], model_enabled=nothing,
        commands_for=nothing, search_cards=nothing, list_chat_sessions=nothing, scope_of=lambda ref: ref,
        clock=rig.clock, now_local=rig.zone_clock.local_now, zone_clock=rig.zone_clock,
    )


async def time_runs(rig, automation_id) -> list[dict]:
    return [run for run in await rig.runs(automation_id) if run["trigger_source"] == "schedule"]


async def step_to(rig, target: float) -> None:
    """Passes one minute apart up to `target`, as the pump does (a gap over 120 s would mark the fire as missed)."""
    while rig.clock.now + MINUTE < target:
        await rig.tick(rig.clock.now + MINUTE)
    await rig.tick(target)


async def blocked_interval(rig) -> dict:
    automation = await rig.schedule(INTERVAL, agent="claude", model="haiku")
    rig.executor.preflight_error = blocked()
    return automation


def occurrence(n: int) -> float:
    """The n-th fire of an interval automation saved at START (1-based)."""
    return START + n * EVERY * MINUTE


def summary(runs: list[dict]) -> list[tuple]:
    return [(run["status"], run["failure_kind"], run["repeat_count"]) for run in runs]


# -- CA25: one row per save, the automation stays armed ---------------------------------------------------------------


async def test_interval_blocked_model_writes_one_failed_row_and_counts_repeats(rig):
    automation = await blocked_interval(rig)
    seen_next = []
    for n in (1, 2, 3, 4):
        await step_to(rig, occurrence(n) + 1)
        seen_next.append((await rig.automation_row(automation["id"]))["next_fire_at"])

    runs = await time_runs(rig, automation["id"])
    assert summary(runs) == [("failed", "model_not_allowed", 3)]
    row = await rig.automation_row(automation["id"])
    assert row["enabled"] and row["fire_count"] == 4 and row["last_fired_at"] == occurrence(4) + 1
    assert seen_next == [occurrence(2), occurrence(3), occurrence(4), occurrence(5)]
    assert rig.started(rig.executor) == []
    # The first refusal keeps its occurrence and its key; the repeats only moved the counters and the end.
    assert runs[0]["trigger_detail"]["occurrence_at"] == occurrence(1)
    assert runs[0]["created_at"] == occurrence(1)  # the passes a minute apart from START land on it
    assert runs[0]["updated_at"] == runs[0]["ended_at"] == occurrence(4) + 1


async def test_daily_blocked_model_does_not_stall_next_fire(rig):
    """T4.2.1: a repeat writes no logical key, and the watermark moves past it in the same transaction, so the next fire
    is always the next day's (never the refused one again, never `schedule_overdue`)."""
    automation = await rig.schedule(DAILY, agent="claude", model="haiku")
    rig.executor.preflight_error = blocked()
    for day in range(3):
        await rig.tick(NINE + day * DAY + 1)
        row = await rig.automation_row(automation["id"])
        assert row["next_fire_at"] == NINE + (day + 1) * DAY
        assert row["schedule_checked_at"] == NINE + day * DAY + 1
        await rig.tick(NINE + day * DAY + 30)  # a later pass of the same day: the refused fire never comes back

    runs = await time_runs(rig, automation["id"])
    assert summary(runs) == [("failed", "model_not_allowed", 2)]
    assert runs[0]["dedupe_key"] == f"schedule:{automation['id']}:t:2027-01-15T09:00"
    row = await rig.automation_row(automation["id"])
    assert row["enabled"] and row["fire_count"] == 3


async def test_weekly_blocked_model_does_not_stall_next_fire(rig):
    automation = await rig.schedule(WEEKLY, agent="claude", model="haiku")
    rig.executor.preflight_error = blocked()
    for week in range(3):
        await rig.tick(NINE + week * 7 * DAY + 1)
        assert (await rig.automation_row(automation["id"]))["next_fire_at"] == NINE + (week + 1) * 7 * DAY
        await rig.tick(NINE + week * 7 * DAY + DAY)  # the day after: nothing fires

    assert summary(await time_runs(rig, automation["id"])) == [("failed", "model_not_allowed", 2)]
    assert (await rig.automation_row(automation["id"]))["fire_count"] == 3


async def test_repeat_never_refires_same_occurrence_after_restart(rig):
    automation = await blocked_interval(rig)
    await step_to(rig, occurrence(2) + 1)
    assert summary(await time_runs(rig, automation["id"])) == [("failed", "model_not_allowed", 1)]

    await rig.reboot()
    await rig.tick()  # the first pass of the new process, at the same instant
    await rig.tick(rig.clock.now + 30)
    assert summary(await time_runs(rig, automation["id"])) == [("failed", "model_not_allowed", 1)]

    await step_to(rig, occurrence(3) + 1)
    assert summary(await time_runs(rig, automation["id"])) == [("failed", "model_not_allowed", 2)]
    assert (await rig.automation_row(automation["id"]))["fire_count"] == 3


async def test_crash_in_a_repeat_pass_rolls_the_repeat_back_with_the_watermark(rig, monkeypatch):
    """The repeat and the watermark are one transaction: a crash between them leaves neither, and the next pass counts
    that occurrence once."""
    automation = await blocked_interval(rig)
    await step_to(rig, occurrence(2) - MINUTE)
    conn = rig.store._conn
    original = conn.execute
    failures = []

    def failing_execute(sql, *args, **kwargs):
        if sql.startswith("UPDATE automations SET schedule_checked_at = MAX") and not failures:
            failures.append(sql)
            raise RuntimeError("power cut in the middle of the pass")
        return original(sql, *args, **kwargs)

    monkeypatch.setattr(conn, "execute", failing_execute)
    rig.clock.now = occurrence(2) + 1
    await rig.triggers.run_pass(rig.clock.now)  # this pass alone: a wake of the pump would run another one
    assert failures
    assert summary(await time_runs(rig, automation["id"])) == [("failed", "model_not_allowed", 0)]

    await rig.tick(occurrence(2) + 30)
    await rig.tick(occurrence(2) + 60)
    assert summary(await time_runs(rig, automation["id"])) == [("failed", "model_not_allowed", 1)]
    assert (await rig.automation_row(automation["id"]))["fire_count"] == 2


async def test_repeat_keeps_the_row_in_the_monitor_window(rig):
    """A1 = B: the repeat moves `ended_at`, so a row refused every day stays in the 48 h window of the monitor (it
    would leave it 48 h after the FIRST refusal otherwise)."""
    automation = await rig.schedule(DAILY, agent="claude", model="haiku")
    rig.executor.preflight_error = blocked()
    await rig.tick(NINE + 1)
    await rig.tick(NINE + DAY + 1)
    await rig.tick(NINE + 2 * DAY + MINUTE)

    run = (await time_runs(rig, automation["id"]))[0]
    assert run["repeat_count"] == 2 and run["ended_at"] == NINE + 2 * DAY + MINUTE
    since = rig.clock.now - 2 * DAY
    assert run["created_at"] < since
    assert run["id"] in {row["id"] for row in await rig.store.recent_and_active_runs(since)}


# -- what starts a new row --------------------------------------------------------------------------------------------


async def test_skipped_rows_between_blocked_occurrences_do_not_open_a_second_failure(rig):
    automation = await rig.schedule({**INTERVAL, "skip_missed": True}, agent="claude", model="haiku")
    rig.executor.preflight_error = blocked()
    await step_to(rig, occurrence(1) + 1)
    await rig.tick(occurrence(2) + 1)  # a gap over 120 s since the last pass: missed and skipped (no preflight)
    await step_to(rig, occurrence(3) + 1)

    runs = await time_runs(rig, automation["id"])
    assert summary(runs) == [
        ("failed", "model_not_allowed", 1), ("skipped", "schedule_skipped_missed", 0),
    ]


async def test_before_due_with_several_cards_groups_on_first_card(rig):
    first = await rig.card("First", prazo=DUE)
    await rig.card("Second", prazo=DUE)
    automation = await rig.schedule(
        {"kind": "before_due", "days_before": 1, "at": "09:00"}, agent="claude", model="haiku",
    )
    rig.executor.preflight_error = blocked()

    await rig.tick(NINE + 1)

    runs = await time_runs(rig, automation["id"])
    assert summary(runs) == [("failed", "model_not_allowed", 1)]
    assert runs[0]["card_id"] == first
    row = await rig.automation_row(automation["id"])
    assert row["enabled"] and row["fire_count"] == 2
    await rig.tick(NINE + 30)
    assert summary(await time_runs(rig, automation["id"])) == [("failed", "model_not_allowed", 1)]


async def test_saving_the_automation_opens_a_new_failure_row(rig):
    automation = await blocked_interval(rig)
    await step_to(rig, occurrence(2) + 1)
    rig.clock.advance(1)  # C136: never the same instant as the last refusal
    await rig.store.update_automation(automation["id"], {"name": "Scheduled again"})
    await step_to(rig, occurrence(4) + 1)

    assert summary(await time_runs(rig, automation["id"])) == [
        ("failed", "model_not_allowed", 1), ("failed", "model_not_allowed", 1),
    ]


async def test_turning_it_off_and_on_opens_a_new_failure_row(rig):
    """C136: turning the automation off and on is a save (`updated_at` changes), so the next refusal opens a row."""
    automation = await blocked_interval(rig)
    await step_to(rig, occurrence(1) + 1)
    rig.clock.advance(1)
    service = service_of(rig)
    await service.set_enabled(str(automation["id"]), {"enabled": False})
    await service.set_enabled(str(automation["id"]), {"enabled": True})
    next_fire = (await rig.automation_row(automation["id"]))["next_fire_at"]
    await step_to(rig, next_fire + 1)

    assert summary(await time_runs(rig, automation["id"])) == [
        ("failed", "model_not_allowed", 0), ("failed", "model_not_allowed", 0),
    ]


async def test_model_back_in_catalog_runs_for_real_without_saving(rig):
    """CA26: no save is needed; the first occurrence after the model is back opens a real run."""
    automation = await blocked_interval(rig)
    await step_to(rig, occurrence(2) + 1)
    rig.executor.preflight_error = None
    await step_to(rig, occurrence(3) + 1)

    runs = await time_runs(rig, automation["id"])
    assert summary(runs) == [("failed", "model_not_allowed", 1), ("running", None, 0)]
    assert [spec.run_id for spec in rig.started(rig.executor)] == [runs[1]["id"]]
    assert (await rig.automation_row(automation["id"]))["fire_count"] == 3


async def test_model_off_again_after_a_success_opens_a_new_failure(rig):
    automation = await blocked_interval(rig)
    await step_to(rig, occurrence(1) + 1)
    rig.executor.preflight_error = None
    await step_to(rig, occurrence(2) + 1)
    await rig.finish_all(rig.executor)
    rig.executor.preflight_error = blocked()
    await step_to(rig, occurrence(4) + 1)

    assert summary(await time_runs(rig, automation["id"])) == [
        ("failed", "model_not_allowed", 0), ("succeeded", None, 0), ("failed", "model_not_allowed", 1),
    ]


async def test_repeat_does_not_publish_run_finished(rig):
    automation = await blocked_interval(rig)
    await step_to(rig, occurrence(3) + 1)

    run_id = (await time_runs(rig, automation["id"]))[0]["id"]
    finished = [payload for topic, payload in rig.published if topic == "run.finished"]
    assert finished == [{"run_id": run_id, "status": "failed"}]


async def test_run_now_with_blocked_model_is_422_without_run(rig):
    """CA26: "Run now" is refused before a row exists (422), and it neither opens a row nor counts on the grouped one."""
    automation = await blocked_interval(rig)
    await step_to(rig, occurrence(1) + 1)

    with pytest.raises(AutomationError) as refused:
        await service_of(rig).run_now(str(automation["id"]), None)

    assert refused.value.code == "model_not_allowed" and refused.value.status == 422
    runs = await rig.runs(automation["id"])
    assert summary(runs) == [("failed", "model_not_allowed", 0)]


# -- CA27: the other refusals keep one row per occurrence --------------------------------------------------------------


@pytest.mark.parametrize("code", ["codex_project_not_trusted", "folder_unavailable", "agent_unavailable"])
async def test_other_preflight_failures_are_not_grouped(rig, code):
    automation = await rig.schedule(INTERVAL, agent="claude", model="haiku")
    rig.executor.preflight_error = PreflightError(code, "refused")
    await step_to(rig, occurrence(3) + 1)

    runs = await time_runs(rig, automation["id"])
    assert summary(runs) == [("failed", code, 0)] * 3
    assert len({run["dedupe_key"] for run in runs}) == 3
    assert (await rig.automation_row(automation["id"]))["fire_count"] == 3


# -- card 414: a repeat undoes the triage ----------------------------------------------------------------------------


@pytest.mark.parametrize("attention_at,view", [(NINE, "attention"), (None, "errors")])
async def test_a_repeat_on_a_triaged_failure_gives_it_back_to_its_natural_view(rig, attention_at, view):
    automation = await blocked_interval(rig)
    await step_to(rig, occurrence(1) + 1)
    run = (await time_runs(rig, automation["id"]))[0]
    await rig.store.update_run(run["id"], attention_at=attention_at)
    await rig.store.set_triage(run["id"], "done")
    assert [r["id"] for r in await rig.store.list_runs(view="done")] == [run["id"]]

    await step_to(rig, occurrence(2) + 1)

    repeated = await rig.store.get_run(run["id"])
    assert (repeated["repeat_count"], repeated["triage"], repeated["triaged_at"]) == (1, None, None)
    assert repeated["attention_at"] == attention_at
    assert [r["id"] for r in await rig.store.list_runs(view=view)] == [run["id"]]
