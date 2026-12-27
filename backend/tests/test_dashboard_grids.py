"""The automatic grids of the Dashboard (scope `dashboard`): the pure rule, the store, the contract over HTTP through the
real app, the migration and what the end of a conversation cleans up."""
from __future__ import annotations

import json
import sqlite3
import time
from unittest.mock import patch

import pytest
import pytest_asyncio

from app.automation import store as store_module
from app.automation.dashboard_grid import Item, compute_grid, turn_on
from app.automation.store import AutomationStore, LayoutNotFound
from tests.test_chat_endpoints import PROJECT, env, wait_until  # noqa: F401  (env is a fixture)

GRIDS = "/api/monitor/grids"
NOW = 1_000_000.0
HOUR = 3600.0


# -- the pure rule ------------------------------------------------------------------------------------------------


def run_item(key, created, ended=None, kind="chat", **extra):
    return Item(key, kind, {"run_id": key}, created, ended_at=ended, origin="automations", is_open=ended is None, **extra)


def chat_item(key, created, **extra):
    return Item(key, "chat", {"chat_session_key": key}, created, origin="projects", **{"is_open": True, **extra})


def grid(panels=(), origins=None, removed=(), workspace_keys=None):
    auto = {"origins": origins, "workspace_keys": workspace_keys} if origins else None
    return {"panels": list(panels), "auto_config": auto, "removed_keys": list(removed)}


def pinned(item, kind=None):
    return {"kind": kind or item.kind, "ref": item.ref}


def compute(layout, *items, now=NOW):
    return compute_grid(layout, {item.key: item for item in items}, now)


def test_pinned_first_in_stored_order_then_by_creation():
    a, b, c, d = (chat_item(key, created) for key, created in (("a", 40), ("b", 30), ("c", 20), ("d", 10)))

    assert compute(grid([pinned(a), pinned(c)], {"projects": 0.0}), a, b, c, d) == (["a", "c", "d", "b"], [])


def test_only_what_was_created_since_the_origin_was_turned_on_enters():
    old, edge, new = chat_item("old", 99), chat_item("edge", 100), chat_item("new", 101)

    assert compute(grid(origins={"projects": 100.0}), old, edge, new)[0] == ["edge", "new"]
    assert compute(grid(origins={"automations": 0.0}), old, edge, new)[0] == []
    assert compute(grid(), old, edge, new) == ([], [])


def test_the_workspace_filter_is_for_the_projects_origin_only():
    here, there, run = chat_item("here", 1, workspace_key="w1"), chat_item("there", 2, workspace_key="w2"), run_item("r", 3)

    layout = grid(origins={"projects": 0.0, "automations": 0.0}, workspace_keys=["w1"])

    assert compute(layout, here, there, run)[0] == ["here", "r"]


def test_the_13th_project_chat_waits_and_takes_the_first_free_seat():
    chats = [chat_item(f"c{n:02}", n) for n in range(14)]
    layout = grid(origins={"projects": 0.0})

    panels, overflow = compute(layout, *chats)
    after, still = compute({**layout, "removed_keys": ["c03"]}, *chats)

    assert panels == [f"c{n:02}" for n in range(12)] and overflow == ["c12", "c13"]
    assert after == [key for key in panels if key != "c03"] + ["c12"] and still == ["c13"]


@pytest.mark.parametrize("pin_the_oldest", [False, True])
def test_the_oldest_ended_run_leaves_a_full_grid_even_when_pinned(pin_the_oldest):
    first, second = run_item("first", 1, ended=NOW - 20), run_item("second", 2, ended=NOW - 10)
    active = [run_item(f"a{n:02}", 10 + n) for n in range(11)]
    layout = grid([pinned(first)] if pin_the_oldest else [], {"automations": 0.0})

    panels, overflow = compute(layout, first, second, *active)

    assert overflow == ["first"] and panels == ["second", *(run.key for run in active)]


def test_at_most_6_live_terminals_and_an_ended_chat_is_not_evicted_for_them():
    ended_chat = run_item("chat", 1, ended=NOW - 100)
    ended_terminal = run_item("t-ended", 2, ended=NOW - 1, kind="terminal")
    terminals = [run_item(f"t{n}", 10 + n, kind="terminal") for n in range(7)]

    panels, overflow = compute(grid(origins={"automations": 0.0}), ended_chat, ended_terminal, *terminals)

    assert panels == ["chat", *(f"t{n}" for n in range(6))] and overflow == ["t-ended", "t6"]


def test_process_cards_do_not_count_as_live_terminals():
    cards = [Item(f"p{n}", "process", {"pty_session_key": f"p{n}"}, n, origin="projects") for n in range(8)]

    assert len(compute(grid(origins={"projects": 0.0}), *cards)[0]) == 8


def test_a_run_ended_long_ago_keeps_a_free_seat_but_leaves_the_tray():
    old = run_item("old", 1, ended=NOW - 49 * HOUR)
    recent = run_item("recent", 2, ended=NOW - 47 * HOUR)
    layout = grid(origins={"automations": 0.0})

    assert compute(layout, old) == (["old"], [])
    assert compute(layout, old, recent, *(run_item(f"a{n:02}", 10 + n) for n in range(12)))[1] == ["recent"]


def test_a_pinned_conversation_that_is_gone_is_left_out_and_a_run_stays():
    gone, run = chat_item("gone", 1), run_item("run", 1)

    assert compute(grid([pinned(gone), pinned(run)])) == (["run"], [])


def test_seeding_takes_the_most_recent_open_ones_up_to_the_free_seats():
    kept = chat_item("kept", 0, is_open=False)
    opened = [chat_item(f"c{n:02}", n) for n in range(13)]
    idle, removed = chat_item("idle", 90, is_open=False), chat_item("removed", 91)
    items = {item.key: item for item in (kept, *opened, idle, removed)}
    layout = grid([pinned(kept)], removed=["removed"])

    change = turn_on(layout, items, {"projects": None}, None, NOW)
    seeded = {**layout, **change}

    assert [panel["ref"]["chat_session_key"] for panel in seeded["panels"]] == [
        "kept", *(f"c{n:02}" for n in range(12, 1, -1))]
    assert change["auto_config"] == {"origins": {"projects": NOW}, "workspace_keys": None}
    assert compute_grid(seeded, items, NOW)[1] == []  # c00 and c01 were open before and never enter by themselves


def test_seeding_never_takes_the_seat_of_what_the_other_origin_already_shows():
    runs = [run_item(f"r{n:02}", n) for n in range(10)]
    chats = [chat_item(f"c{n}", n) for n in range(5)]
    items = {item.key: item for item in (*runs, *chats)}
    layout = grid(origins={"automations": 0.0})

    seeded = {**layout, **turn_on(layout, items, {"automations": None, "projects": None}, None, NOW)}

    assert compute_grid(seeded, items, NOW)[0] == ["c4", "c3", *(run.key for run in runs)]
    assert seeded["auto_config"]["origins"] == {"automations": 0.0, "projects": NOW}


def test_seeding_respects_the_cap_of_live_terminals():
    items = {f"t{n}": run_item(f"t{n}", n, kind="terminal") for n in range(8)}
    items["chat"] = run_item("chat", 0)

    panels = turn_on(grid(), items, {"automations": None}, None, NOW)["panels"]

    assert [panel["ref"]["run_id"] for panel in panels] == ["t7", "t6", "t5", "t4", "t3", "t2", "chat"]


def test_seeding_sends_the_oldest_ended_runs_to_the_tray_and_keeps_them_pinned():
    ended = [run_item(f"e{n:02}", n, ended=NOW - 100 + n) for n in range(10)]
    active = [run_item(f"a{n}", 20 + n) for n in range(2)]
    chats = [chat_item(f"c{n}", 30 + n) for n in range(3)]
    items = {item.key: item for item in (*ended, *active, *chats)}
    layout = grid([pinned(item) for item in (*reversed(ended), *active)])

    seeded = {**layout, **turn_on(layout, items, {"projects": None}, None, NOW)}

    kept = [f"e{n:02}" for n in range(9, 2, -1)]
    assert compute_grid(seeded, items, NOW) == ([*kept, "a0", "a1", "c2", "c1", "c0"], ["e00", "e01", "e02"])
    assert seeded["panels"] == [*layout["panels"], *(pinned(chat) for chat in reversed(chats))]


def test_seeding_a_live_terminal_takes_the_seat_of_an_ended_terminal_not_of_an_older_ended_chat():
    ended = [
        run_item("chat", 0, ended=NOW - 99), *(run_item(f"e{n}", n, ended=NOW - 50 + n, kind="terminal") for n in range(6)),
    ]
    items = {item.key: item for item in (*ended, run_item("live", 50, kind="terminal"))}

    layout = grid([pinned(item) for item in ended])

    seeded = {**layout, **turn_on(layout, items, {"automations": None}, None, NOW)}

    assert seeded["panels"] == [*layout["panels"], pinned(items["live"])]
    assert compute_grid(seeded, items, NOW) == (["chat", "e1", "e2", "e3", "e4", "e5", "live"], ["e0"])


def test_seeding_adds_nothing_without_a_free_seat_or_an_open_item():
    full = [chat_item(f"c{n:02}", n) for n in range(11)]
    ended = [run_item(f"e{n:02}", n, ended=n) for n in range(12)]
    items = {item.key: item for item in (*full, *ended, chat_item("new", 50))}
    no_seat = [*(pinned(item) for item in full), pinned(chat_item("gone", 1))]  # a gone one keeps its stored place
    all_ended = [pinned(item) for item in ended]

    assert turn_on(grid(no_seat), items, {"projects": None}, None, NOW)["panels"] == no_seat
    assert turn_on(grid(all_ended), items, {"projects": None}, ["other"], NOW)["panels"] == all_ended
    assert turn_on(grid(all_ended), {}, {"projects": 5.0}, None, NOW)["panels"] == all_ended


# -- the store ----------------------------------------------------------------------------------------------------


class Clock:
    now = NOW

    def __call__(self):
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


async def insert_run(store, clock, run_id, created, *, status="running", ended=None, agent_kind="claude"):
    clock.now = created
    await store.insert_run({
        "id": run_id, "automation_id": 1, "automation_name": "A", "automation_snapshot": {"agent_kind": agent_kind},
        "trigger_source": "manual", "project_ref": "p", "context": {},
    })
    await store.update_run(run_id, status=status, ended_at=ended)
    clock.now = NOW


@pytest.mark.asyncio
async def test_the_dashboard_starts_empty_and_creating_stores_no_default_grid(store):
    assert await store.list_layouts("dashboard", None) == []

    created, layouts = await store.create_layout("dashboard", None, "Mine", [])

    assert layouts == [created] and created["position"] == 0
    assert (await store.delete_layout(created["id"], 1))[1] == []


@pytest.mark.asyncio
async def test_ended_runs_are_limited_per_kind_after_the_removed_are_left_out(store, clock, monkeypatch):
    monkeypatch.setattr(store_module, "ENDED_RUNS_PER_KIND", 2)
    await insert_run(store, clock, "active", 20)
    await insert_run(store, clock, "too-old", 5)
    await insert_run(store, clock, "skipped", 21, status="skipped", ended=1000)
    await insert_run(store, clock, "pinned", 1, status="failed", ended=2)
    for n in range(5):
        await insert_run(store, clock, f"codex{n}", 30 + n, status="failed", ended=100 + n, agent_kind="codex")
    for n in range(4):
        await insert_run(store, clock, f"claude{n}", 40 + n, status="succeeded", ended=50 + n)

    found = await store.dashboard_runs(10.0, ["claude3", "codex4"], ["pinned"])
    manual = await store.dashboard_runs(None, [], ["pinned"])

    assert {row["id"] for row in found} == {"active", "pinned", "codex3", "codex2", "claude2", "claude1"}
    assert {row["id"]: bool(row["is_chat"]) for row in found}["codex3"] is False
    assert [(row["id"], row["ended_at"]) for row in manual] == [("pinned", 2)]


@pytest.mark.asyncio
async def test_the_date_of_a_terminal_is_stored_once(store, clock):
    await store.note_terminal("p::codex")
    clock.now += 50

    assert await store.terminal_dates(["p::codex", "p::new"]) == {"p::codex": NOW, "p::new": NOW + 50}


@pytest.mark.asyncio
async def test_a_list_of_terminals_older_than_an_ending_stores_no_date(store):
    before = store.ended_conversations
    await store.forget_conversation("p::codex")

    assert await store.terminal_dates(["p::codex"], before) == {"p::codex": NOW}
    assert await store.noted_terminals(["p::codex"]) == {}
    await store.terminal_dates(["p::codex"], store.ended_conversations)
    assert await store.noted_terminals(["p::codex"]) == {"p::codex": NOW}


@pytest.mark.asyncio
async def test_the_end_of_a_conversation_forgets_its_key_without_a_revision(store, clock):
    panels = [{"kind": "process", "ref": {"pty_session_key": "p::codex"}}, {"kind": "chat", "ref": {"run_id": "r"}}]
    auto = {"origins": {"projects": 1.0}, "workspace_keys": None}
    first, _ = await store.create_layout("dashboard", None, "A", panels, auto_config=auto)
    second, _ = await store.create_layout("dashboard", None, "B", [], auto_config=auto, removed_keys=["p::codex", "x"])
    other, _ = await store.create_layout("automations", None, "C", [{"kind": "chat", "ref": {"chat_session_key": "p::codex"}}])
    await store.note_terminal("p::codex")

    await store.forget_conversation("p::codex")

    assert await store.get_layout(first["id"]) == {**first, "panels": panels[1:]}
    assert await store.get_layout(second["id"]) == {**second, "removed_keys": ["x"]}
    assert await store.get_layout(other["id"]) == other
    clock.now += 9
    assert await store.terminal_dates(["p::codex"]) == {"p::codex": NOW + 9}


@pytest.mark.asyncio
async def test_the_legacy_put_refuses_a_grid_of_the_dashboard(store):
    created, _ = await store.create_layout("dashboard", None, "A", [])

    with pytest.raises(LayoutNotFound):
        await store.replace_layout_panels(created["id"], [])


# -- the migration ------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_an_old_database_keeps_its_grids_and_its_conversations_are_old(tmp_path):
    path = str(tmp_path / "sessions.db")
    panels = [{"kind": "chat", "ref": {"run_id": "r1"}}]
    conn = sqlite3.connect(path)
    with conn:
        conn.execute(
            "CREATE TABLE monitor_layouts (id TEXT PRIMARY KEY, name TEXT NOT NULL, source TEXT NOT NULL, workspace_key TEXT, "
            "panels TEXT NOT NULL DEFAULT '[]', position INTEGER NOT NULL DEFAULT 0, created_at REAL NOT NULL, "
            "updated_at REAL NOT NULL, revision INTEGER NOT NULL DEFAULT 0)")
        conn.execute("INSERT INTO monitor_layouts VALUES ('automations', 'Mine', 'automations', NULL, ?, 0, 1.0, 2.0, 7)",
                     (json.dumps(panels),))
        conn.execute("CREATE TABLE sessions (session_key TEXT PRIMARY KEY)")
        conn.execute("CREATE TABLE session_was_chat (session_key TEXT PRIMARY KEY)")
        conn.execute("INSERT INTO sessions VALUES ('p::a')")
        conn.executemany("INSERT INTO session_was_chat VALUES (?)", [("p::a",), ("p::b",)])
    conn.close()

    for _boot in range(2):
        store = AutomationStore(db_path=path, clock=lambda: NOW)
        await store.initialize()
        [found] = await store.list_layouts("automations", None)
        dates = await store.terminal_dates(["p::a", "p::b", "p::new"])
        await store.close()

        assert found == {
            "id": "automations", "name": "Mine", "source": "automations", "workspace_key": None, "panels": panels,
            "position": 0, "created_at": 1.0, "updated_at": 2.0, "revision": 7, "kind": "chat_grid", "auto_config": None,
            "removed_keys": [],
        }
        assert dates == {"p::a": 0, "p::b": 0, "p::new": NOW}


# -- over HTTP ----------------------------------------------------------------------------------------------------


class FakePty:
    def __init__(self):
        self.active = True

    def terminate(self):
        self.active = False


@pytest.fixture
def terminals(env, monkeypatch):
    """The live manual terminals, by session key."""
    sessions = {}
    monkeypatch.setattr(env.main.pty_manager, "_sessions", sessions)
    return sessions


def new_grid(env, name="Mine", **body):
    response = env.client.post(GRIDS, json={"source": "dashboard", "name": name, **body})
    assert response.status_code == 201, response.text
    return response.json()["layout"]


def patch_grid(env, layout_id, **body):
    return env.client.patch(f"{GRIDS}/{layout_id}", json=body)


def pin(env, layout_id, *panels):
    return env.client.post(f"{GRIDS}/{layout_id}/pin", json={"panels": list(panels)})


def unpin(env, layout_id, *keys):
    return env.client.post(f"{GRIDS}/{layout_id}/unpin", json={"keys": list(keys)})


def activity(env):
    response = env.client.get("/api/monitor/activity", params={"source": "dashboard"})
    assert response.status_code == 200, response.text
    return response.json()


def shown(env, layout_id):
    found = next(entry for entry in activity(env)["grids"] if entry["id"] == layout_id)
    return found["panel_keys"]


def stored(env):
    return env.sql("SELECT * FROM monitor_layouts ORDER BY id")


def write(env, statement, params=()):
    conn = sqlite3.connect(env.db)
    with conn:
        conn.execute(statement, params)
    conn.close()


def add_run(env, run_id, status="running", created=None, ended=None, agent_kind="claude"):
    created = time.time() if created is None else created
    write(
        env, "INSERT INTO automation_runs (id, automation_id, automation_name, automation_snapshot, status, trigger_source, "
        "project_ref, created_at, queued_at, started_at, ended_at, updated_at) VALUES (?, 1, 'Nightly', ?, ?, 'manual', ?, "
        "?, ?, ?, ?, ?)",
        (run_id, json.dumps({"agent_kind": agent_kind}), status, PROJECT, created, created, created, ended, created),
    )


BOTH = {"origins": ["automations", "projects"]}
RESTART_AUTO = {"origins": {"projects": 0.0, "automations": 0.0}, "workspace_keys": None}


def test_new_items_enter_the_right_grid_and_reading_writes_no_grid(env, terminals):
    runs = new_grid(env, "Runs", auto={"origins": ["automations"]})
    projects = new_grid(env, "Projects", auto={"origins": ["projects"]})
    manual = new_grid(env, "Manual")
    waiting = new_grid(env, "Waiting", kind="waiting")
    before = stored(env)

    chat = env.create()
    add_run(env, "r1")
    terminals[f"{PROJECT}::codex"] = FakePty()
    body = activity(env)

    assert body["grids"] == [
        {"id": runs["id"], "panel_keys": ["r1"], "overflow_keys": []},
        {"id": projects["id"], "panel_keys": [chat, f"{PROJECT}::codex"], "overflow_keys": []},
        {"id": manual["id"], "panel_keys": [], "overflow_keys": []},
    ]
    assert waiting["kind"] == "waiting" and stored(env) == before
    rows = {row["id"]: row for row in body["rows"]}
    assert set(rows) == {"r1", chat, f"{PROJECT}::codex"} and len(body["rows"]) == 3
    assert [rows[key]["kind"] for key in ("r1", chat, f"{PROJECT}::codex")] == ["run", "chat", "process"]
    assert rows[f"{PROJECT}::codex"]["started_at"] > 0
    automations = env.client.get("/api/monitor/activity", params={"source": "automations"}).json()["rows"]
    assert automations == [rows["r1"]]


def test_a_removed_item_stays_out_after_a_restart_with_new_activity(env, terminals):
    layout = new_grid(env, auto=BOTH)
    chat, terminal = env.create(), f"{PROJECT}::codex"
    add_run(env, "r1")
    terminals[terminal] = FakePty()
    assert set(shown(env, layout["id"])) == {chat, terminal, "r1"}

    removed = unpin(env, layout["id"], chat, terminal, "r1").json()["layout"]
    assert removed["removed_keys"] == [chat, terminal, "r1"] and removed["revision"] == layout["revision"] + 1

    store = env.main.automation_store
    env.client.portal.call(store.close)
    env.client.portal.call(store.initialize)
    write(env, "UPDATE chat_sessions SET updated_at = ? WHERE session_key = ?", (time.time() + 60, chat))
    terminals[terminal] = FakePty()

    assert shown(env, layout["id"]) == []


def test_a_full_grid_sends_its_ended_run_to_the_tray_with_its_row(env):
    now = time.time()
    add_run(env, "ended", status="succeeded", created=now - 50, ended=now - 10)
    layout = new_grid(env, auto={"origins": {"automations": 0.0}}, panels=[{"kind": "chat", "ref": {"run_id": "ended"}}])
    assert shown(env, layout["id"]) == ["ended"]

    active = [f"r{n:02}" for n in range(12)]
    for n, run_id in enumerate(active):
        add_run(env, run_id, created=now + n)
    body = activity(env)

    assert body["grids"] == [{"id": layout["id"], "panel_keys": active, "overflow_keys": ["ended"]}]
    assert {row["id"] for row in body["rows"]} == {"ended", *active}
    [found] = env.client.get(GRIDS, params={"source": "dashboard"}).json()["layouts"]
    assert found == layout  # still pinned and with the same revision: it only gave its seat up


def test_an_old_chat_resumed_neither_enters_nor_reorders(env, terminals):
    old = env.create()
    write(env, "UPDATE chat_sessions SET created_at = 5.0 WHERE session_key = ?", (old,))
    first, second = env.create(), env.create()
    layout = new_grid(env, auto={"origins": {"projects": 10.0}})
    before = shown(env, layout["id"])

    write(env, "UPDATE chat_sessions SET updated_at = ? WHERE session_key IN (?, ?)", (time.time() + 60, old, first))

    assert sorted(before) == sorted([first, second]) and shown(env, layout["id"]) == before


@pytest.mark.parametrize("hidden_at", [None, 50.0])
def test_an_automation_chat_moved_to_the_terminal_is_not_a_project_chat(env, terminals, hidden_at):
    key = env.create()
    write(env, "UPDATE chat_sessions SET origin = 'automation', automation_run_id = 'r', status = 'switched_to_pty', "
          "hidden_at = ? WHERE session_key = ?", (hidden_at, key))
    terminals[key] = FakePty()
    layout = new_grid(env, auto=RESTART_AUTO)

    assert shown(env, layout["id"]) == []
    pin(env, layout["id"], {"kind": "chat", "ref": {"chat_session_key": key}})
    assert shown(env, layout["id"]) == [key]  # pinned by hand it shows, hidden or not


def create_live(env):
    """A chat whose process is up. It starts in the background: a close that lands before it does nothing, and the chat
    comes to life afterwards."""
    key = env.create()
    wait_until(lambda: env.session(key)["live_status"])
    return key


def close_chat(env, key):
    assert env.client.post(f"/api/chat/sessions/{key}/close").status_code < 300
    wait_until(lambda: env.session(key)["live_status"] is None)


def test_turning_an_origin_on_pins_what_is_open_and_keeps_its_date(env, terminals):
    opened, switched = create_live(env), create_live(env)
    write(env, "UPDATE chat_sessions SET created_at = created_at - 100")
    write(env, "UPDATE chat_sessions SET created_at = created_at - 100 WHERE session_key = ?", (opened,))
    close_chat(env, switched)
    terminals[switched] = FakePty()
    idle = create_live(env)
    close_chat(env, idle)
    write(env, "UPDATE chat_sessions SET created_at = created_at - 100 WHERE session_key = ?", (idle,))
    add_run(env, "r1", created=time.time() - 50)
    layout = new_grid(env)

    on = patch_grid(env, layout["id"], auto={"origins": ["projects"]}).json()["layout"]
    both = patch_grid(env, layout["id"], name="Both", auto=BOTH).json()["layout"]
    same = patch_grid(env, layout["id"], auto=BOTH).json()["layout"]
    off = patch_grid(env, layout["id"], auto=None).json()["layout"]

    assert [panel["ref"] for panel in on["panels"]] == [{"chat_session_key": switched}, {"chat_session_key": opened}]
    assert both["panels"][-1] == {"kind": "chat", "ref": {"run_id": "r1"}} and both["name"] == "Both"
    assert both["auto"]["origins"]["projects"] == on["auto"]["origins"]["projects"]
    assert [row["revision"] for row in (on, both, same, off)] == [2, 3, 3, 4]
    assert off["auto"] is None and off["panels"] == both["panels"]


def test_a_chat_the_migration_marked_as_old_keeps_its_own_date(env, terminals):
    chats = [create_live(env) for _ in range(3)]
    for n, key in enumerate(chats):
        write(env, "UPDATE chat_sessions SET created_at = ? WHERE session_key = ?", ((50.0, 90.0, 70.0)[n], key))
        write(env, "INSERT INTO dashboard_terminals VALUES (?, 0)", (key,))

    seeded = new_grid(env, auto={"origins": ["projects"]})["panels"]

    assert [panel["ref"]["chat_session_key"] for panel in seeded] == [chats[1], chats[2], chats[0]]


def test_the_undo_of_a_delete_restores_the_whole_grid(env, terminals):
    layout = new_grid(env, auto=BOTH, panels=[{"kind": "process", "ref": {"pty_session_key": "p::x"}}])
    unpin(env, layout["id"], "gone")
    refused = env.client.delete(f"{GRIDS}/{layout['id']}", params={"revision": 1})
    deleted = env.client.delete(f"{GRIDS}/{layout['id']}", params={"revision": 2}).json()
    env.create()  # open now, but an explicit date never seeds

    assert refused.json()["code"] == "layout_conflict" and deleted["layouts"] == []
    assert env.client.get(GRIDS, params={"source": "dashboard"}).json()["layouts"] == []
    assert activity(env)["grids"] == []
    fields = ("kind", "auto", "panels", "removed_keys")
    restored = new_grid(env, **{name: deleted["layout"][name] for name in fields})
    assert {name: restored[name] for name in fields} == {name: deleted["layout"][name] for name in fields}


def test_unpin_and_pin_work_with_a_key_that_is_not_stored(env, terminals):
    layout = new_grid(env, auto=BOTH)
    key = env.create()

    removed = unpin(env, layout["id"], key).json()["layout"]
    again = unpin(env, layout["id"], key).json()["layout"]
    back = pin(env, layout["id"], {"kind": "chat", "ref": {"chat_session_key": key}}).json()["layout"]

    assert (removed["panels"], removed["removed_keys"]) == ([], [key]) and again["revision"] == removed["revision"]
    assert back["removed_keys"] == [] and shown(env, layout["id"]) == [key]


def test_a_manual_grid_remembers_what_is_unpinned(env):
    layout = new_grid(env, auto=RESTART_AUTO, removed_keys=["x"], panels=[{"kind": "chat", "ref": {"run_id": "r"}}])
    patch_grid(env, layout["id"], auto={"origins": []})

    after = unpin(env, layout["id"], "r", "y").json()["layout"]

    assert after["auto"] is None and after["panels"] == [] and after["removed_keys"] == ["x", "r", "y"]


def test_what_was_taken_out_of_a_manual_grid_stays_out_once_an_origin_is_turned_on(env, terminals):
    key = create_live(env)
    layout = new_grid(env, panels=[{"kind": "chat", "ref": {"chat_session_key": key}}])
    unpin(env, layout["id"], key)

    patch_grid(env, layout["id"], auto={"origins": ["projects"]})

    assert shown(env, layout["id"]) == []


def test_a_pinned_terminal_shows_while_its_conversation_exists(env, terminals):
    key = f"{PROJECT}::codex"
    write(env, "INSERT INTO sessions (session_key, claude_session_id) VALUES (?, 'id')", (key,))
    panels = [{"kind": "process", "ref": {"pty_session_key": item}} for item in (key, "p::unknown")]
    layout = new_grid(env, panels=panels)

    body = activity(env)

    assert body["grids"][0]["panel_keys"] == [key]
    assert [(row["id"], row["status"]) for row in body["rows"]] == [(key, "stopped")]
    assert env.client.get(GRIDS, params={"source": "dashboard"}).json()["layouts"][0]["panels"] == panels
    assert layout["revision"] == 1


def test_ending_a_session_lets_a_new_chat_with_the_same_key_enter(env, terminals):
    key = f"{PROJECT}::claude"
    write(env, "INSERT INTO sessions (session_key, claude_session_id) VALUES (?, 'id')", (key,))
    layout = new_grid(env, auto=BOTH)
    terminals[key] = FakePty()
    assert shown(env, layout["id"]) == [key]
    unpin(env, layout["id"], key)

    assert env.client.post(f"/api/sessions/{key}/terminate").status_code == 200

    [found] = env.client.get(GRIDS, params={"source": "dashboard"}).json()["layouts"]
    assert (found["removed_keys"], found["revision"]) == ([], 2)
    assert env.sql("SELECT * FROM dashboard_terminals") == []
    terminals[key] = FakePty()
    assert shown(env, layout["id"]) == [key]


def test_the_retention_purge_forgets_the_chat(env):
    layout = new_grid(env, auto=BOTH, removed_keys=["p::old", "other"])

    env.client.portal.call(env.main._purge_automation_chat, "p::old")

    [found] = env.client.get(GRIDS, params={"source": "dashboard"}).json()["layouts"]
    assert found["removed_keys"] == ["other"] and found["revision"] == layout["revision"]


def test_opening_a_terminal_notes_its_date_once(env):
    key = f"{PROJECT}::claude"
    with patch.object(env.main.pty_manager, "spawn", return_value=FakePty()):
        env.client.portal.call(env.main._ensure_pty, key, PROJECT, "claude")
    [(noted, first)] = env.sql("SELECT * FROM dashboard_terminals")
    with patch.object(env.main.pty_manager, "get", return_value=FakePty()):
        env.client.portal.call(env.main._ensure_pty, key, PROJECT, "claude")

    assert noted == key and time.time() - first < 60
    assert env.sql("SELECT * FROM dashboard_terminals") == [(key, first)]


def test_a_failure_to_note_or_forget_never_reaches_the_caller(env, capsys):
    store = env.main.automation_store
    with patch.object(store, "note_terminal", side_effect=sqlite3.OperationalError("locked")), \
            patch.object(store, "forget_conversation", side_effect=sqlite3.OperationalError("locked")):
        env.client.portal.call(env.main._note_on_dashboard, "k")
        env.client.portal.call(env.main._forget_on_dashboard, "k")

    assert capsys.readouterr().out.count("AVISO") == 2


@pytest.mark.parametrize("body,code", [
    ({"auto": {"origins": ["everything"]}}, "validation_error"),
    ({"auto": {"origins": {"projects": -1}}}, "validation_error"),
    ({"auto": {"origins": {"projects": True}}}, "validation_error"),
    ({"auto": {"origins": ["projects"], "workspace_keys": [""]}}, "validation_error"),
    ({"auto": {}}, "validation_error"),
    ({"kind": "clock"}, "validation_error"),
    ({"kind": "waiting", "auto": BOTH}, "validation_error"),
    ({"kind": "waiting", "removed_keys": ["x"]}, "validation_error"),
    ({"removed_keys": [""]}, "panel_invalid"),
    ({"workspace_key": "x"}, "layout_scope_invalid"),
    ({"panels": [{"kind": "process", "ref": {"run_id": "r"}}]}, "panel_invalid"),
    ({"panels": [{"kind": "chat", "ref": {"pty_session_key": "k"}}]}, "panel_invalid"),
])
def test_refusals_of_a_new_widget(env, body, code):
    response = env.client.post(GRIDS, json={"source": "dashboard", "name": "ok", **body})

    assert (response.status_code, response.json()["code"]) == (422, code) and stored(env) == []


@pytest.mark.parametrize("since", ["NaN", "Infinity", "1e999", "1" + "0" * 400])
def test_a_date_that_is_not_a_finite_number_is_refused(env, since):
    text = '{"source": "dashboard", "name": "ok", "auto": {"origins": {"projects": %s}}}' % since

    response = env.client.post(GRIDS, content=text, headers={"content-type": "application/json"})

    assert (response.status_code, response.json()["code"]) == (422, "validation_error")


@pytest.mark.parametrize("field", [r'"auto": {"origins": ["projects"], "workspace_keys": ["\ud800"]}', r'"removed_keys": ["\ud800"]'])
def test_a_key_with_a_lone_surrogate_is_refused(env, field):
    text = '{"source": "dashboard", "name": "ok", %s}' % field

    response = env.client.post(GRIDS, content=text, headers={"content-type": "application/json"})

    assert response.status_code == 422 and stored(env) == []


def test_a_waiting_widget_is_renamed_and_takes_nothing_else(env):
    widget = new_grid(env, kind="waiting", auto=None, panels=[], removed_keys=[])

    assert patch_grid(env, widget["id"], name="Me").json()["layout"]["name"] == "Me"
    assert patch_grid(env, widget["id"], auto=BOTH).json()["code"] == "validation_error"
    assert pin(env, widget["id"], {"kind": "chat", "ref": {"run_id": "r"}}).json()["code"] == "panel_invalid"
    assert unpin(env, widget["id"], "r").json()["code"] == "panel_invalid"


def test_the_other_scopes_keep_their_shape_and_refuse_the_new_fields(env):
    process = {"kind": "process", "ref": {"pty_session_key": "k"}}
    grid_of_runs = env.client.post(GRIDS, json={"source": "automations", "name": "B"}).json()["layout"]

    for field, value in (("kind", "chat_grid"), ("auto", None), ("removed_keys", [])):
        refused = env.client.post(GRIDS, json={"source": "automations", "name": "C", field: value})
        assert (refused.status_code, refused.json()["code"], refused.json()["field"]) == (422, "validation_error", field)
    assert patch_grid(env, grid_of_runs["id"], auto=None).json()["code"] == "validation_error"
    assert patch_grid(env, "automations", name="ok", auto=BOTH).json()["code"] == "validation_error"
    assert pin(env, grid_of_runs["id"], process).json()["code"] == "panel_invalid"
    created = env.client.post(GRIDS, json={"source": "project", "workspace_key": "w", "name": "C", "panels": [process]})
    legacy = env.client.put("/api/monitor/layouts/automations", json={"panels": [process]})
    assert created.json()["code"] == legacy.json()["code"] == "panel_invalid"
    assert set(grid_of_runs) == {
        "id", "name", "source", "workspace_key", "position", "revision", "persisted", "panels", "updated_at"}
    dashboard = new_grid(env)
    assert set(dashboard) == {*grid_of_runs, "kind", "auto", "removed_keys"}
    put = env.client.put(f"/api/monitor/layouts/{dashboard['id']}", json={"panels": []})
    assert (put.status_code, put.json()["code"]) == (404, "layout_not_found")
