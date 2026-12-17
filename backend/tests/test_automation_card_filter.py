"""The card filter of an automation that runs in the card's folder: whole workspaces or exact folders."""
from __future__ import annotations

import pytest

from app.automation.schedule_rules import card_in_scope
from tests.automation_event_rig import make_rig


def same_scope(a: str, b: str) -> bool:
    return a.split("/")[0] == b.split("/")[0]


def test_a_workspace_filter_watches_every_folder_of_the_picked_workspaces():
    card_filter = {"kind": "workspaces", "keys": ["home", "work"]}

    assert card_in_scope("home/a", None, card_filter, same_scope)
    assert card_in_scope("work", None, card_filter, same_scope)
    assert not card_in_scope("other/a", None, card_filter, same_scope)


def test_a_folder_filter_watches_only_the_exact_folders():
    card_filter = {"kind": "folders", "keys": ["home/a", "work/b"]}

    assert card_in_scope("home/a", None, card_filter, same_scope)
    assert not card_in_scope("home/c", None, card_filter, same_scope)


def test_without_a_filter_the_saved_folder_limits_to_its_workspace():
    assert card_in_scope("home/c", "home/a", None, same_scope)
    assert not card_in_scope("work/b", "home/a", None, same_scope)
    assert card_in_scope("work/b", None, None, same_scope)


# -- through the API ------------------------------------------------------------------------------------------------

from tests.test_automation_api import BASE, create  # noqa: E402
from tests.test_automation_schedule_api import due_card  # noqa: E402
from tests.test_chat_endpoints import PROJECT, env  # noqa: E402,F401  (fixture)

EVENT = {"trigger_type": "card_event", "trigger_config": {"event": "created"}, "command": "go"}


def workspace(env):
    return env.main.scope_workspace_key(PROJECT, env.main.workspace_store.snapshot)


def put(env, automation_id, **overrides):
    return env.client.put(f"/api/automations/{automation_id}", json={**BASE, **EVENT, **overrides})


def test_a_filter_is_stored_and_replaces_the_saved_folder(env):
    wanted = {"kind": "workspaces", "keys": [workspace(env), workspace(env)]}

    saved = create(env, **EVENT, folder_ref=PROJECT, card_filter=wanted)

    assert saved["card_filter"] == {"kind": "workspaces", "keys": [workspace(env)]}
    assert saved["folder_ref"] is None and saved["folder_filter_workspace"] is None


def test_a_saved_folder_of_before_the_filters_names_its_workspace(env):
    saved = create(env, **EVENT, folder_ref=PROJECT)

    assert saved["card_filter"] is None and saved["folder_filter_workspace"] == workspace(env)


def test_a_put_without_the_field_keeps_the_filter(env):
    saved = create(env, **EVENT, folder_ref=None, card_filter={"kind": "folders", "keys": [PROJECT]})

    kept = put(env, saved["id"], folder_ref=None).json()
    cleared = put(env, saved["id"], folder_ref=None, card_filter=None).json()

    assert kept["card_filter"] == {"kind": "folders", "keys": [PROJECT]} and cleared["card_filter"] is None


def test_a_filter_with_nothing_or_an_unknown_key_is_refused(env):
    empty = env.client.post("/api/automations", json={**BASE, **EVENT, "card_filter": {"kind": "folders", "keys": []}})
    ghost = env.client.post("/api/automations", json={**BASE, **EVENT, "card_filter": {"kind": "folders", "keys": ["ghost"]}})

    assert (empty.status_code, empty.json()["field"]) == (422, "card_filter")
    assert (ghost.status_code, ghost.json()["code"], ghost.json()["field"]) == (422, "folder_not_found", "card_filter")


def test_a_filter_is_dropped_where_it_does_not_apply(env):
    wanted = {"kind": "folders", "keys": [PROJECT]}

    manual = create(env, card_filter=wanted)
    fixed = create(env, **EVENT, use_card_folder=False, folder_ref=PROJECT, card_filter=wanted)

    assert manual["card_filter"] is None and fixed["card_filter"] is None


def test_the_due_date_preview_follows_the_filter(env):
    due_card(env, "2099-01-01")
    body = {"trigger_config": {"kind": "before_due", "days_before": 1, "at": "09:00"}, "use_card_folder": True}

    def count(card_filter):
        response = env.client.post("/api/automations/schedule-preview", json={**body, "card_filter": card_filter})
        assert response.status_code == 200, response.text
        return response.json()["cards"]["count"]

    assert count({"kind": "folders", "keys": [PROJECT]}) == 1
    assert count({"kind": "folders", "keys": ["elsewhere"]}) == 0


# -- card events ------------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("card_filter", [
    {"kind": "folders", "keys": ["home/a", "work/b"]},
    {"kind": "workspaces", "keys": ["home", "work"]},
])
async def test_an_event_fires_only_for_the_cards_of_the_filter(tmp_path, card_filter):
    rig = await make_rig(tmp_path)
    try:
        await rig.automation(trigger_config={"event": "created"}, folder_ref=None, card_filter=card_filter)
        wanted = [await rig.card(project="home/a"), await rig.card(project="work/b")]
        await rig.card(project="other/c")
        await rig.settle()

        assert sorted(run["card_id"] for run in await rig.runs()) == wanted
    finally:
        await rig.stop()
