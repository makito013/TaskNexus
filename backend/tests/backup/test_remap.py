import json
import os
import sqlite3
from contextlib import closing

import pytest

from app.backup import remap
from app.backup.errors import BackupError
from app.backup.remap import PathMapping, apply_mappings, collect_paths, group_by_prefix, parse_path
from app.folder_validation import canonical_folder_path
from app.workspaces_api import _canonical
from tests.backup.conftest import CLONE_ROOT, insert
from tests.registry_helpers import fake_profile_env


@pytest.fixture
def home(tmp_path, monkeypatch):
    """The temporary folder is inside the real profile, which the rules for project folders refuse."""
    folder = tmp_path / "home"
    folder.mkdir()
    for name, value in fake_profile_env(folder).items():
        monkeypatch.setenv(name, value)
    return folder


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
