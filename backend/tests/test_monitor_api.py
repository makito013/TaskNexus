"""The monitor (phase F): `GET /api/monitor/activity` for both sources and `GET/PUT /api/monitor/layouts/{id}`, through
the real app (scripted chat engine, real runner and stores)."""
from __future__ import annotations

import sqlite3
import time

import pytest

from tests.test_automation_api import create, make_card, run, wait_status
from tests.test_chat_endpoints import PROJECT, env, wait_until  # noqa: F401  (fixture)

DAY = 24 * 3600


def activity(env, **params):
    return env.client.get("/api/monitor/activity", params=params)


def scope_of_project(env):
    return env.main.scope_workspace_key(PROJECT, env.main.workspace_store.snapshot)


def age_run(env, run_id, seconds):
    with sqlite3.connect(env.db) as conn:
        conn.execute(
            "UPDATE automation_runs SET created_at = created_at - ?, queued_at = queued_at - ?, "
            "started_at = started_at - ?, ended_at = ended_at - ? WHERE id = ?",
            (seconds, seconds, seconds, seconds, run_id),
        )


@pytest.fixture
def no_scan(env, monkeypatch):
    """The activity is read from SQLite and memory only: a scan of the projects folder fails the test."""

    def forbidden(*_args, **_kwargs):
        raise AssertionError("the monitor must never scan the projects folder")

    monkeypatch.setattr(env.main, "scan_projects", forbidden)
    monkeypatch.setattr("app.agent_discovery.scan_projects", forbidden)
    return env


class FakePty:
    def __init__(self, active=True):
        self.active = active

    def terminate(self):
        self.active = False


# -- source=automations ------------------------------------------------------------------------------------------


def test_the_automations_source_keeps_the_last_48_hours_and_every_active_run(no_scan):
    env = no_scan
    automation = create(env, command="go {{card.id}}")["id"]
    old = run(env, automation, card_id=make_card(env, "Old")).json()
    wait_status(env, old["id"], "succeeded")
    recent = run(env, automation, card_id=make_card(env, "Recent")).json()
    wait_status(env, recent["id"], "succeeded")
    age_run(env, old["id"], 2 * DAY + 60)
    age_run(env, recent["id"], 2 * DAY - 60)

    rows = activity(env, source="automations").json()["rows"]

    assert [row["id"] for row in rows] == [recent["id"]]


def test_a_run_row_carries_what_the_panel_needs_to_tell_how_it_ended(env):
    automation = create(env, command="go {{card.id}}", max_duration_seconds=600)["id"]
    started = run(env, automation, card_id=make_card(env, "Card")).json()
    wait_status(env, started["id"], "succeeded")

    row = activity(env, source="automations").json()["rows"][0]

    assert row["failure_kind"] is None and row["exit_code"] is None and row["max_duration_seconds"] == 600
    assert row["panel"] == "chat" and row["status"] == "succeeded"


# -- source=project ----------------------------------------------------------------------------------------------


def test_the_project_source_lists_the_live_manual_terminals_of_the_scope_with_no_panel(no_scan, monkeypatch):
    env = no_scan
    sessions = {
        f"{PROJECT}::claude::ab12cd": FakePty(),
        "elsewhere::claude::zz99yy": FakePty(),
        f"{PROJECT}::claude::dead00": FakePty(active=False),
    }
    monkeypatch.setattr(env.main.pty_manager, "_sessions", sessions)

    rows = activity(env, source="project", workspace_key=scope_of_project(env)).json()["rows"]

    processes = [row for row in rows if row["kind"] == "process"]
    assert [row["id"] for row in processes] == [f"{PROJECT}::claude::ab12cd"]
    process = processes[0]
    assert process["panel"] is None and process["origin"] == "manual" and process["status"] == "running"
    assert process["refs"] == {"pty_session_key": f"{PROJECT}::claude::ab12cd"} and process["agent_kind"] == "claude"


def test_a_chat_switched_to_the_terminal_is_listed_once_as_the_pinnable_chat(no_scan, monkeypatch):
    env = no_scan
    key = env.create()
    with sqlite3.connect(env.db) as conn:
        conn.execute("UPDATE chat_sessions SET status = 'switched_to_pty' WHERE session_key = ?", (key,))
    monkeypatch.setattr(env.main.pty_manager, "_sessions", {key: FakePty()})

    rows = activity(env, source="project", workspace_key=scope_of_project(env)).json()["rows"]

    assert [(row["kind"], row["id"], row["panel"]) for row in rows] == [("chat", key, "chat")]


def test_the_project_source_drops_chats_idle_for_more_than_48_hours(no_scan):
    env = no_scan
    fresh = env.create()
    stale = env.create()
    env.client.post(f"/api/chat/sessions/{stale}/close")
    with sqlite3.connect(env.db) as conn:
        conn.execute("UPDATE chat_sessions SET updated_at = ? WHERE session_key = ?", (time.time() - 3 * DAY, stale))

    rows = activity(env, source="project", workspace_key=scope_of_project(env)).json()["rows"]

    ids = {row["id"] for row in rows}
    assert fresh in ids and stale not in ids


def test_include_all_also_lists_the_older_chats_and_marks_them(no_scan):
    env = no_scan
    fresh = env.create()
    stale = env.create()
    env.client.post(f"/api/chat/sessions/{stale}/close")
    with sqlite3.connect(env.db) as conn:
        conn.execute("UPDATE chat_sessions SET updated_at = ? WHERE session_key = ?", (time.time() - 3 * DAY, stale))

    rows = activity(env, source="project", workspace_key=scope_of_project(env), include="all").json()["rows"]

    assert {row["id"]: row["recent"] for row in rows} == {fresh: True, stale: False}


def test_an_old_chat_with_an_open_terminal_counts_as_recent(no_scan, monkeypatch):
    env = no_scan
    key = env.create()
    wait_until(lambda: env.main.chat_manager.get(key))  # a close that comes before the start finds nothing to close
    env.client.post(f"/api/chat/sessions/{key}/close")
    with sqlite3.connect(env.db) as conn:
        conn.execute("UPDATE chat_sessions SET updated_at = ? WHERE session_key = ?", (time.time() - 3 * DAY, key))
    monkeypatch.setattr(env.main.pty_manager, "_sessions", {key: FakePty()})
    scope = scope_of_project(env)

    listed = activity(env, source="project", workspace_key=scope, include="all").json()["rows"]
    default = activity(env, source="project", workspace_key=scope).json()["rows"]

    assert [(row["kind"], row["id"], row["recent"]) for row in listed] == [("chat", key, True)]
    assert [(row["kind"], row["id"]) for row in default] == [("process", key)]


def test_the_project_source_needs_a_workspace_key(env):
    response = activity(env, source="project")

    assert (response.status_code, response.json()["code"], response.json()["field"]) == (422, "source_invalid", "workspace_key")


# -- layouts -------------------------------------------------------------------------------------------------------


def test_a_layout_starts_empty_and_keeps_what_was_pinned(env):
    first = env.client.get("/api/monitor/layouts/automations").json()
    assert (first["panels"], first["name"], first["persisted"]) == ([], "Grade 1", False)  # phase 4: a read stores nothing
    panels = [{"kind": "chat", "ref": {"run_id": "r1"}}, {"kind": "terminal", "ref": {"run_id": "r2"}}]

    saved = env.client.put("/api/monitor/layouts/automations", json={"panels": panels})

    assert saved.status_code == 200 and env.client.get("/api/monitor/layouts/automations").json()["panels"] == panels


def test_each_source_has_its_own_layout(env):
    env.client.put("/api/monitor/layouts/automations", json={"panels": [{"kind": "chat", "ref": {"run_id": "r1"}}]})

    project = env.client.get("/api/monitor/layouts/project:Pessoal").json()

    assert project["panels"] == [] and project["source"] == "project" and project["workspace_key"] == "Pessoal"


@pytest.mark.parametrize("key", ["Meu Projeto", "Finanças", "a.b-c_d", "Projetos..antigos"])
def test_a_layout_accepts_every_key_the_app_can_make(env, key):
    response = env.client.get(f"/api/monitor/layouts/project:{key}")

    assert response.status_code == 200 and response.json()["workspace_key"] == key


@pytest.mark.parametrize("layout_id", ["anything", "project:", "project:..", "project:.", "project:a%3Fb", "project:a%23b",
                                       "project:a%01b", "project:" + "x" * 513])
def test_a_layout_id_the_app_could_never_make_is_refused(env, layout_id):
    response = env.client.get(f"/api/monitor/layouts/{layout_id}")

    assert (response.status_code, response.json()["code"]) == (422, "layout_id_invalid")


def test_a_layout_holds_at_most_12_panels_and_6_terminals(env):
    chat = {"kind": "chat", "ref": {"run_id": "r"}}
    terminal = {"kind": "terminal", "ref": {"run_id": "t"}}
    distinct = [{"kind": "terminal", "ref": {"run_id": f"t{n}"}} for n in range(6)]
    distinct += [{"kind": "chat", "ref": {"run_id": f"r{n}"}} for n in range(6)]

    twelve = env.client.put("/api/monitor/layouts/automations", json={"panels": distinct})
    thirteen = env.client.put("/api/monitor/layouts/automations", json={"panels": [chat] * 13})
    seven = env.client.put("/api/monitor/layouts/automations", json={"panels": [terminal] * 7})

    assert twelve.status_code == 200
    assert (thirteen.status_code, thirteen.json()["code"]) == (422, "too_many_panels")
    assert (seven.status_code, seven.json()["code"]) == (422, "too_many_terminal_panels")
    assert len(env.client.get("/api/monitor/layouts/automations").json()["panels"]) == 12


def test_a_repeated_panel_is_stored_once(env):
    """Phase 4 (contingency C124): a panel has one identity, so the legacy PUT keeps its first occurrence."""
    chat = {"kind": "chat", "ref": {"run_id": "r"}}

    saved = env.client.put("/api/monitor/layouts/automations", json={"panels": [chat] * 3})

    assert saved.status_code == 200 and saved.json()["panels"] == [chat]


def test_a_panel_of_another_kind_or_with_extra_fields_is_a_validation_error(env):
    bad_kind = env.client.put("/api/monitor/layouts/automations", json={"panels": [{"kind": "pty", "ref": {}}]})
    extra = env.client.put("/api/monitor/layouts/automations", json={"panels": [{"kind": "chat", "ref": {}, "x": 1}]})

    assert bad_kind.json()["code"] == "validation_error" and extra.json()["code"] == "validation_error"


def test_reading_a_layout_never_scans_the_projects(no_scan):
    assert no_scan.client.get("/api/monitor/layouts/automations").status_code == 200
    assert activity(no_scan, source="automations").status_code == 200
