"""The unattended policy of an automation chat (ADR-AUT-01, table C3 of 03-arquiteto.md).

One parametrized case per row of the table. In "tool list" the order of the table is the order of evaluation, so
the fixed denials (rows 1 to 5) win over anything `allowed_tools` lists; "approve everything" allows every tool and
path and only denies row 1 (a question or a plan, nobody there to answer).
"""
from __future__ import annotations

import asyncio
import os
import subprocess
import time

import pytest

from app.chat import permissions
from app.chat.engine import ALLOWED_PERMISSION_MODES, CLI_PERMISSION_MODES, ConnectorPolicy, UnattendedPolicy
from app.chat.permissions import (
    REASON_BROWSER_UNATTENDED,
    REASON_CONNECTOR_NOT_ALLOWED,
    REASON_NO_USER,
    REASON_NOT_IN_ALLOWLIST,
    REASON_OUTSIDE,
    REASON_PROTECTED,
    REASON_PROTECTED_TOOL,
    REASON_UNKNOWN_TOOL,
    unattended_cli_mode,
    unattended_deny_message,
    unattended_verdict,
    unattended_verdict_off_loop,
)

CONNECTORS = ConnectorPolicy(allowed=("claude.ai Claude Docs",))
ALLOWED_CONNECTOR_TOOL = "mcp__claude_ai_Claude_Docs__read"
BLOCKED_CONNECTOR_TOOL = "mcp__claude_ai_Gmail__send"
PRODUCT_SERVERS = ("escritorio-cards",)
PRODUCT_TOOL = "mcp__escritorio-cards__card_create"
USER_MCP_TOOL = "mcp__my-own-server__do_it"


@pytest.fixture
def folders(tmp_path):
    cwd = tmp_path / "proj"
    extra = tmp_path / "extra"
    outside = tmp_path / "outside"
    for folder in (cwd, extra, outside):
        folder.mkdir()
    return str(cwd), [str(extra)], str(outside)


def verdict(folders, mode, tool, tool_input=None, allowed=()):
    cwd, add_dirs, _ = folders
    policy = UnattendedPolicy(mode=mode, allowed_tools=tuple(allowed), run_id="run-1")
    return unattended_verdict(
        policy, tool, tool_input or {}, cwd, add_dirs, CONNECTORS, permissions.product_tool_prefixes(PRODUCT_SERVERS),
    )


def inside(folders, name="a.txt"):
    return os.path.join(folders[0], name)


def outside(folders, name="a.txt"):
    return os.path.join(folders[2], name)


MODES = ("tool_list", "approve_all")
# "approve_all" has none of these denials: only "tool_list" does.
LIMITED = ("tool_list",)
ALLOW = ("allow", None)


# -- row 1: question and plan ------------------------------------------------------------------------------


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("tool", ["AskUserQuestion", "ExitPlanMode"])
def test_row1_a_question_or_a_plan_is_always_denied_even_when_listed(folders, mode, tool):
    assert verdict(folders, mode, tool, allowed=[tool]) == ("deny", REASON_NO_USER)


# -- the browser of the user (card 349): never in an automation, whatever the mode or the list --------------


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("name", ["list_connected_browsers", "select_browser", "navigate", "computer", "browser_batch",
                                  "some_tool_a_new_cli_adds"])
def test_a_browser_tool_is_always_denied_even_when_listed(folders, mode, name):
    tool = f"mcp__claude-in-chrome__{name}"
    expected = ("deny", REASON_BROWSER_UNATTENDED)
    assert verdict(folders, mode, tool, allowed=[tool]) == expected
    assert verdict(folders, mode, tool) == expected
    policy = UnattendedPolicy(mode=mode, allowed_tools=(tool,), run_id="run-1")
    # Not even a product server of the same name opens it.
    assert asyncio.run(unattended_verdict_off_loop(
        policy, tool, {}, folders[0], folders[1], CONNECTORS, ("mcp__claude-in-chrome__",))) == expected


def test_the_browser_denial_has_its_own_code_and_another_browser_server_is_not_touched(folders):
    assert REASON_BROWSER_UNATTENDED == "browser_not_allowed"
    assert REASON_BROWSER_UNATTENDED in permissions.UNATTENDED_REASONS
    assert "browser_not_allowed" in unattended_deny_message(REASON_BROWSER_UNATTENDED)
    assert verdict(folders, "approve_all", "mcp__playwright__browser_navigate") == ALLOW


# -- row 2: the tools that always ask in a supervised chat -------------------------------------------------


@pytest.mark.parametrize("mode", LIMITED)
@pytest.mark.parametrize("tool", sorted(permissions.ALWAYS_ASK_TOOLS))
def test_row2_always_ask_tools_are_always_denied_even_when_listed(folders, mode, tool):
    assert verdict(folders, mode, tool, allowed=[tool]) == ("deny", REASON_PROTECTED_TOOL)


# -- row 3: claude.ai connector outside the agent's allowlist ----------------------------------------------


@pytest.mark.parametrize("mode", LIMITED)
def test_row3_a_connector_outside_the_agent_allowlist_is_denied_even_when_listed(folders, mode):
    assert verdict(folders, mode, BLOCKED_CONNECTOR_TOOL, allowed=[BLOCKED_CONNECTOR_TOOL]) == (
        "deny", REASON_CONNECTOR_NOT_ALLOWED)


# -- row 4: edits outside the folders or on a protected path ------------------------------------------------


@pytest.mark.parametrize("mode", LIMITED)
@pytest.mark.parametrize("tool", sorted(permissions.EDIT_GATED_TOOLS))
def test_row4_an_edit_outside_the_folders_is_denied_even_when_listed(folders, mode, tool):
    key = permissions.EDIT_PATH_KEYS.get(tool, "file_path")
    assert verdict(folders, mode, tool, {key: outside(folders)}, allowed=[tool]) == ("deny", REASON_OUTSIDE)


@pytest.mark.parametrize("mode", LIMITED)
@pytest.mark.parametrize("relative", [".claude/settings.json", ".git/config", ".mcp.json", "sub/.git/HEAD"])
def test_row4_an_edit_on_a_protected_path_is_denied_even_when_listed(folders, mode, relative):
    target = os.path.join(folders[0], *relative.split("/"))
    assert verdict(folders, mode, "Write", {"file_path": target}, allowed=["Write"]) == ("deny", REASON_PROTECTED)


@pytest.mark.parametrize("mode", LIMITED)
def test_row4_path_variants_of_the_edit_gate_hold(folders, mode):
    cwd = folders[0]
    escaped = os.path.join(cwd, "..", "outside", "x.txt")
    assert verdict(folders, mode, "Write", {"file_path": escaped}, allowed=["Write"]) == ("deny", REASON_OUTSIDE)
    upper = os.path.join(cwd.upper(), ".CLAUDE", "settings.json")
    assert verdict(folders, mode, "Write", {"file_path": upper}, allowed=["Write"])[0] == "deny"
    if os.name == "nt":
        prefixed = "\\\\?\\" + os.path.join(cwd, ".git", "config")
        assert verdict(folders, mode, "Write", {"file_path": prefixed}, allowed=["Write"]) == (
            "deny", REASON_PROTECTED)
    assert verdict(folders, mode, "Write", {"file_path": "relative.txt"}, allowed=["Write"]) == (
        "deny", REASON_OUTSIDE)


@pytest.mark.parametrize("mode", LIMITED)
def test_row4_a_junction_inside_the_folder_that_points_outside_is_denied(folders, mode):
    cwd, _, out = folders
    link = os.path.join(cwd, "lnk")
    try:
        os.symlink(out, link, target_is_directory=True)
    except (OSError, NotImplementedError):
        if os.name != "nt":
            pytest.skip("symlinks are not available")
        made = subprocess.run(["cmd", "/c", "mklink", "/J", link, out], capture_output=True)
        if made.returncode != 0:
            pytest.skip("neither a symlink nor a junction could be created")
    target = os.path.join(link, "x.txt")
    assert verdict(folders, mode, "Write", {"file_path": target}, allowed=["Write"]) == ("deny", REASON_OUTSIDE)
    assert verdict(folders, mode, "Read", {"file_path": target}, allowed=["Read"]) == ("deny", REASON_OUTSIDE)


# -- row 5: reads outside the folders -----------------------------------------------------------------------


@pytest.mark.parametrize("mode", LIMITED)
@pytest.mark.parametrize("tool,key", [("Read", "file_path"), ("Glob", "path"), ("Grep", "path"),
                                      ("NotebookRead", "notebook_path")])
def test_row5_a_read_outside_the_folders_is_denied_even_when_listed(folders, mode, tool, key):
    assert verdict(folders, mode, tool, {key: outside(folders)}, allowed=[tool]) == ("deny", REASON_OUTSIDE)


@pytest.mark.parametrize("mode", LIMITED)
@pytest.mark.parametrize("tool_input", [
    {"pattern": "C:/Users/**/*.txt" if os.name == "nt" else "/home/**/*.txt"},
    {"pattern": "../**/*"},
    {"pattern": "src/../../x"},
    {"path": "~/secrets"},
    {"path": "..\\outside"},
])
def test_row5_a_glob_that_escapes_by_its_pattern_or_path_is_denied(folders, mode, tool_input):
    assert verdict(folders, mode, "Glob", tool_input, allowed=["Glob"]) == ("deny", REASON_OUTSIDE)


@pytest.mark.parametrize("mode", MODES)
def test_row5_a_read_with_no_path_uses_the_cwd_and_a_relative_path_is_read_from_it(folders, mode):
    assert verdict(folders, mode, "Grep", {"pattern": "x"}, allowed=["Grep"]) == ALLOW
    assert verdict(folders, mode, "Glob", {"pattern": "**/*.py"}, allowed=["Glob"]) == ALLOW
    assert verdict(folders, mode, "Glob", {"pattern": "*.py", "path": "src"}, allowed=["Glob"]) == ALLOW
    absolute_inside = os.path.join(folders[0], "src") + os.sep + "**"
    assert verdict(folders, mode, "Glob", {"pattern": absolute_inside}, allowed=["Glob"]) == ALLOW


@pytest.mark.parametrize("mode", MODES)
def test_row5_a_read_inside_an_added_folder_passes(folders, mode):
    target = os.path.join(folders[1][0], "notes.md")
    assert verdict(folders, mode, "Read", {"file_path": target}, allowed=["Read"]) == ALLOW


@pytest.mark.skipif(os.name != "nt", reason="UNC paths are a Windows thing")
@pytest.mark.parametrize("mode", LIMITED)
def test_row5_a_read_on_an_unregistered_network_host_is_denied_without_touching_the_network(folders, mode,
                                                                                            monkeypatch):
    monkeypatch.setattr(permissions.os.path, "realpath", lambda *_: pytest.fail("realpath must not run"))
    assert verdict(folders, mode, "Read", {"file_path": r"\\evil-host\share\x.txt"}, allowed=["Read"]) == (
        "deny", REASON_OUTSIDE)


# -- row 6: infrastructure tools ------------------------------------------------------------------------------


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("tool", sorted(permissions.UNATTENDED_INFRA_TOOLS))
def test_row6_infrastructure_tools_pass_without_being_listed(folders, mode, tool):
    assert verdict(folders, mode, tool) == ALLOW


# -- row 7: edits and reads inside the folders ---------------------------------------------------------------


@pytest.mark.parametrize("tool,key", [("Write", "file_path"), ("Edit", "file_path"), ("Read", "file_path"),
                                      ("NotebookEdit", "notebook_path")])
def test_row7_tool_list_allows_an_inside_edit_or_read_only_when_listed(folders, tool, key):
    assert verdict(folders, "tool_list", tool, {key: inside(folders)}, allowed=[tool]) == ALLOW
    assert verdict(folders, "tool_list", tool, {key: inside(folders)}) == ("deny", REASON_NOT_IN_ALLOWLIST)


@pytest.mark.parametrize("tool,key", [("Write", "file_path"), ("Edit", "file_path"), ("MultiEdit", "file_path"),
                                      ("Read", "file_path"), ("Glob", "path"), ("Grep", "path")])
def test_row7_approve_all_allows_an_inside_edit_or_read(folders, tool, key):
    assert verdict(folders, "approve_all", tool, {key: inside(folders)}) == ALLOW


# -- row 8: shells ----------------------------------------------------------------------------------------------


@pytest.mark.parametrize("tool", ["Bash", "PowerShell", "Monitor"])
def test_row8_shells(folders, tool):
    command = {"command": "echo hi"}
    assert verdict(folders, "tool_list", tool, command, allowed=[tool]) == ALLOW
    assert verdict(folders, "tool_list", tool, command) == ("deny", REASON_NOT_IN_ALLOWLIST)
    assert verdict(folders, "approve_all", tool, command) == ALLOW


# -- row 9: claude.ai connector inside the agent's allowlist ------------------------------------------------


def test_row9_an_allowed_connector(folders):
    assert verdict(folders, "tool_list", ALLOWED_CONNECTOR_TOOL, allowed=[ALLOWED_CONNECTOR_TOOL]) == ALLOW
    assert verdict(folders, "tool_list", ALLOWED_CONNECTOR_TOOL) == ("deny", REASON_NOT_IN_ALLOWLIST)
    assert verdict(folders, "approve_all", ALLOWED_CONNECTOR_TOOL) == ALLOW


# -- row 10: MCP servers of the product -------------------------------------------------------------------------


def test_row10_a_tool_of_the_product_mcp(folders):
    assert verdict(folders, "tool_list", PRODUCT_TOOL, allowed=[PRODUCT_TOOL]) == ALLOW
    assert verdict(folders, "tool_list", PRODUCT_TOOL) == ("deny", REASON_NOT_IN_ALLOWLIST)
    assert verdict(folders, "approve_all", PRODUCT_TOOL) == ALLOW


# -- row 11: sub-agents, skills and the web ----------------------------------------------------------------------


@pytest.mark.parametrize("tool", ["Agent", "Task", "Skill", "WebFetch", "WebSearch"])
def test_row11_opt_in_tools(folders, tool):
    assert verdict(folders, "tool_list", tool, allowed=[tool]) == ALLOW
    assert verdict(folders, "tool_list", tool) == ("deny", REASON_NOT_IN_ALLOWLIST)
    assert verdict(folders, "approve_all", tool) == ALLOW


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("listed,asked", [("Agent", "Task"), ("Task", "Agent")])
def test_row11_agent_and_task_are_one_name(folders, mode, listed, asked):
    """The hook sees a sub-agent as `Agent`, `permission_denials` names it `Task` (fact of phase A)."""
    assert verdict(folders, mode, asked, allowed=[listed]) == ALLOW


# -- row 12: anything else ---------------------------------------------------------------------------------------


@pytest.mark.parametrize("tool", ["BrandNewCliTool", USER_MCP_TOOL, "mcp__", "mcp__x", "mcp____y"])
def test_row12_an_unknown_tool_passes_only_when_listed_in_tool_list(folders, tool):
    assert verdict(folders, "tool_list", tool) == ("deny", REASON_UNKNOWN_TOOL)
    assert verdict(folders, "tool_list", tool, allowed=[tool]) == ALLOW
    assert verdict(folders, "approve_all", tool) == ALLOW


# -- across the table ------------------------------------------------------------------------------------------


@pytest.mark.parametrize("tool", ["CronCreate", "SendMessage", "EnterWorktree", "ScheduleWakeup", "DesignSync",
                                  "ExitWorktree", BLOCKED_CONNECTOR_TOOL])
def test_approve_all_allows_the_tools_that_used_to_be_fixed_denials(folders, tool):
    assert verdict(folders, "approve_all", tool) == ALLOW


@pytest.mark.parametrize("tool", ["Read", "Write", "Edit", "Glob", "Grep"])
def test_approve_all_allows_paths_outside_the_folders(folders, tool):
    key = "path" if tool in ("Glob", "Grep") else "file_path"
    assert verdict(folders, "approve_all", tool, {key: outside(folders)}) == ALLOW


def test_approve_all_allows_a_protected_path(folders):
    cwd = folders[0]
    assert verdict(folders, "approve_all", "Write", {"file_path": os.path.join(cwd, ".git", "config")}) == ALLOW


@pytest.mark.parametrize("tool", ["AskUserQuestion", "ExitPlanMode"])
def test_approve_all_still_denies_what_only_a_person_can_answer(folders, tool):
    assert verdict(folders, "approve_all", tool) == ("deny", REASON_NO_USER)


def test_the_verdict_is_only_ever_allow_or_deny(folders):
    for mode in MODES:
        for tool in ["Read", "Write", "Bash", "Agent", "AskUserQuestion", "X", PRODUCT_TOOL]:
            assert verdict(folders, mode, tool, {"file_path": inside(folders)})[0] in ("allow", "deny")


def test_garbage_input_fails_closed_in_tool_list(folders):
    for bad in ({"file_path": 3}, {"file_path": " " + inside(folders)}, {"file_path": "a\x00b"}):
        assert verdict(folders, "tool_list", "Read", bad, allowed=["Read"]) == ("deny", REASON_OUTSIDE)
        assert verdict(folders, "tool_list", "Write", bad, allowed=["Write"]) == ("deny", REASON_OUTSIDE)


# -- the CLI mode -----------------------------------------------------------------------------------------------


def test_the_cli_mode_of_each_policy_and_never_a_bypass():
    assert unattended_cli_mode(UnattendedPolicy(mode="tool_list")) == "default"
    assert unattended_cli_mode(UnattendedPolicy(mode="approve_all")) == "acceptEdits"
    seen = {unattended_cli_mode(UnattendedPolicy(mode=mode)) for mode in MODES}
    assert seen <= set(CLI_PERMISSION_MODES) - {"plan"}
    assert not seen & {"bypassPermissions", "dontAsk"}


def test_the_policy_is_not_a_mode_of_the_product():
    for mode in MODES:
        assert mode not in ALLOWED_PERMISSION_MODES


def test_an_unknown_policy_mode_has_no_cli_mode():
    with pytest.raises(ValueError):
        unattended_cli_mode(UnattendedPolicy(mode="fullAccess"))


# -- the message to the model -----------------------------------------------------------------------------------


def test_the_deny_message_says_nobody_is_there_and_never_asks_the_user():
    text = unattended_deny_message(REASON_OUTSIDE)
    assert "No user is present" in text and "outside_folders" in text
    assert "Do not try to reach the same effect another way" in text
    assert "ask the user" not in text
    question = unattended_deny_message(REASON_NO_USER)
    assert question.startswith("No user is present to answer")


# -- off the loop ------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_off_loop_verdict_matches_the_pure_one(folders):
    cwd, add_dirs, _ = folders
    policy = UnattendedPolicy(mode="approve_all")
    for tool, tool_input in [("Write", {"file_path": inside(folders)}), ("Read", {"file_path": outside(folders)}),
                             ("Agent", {}), ("ToolSearch", {})]:
        assert await unattended_verdict_off_loop(policy, tool, tool_input, cwd, add_dirs, CONNECTORS, ()) == \
            unattended_verdict(policy, tool, tool_input, cwd, add_dirs, CONNECTORS, ())


@pytest.mark.asyncio
async def test_a_path_resolution_that_does_not_finish_in_time_denies(folders, monkeypatch):
    cwd, add_dirs, _ = folders

    def slow(*args, **kwargs):
        time.sleep(0.5)
        return ("allow", None)

    monkeypatch.setattr(permissions, "unattended_verdict", slow)
    policy = UnattendedPolicy(mode="tool_list", allowed_tools=("Read",))
    started = asyncio.get_running_loop().time()
    result = await unattended_verdict_off_loop(policy, "Read", {"file_path": inside(folders)}, cwd, add_dirs,
                                               CONNECTORS, (), timeout=0.05)
    assert result == ("deny", REASON_OUTSIDE)
    assert asyncio.get_running_loop().time() - started < 0.4


# -- TaskStop, the shell family (review of phase B, decision 1) -------------------------------------------------------


def test_task_stop_is_approved_by_approve_all_like_the_shells(folders):
    assert verdict(folders, "approve_all", "TaskStop", {"task_id": "b1"}) == ("allow", None)
    assert verdict(folders, "approve_all", "Bash", {"command": "ls"}) == ("allow", None)


def test_task_stop_in_tool_list_needs_to_be_listed(folders):
    assert verdict(folders, "tool_list", "TaskStop", {"task_id": "b1"}) == ("deny", REASON_NOT_IN_ALLOWLIST)
    assert verdict(folders, "tool_list", "TaskStop", {"task_id": "b1"}, allowed=("TaskStop",)) == ("allow", None)


@pytest.mark.parametrize("tool", ["BashOutput", "KillShell", "TaskOutput"])
def test_the_tools_the_installed_cli_does_not_have_stay_denied_in_tool_list(folders, tool):
    assert verdict(folders, "tool_list", tool, {}) == ("deny", REASON_UNKNOWN_TOOL)


def test_the_mode_gate_of_the_ordinary_chat_does_not_cover_task_stop():
    """`TaskStop` joined the unattended shell family only: the ordinary chat keeps asking exactly what it asked."""
    assert "TaskStop" in permissions.UNATTENDED_SHELL_TOOLS
    assert "TaskStop" not in permissions.ACCEPT_EDITS_ASK_TOOLS
