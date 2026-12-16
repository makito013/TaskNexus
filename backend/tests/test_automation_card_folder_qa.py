"""QA edges of the F1 "card's folder" (CA1.1..CA1.8): what the Dev suite does not pin down. Same rigs as
`test_automation_card_folder.py`."""
from __future__ import annotations

import pytest

from app.automation.errors import AutomationError
from app.automation.models import TriggerContext
from tests.test_automation_api import BASE, create
from tests.test_automation_card_folder import EVENT, rig, run_now, sched  # noqa: F401  (fixtures)
from tests.test_automation_schedule_api import due_card, preview
from tests.test_chat_endpoints import PROJECT, env  # noqa: F401  (fixture)


@pytest.mark.asyncio
async def test_fixed_project_run_ignores_the_project_of_the_card(rig):
    automation = await rig.automation(trigger_type="manual", use_card_folder=False)  # folder_ref = "proj"
    card = await rig.card(project="other-client/site")

    run = await run_now(rig, automation, card)
    await rig.idle()

    assert run["project_ref"] == "proj"
    assert {spec.cwd for spec in rig.executor.specs} == {"C:/work/proj"}


@pytest.mark.asyncio
async def test_unavailable_card_folder_is_a_failed_row_never_retried(rig):
    automation = await rig.automation(folder_ref=None, retry_max=3, name="Retrying")
    card = await rig.card(project="missing")

    await rig.move(card, "em_revisao")
    await rig.settle()
    await rig.open_due()

    rows = await rig.runs(automation["id"])
    assert [(row["status"], row["failure_kind"], row["attempt_count"]) for row in rows] == [("failed", "card_folder_unavailable", 0)]


def test_save_event_trigger_with_fixed_project_and_no_folder_is_folder_required(env):
    response = env.client.post("/api/automations", json={
        **BASE, "folder_ref": None, "use_card_folder": False, "command": "Review {{card.title}}",
        "trigger_type": "card_event", "trigger_config": EVENT,
    })

    assert response.status_code == 422
    assert (response.json()["code"], response.json()["field"]) == ("folder_required", "folder_ref")


def test_removing_the_legacy_filter_stores_the_sentinel_but_returns_null(env):
    automation = create(env, use_card_folder=True, command="Review {{card.title}}",
                        trigger_type="card_event", trigger_config=EVENT)
    assert automation["folder_ref"] == PROJECT

    response = env.client.put(f"/api/automations/{automation['id']}", json={
        **BASE, "folder_ref": None, "use_card_folder": True, "command": "Review {{card.title}}",
        "trigger_type": "card_event", "trigger_config": EVENT,
    })

    assert response.status_code == 200, response.text
    assert response.json()["folder_ref"] is None
    assert env.client.get(f"/api/automations/{automation['id']}").json()["folder_ref"] is None
    assert env.sql("SELECT folder_ref FROM automations WHERE id = ?", (automation["id"],)) == [("",)]


def test_save_card_folder_without_folder_does_not_consult_the_project_registry(env):
    # C19.2: `project_exists` only runs when there is a folder; an unregistered one is still refused.
    ok = env.client.post("/api/automations", json={**BASE, "folder_ref": None, "use_card_folder": True})
    bad = env.client.post("/api/automations", json={**BASE, "folder_ref": "no/such-project", "use_card_folder": True})

    assert ok.status_code == 201, ok.text
    assert bad.status_code == 422 and bad.json()["field"] == "folder_ref"


def test_schedule_preview_card_folder_with_a_filter_lists_only_its_workspace(sched):
    mine = due_card(sched, "2026-12-20", title="Meu")
    due_card(sched, "2026-12-20", projeto_id="outro/projeto", title="Outro")

    body = preview(sched, trigger_config={"kind": "before_due", "days_before": 1}, use_card_folder=True,
                   folder_ref=PROJECT).json()

    assert body["cards"]["count"] == 1
    assert [item["id"] for item in body["cards"]["sample"]] == [mine]


@pytest.mark.asyncio
async def test_manual_trigger_context_without_card_never_gets_a_blank_project(rig):
    automation = await rig.automation(trigger_type="manual", folder_ref=None, use_card_folder=False)

    with pytest.raises(AutomationError) as caught:
        await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))

    assert caught.value.code == "card_required"
    assert await rig.runs() == []
