"""The grids of the monitor over HTTP (phase 4, contract C24), through the real app. "Two devices" here are two stale
views: the requests are sequential and both start from the same old read (contingency C125); the writes in flight
together are in test_monitor_grids_store.py."""
from __future__ import annotations

import sqlite3
from urllib.parse import quote

import pytest

from tests.test_chat_endpoints import env  # noqa: F401  (fixture)

GRIDS = "/api/monitor/grids"
LAYOUT_KEYS = {"id", "name", "source", "workspace_key", "position", "revision", "persisted", "panels", "updated_at"}
UNKNOWN = "g_" + "0" * 32
BAD_IDS = ["anything", "g_123", "g_" + "A" * 32, "g_" + "0" * 33, UNKNOWN + "%0A", "project:", "project:..",
           "project:a%3Fb", "project:" + "x" * 513]


def chat(key: str) -> dict:
    return {"kind": "chat", "ref": {"run_id": key}}


def terminal(key: str) -> dict:
    return {"kind": "terminal", "ref": {"run_id": key}}


def keys(layout: dict) -> list[str]:
    return [panel["ref"].get("run_id") or panel["ref"]["chat_session_key"] for panel in layout["panels"]]


def refusal(response) -> tuple:
    body = response.json()
    assert "detail" in body
    return response.status_code, body["code"], body.get("field")


def listed(env, source="automations", **params) -> dict:
    response = env.client.get(GRIDS, params={"source": source, **params})
    assert response.status_code == 200, response.json()
    return response.json()


def create(env, name="Grade 2", source="automations", **body):
    return env.client.post(GRIDS, json={"source": source, "name": name, **body})


def pin(env, layout_id, *panels):
    return env.client.post(f"{GRIDS}/{layout_id}/pin", json={"panels": list(panels)})


def unpin(env, layout_id, *panel_keys):
    return env.client.post(f"{GRIDS}/{layout_id}/unpin", json={"keys": list(panel_keys)})


def rows(env) -> list[tuple]:
    with sqlite3.connect(env.db) as conn:
        return conn.execute("SELECT * FROM monitor_layouts ORDER BY id").fetchall()


# -- the contract the frontend is written against -----------------------------------------------------------------


def test_contract_shapes(env):
    virtual = listed(env)
    assert virtual == {
        "source": "automations", "workspace_key": None,
        "layouts": [{"id": "automations", "name": "Grade 1", "source": "automations", "workspace_key": None, "position": 0,
                     "revision": 0, "persisted": False, "panels": [], "updated_at": None}],
        "limits": {"max_layouts": 8, "max_panels": 12, "max_terminal_panels": 6, "max_name_length": 24},
    }

    created = create(env, panels=[chat("a")])
    assert created.status_code == 201
    grid = created.json()["layout"]
    writes = [
        created, env.client.patch(f"{GRIDS}/{grid['id']}", json={"name": "Deploys"}), pin(env, grid["id"], chat("b")),
        unpin(env, grid["id"], "b"), env.client.post(f"{GRIDS}/{grid['id']}/move", json={"direction": "earlier"}),
        env.client.post(f"{GRIDS}/{grid['id']}/move", json={"direction": "later"}),
        env.client.delete(f"{GRIDS}/{grid['id']}", params={"revision": 4}),
    ]
    for response in writes:
        assert response.status_code in (200, 201) and set(response.json()) == {"layout", "layouts"}, response.json()
        for layout in (response.json()["layout"], *response.json()["layouts"]):
            assert set(layout) == LAYOUT_KEYS and layout["persisted"] is True
    assert [response.json()["layout"]["revision"] for response in writes] == [1, 2, 3, 4, 4, 4, 4]
    assert listed(env)["layouts"] == writes[-1].json()["layouts"]


def test_the_project_scope_is_listed_by_its_key(env):
    created = create(env, "Deploys", source="project", workspace_key="Meu: Projeto").json()["layout"]

    body = listed(env, "project", workspace_key="Meu: Projeto")

    assert body["workspace_key"] == "Meu: Projeto"
    assert [row["id"] for row in body["layouts"]] == ["project:Meu: Projeto", created["id"]]
    assert len(listed(env)["layouts"]) == 1 and len(listed(env, "project", workspace_key="Meu")["layouts"]) == 1


# -- validation ---------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("layout_id", BAD_IDS)
def test_every_route_validates_id_before_query(env, monkeypatch, layout_id):
    store = env.main.automation_store

    async def no_query(*_args, **_kwargs):
        raise AssertionError("the id must be refused before any query")

    for name in ("get_layout", "rename_layout", "delete_layout", "pin_panels", "unpin_panels", "move_layout",
                 "replace_layout_panels"):
        monkeypatch.setattr(store, name, no_query)
    responses = [
        env.client.patch(f"{GRIDS}/{layout_id}", json={"name": "ok"}), env.client.delete(f"{GRIDS}/{layout_id}?revision=1"),
        pin(env, layout_id, chat("a")), unpin(env, layout_id, "a"),
        env.client.post(f"{GRIDS}/{layout_id}/move", json={"direction": "later"}),
        env.client.get(f"/api/monitor/layouts/{layout_id}"),
        env.client.put(f"/api/monitor/layouts/{layout_id}", json={"panels": []}),
    ]

    assert [refusal(response) for response in responses] == [(422, "layout_id_invalid", "layout_id")] * len(responses)


@pytest.mark.parametrize("name", ["<img src=x onerror=1>", "👨‍💻 Dev", "Finanças", "é" * 24, "👍" * 24, "  trimmed  "])
def test_a_visible_name_is_stored_as_typed(env, name):
    created = create(env, name)
    renamed = env.client.patch(f"{GRIDS}/automations", json={"name": name})

    assert created.status_code == 201 and renamed.status_code == 200
    assert [row["name"] for row in listed(env)["layouts"]] == [name.strip()] * 2


@pytest.mark.parametrize("name", [
    "", "   ", "x" * 25, "👍" * 25, "a\nb", "a\x00b", "a\x85b", "a\u2028b", "a\u061cb", "a\u200bb", "a\u200eb", "a\u202eb",
    "a\u2066b", "a\ufeffb", None, 5, ["x"],
])
def test_name_rules(env, name):
    created = create(env, name)
    renamed = env.client.patch(f"{GRIDS}/automations", json={"name": name})

    assert refusal(created) == refusal(renamed) == (422, "layout_name_invalid", "name")
    assert rows(env) == []


def test_the_full_xss_name_of_the_criteria_is_too_long_and_a_missing_name_is_refused(env):
    long_name = "<img src=x onerror=alert(1)>"  # 28 code points: over the limit of 24 the contract fixes
    assert refusal(create(env, long_name)) == (422, "layout_name_invalid", "name")
    assert refusal(env.client.patch(f"{GRIDS}/automations", json={})) == (422, "layout_name_invalid", "name")


@pytest.mark.parametrize("ref", [
    {}, {"attempt_id": "x"}, {"run_id": "a", "chat_session_key": "b"}, {"run_id": "a", "extra": "b"}, {"run_id": ""},
    {"run_id": "x" * 201}, {"run_id": "a\nb"}, {"run_id": 5}, {"run_id": None}, {"run_id": "a", "attempt_id": "x" * 201},
])
def test_panel_ref_is_closed(env, ref):
    panels = [{"kind": "chat", "ref": ref}]
    responses = [
        env.client.post(f"{GRIDS}/automations/pin", json={"panels": panels}), create(env, panels=panels),
        env.client.put("/api/monitor/layouts/automations", json={"panels": panels}),
    ]

    assert [refusal(response) for response in responses] == [(422, "panel_invalid", "panels")] * 3
    assert rows(env) == []


def test_a_ref_at_the_limits_is_kept_as_sent(env):
    panel = {"kind": "terminal", "ref": {"run_id": "x" * 200, "attempt_id": "y"}}

    assert pin(env, "automations", panel).json()["layout"]["panels"] == [panel]


def test_a_lone_surrogate_is_a_refusal_never_a_500(env):
    """JSON can escape half a surrogate pair; SQLite and a UTF-8 body cannot hold it."""
    headers = {"content-type": "application/json"}

    def post(path, text):
        return env.client.post(GRIDS + path, content=text.encode("ascii"), headers=headers)

    assert refusal(post("", r'{"source": "automations", "name": "a\ud800"}')) == (422, "layout_name_invalid", "name")
    assert refusal(post("", r'{"source": "project", "workspace_key": "a\ud800", "name": "a"}')) == (
        422, "layout_scope_invalid", "workspace_key")
    assert refusal(post("/automations/pin", r'{"panels": [{"kind": "chat", "ref": {"run_id": "\ud800"}}]}')) == (
        422, "panel_invalid", "panels")


@pytest.mark.parametrize("panel_keys", [[], ["x"] * 13, [""], ["x" * 201], ["a\x01"], [5]])
def test_unpin_keys_are_closed(env, panel_keys):
    assert refusal(unpin(env, "automations", *panel_keys)) == (422, "panel_invalid", "keys")


def test_the_caps_are_checked_on_what_was_sent_before_the_refs(env):
    too_many = pin(env, "automations", *[{"kind": "chat", "ref": {}}] * 13)
    terminals = create(env, panels=[{"kind": "terminal", "ref": {}}] * 7)

    assert refusal(too_many) == (422, "too_many_panels", "panels")
    assert refusal(terminals) == (422, "too_many_terminal_panels", "panels")
    assert refusal(pin(env, "automations")) == (422, "panel_invalid", "panels")


def test_a_pin_over_the_cap_of_the_stored_grid_pins_nothing(env):
    pin(env, "automations", *[terminal(f"t{n}") for n in range(6)])

    refused = pin(env, "automations", chat("fits"), terminal("t6"))

    assert refusal(refused) == (422, "too_many_terminal_panels", "panels")
    assert keys(listed(env)["layouts"][0]) == [f"t{n}" for n in range(6)]


@pytest.mark.parametrize("scope,field", [
    ({}, "source"), ({"source": "everything"}, "source"), ({"source": "automations", "workspace_key": "x"}, "workspace_key"),
    ({"source": "project"}, "workspace_key"), ({"source": "project", "workspace_key": ""}, "workspace_key"),
    ({"source": "project", "workspace_key": ".."}, "workspace_key"),
    ({"source": "project", "workspace_key": "a/b"}, "workspace_key"),
    ({"source": "project", "workspace_key": "a\n"}, "workspace_key"),
    ({"source": "project", "workspace_key": "x" * 513}, "workspace_key"),
])
def test_scope_errors(env, scope, field):
    assert refusal(env.client.get(GRIDS, params=scope)) == (422, "layout_scope_invalid", field)
    assert refusal(env.client.post(GRIDS, json={**scope, "name": "ok"})) == (422, "layout_scope_invalid", field)
    assert rows(env) == []


def test_the_longest_key_and_a_key_with_colons_are_scopes_of_their_own(env):
    for key in ("x" * 512, "a:b:c"):
        layout = pin(env, quote(f"project:{key}", safe=":"), chat("a")).json()["layout"]
        assert (layout["workspace_key"], layout["revision"]) == (key, 1)
        assert listed(env, "project", workspace_key=key)["layouts"] == [layout]


@pytest.mark.parametrize("index", [True, -1, 9, "1", 1.5])
def test_index_parsing(env, index):
    assert refusal(create(env, index=index)) == (422, "validation_error", "index")
    assert rows(env) == []


# "0" is a revision a DELETE may carry (a row a phase 3 server wrote has it): its cases are below. A leading zero or a
# signed zero is still not a revision.
@pytest.mark.parametrize("revision", [None, "", "00", "01", "-0", "+0", "-1", "1.0", "abc", "true", " 1", "1_0", "٣",
                                      "9" * 30])
def test_revision_parsing(env, revision):
    params = {} if revision is None else {"revision": revision}

    assert refusal(env.client.delete(f"{GRIDS}/automations", params=params)) == (422, "revision_invalid", "revision")


def test_revision_0_on_the_virtual_grid_is_the_last_layout(env):
    """The virtual default grid also answers with revision 0, and it is still never deleted (it has no `created_at`)."""
    refused = env.client.delete(f"{GRIDS}/automations", params={"revision": "0"})

    assert refusal(refused) == (409, "last_layout", None)
    assert rows(env) == []
    assert [layout["id"] for layout in listed(env)["layouts"]] == ["automations"]


def test_an_unreadable_body_or_an_unknown_field_is_a_validation_error(env):
    for path in ("", "/automations/pin", "/automations/unpin", "/automations/move"):
        assert refusal(env.client.post(GRIDS + path, content=b"nope"))[:2] == (422, "validation_error")
        assert refusal(env.client.post(GRIDS + path, json=[]))[:2] == (422, "validation_error")
    assert refusal(create(env, color="red")) == (422, "validation_error", "color")
    sideways = env.client.post(f"{GRIDS}/automations/move", json={"direction": "sideways"})
    assert refusal(sideways) == (422, "validation_error", "direction")


def test_the_ninth_grid_is_refused(env):
    for n in range(2, 9):
        assert create(env, f"Grade {n}").status_code == 201

    assert refusal(create(env, "Grade 9")) == (422, "too_many_layouts", None)
    assert len(listed(env)["layouts"]) == 8


# -- two devices (CA10 to CA13) -----------------------------------------------------------------------------------


@pytest.mark.parametrize("layout_id,scope", [
    ("automations", {"source": "automations"}), ("project:.w1", {"source": "project", "workspace_key": ".w1"}),
])
def test_concurrent_pins_from_two_clients_keep_both(env, layout_id, scope):
    pin(env, layout_id, chat("x"))  # what both devices read

    pin(env, layout_id, chat("y"))  # device A
    late = pin(env, layout_id, chat("z")).json()  # device B, which never saw y

    assert keys(late["layout"]) == ["x", "y", "z"] and late["layout"]["revision"] == 3
    assert listed(env, **scope)["layouts"] == late["layouts"]


def test_unpin_while_other_pins_keeps_the_pin(env):
    pin(env, "automations", chat("x"))

    pin(env, "automations", chat("y"))  # device A
    late = unpin(env, "automations", "x").json()  # device B

    assert keys(late["layout"]) == ["y"]


def test_stale_delete_is_409_with_current_layout(env):
    grid = create(env).json()["layout"]
    current = pin(env, grid["id"], chat("pinned by the other device")).json()["layout"]

    stale = env.client.delete(f"{GRIDS}/{grid['id']}", params={"revision": grid["revision"]})

    assert refusal(stale) == (409, "layout_conflict", None) and stale.json()["layout"] == current
    assert current in listed(env)["layouts"]
    deleted = env.client.delete(f"{GRIDS}/{grid['id']}", params={"revision": current["revision"]})
    assert deleted.status_code == 200 and deleted.json()["layout"] == current
    assert [row["id"] for row in deleted.json()["layouts"]] == ["automations"]


def test_repeated_panels_in_one_body_are_stored_once(env):
    """C124 (carry-over 2 of the F4.1 review): a panel repeated in the body of a create or of a pin is stored once, the
    first occurrence wins, and a pin of what the grid already has changes nothing."""
    created = create(env, panels=[chat("a"), chat("a"), terminal("t"), terminal("a"), terminal("t")])
    grid = created.json()["layout"]
    assert created.status_code == 201
    assert [(panel["kind"], key) for panel, key in zip(grid["panels"], keys(grid))] == [("chat", "a"), ("terminal", "t")]

    pinned = pin(env, grid["id"], chat("b"), chat("b"), terminal("a"), chat("b")).json()["layout"]

    assert keys(pinned) == ["a", "t", "b"] and pinned["revision"] == grid["revision"] + 1
    assert [panel["kind"] for panel in pinned["panels"]] == ["chat", "terminal", "chat"]
    again = pin(env, grid["id"], chat("b"), chat("a")).json()["layout"]
    assert again == pinned
    assert next(layout for layout in listed(env)["layouts"] if layout["id"] == grid["id"]) == pinned


def test_a_phase3_row_beside_other_grids_is_not_the_last_layout(env):
    """Carry-over 1 of the F4.1 review: a phase 3 server still running on the file writes the default grid again with
    revision 0 while other grids are in its scope. Only the virtual grid (no `created_at`) is the last one: this row
    gets the 409 of a grid that changed elsewhere, and once a write gave it a revision it is deleted as any other."""
    other = create(env).json()["layout"]
    assert env.client.delete(f"{GRIDS}/automations", params={"revision": 1}).status_code == 200
    with sqlite3.connect(env.db) as conn:  # the upsert of the phase 3 code, which knows nothing about `revision`
        conn.execute(
            "INSERT INTO monitor_layouts (id, name, source, workspace_key, panels, created_at, updated_at) "
            "VALUES ('automations', 'automations', 'automations', NULL, ?, 30.0, 40.0)",
            ('[{"kind": "chat", "ref": {"run_id": "a"}}]',),
        )
    written = next(layout for layout in listed(env)["layouts"] if layout["id"] == "automations")
    assert written["revision"] == 0

    refused = env.client.delete(f"{GRIDS}/automations", params={"revision": 1})

    assert refusal(refused) == (409, "layout_conflict", None) and refused.json()["layout"]["revision"] == 0
    assert {layout["id"] for layout in listed(env)["layouts"]} == {"automations", other["id"]}
    renamed = env.client.patch(f"{GRIDS}/automations", json={"name": "Old server"}).json()["layout"]
    assert renamed["revision"] == 1 and keys(renamed) == ["a"]
    deleted = env.client.delete(f"{GRIDS}/automations", params={"revision": 1})
    assert deleted.status_code == 200 and [layout["id"] for layout in deleted.json()["layouts"]] == [other["id"]]


def phase3_row_beside(env) -> dict:
    """A stored default grid with revision 0 (the upsert of a phase 3 server) beside another grid of its scope."""
    other = create(env).json()["layout"]
    assert env.client.delete(f"{GRIDS}/automations", params={"revision": 1}).status_code == 200
    with sqlite3.connect(env.db) as conn:
        conn.execute(
            "INSERT INTO monitor_layouts (id, name, source, workspace_key, panels, created_at, updated_at) "
            "VALUES ('automations', 'automations', 'automations', NULL, ?, 30.0, 40.0)",
            ('[{"kind": "chat", "ref": {"run_id": "a"}}]',),
        )
    return other


def test_a_phase3_row_is_deleted_with_the_revision_0_it_was_read_with(env):
    """Bug 1 of the F4.4 QA: the list shows the row with revision 0, and the DELETE the screen sends with it deletes it."""
    other = phase3_row_beside(env)
    seen = next(layout for layout in listed(env)["layouts"] if layout["id"] == "automations")
    assert (seen["revision"], seen["persisted"]) == (0, False)

    deleted = env.client.delete(f"{GRIDS}/automations", params={"revision": seen["revision"]})

    assert deleted.status_code == 200
    assert (deleted.json()["layout"]["id"], deleted.json()["layout"]["revision"], keys(deleted.json()["layout"])) == (
        "automations", 0, ["a"])
    assert [layout["id"] for layout in deleted.json()["layouts"]] == [other["id"]]
    assert listed(env)["layouts"] == deleted.json()["layouts"]
    assert [row[0] for row in rows(env)] == [other["id"]]


def test_a_phase3_row_refuses_a_revision_it_does_not_have(env):
    other = phase3_row_beside(env)

    refused = env.client.delete(f"{GRIDS}/automations", params={"revision": 1})

    assert refusal(refused) == (409, "layout_conflict", None) and refused.json()["layout"]["revision"] == 0
    assert {layout["id"] for layout in listed(env)["layouts"]} == {"automations", other["id"]}


def test_a_grid_written_since_refuses_the_revision_0_of_an_old_read(env):
    """Revision 0 is compared as any other: once a write gave the row revision 1, the old read is a conflict."""
    phase3_row_beside(env)
    assert env.client.patch(f"{GRIDS}/automations", json={"name": "Renamed"}).json()["layout"]["revision"] == 1

    refused = env.client.delete(f"{GRIDS}/automations", params={"revision": 0})

    assert refusal(refused) == (409, "layout_conflict", None) and refused.json()["layout"]["revision"] == 1
    assert len(listed(env)["layouts"]) == 2


def test_the_last_grid_is_never_deleted(env):
    assert refusal(env.client.delete(f"{GRIDS}/automations?revision=1")) == (409, "last_layout", None)  # virtual
    pin(env, "automations", chat("a"))

    assert refusal(env.client.delete(f"{GRIDS}/automations?revision=1")) == (409, "last_layout", None)
    assert keys(listed(env)["layouts"][0]) == ["a"]


def test_write_after_delete_is_404(env):
    grid = create(env).json()["layout"]
    pin(env, "automations", chat("a"))
    env.client.delete(f"{GRIDS}/{grid['id']}?revision=1")
    create(env, "Keeps the scope alive")
    env.client.delete(f"{GRIDS}/automations?revision=2")
    before = rows(env)

    for layout_id in (grid["id"], "automations"):
        late = [
            pin(env, layout_id, chat("late")), unpin(env, layout_id, "a"),
            env.client.patch(f"{GRIDS}/{layout_id}", json={"name": "Late"}),
            env.client.post(f"{GRIDS}/{layout_id}/move", json={"direction": "later"}),
            env.client.delete(f"{GRIDS}/{layout_id}?revision=1"),
            env.client.get(f"/api/monitor/layouts/{layout_id}"),
            env.client.put(f"/api/monitor/layouts/{layout_id}", json={"panels": [chat("late")]}),
        ]
        assert [refusal(response) for response in late] == [(404, "layout_not_found", None)] * len(late)
    assert rows(env) == before


def test_concurrent_rename_last_write_wins_and_bumps_revision(env):
    pin(env, "automations", chat("a"))

    first = env.client.patch(f"{GRIDS}/automations", json={"name": "From the desktop"}).json()["layout"]
    second = env.client.patch(f"{GRIDS}/automations", json={"name": "From the phone"}).json()["layout"]

    assert (first["revision"], second["revision"]) == (2, 3)  # the second device sees a jump of two: someone else wrote
    assert second["name"] == "From the phone" and keys(second) == ["a"]


# -- reading never writes, and the legacy routes (C24.7) ----------------------------------------------------------


def test_legacy_get_never_writes(env):
    responses = [env.client.get(f"/api/monitor/layouts/{layout_id}") for layout_id in ("automations", "project:nao-existe")]

    assert [(r.status_code, r.json()["name"], r.json()["persisted"], r.json()["panels"]) for r in responses] == [
        (200, "Grade 1", False, [])] * 2
    assert refusal(env.client.get(f"/api/monitor/layouts/{UNKNOWN}")) == (404, "layout_not_found", None)
    assert rows(env) == []


def test_get_project_scope_without_workspace_writes_nothing(env):
    body = listed(env, "project", workspace_key="nao-existe")

    assert [(row["id"], row["persisted"]) for row in body["layouts"]] == [("project:nao-existe", False)]
    assert rows(env) == []


def test_legacy_put_creates_default_only_in_empty_scope(env):
    first = env.client.put("/api/monitor/layouts/automations", json={"panels": [chat("a")]}).json()
    second = env.client.put("/api/monitor/layouts/automations", json={"panels": [chat("b")]}).json()
    grid = create(env).json()["layout"]
    by_id = env.client.put(f"/api/monitor/layouts/{grid['id']}", json={"panels": [chat("c")]}).json()

    assert (first["revision"], second["revision"]) == (1, 2) and keys(second) == ["b"] and set(first) == LAYOUT_KEYS
    assert (by_id["id"], by_id["name"], keys(by_id)) == (grid["id"], "Grade 2", ["c"])
    unknown = env.client.put(f"/api/monitor/layouts/{UNKNOWN}", json={"panels": []})
    assert refusal(unknown) == (404, "layout_not_found", None)


# -- the guard of Host and Origin ---------------------------------------------------------------------------------


@pytest.mark.parametrize("method,path,body", [
    ("POST", "", {"source": "automations", "name": "x"}), ("PATCH", "/automations", {"name": "x"}),
    ("DELETE", "/automations?revision=1", None), ("POST", "/automations/pin", {"panels": [chat("a")]}),
    ("POST", "/automations/unpin", {"keys": ["a"]}), ("POST", "/automations/move", {"direction": "later"}),
])
def test_foreign_origin_is_refused_on_every_write(env, method, path, body):
    response = env.client.request(method, GRIDS + path, json=body, headers={"origin": "https://evil.example"})

    assert response.status_code == 403 and rows(env) == []
