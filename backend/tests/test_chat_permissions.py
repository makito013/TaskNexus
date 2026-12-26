"""Permission policy (ADR-44) and the promise that nothing is ever written to settings (CA06a)."""
from __future__ import annotations

import asyncio
import hashlib
import os
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.chat import permissions, sdk_engine
from app.chat.engine import PermissionDecision

SESSION_ALLOW = {"type": "addRules", "rules": [{"toolName": "Write", "ruleContent": None}],
                 "behavior": "allow", "destination": "session"}


def test_classify_tells_questions_plans_and_tools_apart():
    assert permissions.classify("AskUserQuestion") == "question"
    assert permissions.classify("ExitPlanMode") == "plan"
    assert permissions.classify("Write") == "tool"
    assert permissions.classify("mcp__claude_ai_Claude_Docs__guide") == "tool"


@pytest.mark.parametrize("destination", ["localSettings", "userSettings", "projectSettings", "session", None])
def test_add_rules_allow_is_kept_and_always_rewritten_to_the_session(destination):
    raw = [{"type": "addRules", "rules": [{"toolName": "Bash", "ruleContent": "npm test"}],
            "behavior": "allow", "destination": destination}]

    assert permissions.sanitize_suggestions(raw) == [{
        "type": "addRules", "rules": [{"toolName": "Bash", "ruleContent": "npm test"}],
        "behavior": "allow", "destination": "session",
    }]


@pytest.mark.parametrize("dropped", [
    {"type": "setMode", "mode": "bypassPermissions", "destination": "session"},
    {"type": "addDirectories", "directories": ["C:/"], "destination": "localSettings"},
    {"type": "removeDirectories", "directories": ["C:/"]},
    {"type": "replaceRules", "rules": [{"toolName": "Bash"}], "behavior": "allow"},
    {"type": "removeRules", "rules": [{"toolName": "Bash"}], "behavior": "allow"},
    {"type": "addRules", "rules": [{"toolName": "Bash"}], "behavior": "deny"},
    {"type": "addRules", "rules": [{"toolName": "Bash"}], "behavior": "ask"},
    {"type": "addRules", "rules": [], "behavior": "allow"},
    {"type": "addRules", "rules": [{"toolName": ""}], "behavior": "allow"},
    "not a dict",
])
def test_every_other_suggestion_is_dropped(dropped):
    assert permissions.sanitize_suggestions([dropped]) == []


def test_sanitize_tolerates_garbage():
    assert permissions.sanitize_suggestions(None) == []
    assert permissions.sanitize_suggestions("x") == []


def test_minimal_rule_is_the_whole_tool_without_content():
    rule = permissions.minimal_session_rule("Write")

    assert rule["rules"] == [{"toolName": "Write", "ruleContent": None}]
    assert rule["destination"] == "session" and rule["behavior"] == "allow"


def test_deny_message_is_english_and_tells_the_model_not_to_work_around_it():
    text = permissions.deny_message("not now")

    assert "Do not try to achieve the same effect another way" in text and "not now" in text
    assert "Do not try" in permissions.deny_message(None)


def _decide(**overrides):
    base = dict(tool_name="Write", tool_input={"file_path": "a"}, suggestions=[], connector=None,
                behavior="allow", scope="once")
    base.update(overrides)
    return permissions.build_decision(**base)


def test_allow_once_remembers_nothing():
    decision = _decide()

    assert decision.behavior == "allow" and decision.updated_permissions == []


def test_allow_for_the_conversation_uses_the_sanitised_suggestion_or_the_minimal_rule():
    assert _decide(scope="session", suggestions=[SESSION_ALLOW]).updated_permissions == [SESSION_ALLOW]
    fallback = _decide(scope="session").updated_permissions
    assert fallback[0]["destination"] == "session" and fallback[0]["rules"][0]["toolName"] == "Write"


def test_a_connector_tool_can_never_be_allowed_for_the_conversation():
    with pytest.raises(permissions.ScopeNotAllowed):
        _decide(scope="session", connector="claude.ai Claude Docs")
    assert _decide(scope="once", connector="claude.ai Claude Docs").behavior == "allow"
    assert permissions.allow_session_possible("mcp__x__y", [], "claude.ai Claude Docs") is False


def _content_rule(tool_name, content):
    return {"type": "addRules", "rules": [{"toolName": tool_name, "ruleContent": content}],
            "behavior": "allow", "destination": "session"}


@pytest.mark.parametrize("tool_name,tool_input", [
    ("Bash", {"command": "echo ok > C:/tmp/x.txt"}),
    ("Bash", {}),
])
def test_bash_can_only_be_allowed_once(tool_name, tool_input):
    assert permissions.allow_session_possible(tool_name, [], None) is False
    with pytest.raises(permissions.ScopeNotAllowed):
        _decide(tool_name=tool_name, tool_input=tool_input, scope="session")
    assert _decide(tool_name=tool_name, tool_input=tool_input, scope="once").behavior == "allow"


@pytest.mark.parametrize("tool_name", ["Write", "Edit"])
def test_a_tool_whose_rule_has_no_content_can_be_allowed_for_the_conversation(tool_name):
    assert permissions.allow_session_possible(tool_name, [], None) is True
    assert permissions.allow_session_possible(tool_name, [_content_rule(tool_name, None)], None) is True
    rules = _decide(tool_name=tool_name, scope="session").updated_permissions
    assert rules[0]["rules"] == [{"toolName": tool_name, "ruleContent": None}]


@pytest.mark.parametrize("tool_name,content", [("WebFetch", "domain:example.com"), ("Read", "//C:/tmp/**")])
def test_a_cli_suggestion_with_rule_content_cannot_be_allowed_for_the_conversation(tool_name, content):
    suggestions = [_content_rule(tool_name, content)]

    assert permissions.allow_session_possible(tool_name, suggestions, None) is False
    with pytest.raises(permissions.ScopeNotAllowed):
        _decide(tool_name=tool_name, suggestions=suggestions, scope="session")
    assert _decide(tool_name=tool_name, suggestions=suggestions, scope="once").updated_permissions == []


def test_one_content_rule_among_several_makes_the_whole_request_once_only():
    suggestions = [_content_rule("Write", None), _content_rule("WebFetch", "domain:example.com")]

    assert permissions.allow_session_possible("Write", suggestions, None) is False


def test_unknown_scope_is_refused():
    with pytest.raises(permissions.ScopeNotAllowed):
        _decide(scope="forever")


def test_deny_carries_the_guiding_message_and_the_interrupt_flag():
    decision = _decide(behavior="deny", message="no files", interrupt=True)

    assert (decision.behavior, decision.interrupt) == ("deny", True)
    assert "no files" in decision.message


def test_answers_become_updated_input_only_for_a_question():
    question = _decide(tool_name="AskUserQuestion", tool_input={"questions": []}, answers={"Color?": "Blue"})
    other = _decide(answers={"x": "y"})

    assert question.updated_input == {"questions": [], "answers": {"Color?": "Blue"}}
    assert other.updated_input is None


def test_the_sdk_result_uses_the_classes_it_is_given_and_permissions_imports_nothing():
    class Allow:
        def __init__(self, updated_input=None, updated_permissions=None):
            self.updated_input, self.updated_permissions = updated_input, updated_permissions

    class Deny:
        def __init__(self, message="", interrupt=False):
            self.message, self.interrupt = message, interrupt

    sdk = SimpleNamespace(PermissionResultAllow=Allow, PermissionResultDeny=Deny)

    allow = sdk_engine.permission_result(sdk, PermissionDecision(
        behavior="allow", updated_permissions=[SESSION_ALLOW]))
    deny = sdk_engine.permission_result(sdk, PermissionDecision(behavior="deny", message="m", interrupt=True))

    wire = allow.updated_permissions[0].to_dict()
    assert wire["destination"] == "session"
    assert wire["rules"] == [{"toolName": "Write"}]  # a null ruleContent never goes on the wire
    assert SESSION_ALLOW["rules"][0] == {"toolName": "Write", "ruleContent": None}  # the decision is not touched
    assert (deny.message, deny.interrupt) == ("m", True)
    assert "claude_agent_sdk" not in Path(permissions.__file__).read_text(encoding="utf-8").replace(
        "never imports the SDK", "")


# -- CA06a: no decision writes a settings file ----------------------------------------------------------


def _hash_tree(*roots: Path) -> dict[str, str]:
    result = {}
    for root in roots:
        for path in sorted(root.rglob("*")):
            if path.is_file():
                result[str(path)] = hashlib.sha256(path.read_bytes()).hexdigest()
    return result


@pytest.mark.asyncio
@pytest.mark.parametrize("behavior,scope", [("allow", "once"), ("allow", "session"), ("deny", "once")])
async def test_no_decision_touches_any_settings_file(tmp_path, monkeypatch, behavior, scope):
    """Fake HOME and a project with `.claude/settings.local.json`: the files hash the same
    before and after a decision made through the runtime with the scripted engine."""
    from tests.chat_fakes import Rig

    home = tmp_path / "home"
    (home / ".claude").mkdir(parents=True)
    (home / ".claude" / "settings.json").write_text('{"permissions": {"allow": []}}', encoding="utf-8")
    project = tmp_path / "proj"
    (project / ".claude").mkdir(parents=True)
    (project / ".claude" / "settings.local.json").write_text("{}", encoding="utf-8")
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    before = _hash_tree(home, project)

    async with Rig(tmp_path / "chat.db") as rig:
        runtime = await rig.start()
        waiting = rig.engine.last.ask_permission(
            "Write", {"file_path": "a.txt"}, suggestions=[{**SESSION_ALLOW, "destination": "localSettings"}])
        await rig.wait_for(lambda: runtime.pending)
        pid = next(iter(runtime.pending))
        await runtime.decide(pid, behavior=behavior, scope=scope, by="ws")
        result = await asyncio.wait_for(waiting, 2)

    assert result.behavior == behavior
    for update in result.updated_permissions:
        assert update["destination"] == "session"
    assert _hash_tree(home, project) == before
    assert os.path.exists(home / ".claude" / "settings.json")


# -- the closed list of "allow for this conversation" (Decision 1 of 2026-11-10) ---------------------------


@pytest.mark.parametrize("tool_name", ["Write", "Edit", "MultiEdit"])
def test_the_file_editing_tools_can_be_allowed_for_the_conversation(tool_name):
    assert permissions.allow_session_possible(tool_name, [], None) is True


@pytest.mark.parametrize("tool_name", [
    "Bash", "PowerShell", "Task", "Skill", "NotebookEdit", "AskUserQuestion", "ExitPlanMode",
    "WebFetch", "Read", "Glob", "SomeToolANewCliAdds", "mcp__claude_ai_Claude_Docs__guide", "mcp__escritorio-cards__criar_card",
])
def test_every_other_tool_can_only_be_allowed_once(tool_name):
    assert permissions.allow_session_possible(tool_name, [], None) is False
    with pytest.raises(permissions.ScopeNotAllowed):
        permissions.build_decision(tool_name=tool_name, tool_input={}, suggestions=[], connector=None,
                                   behavior="allow", scope="session")
    assert permissions.build_decision(tool_name=tool_name, tool_input={}, suggestions=[], connector=None,
                                      behavior="allow", scope="once").updated_permissions == []


def test_a_connector_tool_stays_once_only_even_with_a_listed_name():
    assert permissions.allow_session_possible("Write", [], "claude.ai Claude Docs") is False


def test_a_suggestion_that_names_another_tool_or_carries_content_blocks_the_button():
    other_tool = [{"type": "addRules", "rules": [{"toolName": "PowerShell", "ruleContent": None}],
                   "behavior": "allow", "destination": "session"}]
    with_content = [{"type": "addRules", "rules": [{"toolName": "Write", "ruleContent": "C:/x/*"}],
                     "behavior": "allow", "destination": "session"}]

    assert permissions.allow_session_possible("Write", other_tool, None) is False
    assert permissions.allow_session_possible("Write", with_content, None) is False


def test_the_card_and_the_refusal_use_the_same_list():
    for tool_name in ("Write", "PowerShell", "Task"):
        possible = permissions.allow_session_possible(tool_name, [], None)
        try:
            permissions.build_decision(tool_name=tool_name, tool_input={}, suggestions=[], connector=None,
                                       behavior="allow", scope="session")
            granted = True
        except permissions.ScopeNotAllowed:
            granted = False
        assert possible is granted


# -- Write/Edit stay inside the conversation's folders (Decision 2) --------------------------------------


def test_an_edit_inside_the_cwd_or_an_added_folder_passes_and_one_outside_asks(tmp_path):
    cwd, extra, outside = tmp_path / "proj", tmp_path / "extra", tmp_path / "other"
    for folder in (cwd / "sub", extra, outside):
        folder.mkdir(parents=True)
    verdict = lambda path, tool="Edit": permissions.edit_path_verdict(  # noqa: E731
        tool, {"file_path": str(path)}, str(cwd), [str(extra)])

    assert verdict(cwd / "a.txt") is None
    assert verdict(cwd / "sub" / "deep" / "new.txt", "Write") is None
    assert verdict(extra / "b.txt") is None
    assert verdict(outside / "c.txt") == "ask"
    assert verdict(tmp_path / "proj-sibling" / "d.txt") == "ask"  # a prefix of the name is not inside


def test_dot_dot_slashes_relative_paths_and_case_are_normalised(tmp_path):
    cwd = tmp_path / "Proj"
    cwd.mkdir()
    outside = tmp_path / "out.txt"
    escaped = f"{cwd}{os.sep}..{os.sep}out.txt"

    assert permissions.edit_path_verdict("Edit", {"file_path": escaped}, str(cwd), []) == "ask"
    assert permissions.edit_path_verdict("Edit", {"file_path": r"..\out.txt"}, str(cwd), []) == "ask"
    assert permissions.edit_path_verdict("Edit", {"file_path": "a/b.txt"}, str(cwd), []) == "ask"  # raw relative: asks
    assert permissions.edit_path_verdict("Edit", {"file_path": str(cwd / "a.txt").replace("\\", "/")}, str(cwd), []) is None
    if os.name == "nt":  # Windows paths ignore case
        assert permissions.edit_path_verdict("Edit", {"file_path": str(cwd / "a.txt").upper()}, str(cwd), []) is None
        assert permissions.edit_path_verdict("Edit", {"file_path": str(outside).upper()}, str(cwd), []) == "ask"


def test_a_link_inside_the_folder_that_points_outside_asks(tmp_path):
    cwd, outside = tmp_path / "proj", tmp_path / "secret"
    cwd.mkdir()
    outside.mkdir()
    link = cwd / "link"
    try:
        os.symlink(outside, link, target_is_directory=True)
    except (OSError, NotImplementedError):
        if os.name != "nt":
            pytest.skip("symlinks are not available")
        import subprocess

        made = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(outside)], capture_output=True)
        if made.returncode != 0:
            pytest.skip("neither a symlink nor a junction could be created")

    assert permissions.edit_path_verdict("Write", {"file_path": str(link / "x.txt")}, str(cwd), []) == "ask"


def test_a_missing_or_odd_path_asks_and_other_tools_are_not_gated(tmp_path):
    cwd = str(tmp_path)
    for tool_input in ({}, {"file_path": ""}, {"file_path": None}, {"file_path": 3}, "text", None,
                       {"file_path": "bad\x00name"}):
        assert permissions.edit_path_verdict("Write", tool_input, cwd, []) == "ask"
    assert permissions.edit_path_verdict("Read", {"file_path": "C:/elsewhere/x"}, cwd, []) is None
    assert permissions.edit_path_verdict("PowerShell", {"command": "x"}, cwd, []) is None


@pytest.mark.parametrize("make", [
    lambda inside, outside: "~/x.txt",
    lambda inside, outside: "~",
    lambda inside, outside: "~\\x.txt",
    lambda inside, outside: " " + str(inside / "a.txt"),
    lambda inside, outside: str(inside / "a.txt") + " ",
    lambda inside, outside: "\t" + str(inside / "a.txt"),
    lambda inside, outside: "\n" + str(inside / "a.txt"),
    lambda inside, outside: str(inside / "a.txt") + "\n",
    lambda inside, outside: '"' + str(inside / "a.txt") + '"',
    lambda inside, outside: "'" + str(inside / "a.txt") + "'",
    lambda inside, outside: "a.txt",
    lambda inside, outside: "sub/x.txt",
    lambda inside, outside: "./a.txt",
    lambda inside, outside: "../other/out.txt",
    lambda inside, outside: " " + str(outside / "out.txt"),
    lambda inside, outside: '"' + str(outside / "out.txt") + '"',
], ids=["tilde-slash", "tilde-alone", "tilde-backslash", "leading-space", "trailing-space", "leading-tab",
        "leading-newline", "trailing-newline", "double-quoted", "single-quoted", "bare-name", "relative",
        "dot-relative", "dotdot-relative", "outside-leading-space", "outside-quoted"])
def test_anything_that_is_not_a_clean_absolute_path_asks_even_when_it_could_resolve_inside(tmp_path, make):
    inside, outside = tmp_path / "proj", tmp_path / "other"
    inside.mkdir()
    outside.mkdir()

    assert permissions.edit_path_verdict("Edit", {"file_path": make(inside, outside)}, str(inside), []) == "ask"
    assert permissions.edit_path_verdict("Write", {"file_path": str(inside / "a.txt")}, str(inside), []) is None


# -- the file-editing tools as a group, and where each keeps its path ----------------------------------


@pytest.mark.parametrize("tool_name", ["Write", "Edit", "MultiEdit", "NotebookEdit"])
def test_the_edit_gate_covers_every_file_editing_tool(tool_name, tmp_path):
    key = permissions.EDIT_PATH_KEYS.get(tool_name, "file_path")
    cwd, outside = tmp_path / "proj", tmp_path / "elsewhere"
    cwd.mkdir()
    outside.mkdir()

    assert tool_name in permissions.EDIT_GATED_TOOLS
    assert permissions.edit_path_verdict(tool_name, {key: str(cwd / "a.txt")}, str(cwd), []) is None
    assert permissions.edit_path_verdict(tool_name, {key: str(outside / "a.txt")}, str(cwd), []) == "ask"


def test_a_notebook_edit_is_gated_by_its_notebook_path_not_by_file_path(tmp_path):
    cwd = tmp_path / "proj"
    cwd.mkdir()

    assert permissions.edit_path_verdict("NotebookEdit", {"notebook_path": str(cwd / "n.ipynb")}, str(cwd), []) is None
    assert permissions.edit_path_verdict("NotebookEdit", {"file_path": str(cwd / "n.ipynb")}, str(cwd), []) == "ask"
    assert permissions.edit_gate_reason(
        "NotebookEdit", {"notebook_path": str(cwd / ".claude" / "x.ipynb")}, str(cwd), []
    ) == permissions.REASON_PROTECTED


def test_the_session_list_does_not_grow_with_the_gate_list():
    assert permissions.SESSION_ALLOWED_TOOLS == frozenset({"Write", "Edit", "MultiEdit"})
    assert permissions.SESSION_ALLOWED_TOOLS < permissions.EDIT_GATED_TOOLS
    assert permissions.GATE_REASONS == {
        "outside_folders", "protected_path", "shell_in_accept_edits", "protected_tool", "browser_action"}


# -- protected paths (P1): .claude/**, .git (folder or file) and .mcp.json, inside the folders --------------


def _make_link(link: Path, target: Path) -> None:
    try:
        os.symlink(target, link, target_is_directory=True)
        return
    except (OSError, NotImplementedError):
        if os.name != "nt":
            pytest.skip("symlinks are not available")
    import subprocess

    made = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)], capture_output=True)
    if made.returncode != 0:
        pytest.skip("neither a symlink nor a junction could be created")


def _protected(cwd, relative, tool="Write", add_dirs=(), raw=None):
    key = permissions.EDIT_PATH_KEYS.get(tool, "file_path")
    path = raw if raw is not None else os.path.join(str(cwd), *relative.split("/"))
    return permissions.protected_path_verdict(tool, {key: path}, str(cwd), list(add_dirs))


@pytest.mark.skipif(os.name != "nt", reason="the trailing dot and blank are dropped by Windows only")
@pytest.mark.parametrize("relative", [
    ".git./config", ".claude./settings.json", ".claude /settings.json", ".git /config", ".mcp.json.", ".mcp.json ",
])
def test_windows_drops_trailing_dots_and_blanks_so_those_spellings_are_protected(tmp_path, relative):
    cwd = tmp_path / "proj"
    cwd.mkdir()
    raw = str(cwd) + os.sep + relative.replace("/", os.sep)

    assert _protected(cwd, relative, raw=raw) == "ask"


@pytest.mark.parametrize("relative", [
    ".claude/settings.json", ".claude/settings.local.json", ".claude/hooks/x.py", ".claude/agents/a.md",
    ".claude/skills/s/SKILL.md", ".claude/commands/c.md", ".claude/new-folder-that-does-not-exist-yet/x",
    ".mcp.json", "sub/.mcp.json", "a/b/c/.mcp.json",
    ".git/config", ".git/hooks/pre-commit", "sub/.git/config", ".git",
    ".GIT/config", ".Claude/settings.json", ".CLAUDE/settings.local.json", ".MCP.JSON",
    "sub/../.git/config", "sub/../.claude/settings.json", "./.claude/settings.json",
])
def test_the_protected_paths_ask_in_every_spelling(tmp_path, relative):
    cwd = tmp_path / "proj"
    (cwd / "sub").mkdir(parents=True)
    raw = str(cwd) + os.sep + relative.replace("/", os.sep)

    assert _protected(cwd, relative, raw=raw) == "ask"
    assert permissions.edit_gate_reason("Write", {"file_path": raw}, str(cwd), []) == permissions.REASON_PROTECTED


@pytest.mark.parametrize("relative", [
    "src/git.py", "docs/.gitignore", "my.claude/x", ".claudeish/x", ".mcp.json.bak", "mcp.json", "notes.txt",
    "sub/deep/file.md", ".gitattributes", "a.git/x", "x.claude",
])
def test_ordinary_paths_with_a_similar_name_do_not_ask(tmp_path, relative):
    cwd = tmp_path / "proj"
    cwd.mkdir()
    raw = os.path.join(str(cwd), *relative.split("/"))

    assert _protected(cwd, relative) is None
    assert permissions.edit_gate_reason("Write", {"file_path": raw}, str(cwd), []) is None


@pytest.mark.skipif(os.name != "nt", reason="alternate data streams are an NTFS feature")
@pytest.mark.parametrize("relative", [
    ".claude/settings.json::$DATA", ".git::$INDEX_ALLOCATION", ".git::$INDEX_ALLOCATION/config",
    "notes.txt:stream", ".mcp.json::$DATA",
])
def test_an_alternate_data_stream_asks(tmp_path, relative):
    cwd = tmp_path / "proj"
    cwd.mkdir()

    assert _protected(cwd, relative) == "ask"


def test_a_folder_that_does_not_exist_yet_is_still_protected_by_component(tmp_path):
    cwd = tmp_path / "proj"
    cwd.mkdir()  # no .claude, no .git

    assert _protected(cwd, ".claude/settings.local.json") == "ask"
    assert _protected(cwd, ".git/config") == "ask"
    assert _protected(cwd, ".mcp.json") == "ask"


def test_a_git_file_of_a_worktree_is_protected_like_the_folder(tmp_path):
    cwd = tmp_path / "wt"
    cwd.mkdir()
    (cwd / ".git").write_text("gitdir: elsewhere", encoding="utf-8")

    assert _protected(cwd, ".git") == "ask"


def test_a_link_to_the_claude_folder_is_protected_through_its_target(tmp_path):
    cwd = tmp_path / "proj"
    (cwd / ".claude").mkdir(parents=True)
    _make_link(cwd / "lnk", cwd / ".claude")

    assert _protected(cwd, "lnk/settings.json") == "ask"
    assert _protected(cwd, "lnk/hooks/x.py") == "ask"


def test_a_link_called_git_to_another_folder_is_protected_by_its_name(tmp_path):
    cwd, other = tmp_path / "proj", tmp_path / "proj" / "gitdata"
    other.mkdir(parents=True)
    _make_link(cwd / ".git", other)

    assert _protected(cwd, ".git/config") == "ask"  # lexical component, though the target is gitdata


def test_a_link_to_an_ordinary_folder_inside_is_not_protected(tmp_path):
    cwd = tmp_path / "proj"
    (cwd / "real").mkdir(parents=True)
    _make_link(cwd / "alias", cwd / "real")

    assert _protected(cwd, "alias/x.txt") is None


def test_an_added_folder_is_protected_the_same_way(tmp_path):
    cwd, extra = tmp_path / "proj", tmp_path / "extra"
    cwd.mkdir()
    extra.mkdir()

    assert _protected(cwd, "x", add_dirs=[extra], raw=str(extra / ".git" / "config")) == "ask"
    assert _protected(cwd, "x", add_dirs=[extra], raw=str(extra / ".claude" / "settings.json")) == "ask"
    assert _protected(cwd, "x", add_dirs=[extra], raw=str(extra / "ok" / "a.txt")) is None


def test_a_cwd_that_is_inside_a_claude_folder_does_not_make_every_file_protected(tmp_path):
    cwd = tmp_path / ".claude" / "worktrees" / "x"
    cwd.mkdir(parents=True)

    assert _protected(cwd, "src/app.py") is None
    assert _protected(cwd, "notes.txt") is None
    assert _protected(cwd, ".claude/settings.json") == "ask"  # a .claude folder INSIDE the cwd still is
    assert permissions.edit_gate_reason("Edit", {"file_path": str(cwd / "src" / "app.py")}, str(cwd), []) is None


def test_a_cwd_written_another_way_is_judged_by_the_same_rule(tmp_path):
    ordinary = tmp_path / "plain" / "x"
    ordinary.mkdir(parents=True)
    roots = [str(ordinary), str(ordinary).replace("\\", "/"), str(ordinary) + os.sep]

    for root in roots:
        assert permissions.protected_path_verdict("Write", {"file_path": str(ordinary / "file.txt")}, root, []) is None
        assert permissions.protected_path_verdict("Write", {"file_path": str(ordinary / ".git" / "x")}, root, []) == "ask"


def test_outside_the_folders_wins_over_protected_and_non_edit_tools_are_not_gated(tmp_path):
    cwd, outside = tmp_path / "proj", tmp_path / "elsewhere"
    cwd.mkdir()
    (outside / ".claude").mkdir(parents=True)
    target = {"file_path": str(outside / ".claude" / "settings.json")}

    assert permissions.edit_gate_reason("Write", target, str(cwd), []) == permissions.REASON_OUTSIDE
    assert permissions.protected_path_verdict("Write", target, str(cwd), []) is None
    assert permissions.edit_gate_reason("Read", {"file_path": str(cwd / ".claude" / "x")}, str(cwd), []) is None
    assert permissions.edit_gate_reason("Bash", {"command": "cat .claude/x"}, str(cwd), []) is None
    assert permissions.protected_path_verdict("Read", {"file_path": str(cwd / ".git" / "config")}, str(cwd), []) is None


@pytest.mark.parametrize("tool_input", [{}, {"file_path": ""}, {"file_path": None}, {"file_path": 3}, "text", None,
                                        {"file_path": "bad\x00name"}, {"file_path": "relative/.git/config"}])
def test_the_protection_fails_closed_on_input_it_cannot_read(tmp_path, tool_input):
    assert permissions.protected_path_verdict("Write", tool_input, str(tmp_path), []) == "ask"


def test_an_unreadable_root_does_not_raise(tmp_path):
    target = {"file_path": str(tmp_path / "a.txt")}

    assert permissions.edit_gate_reason("Write", target, "\x00bad", []) == permissions.REASON_OUTSIDE
    assert permissions.protected_path_verdict("Write", {"file_path": str(tmp_path / ".git" / "config")}, "\x00bad", []) is None


# -- "allow for this conversation" never covers a protected path (P4) ----------------------------------------


def test_the_restricted_flag_closes_the_conversation_button():
    assert permissions.allow_session_possible("Write", [], None) is True
    assert permissions.allow_session_possible("Write", [], None, restricted=False) is True
    assert permissions.allow_session_possible("Write", [], None, restricted=True) is False
    assert permissions.allow_session_possible("Write", [SESSION_ALLOW], None, restricted=True) is False


def test_a_conversation_rule_is_refused_for_a_protected_path_even_with_valid_suggestions(tmp_path):
    cwd = tmp_path / "proj"
    cwd.mkdir()
    protected = {"file_path": str(cwd / ".claude" / "settings.local.json")}
    ordinary = {"file_path": str(cwd / "notes.txt")}
    common = dict(tool_name="Write", suggestions=[SESSION_ALLOW], connector=None, behavior="allow")

    with pytest.raises(permissions.ScopeNotAllowed):
        permissions.build_decision(tool_input=protected, scope="session", cwd=str(cwd), add_dirs=[], **common)
    once = permissions.build_decision(tool_input=protected, scope="once", cwd=str(cwd), add_dirs=[], **common)
    assert once.behavior == "allow" and once.updated_permissions == []
    granted = permissions.build_decision(tool_input=ordinary, scope="session", cwd=str(cwd), add_dirs=[], **common)
    assert granted.updated_permissions == [SESSION_ALLOW]


def test_build_decision_without_a_folder_keeps_the_old_behaviour(tmp_path):
    protected = {"file_path": str(tmp_path / ".git" / "config")}

    decision = permissions.build_decision(tool_name="Write", tool_input=protected, suggestions=[SESSION_ALLOW],
                                          connector=None, behavior="allow", scope="session")
    assert decision.updated_permissions == [SESSION_ALLOW]


def test_a_denial_is_never_blocked_by_the_protection(tmp_path):
    decision = permissions.build_decision(
        tool_name="Write", tool_input={"file_path": str(tmp_path / ".git" / "config")}, suggestions=[], connector=None,
        behavior="deny", scope="session", cwd=str(tmp_path), add_dirs=[])

    assert decision.behavior == "deny"


@pytest.mark.skipif(os.name != "nt", reason="8.3 short names are a Windows feature")
def test_an_eight_dot_three_short_name_of_a_protected_folder_is_seen_through_its_long_name(tmp_path):
    import ctypes

    cwd = tmp_path / "proj"
    (cwd / ".claude").mkdir(parents=True)
    buffer = ctypes.create_unicode_buffer(260)
    ctypes.windll.kernel32.GetShortPathNameW(str(cwd / ".claude"), buffer, 260)
    if not buffer.value or buffer.value.lower() == str(cwd / ".claude").lower():
        pytest.skip("this volume has no short names")

    assert _protected(cwd, "x", raw=os.path.join(buffer.value, "settings.json")) == "ask"


def test_an_unreadable_added_folder_does_not_hide_a_protected_name_under_the_cwd(tmp_path):
    cwd, other = tmp_path / "proj", tmp_path / "proj" / "gitdata"
    other.mkdir(parents=True)
    _make_link(cwd / ".git", other)
    target = {"file_path": str(cwd / ".git" / "config")}

    assert permissions.protected_path_verdict("Write", target, str(cwd), ["\x00bad", str(tmp_path / "elsewhere")]) == "ask"
    assert permissions.protected_path_verdict("Write", {"file_path": str(cwd / "src" / "a.txt")}, str(cwd), ["\x00bad"]) is None


# -- a folder of the chat that is itself, or sits inside, a protected folder (QA finding 1) -----------------


def _verdict(cwd, target, add_dirs=()):
    return permissions.protected_path_verdict("Write", {"file_path": str(target)}, str(cwd), [str(d) for d in add_dirs])


@pytest.mark.parametrize("parts", [
    (".claude",), (".claude", "agents"), (".claude", "agents", "deep"), (".claude", "worktrees"),
    (".git",), (".git", "modules", "x"), (".git", "worktrees", "w"), (".CLAUDE", "hooks"), (".GIT.",),
])
def test_a_cwd_that_is_or_sits_inside_a_protected_folder_protects_everything_under_it(tmp_path, parts):
    cwd = tmp_path.joinpath("repo", *parts)
    cwd.mkdir(parents=True)

    assert _verdict(cwd, cwd / "file.txt") == "ask"
    assert _verdict(cwd, cwd / "sub" / "file.txt") == "ask"
    assert permissions.edit_gate_reason("Write", {"file_path": str(cwd / "file.txt")}, str(cwd), []) == permissions.REASON_PROTECTED


@pytest.mark.parametrize("parts", [
    (".claude", "worktrees", "x"), (".claude", "worktrees", "x", "deep"), ("a", ".claude", "worktrees", "feature-1"),
])
def test_a_cwd_inside_a_claude_worktree_keeps_ordinary_files_free_contingency_c9(tmp_path, parts):
    cwd = tmp_path.joinpath("repo", *parts)
    cwd.mkdir(parents=True)

    assert _verdict(cwd, cwd / "src" / "app.py") is None
    assert _verdict(cwd, cwd / "notes.txt") is None
    assert _verdict(cwd, cwd / ".claude" / "settings.json") == "ask"
    assert _verdict(cwd, cwd / ".git") == "ask"
    assert _verdict(cwd, cwd / "sub" / ".mcp.json") == "ask"


def test_a_worktree_of_git_whose_dot_git_is_a_file_keeps_ordinary_files_free(tmp_path):
    cwd = tmp_path / "wt"
    cwd.mkdir()
    (cwd / ".git").write_text("gitdir: ../main/.git/worktrees/wt", encoding="utf-8")

    assert _verdict(cwd, cwd / "src" / "a.py") is None
    assert _verdict(cwd, cwd / ".git") == "ask"


def test_a_claude_worktree_whose_own_path_goes_through_git_is_protected(tmp_path):
    cwd = tmp_path / "repo" / ".git" / "x" / ".claude" / "worktrees" / "w"
    cwd.mkdir(parents=True)

    assert _verdict(cwd, cwd / "src" / "a.py") == "ask"


def test_a_second_claude_in_the_path_is_judged_again(tmp_path):
    cwd = tmp_path / "repo" / ".claude" / "worktrees" / "w" / ".claude" / "agents"
    cwd.mkdir(parents=True)

    assert _verdict(cwd, cwd / "a.md") == "ask"


@pytest.mark.parametrize("parts,protected", [
    ((".claude",), True), ((".claude", "agents"), True), ((".claude", "worktrees"), True),
    ((".claude", "worktrees", "x"), False), ((".git",), True), ((".git", "hooks"), True), (("src",), False),
])
def test_an_added_folder_follows_the_same_rule(tmp_path, parts, protected):
    cwd = tmp_path / "proj"
    cwd.mkdir()
    extra = tmp_path.joinpath("other", *parts)
    extra.mkdir(parents=True)

    assert (_verdict(cwd, extra / "f.txt", [extra]) == "ask") is protected


def test_an_ordinary_cwd_with_a_protected_added_folder_only_protects_the_added_one(tmp_path):
    cwd, extra = tmp_path / "proj", tmp_path / "other" / ".claude" / "agents"
    cwd.mkdir()
    extra.mkdir(parents=True)

    assert _verdict(cwd, cwd / "a.txt", [extra]) is None
    assert _verdict(cwd, extra / "a.md", [extra]) == "ask"


def test_a_link_into_the_claude_folder_used_as_the_cwd_is_protected_through_its_target(tmp_path):
    real = tmp_path / "repo" / ".claude" / "agents"
    real.mkdir(parents=True)
    link = tmp_path / "alias"
    _make_link(link, real)

    assert _verdict(link, link / "a.md") == "ask"


# -- phase 2, rework: the long-path prefix, the unreadable branches, the extra folders, the loop ----------------


@pytest.mark.skipif(os.name != "nt", reason="Windows path spellings")
@pytest.mark.parametrize("prefix", ["\\\\?\\", "//?/", "\\\\.\\", "\\??\\"])
def test_a_protected_path_with_a_win32_prefix_is_a_protected_path_with_no_conversation_rule(tmp_path, prefix):
    cwd = tmp_path / "proj"
    (cwd / ".claude").mkdir(parents=True)
    spelled = {"file_path": prefix + str(cwd / ".claude" / "settings.json")}
    ordinary = {"file_path": prefix + str(cwd / "notes.txt")}

    assert permissions.edit_gate_reason("Write", spelled, str(cwd), []) == permissions.REASON_PROTECTED
    # any other path written with the prefix still asks: the system reads that spelling literally
    assert permissions.edit_gate_reason("Write", ordinary, str(cwd), []) == permissions.REASON_OUTSIDE
    assert permissions.edit_gate_reason("Write", {"file_path": str(cwd / "notes.txt")}, str(cwd), []) is None
    with pytest.raises(permissions.ScopeNotAllowed):
        permissions.build_decision(tool_name="Write", tool_input=spelled, suggestions=[SESSION_ALLOW], connector=None,
                                   behavior="allow", scope="session", cwd=str(cwd), add_dirs=[])


@pytest.mark.skipif(os.name != "nt", reason="Windows path spellings")
@pytest.mark.parametrize("prefix", ["\\\\?\\", "//?/", "\\\\.\\", "\\??\\"])
@pytest.mark.parametrize("aim", ["claude", "outside"])
def test_a_win32_prefixed_path_through_a_dotted_junction_asks(tmp_path, prefix, aim):
    cwd = tmp_path / "proj"
    (cwd / ".claude").mkdir(parents=True)
    (tmp_path / "elsewhere").mkdir()
    (cwd / "cfg").mkdir()  # the ordinary folder the plain name reaches
    aimed_at = cwd / ".claude" if aim == "claude" else tmp_path / "elsewhere"
    # the literal name `cfg.` (trailing dot) can only be made through the prefixed spelling
    import _winapi

    try:
        _winapi.CreateJunction(str(aimed_at), "\\\\?\\" + str(cwd / "cfg."))
    except OSError:
        pytest.skip("a junction with a literal trailing-dot name could not be created")
    tool_input = {"file_path": prefix + str(cwd / "cfg.") + "\\settings.json"}

    assert permissions.edit_gate_reason("Write", tool_input, str(cwd), []) is not None
    assert asyncio.run(permissions.edit_gate_reason_off_loop("Write", tool_input, str(cwd), [])) is not None


@pytest.mark.skipif(os.name != "nt", reason="Windows path spellings")
@pytest.mark.parametrize("raw,plain", [
    ("\\\\?\\C:\\a\\b", "C:\\a\\b"), ("//?/C:/a/b", "C:/a/b"), ("\\\\.\\C:\\a", "C:\\a"),
    ("\\\\?\\UNC\\srv\\share\\a", "\\\\srv\\share\\a"), ("//?/unc/srv/share/a", "\\\\srv/share/a"),
    ("C:\\a\\b", "C:\\a\\b"), ("\\\\srv\\share\\a", "\\\\srv\\share\\a"),
])
def test_the_win32_prefix_comes_off_and_nothing_else_does(raw, plain):
    assert permissions._without_win32_prefix(raw) == plain


def test_a_target_that_cannot_be_read_asks_and_one_unreadable_folder_hides_no_match(tmp_path, monkeypatch):
    cwd, extra = tmp_path / "proj", tmp_path / "extra"
    target = {"file_path": str(extra / ".claude" / "settings.json")}
    real = permissions._canonical

    def unreadable_for(*needles):
        def canonical(path):
            if any(needle in path for needle in needles):
                raise OSError("cannot resolve")
            return real(path)
        return canonical

    # the target itself cannot be resolved: the gate does not let it pass in silence
    monkeypatch.setattr(permissions, "_canonical", unreadable_for("settings.json"))
    assert permissions.protected_path_verdict("Write", target, str(cwd), [str(extra)]) == "ask"
    # one folder that cannot be resolved is skipped, the protected match under the other one still asks
    monkeypatch.setattr(permissions, "_canonical", unreadable_for("proj"))
    assert permissions.protected_path_verdict("Write", target, str(cwd), [str(extra)]) == "ask"
    # and with only that folder unreadable and nothing under the other, nothing is invented
    ordinary = {"file_path": str(extra / "notes.txt")}
    assert permissions.protected_path_verdict("Write", ordinary, str(cwd), [str(extra)]) is None


def test_a_protected_path_inside_an_extra_folder_is_protected_for_the_card_and_for_the_decision(tmp_path):
    cwd, extra = tmp_path / "proj", tmp_path / "extra"
    (extra / ".claude").mkdir(parents=True)
    cwd.mkdir()
    target = {"file_path": str(extra / ".claude" / "agents" / "a.md")}

    assert permissions.edit_gate_reason("Write", target, str(cwd), [str(extra)]) == permissions.REASON_PROTECTED
    with pytest.raises(permissions.ScopeNotAllowed):
        permissions.build_decision(tool_name="Write", tool_input=target, suggestions=[SESSION_ALLOW], connector=None,
                                   behavior="allow", scope="session", cwd=str(cwd), add_dirs=[str(extra)])
    granted = permissions.build_decision(
        tool_name="Write", tool_input={"file_path": str(extra / "notes.txt")}, suggestions=[SESSION_ALLOW],
        connector=None, behavior="allow", scope="session", cwd=str(cwd), add_dirs=[str(extra)])
    assert granted.updated_permissions == [SESSION_ALLOW]


class _SlowResolution:
    """`realpath` of a share that does not answer: a call that takes `seconds` on the thread it runs on."""

    def __init__(self, monkeypatch, seconds):
        self.threads: list[int] = []
        real = permissions._canonical

        def slow(path):
            import threading
            import time

            self.threads.append(threading.get_ident())
            time.sleep(seconds)
            return real(path)

        monkeypatch.setattr(permissions, "_canonical", slow)
        monkeypatch.setattr(permissions, "PATH_RESOLVE_TIMEOUT_SECONDS", 0.2)


@pytest.mark.asyncio
async def test_a_path_that_does_not_resolve_in_time_asks_and_never_holds_the_event_loop(tmp_path, monkeypatch):
    import threading

    slow = _SlowResolution(monkeypatch, 0.8)
    ticks = 0

    async def ticker():
        nonlocal ticks
        while True:
            await asyncio.sleep(0.01)
            ticks += 1

    task = asyncio.ensure_future(ticker())
    started = asyncio.get_running_loop().time()
    reason = await permissions.edit_gate_reason_off_loop(
        "Write", {"file_path": str(tmp_path / "a.txt")}, str(tmp_path), [])
    elapsed = asyncio.get_running_loop().time() - started
    task.cancel()

    assert reason == permissions.REASON_OUTSIDE  # failing closed
    assert elapsed < 0.7 and ticks >= 5  # the loop kept running while the resolution was stuck
    assert threading.get_ident() not in slow.threads  # and the resolution ran elsewhere


@pytest.mark.asyncio
async def test_a_path_that_resolves_in_time_gives_the_same_answer_as_the_synchronous_gate(tmp_path):
    (tmp_path / ".claude").mkdir()
    for name, expected in (("a.txt", None), (".claude/settings.json", permissions.REASON_PROTECTED), ("../x.txt", permissions.REASON_OUTSIDE)):
        raw = {"file_path": str(tmp_path / name)}
        assert await permissions.edit_gate_reason_off_loop("Write", raw, str(tmp_path), []) == expected
        assert permissions.edit_gate_reason("Write", raw, str(tmp_path), []) == expected
    assert await permissions.edit_gate_reason_off_loop("Read", {"file_path": "x"}, str(tmp_path), []) is None


@pytest.mark.asyncio
async def test_a_cancelled_resolution_answers_nothing(tmp_path, monkeypatch):
    _SlowResolution(monkeypatch, 0.5)
    monkeypatch.setattr(permissions, "PATH_RESOLVE_TIMEOUT_SECONDS", 30.0)
    task = asyncio.ensure_future(permissions.edit_gate_reason_off_loop(
        "Write", {"file_path": str(tmp_path / "a.txt")}, str(tmp_path), []))
    await asyncio.sleep(0.05)
    task.cancel()

    with pytest.raises(asyncio.CancelledError):
        await task


@pytest.mark.asyncio
async def test_a_conversation_rule_that_cannot_be_checked_in_time_is_refused_and_a_once_is_not(tmp_path, monkeypatch):
    _SlowResolution(monkeypatch, 0.8)
    common = dict(tool_name="Write", tool_input={"file_path": str(tmp_path / "a.txt")}, suggestions=[SESSION_ALLOW],
                  connector=None, behavior="allow", cwd=str(tmp_path), add_dirs=[])

    with pytest.raises(permissions.ScopeNotAllowed):
        await permissions.build_decision_off_loop(scope="session", **common)
    once = await permissions.build_decision_off_loop(scope="once", **common)
    assert once.behavior == "allow" and once.updated_permissions == []


# --- Network paths are judged by their text: nothing resolves them before the user approves -----------------------

NETWORK_TARGETS = [
    r"\\evil\share\a.txt", "//evil/share/a.txt", r"\/evil/share/a.txt", r"/\evil\share\a.txt",
    r"\\?\UNC\evil\share\a.txt", "//?/unc/evil/share/a.txt", r"\\.\UNC\evil\share\a.txt",
    r"\??\UNC\evil\share\a.txt", r"\\evil@80\DavWWWRoot\a.txt", r"\\evil@SSL\DavWWWRoot\a.txt",
    r"\\?\WebDavRedirector\evil\share\a.txt", r"\\?\Mup\evil\share\a.txt",
    r"\\?\GLOBALROOT\Device\Mup\evil\share\a.txt", "//?/GLOBALROOT/Device/WebDavRedirector/evil/share/a.txt",
]


class _NothingResolves:
    """Records the gate's own resolver and makes `os.path.realpath` fail the test if anything calls it."""

    def __init__(self, monkeypatch):
        self.calls: list[str] = []
        real = permissions._canonical

        def spy(path):
            self.calls.append(path)
            return real(path)

        monkeypatch.setattr(permissions, "_canonical", spy)

        def forbidden(path, *args, **kwargs):
            raise AssertionError(f"realpath called for {path!r}")

        monkeypatch.setattr(permissions.os.path, "realpath", forbidden)


@pytest.mark.skipif(os.name != "nt", reason="Windows path spellings")
@pytest.mark.parametrize("tool_name,key", [("Write", "file_path"), ("Edit", "file_path"), ("NotebookEdit", "notebook_path")])
@pytest.mark.parametrize("target", NETWORK_TARGETS)
def test_a_network_target_outside_the_folders_asks_without_resolving_anything(tmp_path, monkeypatch, tool_name, key, target):
    cwd = tmp_path / "proj"
    cwd.mkdir()
    tool_input = {key: target}
    spy = _NothingResolves(monkeypatch)

    assert permissions.edit_gate_reason(tool_name, tool_input, str(cwd), []) in (permissions.REASON_OUTSIDE, permissions.REASON_PROTECTED)
    assert permissions.edit_path_verdict(tool_name, tool_input, str(cwd), []) == "ask"
    assert permissions.protected_path_verdict(tool_name, tool_input, str(cwd), []) == "ask"
    assert spy.calls == []


@pytest.mark.skipif(os.name != "nt", reason="Windows path spellings")
def test_a_network_target_outside_the_registered_folders_is_outside_even_with_a_protected_name(tmp_path, monkeypatch):
    cwd = tmp_path / "proj"
    cwd.mkdir()
    spy = _NothingResolves(monkeypatch)

    def reason(path):
        return permissions.edit_gate_reason("Write", {"file_path": path}, str(cwd), [])

    assert reason(r"\\evil\share\a.txt") == permissions.REASON_OUTSIDE
    assert reason(r"\\evil\share\.claude\settings.json") == permissions.REASON_OUTSIDE  # no prefix: outside first
    assert reason(r"\\?\UNC\evil\share\a.txt") == permissions.REASON_OUTSIDE
    assert reason(r"\\?\UNC\evil\share\.claude\settings.json") == permissions.REASON_OUTSIDE
    assert reason("//?/unc/evil/share/proj/.git./config") == permissions.REASON_OUTSIDE
    # a local protected path with the prefix is untouched by this: still protected (rule of round 3)
    (cwd / ".claude").mkdir()
    spy.calls.clear()
    monkeypatch.undo()
    assert reason("\\\\?\\" + str(cwd / ".claude" / "settings.json")) == permissions.REASON_PROTECTED
    # the conversation rule keeps what it was for an outside target: it may be remembered (the hook asks anyway)
    outside = {"file_path": r"\\evil\share\a.txt"}
    granted = permissions.build_decision(tool_name="Write", tool_input=outside, suggestions=[SESSION_ALLOW], connector=None,
                                         behavior="allow", scope="session", cwd=str(cwd), add_dirs=[])
    assert granted.updated_permissions == [SESSION_ALLOW]


@pytest.mark.skipif(os.name != "nt", reason="Windows path spellings")
@pytest.mark.parametrize("as_extra", [False, True])
def test_a_network_folder_the_user_registered_holds_its_targets_and_nothing_else(tmp_path, monkeypatch, as_extra):
    root = r"\\srv\share\proj"
    local = str(tmp_path / "local")
    cwd, extra = (local, [root]) if as_extra else (root, [])
    calls: list[str] = []

    def textual(path):  # stands in for the real resolution, which would reach the registered host
        calls.append(path)
        return os.path.normcase(os.path.normpath(permissions._without_win32_prefix(path)))

    monkeypatch.setattr(permissions, "_canonical", textual)

    def reason(path):
        return permissions.edit_gate_reason("Write", {"file_path": path}, cwd, extra)

    assert reason(r"\\srv\share\proj\src\a.txt") is None
    assert reason("//SRV/Share/proj/src/a.txt") is None  # slashes and case do not matter
    assert reason(r"\\srv\share\proj\.claude\settings.json") == permissions.REASON_PROTECTED
    calls.clear()
    for outside in (r"\\srv\share\proj\..\other\a.txt", r"\\srv\share\proj2\a.txt", r"\\srv\share\a.txt",
                    r"\\srv2\share\proj\a.txt", r"\\evil\share\proj\a.txt", r"\\?\Mup\srv\share\proj\a.txt"):
        assert reason(outside) == permissions.REASON_OUTSIDE, outside
    assert calls == []  # none of them was resolved, not even next to the registered folder


@pytest.mark.skipif(os.name != "nt", reason="Windows path spellings")
@pytest.mark.asyncio
@pytest.mark.parametrize("target", [r"\\10.255.255.1\share\a.txt", r"\\?\UNC\10.255.255.1\share\a.txt",
                                    r"\\10.255.255.1@80\DavWWWRoot\a.txt"])
async def test_a_network_target_that_would_not_answer_is_refused_at_once_not_after_the_timeout(tmp_path, monkeypatch, target):
    slow = _SlowResolution(monkeypatch, 30)  # a host that never answers
    monkeypatch.setattr(permissions, "PATH_RESOLVE_TIMEOUT_SECONDS", 5.0)  # the real limit
    started = asyncio.get_running_loop().time()

    reason = await permissions.edit_gate_reason_off_loop("Write", {"file_path": target}, str(tmp_path), [])
    elapsed = asyncio.get_running_loop().time() - started

    assert reason == permissions.REASON_OUTSIDE
    assert elapsed < 1.0, elapsed  # waiting for the limit would have taken 5 s
    assert slow.threads == []  # and nothing reached the resolver


@pytest.mark.skipif(os.name != "nt", reason="Windows path spellings")
def test_local_paths_are_not_taken_for_network_paths(tmp_path):
    for raw in (str(tmp_path / "a.txt"), "\\\\?\\" + str(tmp_path / "a.txt"), "C:/a/b", r"\\?\C:\unc\mup\a.txt",
                r"\\?\Volume{1}\a"):
        assert permissions._is_network_text(raw) is False, raw
