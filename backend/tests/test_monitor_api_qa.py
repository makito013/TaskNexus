"""QA of phase F (monitor): edges of `GET /api/monitor/activity` and `GET/PUT /api/monitor/layouts/{id}` that
test_monitor_api.py does not cover."""
from __future__ import annotations

import sqlite3

import pytest

from tests.test_automation_api import create, make_card, run, wait_status
from tests.test_chat_endpoints import PROJECT, env  # noqa: F401  (fixture)
from tests.test_monitor_api import DAY, FakePty, activity, age_run, no_scan, scope_of_project  # noqa: F401


@pytest.mark.parametrize("params", [{}, {"source": "everything"}, {"source": "Automations"}])
def test_an_unknown_or_missing_source_is_source_invalid(env, params):
    response = activity(env, **params)

    assert (response.status_code, response.json()["code"], response.json()["field"]) == (422, "source_invalid", "source")


def test_an_active_run_older_than_48_hours_is_still_listed(no_scan):
    env = no_scan
    automation = create(env, command="go {{card.id}}")["id"]
    started = run(env, automation, card_id=make_card(env, "Long")).json()
    wait_status(env, started["id"], "succeeded")
    age_run(env, started["id"], 3 * DAY)
    with sqlite3.connect(env.db) as conn:  # an active run that started three days ago (a long terminal run)
        conn.execute("UPDATE automation_runs SET status = 'running', ended_at = NULL WHERE id = ?", (started["id"],))

    rows = activity(env, source="automations").json()["rows"]

    assert [row["id"] for row in rows] == [started["id"]] and rows[0]["status"] == "running"


def test_the_automations_source_never_lists_chats_or_terminals_of_a_project(no_scan, monkeypatch):
    env = no_scan
    env.create()
    monkeypatch.setattr(env.main.pty_manager, "_sessions", {f"{PROJECT}::claude::ab12cd": FakePty()})

    rows = activity(env, source="automations").json()["rows"]

    assert rows == []


def test_a_project_source_of_an_unknown_key_is_empty_not_an_error(no_scan):
    env = no_scan
    env.create()

    response = activity(env, source="project", workspace_key="no such project")

    assert response.status_code == 200 and response.json()["rows"] == []


@pytest.mark.parametrize("key", ["x'; DROP TABLE monitor_layouts; --", "<img src=x onerror=alert(1)>", "a:b:c", "automations"])
def test_a_hostile_but_storable_key_is_kept_as_data_and_never_touches_another_layout(env, key):
    env.client.put("/api/monitor/layouts/automations", json={"panels": [{"kind": "chat", "ref": {"run_id": "r1"}}]})
    panels = [{"kind": "chat", "ref": {"chat_session_key": "k"}}]

    saved = env.client.put(f"/api/monitor/layouts/project:{key}", json={"panels": panels})

    assert saved.status_code == 200 and saved.json()["workspace_key"] == key and saved.json()["source"] == "project"
    assert env.client.get("/api/monitor/layouts/automations").json()["panels"] == [{"kind": "chat", "ref": {"run_id": "r1"}}]
    with sqlite3.connect(env.db) as conn:
        assert conn.execute("SELECT COUNT(*) FROM monitor_layouts").fetchone()[0] == 2


def test_a_layout_id_with_a_trailing_newline_is_refused(env):
    """Python's `$` also matches before a final newline: `re.match` with `...$` lets `project:foo\\n` through, and the
    newline would then be stored in the layout id and its workspace_key."""
    response = env.client.get("/api/monitor/layouts/project:foo%0A")

    assert (response.status_code, response.json().get("code")) == (422, "layout_id_invalid"), response.json()


def test_a_chat_switched_to_a_terminal_is_listed_once(no_scan, monkeypatch):
    """A chat switched to the terminal keeps its chat_sessions row (status `switched_to_pty`) and the PTY uses the SAME
    session key. The project source must not list it twice under one identity (the frontend keys rows by it)."""
    env = no_scan
    key = env.create()
    with sqlite3.connect(env.db) as conn:
        conn.execute("UPDATE chat_sessions SET status = 'switched_to_pty' WHERE session_key = ?", (key,))
    monkeypatch.setattr(env.main.pty_manager, "_sessions", {key: FakePty()})

    rows = activity(env, source="project", workspace_key=scope_of_project(env)).json()["rows"]

    identities = [row["refs"].get("chat_session_key") or row["id"] for row in rows]
    assert identities.count(key) == 1, rows
