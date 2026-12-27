"""The grids saved in the old monitors (card 435): brought to the Dashboard or thrown away, only when asked."""
from __future__ import annotations

from tests.test_chat_endpoints import env  # noqa: F401  (env is a fixture)
from tests.test_dashboard_grids import GRIDS, new_grid

SAVED = "/api/monitor/saved-grids"


def chat(run_id):
    return {"kind": "chat", "ref": {"run_id": run_id}}


def save_grid(env, name, *run_ids, source="automations", **scope):
    response = env.client.post(GRIDS, json={
        "source": source, "name": name, "panels": [chat(run_id) for run_id in run_ids], **scope,
    })
    assert response.status_code == 201, response.text
    return response.json()["layout"]


def saved(env):
    return env.client.get(SAVED).json()["grids"]


def discard(env, *grids):
    return env.client.post(f"{SAVED}/discard", json={"grids": [{"id": g["id"], "revision": g["revision"]} for g in grids]})


def dashboard(env):
    return env.client.get(GRIDS, params={"source": "dashboard"}).json()["layouts"]


def test_only_grids_with_panels_of_the_old_monitors_are_listed(env):
    assert saved(env) == []
    save_grid(env, "Empty")
    new_grid(env, name="Mine")
    runs = save_grid(env, "Runs", "r1", "r2")
    project = save_grid(env, "Chats", "r3", source="project", workspace_key="Pessoal")

    assert saved(env) == [
        {"id": runs["id"], "name": "Runs", "source": "automations", "workspace_key": None, "panel_count": 2, "revision": runs["revision"]},
        {"id": project["id"], "name": "Chats", "source": "project", "workspace_key": "Pessoal", "panel_count": 1, "revision": project["revision"]},
    ]


def test_bringing_keeps_the_panels_and_names_a_default_grid_after_its_monitor(env):
    new_grid(env, name="Mine")
    pinned = env.client.post(f"{GRIDS}/automations/pin", json={"panels": [chat("r1")]}).json()["layout"]
    other = save_grid(env, "Other", "r2")

    body = env.client.post(f"{SAVED}/import", json={"ids": [pinned["id"]]}).json()

    assert [grid["name"] for grid in body["layouts"]] == ["Mine", "Automações"]
    created = body["created"][0]
    assert created["id"] != "automations" and created["panels"] == [chat("r1")]
    assert (created["source"], created["kind"], created["auto"], created["position"]) == ("dashboard", "chat_grid", None, 1)
    assert body["grids"] == saved(env)
    assert [grid["id"] for grid in saved(env)] == [other["id"]]
    assert dashboard(env) == body["layouts"]


def test_what_does_not_fit_stays_saved(env):
    for n in range(7):
        new_grid(env, name=f"G{n}")
    ids = [save_grid(env, name, name)["id"] for name in ("a", "b")]

    body = env.client.post(f"{SAVED}/import", json={"ids": ids}).json()

    assert [(grid["name"], grid["panels"]) for grid in body["created"]] == [("a", [chat("a")])]
    assert [grid["name"] for grid in body["grids"]] == ["b"]
    assert len(dashboard(env)) == 8
    again = env.client.post(f"{SAVED}/import", json={"ids": ids}).json()
    assert again["created"] == [] and [grid["name"] for grid in again["grids"]] == ["b"]


def test_discarding_takes_only_what_was_asked_and_never_a_dashboard_grid(env):
    mine = new_grid(env, name="Mine")
    first = save_grid(env, "a", "a")
    save_grid(env, "b", "b")

    left = discard(env, first, mine, {"id": "unknown", "revision": 1}).json()["grids"]

    assert [grid["name"] for grid in left] == ["b"]
    assert [grid["name"] for grid in dashboard(env)] == ["Mine"]
    kept = env.client.get(GRIDS, params={"source": "automations"}).json()["layouts"]
    assert [grid["position"] for grid in kept] == list(range(len(kept)))


def test_a_grid_that_changed_after_it_was_seen_is_not_discarded(env):
    seen = save_grid(env, "Runs", "r1")
    assert env.client.post(f"{GRIDS}/{seen['id']}/pin", json={"panels": [chat("r2")]}).status_code == 200

    left = discard(env, seen).json()["grids"]

    assert [(grid["id"], grid["panel_count"]) for grid in left] == [(seen["id"], 2)]
    assert discard(env, left[0]).json()["grids"] == []


def test_the_open_runs_are_told_even_without_a_chat_grid(env):
    activity = "/api/monitor/activity"
    assert "open_keys" not in env.client.get(activity, params={"source": "dashboard"}).json()
    assert env.client.get(activity, params={"source": "dashboard", "include": "all"}).json()["open_keys"] == []


def test_a_body_without_ids_is_refused(env):
    save_grid(env, "Runs", "r1")
    for action in ("import", "discard"):
        assert env.client.post(f"{SAVED}/{action}", json={}).status_code == 422
    assert len(saved(env)) == 1
