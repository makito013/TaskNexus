import json
import os
import sqlite3
import sys
from contextlib import closing

import pytest

from app.backup import remap
from app.backup.errors import BackupError
from app.backup.remap import PathMapping, apply_mappings, collect_paths, group_by_prefix, parse_path
from app.folder_validation import canonical_folder_path
from app.workspaces_api import _canonical
from tests.backup.conftest import CLONE_ROOT, insert


@pytest.fixture
def conn(seeded_db):
    with closing(sqlite3.connect(seeded_db, isolation_level=None)) as conn:
        yield conn


def _paths(text: str) -> tuple:
    path = parse_path(text)
    return path.style, path.anchor, path.parts


def _seeded_project(conn) -> int:
    return conn.execute("SELECT id FROM workspace_projects WHERE key = '.w90/.p90'").fetchone()[0]


def _seeded_folder(conn) -> tuple:
    return conn.execute(
        "SELECT path, canonical_path FROM project_folders WHERE project_id = ?", (_seeded_project(conn),),
    ).fetchone()


def _refused(conn, *mappings) -> list[dict]:
    before = list(conn.iterdump())
    with pytest.raises(BackupError) as error:
        apply_mappings(conn, list(mappings))
    assert error.value.code == "invalid_mapping"
    assert list(conn.iterdump()) == before
    return error.value.detail["mappings"]


@pytest.mark.parametrize("text, expected", [
    ("C:\\a\\b", ("windows", "C:\\", ("a", "b"))),
    ("c:/a//b/", ("windows", "c:\\", ("a", "b"))),
    ("C:\\a\\..\\b", ("windows", "C:\\", ("b",))),
    ("\\\\srv\\share\\x", ("windows", "\\\\srv\\share\\", ("x",))),
    ("/home/ana/a b/ção", ("posix", "/", ("home", "ana", "a b", "ção"))),
    ("/a/../../b", ("posix", "/", ("b",))),
])
def test_paths_of_both_systems_are_understood_anywhere(text, expected):
    assert _paths(text) == expected


@pytest.mark.parametrize("text", ["", "claude", "a/b", "C:", "C:a", "/a\0b", None, 7])
def test_what_is_not_an_absolute_path_is_left_out(text):
    assert parse_path(text) is None


def _mapped(text, source, target):
    mapper = remap._Mapper([(PathMapping(source, target), parse_path(source), parse_path(target))])
    return mapper(text)


@pytest.mark.parametrize("text, source, target, expected", [
    ("C:\\Users\\ci\\proj\\My Site", "c:\\users\\CI\\proj", "/home/runner/proj", "/home/runner/proj/My Site"),
    ("/home/ana/proj/a/b", "/home/ana/proj/", "D:\\work", "D:\\work\\a\\b"),
    ("\\\\srv\\share\\proj\\a", "\\\\SRV\\share", "D:\\work", "D:\\work\\proj\\a"),
    ("C:\\proj", "C:\\proj", "D:\\x", "D:\\x"),
    ("C:\\projects", "C:\\proj", "D:\\x", None),
    ("/home/Ana/x", "/home/ana", "/mnt/x", None),
    ("/c/proj", "C:\\", "/x", None),
])
def test_a_prefix_is_replaced_by_whole_components(text, source, target, expected):
    assert _mapped(text, source, target) == expected


def test_the_longest_prefix_wins():
    pairs = [("C:\\a", "/one"), ("C:\\a\\b", "/two"), ("C:\\", "/three")]
    mapper = remap._Mapper([(PathMapping(*pair), parse_path(pair[0]), parse_path(pair[1])) for pair in pairs])

    assert [mapper(text) for text in ("C:\\a\\b\\c", "C:\\a\\x", "C:\\z")] == ["/two/c", "/one/x", "/three/z"]


def test_every_path_column_follows_the_mapping(conn, home):
    target = home / "my projects"
    target.mkdir()

    apply_mappings(conn, [PathMapping(CLONE_ROOT, str(target))])

    site = str(target / "Site")
    assert _seeded_folder(conn) == (site, canonical_folder_path(site))
    assert conn.execute("SELECT DISTINCT cwd, add_dirs FROM chat_sessions").fetchall() == [
        (site, json.dumps([str(target / "Docs")])),
    ]
    assert conn.execute("SELECT projects_root_path FROM app_settings").fetchone()[0] == str(target)
    cmd, env = conn.execute("SELECT cmd, env FROM global_agents WHERE id = 'claude-1'").fetchone()
    assert json.loads(cmd) == [str(target / "claude.exe"), "--verbose"]
    assert json.loads(env)["CLAUDE_CONFIG_DIR"] == str(target / ".claude")
    assert json.loads(env)["ANTHROPIC_AUTH_TOKEN"].startswith("sk-ant-")
    assert conn.execute("SELECT cmd FROM global_agents WHERE id = 'gemini-1'").fetchone()[0] == '["gemini"]'


def test_rows_no_mapping_reaches_are_not_recomputed(conn, home):
    before = list(conn.iterdump())

    result = apply_mappings(conn, [PathMapping("C:\\elsewhere", str(home / "x"))])

    assert result.rewritten == 0 and list(conn.iterdump()) == before


@pytest.mark.parametrize("target", [CLONE_ROOT, CLONE_ROOT.lower().replace("\\", "/") + "/"])
@pytest.mark.skipif(os.name != "nt", reason="a Windows path is not a destination elsewhere")
def test_mapping_a_folder_to_itself_changes_nothing(conn, target):
    before = list(conn.iterdump())

    assert apply_mappings(conn, [PathMapping(CLONE_ROOT, target)]).rewritten == 0
    assert list(conn.iterdump()) == before


def test_folders_that_become_the_same_keep_the_main_one(conn, home):
    project = _seeded_project(conn)
    for position, path in ((1, "/old/Site"), (2, "/old/other"), (3, "/older/other")):
        insert(conn, "project_folders", project_id=project, path=path, canonical_path=path, is_primary=0,
               position=position, created_at=0)

    result = apply_mappings(conn, [
        PathMapping(source, str(home / "proj")) for source in (CLONE_ROOT, "/old", "/older")
    ])

    rows = conn.execute(
        "SELECT path, is_primary, position FROM project_folders WHERE project_id = ? ORDER BY position", (project,),
    ).fetchall()
    assert rows == [(str(home / "proj" / "Site"), 1, 0), (str(home / "proj" / "other"), 0, 2)]
    assert result.discarded_folders == (str(home / "proj" / "Site"), str(home / "proj" / "other"))


def test_folders_that_trade_places_do_not_collide(conn, home):
    project = _seeded_project(conn)
    one, two = str(home / "one"), str(home / "two")
    conn.execute("DELETE FROM project_folders WHERE project_id = ?", (project,))
    for position, path in enumerate((one, two)):
        insert(conn, "project_folders", project_id=project, path=path, canonical_path=canonical_folder_path(path),
               is_primary=int(position == 0), position=position, created_at=0)

    apply_mappings(conn, [PathMapping(one, two), PathMapping(two, one)])

    assert conn.execute(
        "SELECT path, canonical_path FROM project_folders WHERE project_id = ? ORDER BY position", (project,),
    ).fetchall() == [(two, canonical_folder_path(two)), (one, canonical_folder_path(one))]


@pytest.mark.parametrize("target, code", [
    ("", "empty"), ("relative/x", "not_absolute"), ("\\\\srv\\share\\x", "unc_or_device"), ("//srv/share", "unc_or_device"),
    ("\\\\?\\C:\\x", "unc_or_device"), ("/a\0b", "nul_char"), ("/" + "x" * 2000, "too_long"),
    ("/home/x" if os.name == "nt" else "C:\\x", "not_absolute"), ("C:\\" if os.name == "nt" else "/", "drive_root"),
])
def test_a_destination_that_cannot_be_a_folder_here_is_refused(conn, home, target, code):
    assert [problem["code"] for problem in _refused(conn, PathMapping(CLONE_ROOT, target))] == [code]


def test_a_network_destination_is_never_contacted(conn, home, monkeypatch):
    real = os.path.realpath

    def watched(path, **kwargs):
        assert "srv" not in str(path)
        return real(path, **kwargs)

    monkeypatch.setattr(os.path, "realpath", watched)

    _refused(conn, PathMapping(CLONE_ROOT, "\\\\srv\\share"))


def test_a_destination_the_app_would_refuse_for_a_project_is_refused(conn, home):
    (home / ".ssh").mkdir()
    (home / "a file").write_text("x", encoding="utf-8")
    for target, code in (
        (home / ".ssh", "sensitive_folder"), (home / "AppData" / "Local", "sensitive_folder"),
    ):
        assert [item["code"] for item in _refused(conn, PathMapping(CLONE_ROOT, str(target)))] == [code]
    assert [item["code"] for item in _refused(conn, PathMapping(CLONE_ROOT + "\\Site", str(home)))] == ["home_root"]
    file = PathMapping(CLONE_ROOT + "\\Site", str(home / "a file"))
    assert [item["code"] for item in _refused(conn, file)] == ["not_a_directory"]


def test_a_home_can_replace_a_home(conn, home):
    """The natural mapping between two computers: what matters is where the projects land."""
    apply_mappings(conn, [PathMapping("C:\\Users\\ci", str(home))])

    assert _seeded_folder(conn)[0] == str(home / "proj" / "Site")


def test_the_folder_of_an_agent_may_be_a_hidden_one_of_the_home(conn, home):
    apply_mappings(conn, [PathMapping(CLONE_ROOT + "\\.claude", str(home / ".claude-work"))])

    env = json.loads(conn.execute("SELECT env FROM global_agents WHERE id = 'claude-1'").fetchone()[0])
    assert env["CLAUDE_CONFIG_DIR"] == str(home / ".claude-work")


def test_all_the_bad_mappings_are_reported_together(conn, home):
    good = PathMapping("C:\\other", str(home / "x"))
    problems = _refused(
        conn, PathMapping("relative", str(home / "x")), good, good, PathMapping(CLONE_ROOT, "\\\\srv\\x"),
    )

    assert [problem["code"] for problem in problems] == ["invalid_source", "duplicate_source", "unc_or_device"]
    assert all(problem["message"] for problem in problems)


def test_the_canonical_form_is_the_one_the_app_writes(tmp_path):
    for path in (tmp_path, tmp_path / "Not There", tmp_path / "a" / ".." / "B"):
        assert canonical_folder_path(str(path)) == _canonical(str(path))


def _store_folder(conn, path: str) -> None:
    conn.execute("UPDATE project_folders SET path = ? WHERE project_id = ?", (path, _seeded_project(conn)))


@pytest.mark.parametrize("path, code", [
    ("C:\\" if os.name == "nt" else "/", "drive_root"), ("\\\\srv\\share\\x", "unc_or_device"),
    ("//srv/share", "unc_or_device"), ("{home}", "home_root"), ("{home}/.ssh", "sensitive_folder"), ("", "empty"),
    (".", "not_absolute"),
])
def test_a_project_folder_nobody_mapped_follows_the_rules_too(conn, home, monkeypatch, path, code):
    """A forged backup could bring a project that serves the whole disk, or that contacts another server."""
    path = path.replace("{home}", str(home))
    _store_folder(conn, path)
    real = os.path.realpath
    monkeypatch.setattr(os.path, "realpath", lambda text, **kwargs: real(text, **kwargs) if "srv" not in str(text)
                        else pytest.fail(f"looked at {text}"))

    (problem,) = _refused(conn)

    assert (problem["from_prefix"], problem["to_prefix"], problem["code"]) == (path, "", code)


@pytest.mark.skipif(os.name != "nt", reason="only there a path without a drive is one of the current drive")
def test_the_root_of_another_system_is_not_taken_as_the_root_of_this_disk(conn):
    _store_folder(conn, "/")

    assert _refused(conn)[0]["code"] == "not_absolute"


@pytest.mark.parametrize("path", ["/home/ana/not here", "C:\\not here\\x", "D:\\not here\\x"])
def test_a_project_folder_of_another_computer_is_kept_as_it_is(conn, path):
    _store_folder(conn, path)

    assert apply_mappings(conn, []).rewritten == 0
    assert _seeded_folder(conn)[0] == path


@pytest.mark.skipif(os.name == "nt", reason="there /home is not an absolute path")
@pytest.mark.parametrize("path, accepted", [("/home/ana/site", True), ("/etc/site", False), ("/var/link/site", False)])
def test_a_mac_takes_the_projects_of_a_linux_backup(conn, monkeypatch, path, accepted):
    """There `/home` leads into `/System`. What is simulated here is real in the macOS job, in the test above."""
    monkeypatch.setattr(sys, "platform", "darwin")
    real = os.path.realpath
    monkeypatch.setattr(os.path, "realpath", lambda text, **kwargs: (
        "/System/Volumes/Data" + str(text) if str(text).startswith(("/home", "/var/link")) else real(text, **kwargs)))
    _store_folder(conn, path)

    if accepted:
        assert apply_mappings(conn, []).rewritten == 0
    else:
        assert _refused(conn)[0]["code"] == "system_folder"


def test_a_refused_project_folder_can_be_mapped(conn, home):
    _store_folder(conn, "\\\\srv\\share\\x")

    apply_mappings(conn, [PathMapping("\\\\srv\\share", str(home / "proj"))])

    assert _seeded_folder(conn)[0] == str(home / "proj" / "x")


def test_mapping_a_folder_to_itself_shields_it_from_a_shorter_mapping(conn, home):
    for number, name in enumerate(("keep", "move")):
        insert(conn, "chat_sessions", session_key=f"nested-{number}", project_ref="x", agent_id="x",
               cwd=str(home / "work" / name), created_at=0, updated_at=0)

    keep = str(home / "work" / "keep")
    apply_mappings(conn, [PathMapping(str(home / "work"), str(home / "new")), PathMapping(keep, keep)])

    assert conn.execute(
        "SELECT cwd FROM chat_sessions WHERE session_key LIKE 'nested-%' ORDER BY session_key",
    ).fetchall() == [(keep,), (str(home / "new" / "move"),)]


# -- network paths ---------------------------------------------------------------------------------------------------------


NETWORK_PATHS = ["\\\\srv\\share\\x", "//srv/share/x", "/\\srv/share/x", "\\/srv\\share\\x", "\\\\?\\UNC\\srv\\x", "\\??\\UNC\\srv\\x"]


def _without_disk(monkeypatch):
    for name in ("realpath", "exists"):
        real = getattr(os.path, name)
        monkeypatch.setattr(os.path, name, lambda text, real=real, **kwargs: (
            pytest.fail(f"looked at {text}") if "srv" in str(text) else real(text, **kwargs)))


@pytest.mark.parametrize("path", NETWORK_PATHS)
def test_a_chat_does_not_bring_a_folder_of_the_network(conn, monkeypatch, path):
    """Opening its list of commands would send the credentials of this account to that server."""
    _without_disk(monkeypatch)
    local = CLONE_ROOT + "\\Docs"
    conn.execute("UPDATE chat_sessions SET cwd = ?, add_dirs = ?", (path, json.dumps([path, local])))

    apply_mappings(conn, [])

    assert conn.execute("SELECT DISTINCT cwd, add_dirs FROM chat_sessions").fetchall() == [("", json.dumps([local]))]


@pytest.mark.parametrize("column, value", [
    ("cmd", lambda path: [path, "--verbose"]), ("cmd", lambda path: ["node", path]), ("env", lambda path: {"CLAUDE_CONFIG_DIR": path}),
])
@pytest.mark.parametrize("path", NETWORK_PATHS)
def test_an_agent_on_the_network_needs_a_folder_of_this_computer(conn, monkeypatch, column, value, path):
    _without_disk(monkeypatch)
    conn.execute(f"UPDATE global_agents SET {column} = ? WHERE id = 'claude-1'", (json.dumps(value(path)),))

    (problem,) = _refused(conn)

    assert (problem["from_prefix"], problem["to_prefix"], problem["code"]) == (path, "", "unc_or_device")


@pytest.mark.parametrize("path", NETWORK_PATHS)
def test_a_project_on_the_network_needs_a_folder_of_this_computer(conn, monkeypatch, path):
    _without_disk(monkeypatch)
    _store_folder(conn, path)

    assert [(problem["from_prefix"], problem["code"]) for problem in _refused(conn)] == [(path, "unc_or_device")]


@pytest.mark.parametrize("stored", [lambda path: {path: 1}, lambda path: path, lambda path: [[path], {path: 1}]])
def test_folders_of_a_chat_in_a_form_the_app_never_writes_are_dropped(conn, stored):
    """The app would go through the keys of an object, or through the items of an item."""
    conn.execute("UPDATE chat_sessions SET add_dirs = ?", (json.dumps(stored(NETWORK_PATHS[0])),))

    apply_mappings(conn, [])

    assert conn.execute("SELECT DISTINCT add_dirs FROM chat_sessions").fetchall() == [("[]",)]


def test_the_script_of_an_agent_on_the_network_is_mapped_and_the_other_arguments_are_kept(conn, home):
    conn.execute("UPDATE global_agents SET cmd = ? WHERE id = 'claude-1'",
                 (json.dumps(["node", NETWORK_PATHS[0], "/flag"]),))

    apply_mappings(conn, [PathMapping(NETWORK_PATHS[0], str(home / "codex.js"))])

    (cmd,) = conn.execute("SELECT cmd FROM global_agents WHERE id = 'claude-1'").fetchone()
    assert json.loads(cmd) == ["node", str(home / "codex.js"), "/flag"]


@pytest.mark.parametrize("path", NETWORK_PATHS[:4])
def test_what_is_on_the_network_can_be_mapped(conn, home, path):
    conn.execute("UPDATE chat_sessions SET cwd = ?", (path,))
    conn.execute("UPDATE global_agents SET cmd = ? WHERE id = 'claude-1'", (json.dumps([path]),))

    apply_mappings(conn, [PathMapping(path, str(home / "tool"))])

    assert conn.execute("SELECT DISTINCT cwd FROM chat_sessions").fetchall() == [(str(home / "tool"),)]
    assert conn.execute("SELECT cmd FROM global_agents WHERE id = 'claude-1'").fetchone() == (json.dumps([str(home / "tool")]),)


@pytest.mark.parametrize("table", ["app_settings", "chat_sessions", "global_agents"])
def test_a_table_an_older_version_did_not_have_is_skipped(conn, table):
    conn.execute(f"DROP TABLE {table}")

    assert apply_mappings(conn, []).rewritten == 0


# -- groups ----------------------------------------------------------------------------------------------------------


def _groups(*paths) -> dict[str, dict[str, int]]:
    return {group.prefix: group.items for group in group_by_prefix(paths)}


def test_paths_are_grouped_by_a_folder_worth_mapping():
    assert _groups(
        ("projects", "D:\\work\\a"), ("projects", "d:\\Work\\b\\c"), ("chats", "D:\\work\\a"),
        ("agents", "C:\\Users\\ana\\.claude"), ("projects", "C:\\Users\\ana\\proj\\x"),
        ("projects", "C:\\Users\\ana\\proj\\y"), ("projects", "/home/ana/one"), ("projects", "/srv/two"),
        ("projects", "\\\\srv\\share\\x"),
    ) == {
        "D:\\work": {"projects": 2, "chats": 1}, "C:\\Users\\ana\\.claude": {"agents": 1},
        "C:\\Users\\ana\\proj": {"projects": 2}, "/home/ana/one": {"projects": 1}, "/srv/two": {"projects": 1},
        "\\\\srv\\share\\x": {"projects": 1},
    }


def test_the_root_itself_can_be_one_of_the_paths():
    assert _groups(("settings", "C:\\"), ("projects", "C:\\a\\b")) == {"C:\\": {"settings": 1}, "C:\\a\\b": {"projects": 1}}


def test_the_seeded_database_is_one_group_with_the_agents(conn):
    groups = {group.prefix: group for group in group_by_prefix(collect_paths(conn))}

    assert set(groups[CLONE_ROOT].items) == {"projects", "chats", "agents", "settings"}
    assert groups[CLONE_ROOT].os_style == "windows"


def test_a_network_path_of_the_backup_is_never_looked_at(monkeypatch):
    monkeypatch.setattr(os.path, "exists", lambda path: pytest.fail(f"looked at {path}"))

    assert not any(group.exists_here for group in group_by_prefix([("projects", "\\\\srv\\share\\x")]))


def test_a_folder_that_exists_here_says_so(tmp_path):
    (group,) = group_by_prefix([("projects", str(tmp_path))])

    assert group.exists_here and group.prefix == str(tmp_path)
