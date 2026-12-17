"""QA tests for the named grids (phase 4, contract C24): the gaps the suites of the F4.1 implementation left open."""
from __future__ import annotations

import asyncio
import sqlite3

import pytest

from app.automation.errors import REASON_CODES, WARNING_CODES
from app.automation.store import AutomationStore
from tests.test_chat_endpoints import env  # noqa: F401  (fixture)
from tests.test_monitor_grids_api import GRIDS, chat, create, keys, listed, pin, refusal, rows, unpin
from tests.test_monitor_grids_migration import phase3_db

SCOPES = [
    ("automations", {"source": "automations"}),
    ("project:.w1", {"source": "project", "workspace_key": ".w1"}),
]


# The characters are in the middle of the name: `strip()` removes some of them at the ends.
@pytest.mark.parametrize("code", [0x200F, 0x202A, 0x202B, 0x202C, 0x202D, 0x2029, 0x2067, 0x2068, 0x2069])
def test_every_direction_control_and_separator_of_the_contract_is_refused(env, code):
    assert refusal(create(env, f"a{chr(code)}b")) == (422, "layout_name_invalid", "name")
    assert rows(env) == []


@pytest.mark.parametrize("workspace_key", [5, True, ["a"], {"a": 1}])
def test_a_workspace_key_that_is_not_text_is_a_scope_error(env, workspace_key):
    response = create(env, source="project", workspace_key=workspace_key)

    assert refusal(response) == (422, "layout_scope_invalid", "workspace_key")
    assert rows(env) == []


def test_a_revision_beyond_the_database_integers_is_a_conflict_never_a_500(env):
    beyond = "9223372036854775808"  # 19 digits: accepted by the parser, too big for an SQLite integer
    virtual = env.client.delete(f"{GRIDS}/automations", params={"revision": beyond})
    create(env)

    stale = env.client.delete(f"{GRIDS}/automations", params={"revision": beyond})

    assert refusal(virtual) == (409, "last_layout", None)
    assert refusal(stale) == (409, "layout_conflict", None)
    assert len(listed(env)["layouts"]) == 2


@pytest.mark.parametrize("layout_id,scope", SCOPES)
def test_a_deleted_default_grid_stays_out_of_the_list_and_refuses_writes_in_both_sources(env, layout_id, scope):
    grid = create(env, "Stays", **scope).json()["layout"]
    assert env.client.delete(f"{GRIDS}/{layout_id}", params={"revision": 1}).status_code == 200
    before = rows(env)

    late = [pin(env, layout_id, chat("late")), env.client.patch(f"{GRIDS}/{layout_id}", json={"name": "Late"})]

    assert [refusal(response) for response in late] == [(404, "layout_not_found", None)] * 2
    assert [row["id"] for row in listed(env, **scope)["layouts"]] == [grid["id"]]
    assert rows(env) == before


@pytest.mark.parametrize("layout_id,scope", SCOPES)
def test_unpin_and_move_on_the_virtual_default_answer_it_and_write_nothing(env, layout_id, scope):
    responses = [
        unpin(env, layout_id, "nothing"),
        env.client.post(f"{GRIDS}/{layout_id}/move", json={"direction": "earlier"}),
    ]

    for response in responses:
        body = response.json()
        assert response.status_code == 200 and body["layouts"] == [body["layout"]]
        assert (body["layout"]["revision"], body["layout"]["persisted"]) == (0, False)
    assert rows(env) == []


@pytest.mark.parametrize("layout_id,scope", SCOPES)
def test_each_grid_keeps_its_own_panels(env, layout_id, scope):
    other = {"source": "project", "workspace_key": ".w2"}
    pin(env, layout_id, chat("x"))
    second = create(env, "Grade 2", **scope).json()["layout"]

    pin(env, second["id"], chat("y"))

    assert [keys(grid) for grid in listed(env, **scope)["layouts"]] == [["x"], ["y"]]
    assert [keys(grid) for grid in listed(env, **other)["layouts"]] == [[]]


@pytest.mark.parametrize("layout_id,scope", SCOPES)
def test_a_stale_pin_after_another_device_unpinned_does_not_bring_the_panel_back(env, layout_id, scope):
    pin(env, layout_id, chat("x"))  # what both devices read

    pin(env, layout_id, chat("y"))  # device A
    late = unpin(env, layout_id, "x").json()  # device B, the other order of CA10
    again = pin(env, layout_id, chat("z")).json()  # device A, still showing x

    assert keys(late["layout"]) == ["y"] and keys(again["layout"]) == ["y", "z"]


def test_a_refused_create_in_an_empty_scope_does_not_store_the_default_grid(env):
    refused = create(env, panels=[chat(f"p{n}") for n in range(13)])

    assert refusal(refused) == (422, "too_many_panels", "panels")
    assert rows(env) == []


def test_the_refusals_of_a_grid_are_not_codes_of_a_run():
    codes = {"layout_conflict", "last_layout", "layout_not_found", "layout_scope_invalid", "layout_name_invalid",
             "too_many_layouts", "panel_invalid", "revision_invalid", "layout_id_invalid"}

    assert not codes & (set(REASON_CODES) | set(WARNING_CODES))


@pytest.mark.asyncio
async def test_moves_racing_pins_lose_no_panel_and_keep_positions_dense(tmp_path):
    store = AutomationStore(db_path=str(tmp_path / "grids.db"))
    await store.initialize()
    try:
        created, _ = await store.create_layout("automations", None, "B", [])
        await asyncio.gather(
            store.move_layout(created["id"], "earlier"), store.pin_panels("automations", [chat("a")]),
            store.rename_layout(created["id"], "Renamed"), store.pin_panels(created["id"], [chat("b")]),
        )
        layouts = await store.list_layouts("automations", None)
    finally:
        await store.close()

    assert [(row["name"], row["position"], keys(row)) for row in layouts] == [
        ("Renamed", 0, ["b"]), ("Grade 1", 1, ["a"])]


@pytest.mark.asyncio
async def test_a_migrated_grid_takes_the_new_operations(tmp_path):
    path = str(tmp_path / "sessions.db")
    phase3_db(path)
    store = AutomationStore(db_path=path)
    await store.initialize()
    try:
        await store.pin_panels("project:.w3", [chat("new")])
        layout, _ = await store.unpin_panels("project:.w3", ["pasta::claude::é"])
    finally:
        await store.close()

    with sqlite3.connect(path) as conn:
        count = conn.execute("SELECT COUNT(*) FROM monitor_layouts WHERE workspace_key = '.w3'").fetchone()[0]
    assert (keys(layout), layout["revision"], count) == (["new"], 3, 1)
