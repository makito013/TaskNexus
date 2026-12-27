"""QA attacks on the automatic grids of the Dashboard: a real restart of the app, terminals that change engine, seeding,
boundaries and deterministic interleavings. Complements `test_dashboard_grids.py`."""
from __future__ import annotations

import asyncio
import importlib
import sqlite3
import time
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.automation.dashboard_grid import compute_grid
from app.chat.availability import SdkStatus
from tests.test_chat_endpoints import (  # noqa: F401  (env is a fixture)
    OTHER_UUID, PROJECT, Env, FakeChatEngine, StubResolver, _boot, env,
)
from tests.test_dashboard_grids import (  # noqa: F401  (terminals is a fixture)
    BOTH, GRIDS, HOUR, NOW, FakePty, activity, add_run, chat_item, create_live, grid, new_grid, patch_grid, pin, pinned, run_item, shown,
    stored, terminals, unpin, write,
)


def seed_pty_conversation(env, key, first_seen_at=None):
    write(env, "INSERT OR REPLACE INTO sessions (session_key, claude_session_id) VALUES (?, ?)", (key, OTHER_UUID))
    if first_seen_at is not None:
        write(env, "INSERT OR REPLACE INTO dashboard_terminals VALUES (?, ?)", (key, first_seen_at))


def switch_to_chat(env, key, live):
    async def evict(found):
        live.pop(found, None)

    env.main.chat_service.pty_evict = evict
    env.main.chat_service.history_reader = lambda sid, cwd: []
    response = env.client.post(f"/api/chat/sessions/{key}/switch-engine", json={"engine": "chat", "confirm": True})
    assert response.status_code == 200, response.text


# -- a real restart -------------------------------------------------------------------------------------------------


def test_removed_items_stay_out_after_the_app_really_restarts(tmp_path, monkeypatch):
    live: dict = {}
    terminal = f"{PROJECT}::claude"

    def boot(main_mod):
        service = main_mod.chat_service
        engine, resolver = FakeChatEngine(), StubResolver()
        service.engine_factory = lambda: engine
        service.cli_resolver = resolver
        service.sdk_status = lambda: SdkStatus(True, "0.1.69", None)
        return engine, resolver

    with _boot(tmp_path, monkeypatch):
        import app.main as main_mod

        importlib.reload(main_mod)
        with TestClient(main_mod.app) as client:
            monkeypatch.setattr(main_mod.pty_manager, "_sessions", live)
            env = Env(client, main_mod, *boot(main_mod)[:1], tmp_path, StubResolver())
            env.add_agent(id="claude", default=True)
            layout = new_grid(env, auto=BOTH)
            chat = env.create()
            add_run(env, "r1")
            with patch.object(main_mod.pty_manager, "spawn", return_value=FakePty()):
                client.portal.call(main_mod._ensure_pty, terminal, PROJECT, "claude")
            live[terminal] = FakePty()
            assert set(shown(env, layout["id"])) == {chat, terminal, "r1"}
            assert unpin(env, layout["id"], chat, terminal, "r1").status_code == 200
            before = stored(env)

        live.clear()
        importlib.reload(main_mod)
        with TestClient(main_mod.app) as client:
            monkeypatch.setattr(main_mod.pty_manager, "_sessions", live)
            env = Env(client, main_mod, *boot(main_mod)[:1], tmp_path, StubResolver())
            assert shown(env, layout["id"]) == []  # the terminal is not there yet: nothing may be pruned for it
            with patch.object(main_mod.pty_manager, "spawn", return_value=FakePty()):
                client.portal.call(main_mod._ensure_pty, terminal, PROJECT, "claude")
            live[terminal] = FakePty()
            write(env, "UPDATE chat_sessions SET updated_at = ?", (time.time() + 60,))

            assert shown(env, layout["id"]) == []
            assert stored(env) == before


def test_conversations_known_before_the_upgrade_are_old_after_a_real_boot(tmp_path, monkeypatch):
    key = f"{PROJECT}::claude"
    with _boot(tmp_path, monkeypatch):
        import app.main as main_mod

        importlib.reload(main_mod)
        with TestClient(main_mod.app):
            pass
        conn = sqlite3.connect(tmp_path / "sessions.db")
        with conn:
            conn.execute("DROP TABLE dashboard_terminals")
            conn.execute("INSERT INTO sessions (session_key, claude_session_id) VALUES (?, 'id')", (key,))
        conn.close()

        importlib.reload(main_mod)
        with TestClient(main_mod.app) as client:
            env = Env(client, main_mod, FakeChatEngine(), tmp_path, StubResolver())

            assert env.sql("SELECT * FROM dashboard_terminals") == [(key, 0.0)]


# -- a terminal that goes to the chat -------------------------------------------------------------------------------


def test_an_old_terminal_switched_to_chat_does_not_enter_as_a_new_one(env, terminals):
    key = f"{PROJECT}::claude"
    seed_pty_conversation(env, key, first_seen_at=0)
    layout = new_grid(env, auto={"origins": ["projects"]})
    terminals[key] = FakePty()
    assert shown(env, layout["id"]) == []

    switch_to_chat(env, key, terminals)

    assert shown(env, layout["id"]) == []


def test_a_seated_terminal_switched_to_chat_keeps_its_seat_and_position(env, terminals):
    key = f"{PROJECT}::claude"
    seed_pty_conversation(env, key, first_seen_at=time.time() - 100)
    terminals[key] = FakePty()
    # One at a time: a create during the start of another may find the database locked.
    chats = [create_live(env) for _ in range(12)]
    layout = new_grid(env, auto={"origins": {"projects": 0.0}})
    before = shown(env, layout["id"])
    assert before == [key, *chats[:11]]

    switch_to_chat(env, key, terminals)

    assert shown(env, layout["id"]) == before


def test_a_terminal_that_was_a_chat_twice_keeps_its_place_and_its_row_date(env, terminals):
    key = f"{PROJECT}::claude"
    seed_pty_conversation(env, key, first_seen_at=time.time() - 100)
    terminals[key] = FakePty()
    chat = env.create()
    layout = new_grid(env, auto={"origins": {"projects": 0.0}})

    switch_to_chat(env, key, terminals)
    created_at = env.session(key)["created_at"]
    assert env.client.post(f"/api/chat/sessions/{key}/switch-engine", json={"engine": "pty"}).status_code == 200
    env.client.portal.call(env.main._note_on_dashboard, key)
    terminals[key] = FakePty()
    assert shown(env, layout["id"]) == [key, chat]
    switch_to_chat(env, key, terminals)

    body = env.client.get("/api/monitor/activity", params={"source": "dashboard"}).json()
    assert body["grids"][0]["panel_keys"] == [key, chat]
    assert {row["id"]: row["started_at"] for row in body["rows"]}[key] == created_at  # only the order uses the older date


def test_a_removed_terminal_switched_to_chat_stays_out(env, terminals):
    key = f"{PROJECT}::claude"
    seed_pty_conversation(env, key)
    layout = new_grid(env, auto={"origins": {"projects": 0.0}})
    terminals[key] = FakePty()
    assert shown(env, layout["id"]) == [key]
    unpin(env, layout["id"], key)

    switch_to_chat(env, key, terminals)

    assert shown(env, layout["id"]) == []


def test_a_chat_sent_to_the_terminal_and_back_keeps_its_place(env, terminals):
    chats = [create_live(env) for _ in range(3)]
    layout = new_grid(env, auto={"origins": {"projects": 0.0}})
    write(env, "UPDATE chat_sessions SET status = 'stopped'")
    env.client.post(f"/api/chat/sessions/{chats[0]}/switch-engine", json={"engine": "pty"})
    time.sleep(0.02)
    env.client.portal.call(env.main._note_on_dashboard, chats[0])

    switch_to_chat(env, chats[0], terminals)

    assert shown(env, layout["id"]) == chats


# -- seeding a grid full of ended runs ------------------------------------------------------------------------------


def _grid_full_of_pinned_ended_runs(env):
    now = time.time()
    runs = [f"e{n:02}" for n in range(12)]
    for n, run_id in enumerate(runs):
        add_run(env, run_id, status="succeeded", created=now - 100 + n, ended=now - 50 + n)
    return new_grid(env, panels=[{"kind": "chat", "ref": {"run_id": run_id}} for run_id in runs])


@pytest.mark.parametrize("origins", [["projects"], ["projects", "automations"]])
def test_turning_an_origin_on_seeds_an_open_chat_into_a_grid_with_12_stored_ended_runs(env, terminals, origins):
    """A pinned ended run gives its seat up and waits in the tray: it is never erased from the stored panels."""
    layout = _grid_full_of_pinned_ended_runs(env)
    chat = env.create()
    terminals[chat] = FakePty()  # open for sure
    time.sleep(0.05)  # the Windows clock is coarse: keep the chat strictly before `since`

    found = patch_grid(env, layout["id"], auto={"origins": origins}).json()["layout"]

    assert found["revision"] == layout["revision"] + 1 and found["removed_keys"] == []
    assert found["panels"] == [*layout["panels"], {"kind": "chat", "ref": {"chat_session_key": chat}}]
    assert activity(env)["grids"] == [
        {"id": layout["id"], "panel_keys": [*(f"e{n:02}" for n in range(1, 12)), chat], "overflow_keys": ["e00"]}]


def test_a_chat_created_after_the_origin_is_on_enters_a_grid_full_of_ended_runs(env, terminals):
    layout = _grid_full_of_pinned_ended_runs(env)
    patch_grid(env, layout["id"], auto={"origins": ["projects"]})

    chat = env.create()

    keys = shown(env, layout["id"])
    assert chat in keys and "e00" not in keys and len(keys) == 12


def run_panel(run_id, kind="chat"):
    return {"kind": kind, "ref": {"run_id": run_id}}


def refusal(response):
    return response.status_code, response.json().get("code")


@pytest.mark.parametrize("kind,agent_kind,cap", [("chat", "claude", 12), ("terminal", "codex", 6)])
def test_the_undo_of_an_unpin_works_in_a_grid_full_of_pinned_ended_runs(env, kind, agent_kind, cap):
    now = time.time()
    ended = [f"e{n:02}" for n in range(cap)]
    for n, run_id in enumerate(ended):
        add_run(env, run_id, status="succeeded", created=now - 100 + n, ended=now - 50 + n, agent_kind=agent_kind)
    layout = new_grid(env, auto={"origins": {"automations": now - 10}}, panels=[run_panel(key, kind) for key in ended])
    add_run(env, "new", created=now, agent_kind=agent_kind)
    before = activity(env)["grids"]
    assert before == [{"id": layout["id"], "panel_keys": [*ended[1:], "new"], "overflow_keys": ["e00"]}]
    assert unpin(env, layout["id"], "new").json()["layout"]["removed_keys"] == ["new"]

    back = pin(env, layout["id"], run_panel("new", kind))

    assert back.status_code == 200 and back.json()["layout"]["removed_keys"] == []
    assert activity(env)["grids"] == before


def test_the_undos_restore_more_stored_panels_than_the_caps(env):
    now = time.time()
    ended = [run_panel(f"t{n}", "terminal") for n in range(7)]
    active = [run_panel(f"a{n:02}") for n in range(12)]
    for n in range(7):
        add_run(env, f"t{n}", status="failed", created=now - 100 + n, ended=now - 50 + n, agent_kind="codex")
    for n in range(12):
        add_run(env, f"a{n:02}", created=now - 20 + n)
    layout = new_grid(env, auto={"origins": {"automations": 0.0}}, panels=[*active, *ended])
    new_grid(env, "Other")
    shown_before = activity(env)["grids"][0]

    unpin(env, layout["id"], *(panel["ref"]["run_id"] for panel in ended))
    pinned_again = pin(env, layout["id"], *ended).json()["layout"]
    deleted = env.client.delete(f"{GRIDS}/{layout['id']}", params={"revision": pinned_again["revision"]}).json()["layout"]
    fields = ("kind", "auto", "panels", "removed_keys")
    restored = new_grid(env, index=0, **{name: deleted[name] for name in fields})

    assert pinned_again["panels"] == layout["panels"] and pinned_again["removed_keys"] == []
    assert restored["position"] == 0 and {name: restored[name] for name in fields} == {name: layout[name] for name in fields}
    assert activity(env)["grids"][0] == {**shown_before, "id": restored["id"]}
    assert len(shown_before["panel_keys"]) == 12 and len(shown_before["overflow_keys"]) == 7


def test_the_caps_still_hold_for_what_has_not_ended(env):
    for n in range(7):
        add_run(env, f"t{n}", agent_kind="codex")
    terminals_full = [run_panel(f"t{n}", "terminal") for n in range(6)]
    chats = [{"kind": "chat", "ref": {"chat_session_key": f"c{n:02}"}} for n in range(13)]
    full, six = new_grid(env, panels=chats[:12]), new_grid(env, "Six", panels=terminals_full)
    before = stored(env)

    assert refusal(pin(env, full["id"], chats[12])) == (422, "too_many_panels")
    assert refusal(pin(env, six["id"], run_panel("t6", "terminal"))) == (422, "too_many_terminal_panels")
    for panels, code in ((chats, "too_many_panels"), ([*terminals_full, run_panel("t6", "terminal")], "too_many_terminal_panels")):
        response = env.client.post(GRIDS, json={"source": "dashboard", "name": "No", "panels": panels})
        assert refusal(response) == (422, code)
    assert stored(env) == before


def test_an_ended_run_still_counts_in_the_other_scopes(env):
    for n in range(13):
        add_run(env, f"e{n:02}", status="succeeded", ended=time.time())
    panels = [run_panel(f"e{n:02}") for n in range(13)]
    created = env.client.post(GRIDS, json={"source": "automations", "name": "B", "panels": panels[:12]}).json()["layout"]

    assert refusal(pin(env, created["id"], panels[12])) == (422, "too_many_panels")


def test_the_dashboard_holds_at_most_8_grids(env):
    for n in range(8):
        new_grid(env, f"G{n}")

    response = env.client.post(GRIDS, json={"source": "dashboard", "name": "G9"})

    assert response.json()["code"] == "too_many_layouts"


def test_the_workspace_filter_is_stored_and_applied(env):
    chat = env.create()
    here = env.main.automation_service._scope_of(PROJECT)
    layout = new_grid(env, auto={"origins": {"projects": 0.0}, "workspace_keys": ["elsewhere"]})
    assert shown(env, layout["id"]) == []

    patch_grid(env, layout["id"], auto={"origins": ["projects"], "workspace_keys": [here]})

    assert shown(env, layout["id"]) == [chat]


# -- failures -------------------------------------------------------------------------------------------------------


def test_a_failure_to_store_the_date_of_a_terminal_does_not_fail_the_read(env, terminals):
    key = f"{PROJECT}::codex"
    layout = new_grid(env, auto={"origins": {"projects": 0.0}})
    terminals[key] = FakePty()

    with patch.object(env.main.automation_store._conn, "executemany", side_effect=sqlite3.OperationalError("locked")):
        assert shown(env, layout["id"]) == [key]
        assert env.sql("SELECT * FROM dashboard_terminals") == []

    assert shown(env, layout["id"]) == [key]
    assert [row[0] for row in env.sql("SELECT * FROM dashboard_terminals")] == [key]


def test_a_later_cleanup_that_fails_does_not_leave_the_key_removed(env, terminals):
    key = f"{PROJECT}::claude"
    seed_pty_conversation(env, key)
    layout = new_grid(env, auto=BOTH)
    unpin(env, layout["id"], key)

    with patch.object(env.main.task_store, "clear_for_session", side_effect=sqlite3.OperationalError("disk")):
        with pytest.raises(sqlite3.OperationalError):
            env.client.portal.call(env.main.terminate_session, key)

    [found] = env.client.get(GRIDS, params={"source": "dashboard"}).json()["layouts"]
    assert found["removed_keys"] == []


# -- boundaries -----------------------------------------------------------------------------------------------------


def test_the_tray_keeps_a_run_ended_exactly_48_hours_ago():
    edge = run_item("edge", 1, ended=NOW - 48 * HOUR)
    past = run_item("past", 2, ended=NOW - 48 * HOUR - 0.001)
    active = [run_item(f"a{n:02}", 10 + n) for n in range(12)]
    items = {item.key: item for item in (edge, past, *active)}

    assert compute_grid(grid(origins={"automations": 0.0}), items, NOW)[1] == ["edge"]


def test_runs_ended_at_the_same_instant_leave_in_key_order():
    tied = [run_item(key, 1, ended=NOW - 5) for key in ("b", "a")]
    active = [run_item(f"x{n:02}", 10 + n) for n in range(11)]
    items = {item.key: item for item in (*tied, *active)}

    panels, overflow = compute_grid(grid(origins={"automations": 0.0}), items, NOW)

    assert overflow == ["a"] and panels[0] == "b"


def test_the_terminal_cap_counts_pinned_and_automatic_together():
    kept = [run_item(f"p{n}", 50 + n, kind="terminal") for n in range(4)]
    auto = [run_item(f"t{n}", 10 + n, kind="terminal") for n in range(3)]
    items = {item.key: item for item in (*kept, *auto)}

    panels, overflow = compute_grid(grid([pinned(i) for i in kept], {"automations": 0.0}), items, NOW)

    assert panels == ["p0", "p1", "p2", "p3", "t0", "t1"] and overflow == ["t2"]


def test_an_empty_workspace_filter_brings_no_project_chat():
    chat = chat_item("c", 1, workspace_key="w")

    assert compute_grid(grid(origins={"projects": 0.0}, workspace_keys=[]), {"c": chat}, NOW) == ([], [])


def test_the_date_of_an_origin_is_kept_while_on_and_renewed_after_off(env):
    layout = new_grid(env)

    def origins(**body):
        return patch_grid(env, layout["id"], **body).json()["layout"]["auto"]

    first = origins(auto={"origins": ["projects"]})["origins"]["projects"]
    time.sleep(0.02)
    both = origins(auto=BOTH)["origins"]
    origins(auto=None)
    time.sleep(0.02)
    again = origins(auto={"origins": ["projects"]})["origins"]["projects"]

    assert both["projects"] == first < both["automations"] and again > both["automations"]


# -- interleavings --------------------------------------------------------------------------------------------------


def test_an_unpin_landing_while_an_origin_is_turned_on_is_not_undone(env, terminals):
    chat = env.create()
    layout = new_grid(env, auto={"origins": {"automations": 0.0}})
    store = env.main.automation_store
    original = store.update_layout

    async def unpin_first(layout_id, change):
        await store.unpin_panels(layout_id, [chat])
        return await original(layout_id, change)

    with patch.object(store, "update_layout", unpin_first):
        found = patch_grid(env, layout["id"], auto=BOTH).json()["layout"]

    assert found["panels"] == [] and found["removed_keys"] == [chat] and shown(env, layout["id"]) == []


def test_two_simultaneous_turns_on_keep_one_date_and_no_duplicate_panel(env, terminals):
    terminals[env.create()] = FakePty()  # open for sure
    layout = new_grid(env)
    service = env.main.automation_service

    async def twice():
        body = {"auto": {"origins": ["projects"]}}
        return await asyncio.gather(service.update_grid(layout["id"], body), service.update_grid(layout["id"], body))

    results = env.client.portal.call(twice)

    final = max((result["layout"] for result in results), key=lambda row: row["revision"])
    assert final["revision"] == 2 and len(final["panels"]) == 1
    assert len({result["layout"]["auto"]["origins"]["projects"] for result in results}) == 1


def test_a_chat_created_while_the_open_ones_are_read_shows_exactly_once(env, terminals):
    layout = new_grid(env)
    service = env.main.automation_service
    original = service._list_chat_sessions

    async def create_first():
        await env.main.chat_store.create_chat_session(
            {"session_key": f"{PROJECT}::claude::during", "project_ref": PROJECT, "agent_id": "claude", "cwd": "."},
        )
        return await original()

    with patch.object(service, "_list_chat_sessions", create_first):
        patch_grid(env, layout["id"], auto={"origins": ["projects"]})

    assert shown(env, layout["id"]) == [f"{PROJECT}::claude::during"]


def test_a_read_crossing_a_termination_does_not_keep_the_date_of_the_dead_terminal(env, terminals):
    key = f"{PROJECT}::claude"
    new_grid(env, auto=BOTH)
    terminals[key] = FakePty()
    service = env.main.automation_service
    original = service._list_pty_processes

    async def terminate_right_after_listing():
        found = await original()
        terminals.pop(key)
        await env.main.automation_store.forget_conversation(key)
        return found

    with patch.object(service, "_list_pty_processes", terminate_right_after_listing):
        env.client.get("/api/monitor/activity", params={"source": "dashboard"})

    time.sleep(0.02)
    later = new_grid(env, "Later", auto={"origins": ["projects"]})
    time.sleep(0.02)
    env.client.portal.call(env.main._note_on_dashboard, key)  # a new terminal reuses the key
    terminals[key] = FakePty()
    assert shown(env, later["id"]) == [key]
