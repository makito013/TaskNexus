"""The grids of the monitor in the store (phase 4, contract C24): the virtual default grid, the cap and the limits inside
the transaction, the merges, the order, the revision and the rule that nothing deleted comes back. `asyncio.gather` on
one store is the real concurrency of the app: one connection, one lock."""
from __future__ import annotations

import asyncio
import re
import sqlite3

import pytest
import pytest_asyncio

from app.automation.models import MAX_LAYOUTS_PER_SCOPE
from app.automation.store import (
    AutomationStore, LastLayout, LayoutConflict, LayoutNotFound, LayoutPanelLimit, TooManyLayouts,
)

AUTOMATIONS = ("automations", None)
PROJECT = ("project", ".w1")


def chat(key: str) -> dict:
    return {"kind": "chat", "ref": {"run_id": key}}


def terminal(key: str) -> dict:
    return {"kind": "terminal", "ref": {"run_id": key}}


def keys(layout: dict) -> list[str]:
    return [panel["ref"].get("run_id") or panel["ref"]["chat_session_key"] for panel in layout["panels"]]


def names(layouts: list[dict]) -> list[str]:
    return [layout["name"] for layout in layouts]


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock():
    return Clock()


@pytest_asyncio.fixture
async def store(tmp_path, clock):
    s = AutomationStore(db_path=str(tmp_path / "grids.db"), clock=clock)
    await s.initialize()
    yield s
    await s.close()


def stored(store) -> list[tuple]:
    with sqlite3.connect(store.db_path) as conn:
        return conn.execute("SELECT * FROM monitor_layouts ORDER BY id").fetchall()


async def three_grids(store, scope=AUTOMATIONS) -> list[dict]:
    """`Grade 1` (the default one), `B` and `C`, in this order."""
    await store.create_layout(*scope, "B", [])
    _, layouts = await store.create_layout(*scope, "C", [])
    return layouts


# -- reading ------------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("scope,layout_id", [(AUTOMATIONS, "automations"), (PROJECT, "project:.w1")])
async def test_list_empty_scope_returns_virtual_default_without_writing(store, scope, layout_id):
    layouts = await store.list_layouts(*scope)
    one = await store.get_layout(layout_id)

    assert layouts == [one] and stored(store) == []
    assert one == {"id": layout_id, "name": "Grade 1", "source": scope[0], "workspace_key": scope[1], "panels": [],
                   "position": 0, "revision": 0, "created_at": None, "updated_at": None}


@pytest.mark.asyncio
async def test_automations_scope_uses_is_null(store):
    """The key of `automations` is NULL: `=` would list nothing, store a second default grid and never count the cap."""
    for n in range(MAX_LAYOUTS_PER_SCOPE - 1):
        await store.create_layout(*AUTOMATIONS, f"G{n}", [])

    layouts = await store.list_layouts(*AUTOMATIONS)

    assert len(layouts) == MAX_LAYOUTS_PER_SCOPE and sum(row["id"] == "automations" for row in layouts) == 1
    with pytest.raises(TooManyLayouts):
        await store.create_layout(*AUTOMATIONS, "one more", [])


@pytest.mark.asyncio
async def test_reading_a_default_grid_that_was_deleted_is_not_found(store):
    await three_grids(store)
    await store.delete_layout("automations", 1)

    with pytest.raises(LayoutNotFound):
        await store.get_layout("automations")
    assert names(await store.list_layouts(*AUTOMATIONS)) == ["B", "C"]


# -- creating -----------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_create_in_empty_scope_materializes_default_first(store, clock):
    created, layouts = await store.create_layout(*PROJECT, "Deploys", [chat("a")])

    assert re.fullmatch(r"g_[0-9a-f]{32}", created["id"]) and created["revision"] == 1
    assert (created["source"], created["workspace_key"], created["updated_at"]) == ("project", ".w1", clock.now)
    assert [(row["id"], row["name"], row["position"], row["revision"], keys(row)) for row in layouts] == [
        ("project:.w1", "Grade 1", 0, 1, []), (created["id"], "Deploys", 1, 1, ["a"])]
    assert await store.list_layouts(*PROJECT) == layouts


@pytest.mark.asyncio
async def test_create_respects_cap_inside_transaction(store):
    for n in range(MAX_LAYOUTS_PER_SCOPE - 1):  # plus the default grid: 8
        _, layouts = await store.create_layout(*PROJECT, f"G{n}", [])
    assert len(layouts) == MAX_LAYOUTS_PER_SCOPE
    before = stored(store)

    with pytest.raises(TooManyLayouts):
        await store.create_layout(*PROJECT, "9th", [])

    assert stored(store) == before
    await store.create_layout(*AUTOMATIONS, "another scope", [])  # each scope has its own cap


@pytest.mark.asyncio
async def test_two_concurrent_creates_at_cap_leave_eight(store):
    for n in range(MAX_LAYOUTS_PER_SCOPE - 2):  # plus the default grid: 7
        await store.create_layout(*AUTOMATIONS, f"G{n}", [])

    results = await asyncio.gather(
        store.create_layout(*AUTOMATIONS, "A", []), store.create_layout(*AUTOMATIONS, "B", []), return_exceptions=True,
    )

    assert sum(isinstance(result, TooManyLayouts) for result in results) == 1
    layouts = await store.list_layouts(*AUTOMATIONS)
    assert [row["position"] for row in layouts] == list(range(MAX_LAYOUTS_PER_SCOPE))


@pytest.mark.asyncio
async def test_create_with_index_shifts_following_positions(store):
    await three_grids(store)

    _, first = await store.create_layout(*AUTOMATIONS, "X", [], 1)
    _, beyond = await store.create_layout(*AUTOMATIONS, "Y", [], 8)

    assert names(first) == ["Grade 1", "X", "B", "C"] and [row["position"] for row in first] == [0, 1, 2, 3]
    assert names(beyond) == ["Grade 1", "X", "B", "C", "Y"]
    assert {row["revision"] for row in beyond} == {1}  # shifting a grid is not a change of it


# -- pinning ------------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_first_pin_on_virtual_default_is_revision_one(store):
    layout, layouts = await store.pin_panels("automations", [chat("a")])

    assert (layout["revision"], layout["name"], keys(layout)) == (1, "Grade 1", ["a"])
    assert layouts == [layout] and len(stored(store)) == 1


@pytest.mark.asyncio
async def test_pin_merges_and_keeps_order(store, clock):
    await store.pin_panels("automations", [chat("b"), chat("a")])
    clock.now += 5

    layout, _ = await store.pin_panels("automations", [chat("a"), terminal("d"), chat("c"), terminal("d")])

    assert keys(layout) == ["b", "a", "d", "c"] and layout["revision"] == 2 and layout["updated_at"] == clock.now


@pytest.mark.asyncio
async def test_pin_over_limits_writes_nothing(store):
    await store.pin_panels("automations", [terminal(f"t{n}") for n in range(6)])
    with pytest.raises(LayoutPanelLimit) as seventh:
        await store.pin_panels("automations", [chat("fits"), terminal("t6")])
    assert seventh.value.code == "too_many_terminal_panels"
    await store.pin_panels("automations", [chat(f"c{n}") for n in range(6)])
    before = stored(store)

    with pytest.raises(LayoutPanelLimit) as thirteenth:
        await store.pin_panels("automations", [chat("c6")])

    assert thirteenth.value.code == "too_many_panels" and stored(store) == before
    layout, _ = await store.pin_panels("automations", [chat("c0"), terminal("t0")])  # nothing new: full is fine
    assert len(layout["panels"]) == 12


@pytest.mark.asyncio
async def test_pin_nothing_new_keeps_revision(store, clock):
    await store.pin_panels("automations", [chat("a")])
    before = stored(store)
    clock.now += 5

    layout, _ = await store.pin_panels("automations", [chat("a")])

    assert layout["revision"] == 1 and stored(store) == before


@pytest.mark.asyncio
async def test_unpin_removes_by_either_identity(store):
    session = {"kind": "chat", "ref": {"chat_session_key": "s"}}
    await store.pin_panels("automations", [chat("a"), session, chat("b")])

    layout, _ = await store.unpin_panels("automations", ["s", "a"])

    assert keys(layout) == ["b"] and layout["revision"] == 2


@pytest.mark.asyncio
async def test_unpin_unknown_key_is_noop(store):
    virtual, only = await store.unpin_panels("automations", ["nothing"])
    assert virtual["revision"] == 0 and only == [virtual] and stored(store) == []
    await store.pin_panels("automations", [chat("a")])
    before = stored(store)

    layout, _ = await store.unpin_panels("automations", ["nothing"])

    assert layout["revision"] == 1 and stored(store) == before


# -- order and name -----------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_move_swaps_with_neighbour_and_keeps_revision(store):
    grids = await three_grids(store)

    moved, layouts = await store.move_layout(grids[2]["id"], "earlier")
    _, after = await store.move_layout("automations", "later")

    assert moved["position"] == 1 and names(layouts) == ["Grade 1", "C", "B"]
    assert names(after) == ["C", "Grade 1", "B"] and [row["position"] for row in after] == [0, 1, 2]
    assert {row["revision"] for row in after} == {1}


@pytest.mark.asyncio
async def test_move_at_edge_is_noop(store):
    virtual, only = await store.move_layout("automations", "later")
    assert virtual["revision"] == 0 and only == [virtual] and stored(store) == []
    grids = await three_grids(store)
    before = stored(store)

    await store.move_layout(grids[0]["id"], "earlier")
    _, layouts = await store.move_layout(grids[2]["id"], "later")

    assert stored(store) == before and layouts == grids


@pytest.mark.asyncio
async def test_rename_bumps_revision_same_name_does_not(store):
    first, _ = await store.rename_layout("project:.w1", "Deploys")
    again, _ = await store.rename_layout("project:.w1", "Deploys")
    other, _ = await store.rename_layout("project:.w1", "Reviews")

    assert [(row["name"], row["revision"]) for row in (first, again, other)] == [
        ("Deploys", 1), ("Deploys", 1), ("Reviews", 2)]


# -- deleting -----------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_delete_with_stale_revision_is_conflict_and_keeps_row(store):
    grids = await three_grids(store)
    current, _ = await store.pin_panels(grids[1]["id"], [chat("just pinned elsewhere")])
    before = stored(store)

    with pytest.raises(LayoutConflict) as conflict:
        await store.delete_layout(grids[1]["id"], 1)

    assert conflict.value.current == current and stored(store) == before


@pytest.mark.asyncio
async def test_delete_last_persisted_is_last_layout(store):
    with pytest.raises(LastLayout):  # still virtual: the only grid of its scope
        await store.delete_layout("automations", 1)
    await store.pin_panels("automations", [chat("a")])
    with pytest.raises(LayoutConflict):  # a stale view comes first
        await store.delete_layout("automations", 7)

    with pytest.raises(LastLayout):
        await store.delete_layout("automations", 1)

    assert keys((await store.list_layouts(*AUTOMATIONS))[0]) == ["a"]


@pytest.mark.asyncio
async def test_delete_returns_server_row_and_compacts_positions(store):
    grids = await three_grids(store)
    await store.pin_panels(grids[1]["id"], [chat("a"), terminal("b")])

    deleted, layouts = await store.delete_layout(grids[1]["id"], 2)

    assert (deleted["name"], deleted["position"], deleted["revision"], keys(deleted)) == ("B", 1, 2, ["a", "b"])
    assert [(row["name"], row["position"], row["revision"]) for row in layouts] == [("Grade 1", 0, 1), ("C", 1, 1)]
    undone, restored = await store.create_layout(*AUTOMATIONS, deleted["name"], deleted["panels"], deleted["position"])
    assert names(restored) == ["Grade 1", "B", "C"] and undone["panels"] == deleted["panels"]
    assert undone["id"] != deleted["id"]


ALL_WRITES = {
    "pin": lambda store, layout_id: store.pin_panels(layout_id, [chat("late")]),
    "unpin": lambda store, layout_id: store.unpin_panels(layout_id, ["late"]),
    "rename": lambda store, layout_id: store.rename_layout(layout_id, "Late"),
    "move": lambda store, layout_id: store.move_layout(layout_id, "later"),
    "delete": lambda store, layout_id: store.delete_layout(layout_id, 1),
    "replace": lambda store, layout_id: store.replace_layout_panels(layout_id, [chat("late")]),
}


@pytest.mark.asyncio
@pytest.mark.parametrize("write", ALL_WRITES.values(), ids=ALL_WRITES)
async def test_write_to_deleted_default_is_not_found_never_recreates(store, write):
    await three_grids(store)
    await store.delete_layout("automations", 1)
    before = stored(store)

    with pytest.raises(LayoutNotFound):
        await write(store, "automations")

    assert stored(store) == before


@pytest.mark.asyncio
@pytest.mark.parametrize("write", ALL_WRITES.values(), ids=ALL_WRITES)
async def test_write_to_unknown_g_id_is_not_found(store, write):
    with pytest.raises(LayoutNotFound):
        await write(store, "g_" + "0" * 32)

    assert stored(store) == []


# -- two devices at once ------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_two_writes_on_virtual_default_make_one_row(store):
    await asyncio.gather(store.pin_panels("automations", [chat("a")]), store.pin_panels("automations", [chat("b")]))

    layouts = await store.list_layouts(*AUTOMATIONS)
    assert len(stored(store)) == 1 and keys(layouts[0]) == ["a", "b"] and layouts[0]["revision"] == 2


@pytest.mark.asyncio
async def test_concurrent_pins_and_unpins_lose_nothing(store):
    """CA10/CA12 with the writes in flight together: from [x], A pins y while B pins z; then B unpins x while A pins w."""
    await store.pin_panels("automations", [chat("x")])

    await asyncio.gather(store.pin_panels("automations", [chat("y")]), store.pin_panels("automations", [chat("z")]))
    await asyncio.gather(store.unpin_panels("automations", ["x"]), store.pin_panels("automations", [chat("w")]))

    assert keys(await store.get_layout("automations")) == ["y", "z", "w"]


@pytest.mark.asyncio
async def test_a_delete_racing_a_pin_never_deletes_what_it_did_not_see(store):
    grids = await three_grids(store)

    results = await asyncio.gather(
        store.pin_panels(grids[1]["id"], [chat("a")]), store.delete_layout(grids[1]["id"], 1), return_exceptions=True,
    )

    assert isinstance(results[1], LayoutConflict) and keys(await store.get_layout(grids[1]["id"])) == ["a"]


@pytest.mark.asyncio
async def test_scopes_are_isolated(store):
    for layout_id, key in (("automations", "a"), ("project:a", "b"), ("project:a:b", "c")):
        await store.pin_panels(layout_id, [chat(key)])
    await store.create_layout("project", "a", "Only in a", [])

    assert names(await store.list_layouts(*AUTOMATIONS)) == ["Grade 1"]
    assert names(await store.list_layouts("project", "a")) == ["Grade 1", "Only in a"]
    third = await store.list_layouts("project", "a:b")
    assert [(row["id"], row["workspace_key"], keys(row)) for row in third] == [("project:a:b", "a:b", ["c"])]
    moved, layouts = await store.move_layout("automations", "later")
    assert moved["position"] == 0 and len(layouts) == 1


# -- the legacy PUT -----------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_replace_is_the_whole_list_without_repeats(store):
    first = await store.replace_layout_panels("automations", [chat("a"), terminal("b"), chat("a")])
    second = await store.replace_layout_panels("automations", [chat("c")])

    assert keys(first) == ["a", "b"] and first["revision"] == 1
    assert keys(second) == ["c"] and second["revision"] == 2 and second["name"] == "Grade 1"
