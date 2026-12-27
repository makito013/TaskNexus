"""The writes of the extras of a chat grid of the Dashboard: the swap of the tray, adding over the caps and the read of
the candidates."""
from __future__ import annotations

import json
import time

from tests.test_chat_endpoints import env  # noqa: F401  (env is a fixture)
from tests.test_dashboard_grids import (
    PROJECT, FakePty, GRIDS, activity, add_run, create_live, new_grid, pin, stored, terminals, unpin, write,  # noqa: F401  (terminals is a fixture)
)

AUTOMATIONS = {"origins": ["automations"]}


def chat(n):
    return {"kind": "chat", "ref": {"run_id": f"r{n:02}"}}


def swap(env, layout_id, incoming, outgoing):
    return env.client.post(f"{GRIDS}/{layout_id}/swap", json={"in": incoming, "out": outgoing})


def add(env, layout_id, *panels):
    return env.client.post(f"{GRIDS}/{layout_id}/pin", json={"panels": list(panels), "overflow": True})


def full_auto_grid(env, count=13):
    grid = new_grid(env, auto=AUTOMATIONS)
    for n in range(count):
        add_run(env, f"r{n:02}", created=env_now() + n)
    return grid


def grid_of(env, layout_id):
    """The panels and the tray of one grid, as the activity read computes them."""
    return next(entry for entry in activity(env)["grids"] if entry["id"] == layout_id)


def env_now():
    return time.time()


def test_the_swap_gives_the_seat_to_the_waiting_one_without_removing_the_other(env):
    grid = full_auto_grid(env)
    before = grid_of(env, grid["id"])
    assert before["overflow_keys"] == ["r12"]

    response = swap(env, grid["id"], "r12", "r03")

    assert response.status_code == 200, response.text
    after = grid_of(env, grid["id"])
    assert after["panel_keys"] == ["r12" if key == "r03" else key for key in before["panel_keys"]]
    assert after["overflow_keys"] == ["r03"]
    assert response.json()["layout"]["removed_keys"] == []
    assert response.json()["layout"]["revision"] == grid["revision"] + 1


def test_the_swap_can_be_undone_by_another_swap(env):
    grid = full_auto_grid(env)
    swap(env, grid["id"], "r12", "r03")

    assert swap(env, grid["id"], "r03", "r00").status_code == 200

    after = grid_of(env, grid["id"])
    assert after["panel_keys"][0] == "r03" and after["overflow_keys"] == ["r00"]


def test_a_refused_swap_writes_nothing(env):
    grid = full_auto_grid(env)
    before = stored(env)

    for incoming, outgoing in (("r03", "r04"), ("r12", "r12"), ("r12", "nope")):
        response = swap(env, grid["id"], incoming, outgoing)
        assert (response.status_code, response.json()["code"]) == (409, "swap_unavailable")

    assert stored(env) == before


def test_an_incoming_terminal_only_trades_with_a_terminal_at_the_terminal_cap(env):
    grid = new_grid(env, auto=AUTOMATIONS)
    add_run(env, "c0", created=env_now())
    for n in range(7):
        add_run(env, f"t{n}", created=env_now() + 1 + n, agent_kind="codex")
    assert grid_of(env, grid["id"])["overflow_keys"] == ["t6"]

    refused = swap(env, grid["id"], "t6", "c0")

    assert (refused.status_code, refused.json()["code"]) == (422, "too_many_terminal_panels")
    assert swap(env, grid["id"], "t6", "t0").status_code == 200
    assert grid_of(env, grid["id"])["overflow_keys"] == ["t0"]


def test_the_swap_refuses_an_unknown_grid_and_a_bad_body(env):
    missing = swap(env, "g_" + "0" * 32, "a", "b")
    grid = new_grid(env)

    assert missing.status_code == 404
    assert env.client.post(f"{GRIDS}/{grid['id']}/swap", json={"in": "a"}).json()["code"] == "panel_invalid"


def test_adding_over_the_caps_sends_the_new_ones_to_the_tray_and_keeps_who_is_on_screen(env):
    grid = full_auto_grid(env, count=12)
    add_run(env, "old", created=1.0)
    before = grid_of(env, grid["id"])

    response = add(env, grid["id"], {"kind": "chat", "ref": {"run_id": "old"}})

    assert response.status_code == 200, response.text
    after = grid_of(env, grid["id"])
    assert after["panel_keys"] == before["panel_keys"] and after["overflow_keys"] == ["old"]


def test_adding_over_the_caps_without_the_flag_is_still_refused(env):
    for n in range(13):
        add_run(env, f"r{n:02}")
    grid = new_grid(env, panels=[chat(n) for n in range(12)])

    assert pin(env, grid["id"], chat(12)).json()["code"] == "too_many_panels"
    assert add(env, grid["id"], chat(12)).status_code == 200
    assert grid_of(env, grid["id"])["overflow_keys"] == ["r12"]


def test_a_grid_with_a_tray_comes_back_whole_and_the_stored_panels_are_bounded(env):
    body = {"source": "dashboard", "name": "Back", "panels": [chat(n) for n in range(13)], "overflow": True}

    assert env.client.post(GRIDS, json=body).status_code == 201
    refused = env.client.post(GRIDS, json={**body, "panels": [chat(n) for n in range(49)]})

    assert refused.json()["code"] == "too_many_panels"


def test_the_flag_is_refused_outside_the_dashboard(env):
    created = env.client.post(GRIDS, json={"source": "automations", "name": "B"}).json()["layout"]

    assert add(env, created["id"], chat(1)).json()["code"] == "validation_error"


def test_the_full_read_lists_what_is_open_and_what_was_taken_out(env, terminals):
    grid = new_grid(env)
    add_run(env, "live")
    add_run(env, "done", status="succeeded", ended=env_now())
    add_run(env, "out", status="succeeded", ended=env_now())
    pin(env, grid["id"], {"kind": "chat", "ref": {"run_id": "out"}})
    env.client.patch(f"{GRIDS}/{grid['id']}", json={"auto": AUTOMATIONS})
    unpin(env, grid["id"], "out", "gone")

    plain = activity(env)
    full = env.client.get("/api/monitor/activity", params={"source": "dashboard", "include": "all"}).json()

    assert "open_keys" not in plain
    assert full["open_keys"] == ["live"]
    keys = {row["id"] for row in full["rows"]}
    assert {"live", "out"} <= keys and "done" not in keys
    assert full["grids"] == plain["grids"]


def test_adding_to_a_grid_that_is_gone_answers_not_found(env):
    response = add(env, "g_" + "0" * 32, chat(1))

    assert (response.status_code, response.json()["code"]) == (404, "layout_not_found")


def test_adding_a_removed_key_again_over_the_caps_brings_it_back(env):
    grid = full_auto_grid(env, count=2)
    unpin(env, grid["id"], "r00")
    assert grid_of(env, grid["id"])["panel_keys"] == ["r01"]

    response = add(env, grid["id"], chat(0))

    assert response.json()["layout"]["removed_keys"] == []
    assert response.json()["waiting_keys"] == []
    assert sorted(grid_of(env, grid["id"])["panel_keys"]) == ["r00", "r01"]


def test_adding_back_to_a_full_grid_says_who_waits_for_a_seat(env):
    grid = full_auto_grid(env)
    unpin(env, grid["id"], "r03")

    response = add(env, grid["id"], chat(3))

    assert response.json()["waiting_keys"] == ["r03"]
    assert response.json()["layout"]["removed_keys"] == []


def test_adding_a_conversation_that_is_gone_stores_no_panel(env, terminals):
    alive = create_live(env)
    grid = new_grid(env)

    response = add(
        env, grid["id"], {"kind": "chat", "ref": {"chat_session_key": "p::gone"}},
        {"kind": "chat", "ref": {"chat_session_key": alive}},
    )

    assert response.status_code == 200, response.text
    assert [panel["ref"]["chat_session_key"] for panel in response.json()["layout"]["panels"]] == [alive]
    assert response.json()["waiting_keys"] == []


def test_the_full_read_lists_the_open_chats_and_terminals_once_with_their_project(env, terminals):
    new_grid(env)
    plain_chat, run_chat = create_live(env), create_live(env)
    add_run(env, "live")
    write(env, "UPDATE chat_sessions SET automation_run_id = 'live' WHERE session_key = ?", (run_chat,))
    terminals[f"{PROJECT}::codex"] = FakePty()

    full = env.client.get("/api/monitor/activity", params={"source": "dashboard", "include": "all"}).json()

    assert sorted(full["open_keys"]) == sorted(["live", plain_chat, f"{PROJECT}::codex"])
    rows = {row["id"]: row for row in full["rows"]}
    assert rows[plain_chat]["project_ref"] and rows[f"{PROJECT}::codex"]["project_ref"] == PROJECT


def fill_with_unseen(env, layout_id, count=36, prefix="x"):
    """Stored panels nobody can see: runs that ended long ago, in a grid whose seats are taken."""
    for n in range(count):
        add_run(env, f"{prefix}{n:02}", status="succeeded", created=1.0, ended=2.0 + n)
    unseen = [{"kind": "chat", "ref": {"run_id": f"{prefix}{n:02}"}} for n in range(count)]
    write(env, "UPDATE monitor_layouts SET panels = ? WHERE id = ?", (json.dumps(unseen), layout_id))


def test_panels_nobody_sees_never_refuse_a_swap_or_an_add(env):
    grid = full_auto_grid(env, count=14)
    fill_with_unseen(env, grid["id"])
    assert grid_of(env, grid["id"])["overflow_keys"] == ["r12", "r13"]

    swapped = swap(env, grid["id"], "r12", "r03")

    assert swapped.status_code == 200, swapped.text
    # As many as needed leave, the oldest first, and nobody on the screen or in the tray.
    stored = {panel["ref"]["run_id"] for panel in swapped.json()["layout"]["panels"]}
    assert stored == {f"r{n:02}" for n in range(13)} | {f"x{n:02}" for n in range(1, 36)}
    fill_with_unseen(env, grid["id"], count=48, prefix="y")
    assert add(env, grid["id"], chat(5)).status_code == 200


def test_under_the_bound_a_swap_keeps_what_shows_nowhere(env):
    grid = full_auto_grid(env)
    fill_with_unseen(env, grid["id"], count=3)

    panels = swap(env, grid["id"], "r12", "r03").json()["layout"]["panels"]

    assert {"x00", "x01", "x02"} <= {panel["ref"]["run_id"] for panel in panels}


def test_over_the_bound_a_stopped_terminal_is_the_last_to_leave(env):
    grid = full_auto_grid(env, count=14)
    fill_with_unseen(env, grid["id"], count=35)
    stopped = {"kind": "process", "ref": {"pty_session_key": f"{PROJECT}::codex"}}
    unseen = [{"kind": "chat", "ref": {"run_id": f"x{n:02}"}} for n in range(35)]
    write(env, "UPDATE monitor_layouts SET panels = ? WHERE id = ?", (json.dumps([stopped, *unseen]), grid["id"]))

    panels = swap(env, grid["id"], "r12", "r03").json()["layout"]["panels"]

    assert len(panels) == 48
    assert stopped in panels


def test_the_stored_panels_that_show_are_still_bounded(env):
    grid = new_grid(env)
    for n in range(49):
        add_run(env, f"r{n:02}", created=env_now() + n)
    for start in range(0, 48, 12):
        assert add(env, grid["id"], *(chat(n) for n in range(start, start + 12))).status_code == 200

    assert add(env, grid["id"], chat(48)).json()["code"] == "too_many_panels"
    assert len(grid_of(env, grid["id"])["overflow_keys"]) == 36


def test_a_swap_no_order_can_hold_is_refused(env):
    grid = full_auto_grid(env, count=12)
    add_run(env, "done", status="succeeded", ended=env_now())
    add(env, grid["id"], {"kind": "chat", "ref": {"run_id": "done"}})
    assert grid_of(env, grid["id"])["overflow_keys"] == ["done"]

    refused = swap(env, grid["id"], "done", "r00")

    assert (refused.status_code, refused.json()["code"]) == (409, "swap_unavailable")


def test_the_swap_is_only_for_the_dashboard_and_the_waiting_widget_takes_no_chat(env):
    monitor = env.client.post(GRIDS, json={"source": "automations", "name": "B"}).json()["layout"]
    waiting = env.client.post(GRIDS, json={"source": "dashboard", "name": "W", "kind": "waiting"}).json()["layout"]

    assert swap(env, monitor["id"], "a", "b").json()["code"] == "layout_not_found"
    assert add(env, waiting["id"], chat(1)).json()["code"] == "panel_invalid"


def test_pinning_many_panels_to_a_grid_that_is_gone_answers_not_found(env):
    response = pin(env, "g_" + "0" * 32, *(chat(n) for n in range(13)))

    assert (response.status_code, response.json()["code"]) == (404, "layout_not_found")


def test_a_run_waiting_for_a_new_attempt_is_open_and_may_take_a_seat(env):
    grid = full_auto_grid(env, count=12)
    add_run(env, "retry", status="waiting_retry", created=env_now() + 20)

    full = env.client.get("/api/monitor/activity", params={"source": "dashboard", "include": "all"}).json()

    assert "retry" in full["open_keys"]
    assert grid_of(env, grid["id"])["overflow_keys"] == ["retry"]
    assert swap(env, grid["id"], "retry", "r00").status_code == 200
    assert "retry" in grid_of(env, grid["id"])["panel_keys"]


def test_a_run_skipped_after_an_attempt_stays_as_ended_and_one_never_tried_does_not_enter(env):
    grid = new_grid(env, auto=AUTOMATIONS)
    for run_id, attempts in (("tried", 1), ("never", 0)):
        add_run(env, run_id, status="skipped", created=env_now() + 1, ended=env_now() + 2)
        write(env, "UPDATE automation_runs SET attempt_count = ? WHERE id = ?", (attempts, run_id))

    assert grid_of(env, grid["id"])["panel_keys"] == ["tried"]
