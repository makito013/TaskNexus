"""Lot 3.5, F1 "the card's folder" (contract C19, ADR-AUT-29..31): where a run opens, when a folder is required, the
legacy filter ("empty = no filter") in its four places, the project recorded on every row, and the static guards of
the `''` sentinel (ADR-AUT-30). Fake executors and an injected clock; the stores are real."""
from __future__ import annotations

import asyncio
import re
from pathlib import Path

import pytest
import pytest_asyncio

from app.automation import catalog
from app.automation.errors import REASON_CODES, AutomationError
from app.automation.executors.base import Closed, PreflightError
from app.automation.models import TriggerContext
from app.automation.scheduler import TimeTriggers
from tests.automation_event_rig import make_rig
from tests.automation_schedule_rig import SP, local, make_schedule_rig
from tests.test_automation_api import BASE, create
from tests.test_automation_schedule_api import (  # noqa: F401 - `sched` and `env` are fixtures used below
    NOW, due_card, preview, sched,
)
from tests.test_chat_endpoints import PROJECT, env  # noqa: F401  (fixture)

APP = Path(__file__).resolve().parent.parent / "app"
EVENT = {"event": "entered_column", "column": "em_revisao"}
DUE_START = local(SP, 2027, 1, 15, 8, 0)
DUE_NINE = local(SP, 2027, 1, 15, 9, 0)
DUE = "2027-01-16"


def due_rule(**overrides) -> dict:
    return {"kind": "before_due", "days_before": 1, "at": "09:00", **overrides}


@pytest_asyncio.fixture
async def rig(tmp_path):
    r = await make_rig(tmp_path, project_exists=lambda ref: ref != "missing")
    yield r
    await r.stop()


@pytest_asyncio.fixture
async def due_rig(tmp_path):
    r = await make_schedule_rig(tmp_path, start=DUE_START)
    await r.warm_up()
    yield r
    await r.stop()


async def run_now(rig, automation, card_id=None):
    return await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=card_id))


async def until(predicate, timeout=5.0):
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        value = predicate()
        if asyncio.iscoroutine(value):
            value = await value
        if value:
            return value
        await asyncio.sleep(0.01)
    raise AssertionError("condition not reached in time")


async def status_is(rig, run_id, *statuses):
    async def check():
        run = await rig.store.get_run(run_id)
        return run if run["status"] in statuses else None
    return await until(check)


async def schedule_runs(rig, automation_id) -> list[dict]:
    return [run for run in await rig.runs(automation_id) if run["trigger_source"] == "schedule"]


# -- C19.1 / C19.2: which trigger carries a card, and when the folder is required -------------------------------------


def test_trigger_has_card_matrix():
    assert catalog.trigger_has_card("manual", None) is True
    assert catalog.trigger_has_card("card_event", EVENT) is True
    assert catalog.trigger_has_card("schedule", due_rule()) is True
    for kind in ({"kind": "once"}, {"kind": "daily"}, {"kind": "weekly"}, {"kind": "interval"}):
        assert catalog.trigger_has_card("schedule", kind) is False
    assert catalog.trigger_has_card("schedule", None) is False


def test_save_card_folder_with_card_trigger_needs_no_folder(env):
    manual = create(env, folder_ref=None, use_card_folder=True)
    event = create(env, folder_ref=None, use_card_folder=True, command="Review {{card.title}}",
                   trigger_type="card_event", trigger_config=EVENT)

    assert manual["folder_ref"] is None and event["folder_ref"] is None
    listed = {row["id"]: row for row in env.client.get("/api/automations").json()}
    assert listed[manual["id"]]["folder_ref"] is None and listed[event["id"]]["folder_ref"] is None
    # The sentinel lives only in the table (ADR-AUT-30): the column is NOT NULL and holds ''.
    assert env.sql("SELECT folder_ref FROM automations WHERE id = ?", (manual["id"],)) == [("",)]


def test_save_card_folder_before_due_needs_no_folder(sched):
    body = {**BASE, "folder_ref": None, "use_card_folder": True, "command": "Prazo {{card.title}}",
            "trigger_type": "schedule", "trigger_config": due_rule()}

    response = sched.client.post("/api/automations", json=body)

    assert response.status_code == 201, response.text
    assert response.json()["folder_ref"] is None


def test_save_time_trigger_without_folder_is_folder_required(sched):
    body = {**BASE, "folder_ref": None, "use_card_folder": True, "command": "Responda OK",
            "trigger_type": "schedule", "trigger_config": {"kind": "daily", "at": "09:00"}}

    response = sched.client.post("/api/automations", json=body)

    assert response.status_code == 422
    assert (response.json()["code"], response.json()["field"]) == ("folder_required", "folder_ref")


def test_save_fixed_project_without_folder_is_folder_required(env):
    for folder in (None, "", "   "):  # an empty folder from an older client is no folder (C89)
        response = env.client.post("/api/automations", json={**BASE, "folder_ref": folder, "use_card_folder": False})
        assert response.status_code == 422, folder
        assert (response.json()["code"], response.json()["field"]) == ("folder_required", "folder_ref")


def test_save_keeps_legacy_filter_with_card_folder(env):
    # Gate decision 1 = A: an automation saved with "the card's folder" and a folder keeps it (the filter).
    automation = create(env, use_card_folder=True, command="Review {{card.title}}",
                        trigger_type="card_event", trigger_config=EVENT)
    updated = env.client.put(f"/api/automations/{automation['id']}", json={
        **BASE, "use_card_folder": True, "command": "Review {{card.title}} again",
        "trigger_type": "card_event", "trigger_config": EVENT,
    })

    assert automation["folder_ref"] == PROJECT
    assert updated.status_code == 200, updated.text
    assert updated.json()["folder_ref"] == PROJECT
    assert env.client.get(f"/api/automations/{automation['id']}").json()["folder_ref"] == PROJECT


# -- C19.3: where a run opens -----------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_run_now_card_of_other_workspace_opens_in_card_folder(rig):
    no_filter = await rig.automation(trigger_type="manual", folder_ref=None)
    with_filter = await rig.automation(trigger_type="manual", name="Filtered")  # folder_ref = "proj"
    card = await rig.card(project="other-client/site")

    first = await run_now(rig, no_filter, card)
    second = await run_now(rig, with_filter, card)
    await rig.idle()

    assert first["project_ref"] == second["project_ref"] == "other-client/site"
    assert {spec.cwd for spec in rig.executor.specs} == {"C:/work/other-client/site"}


@pytest.mark.asyncio
async def test_run_now_without_card_and_without_folder_is_card_required(rig):
    automation = await rig.automation(trigger_type="manual", folder_ref=None, command="Responda só OK.")

    with pytest.raises(AutomationError) as caught:
        await run_now(rig, automation)

    assert (caught.value.code, caught.value.field) == ("card_required", "card_id")
    assert await rig.runs() == [] and rig.executor.preflighted == []


@pytest.mark.asyncio
async def test_run_now_without_card_uses_fallback_folder(rig):
    automation = await rig.automation(trigger_type="manual", command="Responda só OK.")  # folder_ref = "proj"

    run = await run_now(rig, automation)
    await rig.idle()

    assert run["project_ref"] == "proj" and run["card_id"] is None
    assert rig.executor.specs[-1].cwd == "C:/work/proj"


@pytest.mark.asyncio
async def test_card_without_usable_folder_fails_before_any_session(rig):
    automation = await rig.automation(trigger_type="manual", folder_ref=None)
    unregistered = await rig.card(project="missing")
    no_primary = await rig.card(project="proj/no-primary")
    resolve = rig.deps.resolve_folder

    def resolver(ref, agent_id):
        if ref == "proj/no-primary":
            raise LookupError("no primary folder")
        return resolve(ref, agent_id)

    rig.deps.resolve_folder = resolver
    codes = []
    for card in (unregistered, no_primary):
        with pytest.raises(AutomationError) as caught:
            await run_now(rig, automation, card)
        codes.append((caught.value.code, caught.value.body()["project_ref"]))
    # An automatic fire is a visible `failed` row with the same code (rule 7 of C9).
    event = await rig.automation(folder_ref=None, name="On review")
    await rig.move(unregistered, "em_revisao")
    await rig.settle()

    assert codes == [("card_folder_unavailable", "missing"), ("card_folder_unavailable", "proj/no-primary")]
    rows = await rig.runs(event["id"])
    assert [(row["status"], row["failure_kind"], row["project_ref"]) for row in rows] == [
        ("failed", "card_folder_unavailable", "missing"),
    ]
    assert rig.executor.specs == [] and rig.executor.handles == []


@pytest.mark.asyncio
async def test_folder_frozen_at_admission_across_retry_retry_now_and_switch(rig):
    automation = await rig.automation(
        trigger_type="manual", folder_ref=None, retry_max=5, permission_mode="default", allowed_tools=[],
    )
    card = await rig.card(project="proj/a")
    run = await run_now(rig, automation, card)
    await until(lambda: len(rig.executor.sinks) == 1)
    await rig.cards.update(card, ultima_atualizacao_por="bruno", projeto_id="proj/b")

    rig.executor.sinks[-1](Closed(1))
    waiting = await status_is(rig, run["id"], "waiting_retry")
    rig.clock.now = waiting["next_attempt_at"]
    rig.runner.wake()
    await until(lambda: len(rig.executor.sinks) == 2)
    rig.executor.sinks[-1](Closed(1))
    await status_is(rig, run["id"], "waiting_retry")
    await rig.runner.retry_now(run["id"])
    await until(lambda: len(rig.executor.sinks) == 3)
    rig.executor.sinks[-1](Closed(1))
    waiting = await status_is(rig, run["id"], "waiting_retry")
    switched = await rig.runner.switch_agent(run["id"], "codex")

    assert [spec.project_ref for spec in rig.executor.specs] == ["proj/a"] * 3
    assert rig.codex.preflighted[-1].project_ref == "proj/a" and switched["project_ref"] == "proj/a"

    # The frozen folder vanished before the next attempt: the card's folder is unavailable, and never retried.
    def gone(ref, agent_id):
        raise FileNotFoundError(ref)

    rig.deps.resolve_folder = gone
    rig.clock.now = waiting["next_attempt_at"]
    rig.runner.wake()
    final = await status_is(rig, run["id"], "failed")
    assert final["failure_kind"] == "card_folder_unavailable" and rig.codex.specs == []


# -- C19.5: "empty = no filter" ---------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_event_without_filter_fires_for_any_project(rig):
    automation = await rig.automation(folder_ref=None)
    mine = await rig.card(project="proj")
    elsewhere = await rig.card(project="other-client/site")

    for card in (mine, elsewhere):
        await rig.move(card, "em_revisao")
    await rig.settle()

    rows = await rig.runs(automation["id"])
    assert sorted((row["card_id"], row["project_ref"]) for row in rows) == sorted([
        (mine, "proj"), (elsewhere, "other-client/site"),
    ])


@pytest.mark.asyncio
async def test_event_with_legacy_filter_ignores_card_outside(rig):
    automation = await rig.automation()  # folder_ref = "proj", use_card_folder: the legacy filter
    inside = await rig.card(project="proj/sub")
    outside = await rig.card(project="other-client/site")

    for card in (inside, outside):
        await rig.move(card, "em_revisao")
    await rig.settle()

    rows = await rig.runs(automation["id"])
    assert [(row["card_id"], row["project_ref"]) for row in rows] == [(inside, "proj/sub")]


@pytest.mark.asyncio
async def test_before_due_without_filter_lists_all_projects(due_rig):
    mine = await due_rig.card("Mine", prazo=DUE)
    elsewhere = await due_rig.card("Elsewhere", project="other-client/site", prazo=DUE)
    automation = await due_rig.schedule(due_rule(), use_card_folder=True, folder_ref=None)

    await due_rig.tick(DUE_START + 60)
    await due_rig.tick(DUE_NINE + 1)

    runs = await schedule_runs(due_rig, automation["id"])
    assert sorted((run["card_id"], run["project_ref"]) for run in runs) == sorted([
        (mine, "proj"), (elsewhere, "other-client/site"),
    ])


@pytest.mark.asyncio
async def test_before_due_with_filter_lists_only_scope(due_rig):
    mine = await due_rig.card("Mine", prazo=DUE)
    await due_rig.card("Elsewhere", project="other-client/site", prazo=DUE)
    automation = await due_rig.schedule(due_rule(), use_card_folder=True)  # folder_ref = "proj"

    await due_rig.tick(DUE_START + 60)
    await due_rig.tick(DUE_NINE + 1)

    runs = await schedule_runs(due_rig, automation["id"])
    assert [(run["card_id"], run["project_ref"]) for run in runs] == [(mine, "proj")]


@pytest.mark.asyncio
async def test_revalidate_due_card_outside_filter_is_card_outside_filter(due_rig):
    filtered_card = await due_rig.card("Filtered", prazo=DUE)
    free_card = await due_rig.card("Free", prazo=DUE)
    filtered = await due_rig.schedule(due_rule(), use_card_folder=True)
    free = await due_rig.schedule(due_rule(), use_card_folder=True, folder_ref=None, name="Free")
    await due_rig.tick(DUE_START + 60)

    due_rig.clock.now = DUE_NINE + 1
    await due_rig.triggers.run_pass(DUE_NINE + 1)  # queued, not opened yet
    for card in (filtered_card, free_card):
        await due_rig.cards.update(card, ultima_atualizacao_por="bruno", projeto_id="other-client/site")
    due_rig.runner.wake()
    await due_rig.idle()

    by_card = {}
    for automation in (filtered, free):
        for run in await schedule_runs(due_rig, automation["id"]):
            by_card[(automation["id"], run["card_id"])] = (run["status"], run["failure_kind"], run["project_ref"])
    assert by_card[(filtered["id"], filtered_card)] == ("skipped", "card_outside_filter", "proj")
    # Without a filter the card is still watched; the folder stays the one frozen at admission (ADR-AUT-31).
    assert by_card[(free["id"], free_card)] == ("running", None, "proj")


def test_schedule_preview_card_folder_without_filter_lists_all_projects_with_project_ref(sched):
    mine = due_card(sched, "2026-12-20", title="Meu")
    other = due_card(sched, "2026-12-20", projeto_id="outro/projeto", title="Outro")

    body = preview(sched, trigger_config={"kind": "before_due", "days_before": 1}, use_card_folder=True)

    assert body.status_code == 200, body.text
    cards = body.json()["cards"]
    assert cards["count"] == 2
    assert sorted((item["id"], item["project_ref"]) for item in cards["sample"]) == sorted([
        (mine, PROJECT), (other, "outro/projeto"),
    ])


def test_schedule_preview_fixed_project_unset_has_no_cards(sched):
    due_card(sched, "2026-12-20", title="Meu")

    body = preview(sched, trigger_config={"kind": "before_due", "days_before": 1}, use_card_folder=False).json()

    assert body["cards"] is None and body["next"] == []


# -- C19.6 / C90 / C91: every row records a real project -------------------------------------------------------------


@pytest.mark.asyncio
async def test_refused_and_skipped_rows_store_card_project_never_empty(rig):
    automation = await rig.automation(folder_ref=None)
    # `_insert_refused_event`: the card's project has no folder.
    refused_card = await rig.card(project="missing")
    await rig.move(refused_card, "em_revisao")
    await rig.settle()
    # `triggers._skip`: a limit refused the event.
    skipped_card = await rig.card(project="other-client/site")
    context = TriggerContext(source="card_event", card_id=skipped_card, event_id="ev-skip", card_project="other-client/site")
    await rig.dispatcher._skip(automation, context, "queue_full", rig.clock())
    # `enqueue_event` of a card deleted before the event was handled (`card_gone`).
    gone_card = await rig.card(project="gone-client/app")
    await rig.cards.soft_delete(gone_card)
    await rig.runner.enqueue_event(automation, TriggerContext(
        source="card_event", card_id=gone_card, event_id="ev-gone", card_project="gone-client/app",
    ))
    # `enqueue_schedule` of a card deleted since the pass listed it, and `scheduler._skipped` (C90).
    timed = await rig.automation(trigger_type="schedule", trigger_config=due_rule(), folder_ref=None, name="Due")
    due_context = TriggerContext(source="schedule", card_id=gone_card, card_project="gone-client/app")
    admission = await rig.runner.enqueue_schedule(timed, due_context)
    skipped_values = TimeTriggers._skipped(timed, due_context, "key-1", "schedule_missed")

    rows = {row["card_id"]: row for row in await rig.runs(automation["id"])}
    assert (rows[refused_card]["failure_kind"], rows[refused_card]["project_ref"]) == ("card_folder_unavailable", "missing")
    assert (rows[skipped_card]["failure_kind"], rows[skipped_card]["project_ref"]) == ("queue_full", "other-client/site")
    assert (rows[gone_card]["failure_kind"], rows[gone_card]["project_ref"]) == ("card_gone", "gone-client/app")
    assert admission.status == "gone" and admission.values["project_ref"] == "gone-client/app"
    assert skipped_values["project_ref"] == "gone-client/app"
    # A row without a real project is refused by the store itself (C88).
    with pytest.raises(ValueError):
        await rig.store.insert_run({**skipped_values, "project_ref": "", "status": "skipped"})


@pytest.mark.asyncio
async def test_codex_not_trusted_body_names_project_without_path(rig):
    automation = await rig.automation(
        trigger_type="manual", folder_ref=None, agent_id="codex", agent_kind="codex", permission_mode="default",
        allowed_tools=[], max_duration_seconds=600, idle_end_seconds=60,
    )
    card = await rig.card(project="client/untrusted")
    rig.codex.preflight_error = PreflightError(
        "codex_project_not_trusted", "open codex in this folder once and trust it before running it here",
    )

    with pytest.raises(AutomationError) as caught:
        await run_now(rig, automation, card)

    body = caught.value.body()
    assert body["code"] == "codex_project_not_trusted" and body["project_ref"] == "client/untrusted"
    assert "C:/work" not in str(body) and rig.codex.specs == []


def test_card_out_of_scope_is_never_emitted():
    # Kept in the closed list for the runs written up to phase 3 (the client still has its text)...
    assert "card_out_of_scope" in REASON_CODES
    assert {"card_folder_unavailable", "card_outside_filter"} <= set(REASON_CODES)
    # ...but no code path of the app raises or records it any more.
    for path in APP.rglob("*.py"):
        if path.name == "errors.py":
            continue
        assert "card_out_of_scope" not in path.read_text(encoding="utf-8"), path


# -- ADR-AUT-30: the `''` sentinel never leaves the store (F1.7) -----------------------------------------------------


def test_only_store_touches_automations_table():
    sql = re.compile(r"(?i)\b(from|into|update|join|table|exists)\s+[\"`]?automations\b")
    offenders = [
        str(path.relative_to(APP)) for path in APP.rglob("*.py")
        if path.relative_to(APP).as_posix() != "automation/store.py" and sql.search(path.read_text(encoding="utf-8"))
    ]
    assert offenders == []


def test_no_route_returns_empty_folder_ref(env):
    automation = create(env, folder_ref=None, use_card_folder=True)
    automation_id = automation["id"]
    answers = [
        automation,
        env.client.get(f"/api/automations/{automation_id}").json(),
        env.client.get("/api/automations").json(),
        env.client.patch(f"/api/automations/{automation_id}", json={"enabled": False}).json(),
        env.client.put(f"/api/automations/{automation_id}", json={**BASE, "folder_ref": None, "name": "Renamed"}).json(),
        env.client.get("/api/monitor/activity", params={"source": "automations"}).json(),
    ]

    text = repr(answers)
    assert "'folder_ref': ''" not in text and '"folder_ref": ""' not in text
    assert answers[1]["folder_ref"] is None and answers[4]["folder_ref"] is None


# -- F1 review follow-ups (lot 3.5, F2): the folder the executor gets, the folder required, the HTTP refusal ----------


@pytest.mark.asyncio
async def test_event_without_filter_opens_each_run_in_its_card_folder(rig):
    automation = await rig.automation(folder_ref=None)
    mine = await rig.card(project="proj")
    elsewhere = await rig.card(project="other-client/site")

    for card in (mine, elsewhere):
        await rig.move(card, "em_revisao")
    await rig.settle()
    await rig.open_due()  # the event delay (EVENT_DELAY_SECONDS) passes
    await until(lambda: len(rig.executor.specs) == 2)

    by_run = {spec.run_id: spec.cwd for spec in rig.executor.specs}
    rows = {row["id"]: row for row in await rig.runs(automation["id"])}
    assert sorted((rows[run_id]["card_id"], cwd) for run_id, cwd in by_run.items()) == sorted([
        (mine, "C:/work/proj"), (elsewhere, "C:/work/other-client/site"),
    ])


@pytest.mark.asyncio
async def test_before_due_without_filter_opens_each_run_in_its_card_folder(due_rig):
    mine = await due_rig.card("Mine", prazo=DUE)
    elsewhere = await due_rig.card("Elsewhere", project="other-client/site", prazo=DUE)
    automation = await due_rig.schedule(due_rule(), use_card_folder=True, folder_ref=None)

    await due_rig.tick(DUE_START + 60)
    await due_rig.tick(DUE_NINE + 1)
    await due_rig.idle()

    runs = {run["id"]: run["card_id"] for run in await schedule_runs(due_rig, automation["id"])}
    assert sorted((runs[spec.run_id], spec.cwd) for spec in due_rig.started()) == sorted([
        (mine, "C:/work/proj"), (elsewhere, "C:/work/other-client/site"),
    ])


@pytest.mark.parametrize("rule", [
    {"kind": "once", "date": "2026-12-25", "at": "09:00"},
    {"kind": "weekly", "weekdays": [1, 3, 5], "at": "09:00"},
    {"kind": "interval", "every_minutes": 30},
])
def test_save_other_time_triggers_without_folder_are_folder_required(sched, rule):
    # CA1.4: a time trigger with no card has nowhere to open but its project (daily has its own test above).
    body = {**BASE, "folder_ref": None, "use_card_folder": True, "command": "Responda OK",
            "trigger_type": "schedule", "trigger_config": rule}

    response = sched.client.post("/api/automations", json=body)

    assert response.status_code == 422, response.text
    assert (response.json()["code"], response.json()["field"]) == ("folder_required", "folder_ref")


def test_run_now_route_answers_card_folder_unavailable_with_its_field_and_project(env):
    from tests.registry_helpers import insert_card_direct

    automation = create(env, folder_ref=None, use_card_folder=True, command="Review {{card.title}}")
    card = insert_card_direct(str(env.db), titulo="Elsewhere", projeto_id="other-client/unregistered")

    response = env.client.post(f"/api/automations/{automation['id']}/runs", json={"card_id": card})

    body = response.json()
    assert response.status_code == 422, response.text
    assert (body["code"], body["field"], body["project_ref"]) == (
        "card_folder_unavailable", "card_id", "other-client/unregistered",
    )
    assert "C:/" not in str(body) and env.client.get("/api/automations/runs").json()["runs"] == []
