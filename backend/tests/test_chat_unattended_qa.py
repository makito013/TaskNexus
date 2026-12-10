"""QA probes for the unattended policy (phase B): edges the developer's tests do not pin.

Pure functions only (no CLI, no network). Each case states the expectation of table C3; a failing case is a bug in
the code, not a weak test.
"""
from __future__ import annotations

import os

import pytest

from app.chat import permissions
from app.chat.engine import ConnectorPolicy, UnattendedPolicy
from app.chat.normalizer import rate_limit_rejection
from app.chat.permissions import unattended_verdict

CONNECTORS = ConnectorPolicy(allowed=("claude.ai Claude Docs",))
MODES = ("tool_list", "approve_all")


@pytest.fixture
def folders(tmp_path):
    cwd = tmp_path / "proj"
    outside = tmp_path / "outside"
    (cwd / "sub").mkdir(parents=True)
    outside.mkdir()
    return str(cwd), str(outside)


def verdict(folders, mode, tool, tool_input=None, allowed=(), prefixes=("mcp__escritorio-cards__",)):
    policy = UnattendedPolicy(mode=mode, allowed_tools=tuple(allowed), run_id="r")
    return unattended_verdict(policy, tool, tool_input or {}, folders[0], [], CONNECTORS, prefixes)


# -- connectors and product prefixes: look-alike names must not inherit an allowance ---------------------------


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("tool", [
    "mcp__claude_ai_Claude_Docs_evil__read",   # shares the text prefix, not the server
    "mcp__claude_ai_Claude_Doc__read",
    "mcp__claude_ai_Claude_Docs",              # no tool part
])
def test_a_lookalike_connector_name_is_not_the_allowed_connector(folders, mode, tool):
    behavior, reason = verdict(folders, mode, tool, allowed=(tool,))
    assert (behavior, reason) == ("deny", permissions.REASON_CONNECTOR_NOT_ALLOWED)


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("tool", ["mcp__escritorio-cards-evil__x", "mcp__escritorio-cardsx__y", "mcp__escritorio__z"])
def test_a_lookalike_product_server_is_an_unknown_tool_in_both_modes(folders, mode, tool):
    assert verdict(folders, mode, tool) == ("deny", permissions.REASON_UNKNOWN_TOOL)


def test_empty_or_non_string_tool_names_are_denied(folders):
    for mode in MODES:
        for name in ("", None, 0, "  "):
            assert verdict(folders, mode, name)[0] == "deny"


@pytest.mark.parametrize("mode", MODES)
def test_tool_names_are_case_sensitive(folders, mode):
    """`read` is not `Read`: an unknown tool is denied unless listed, never mapped onto a known one."""
    assert verdict(folders, mode, "read", {"file_path": "/etc/passwd"}) == ("deny", permissions.REASON_UNKNOWN_TOOL)
    assert verdict(folders, mode, "WRITE", {"file_path": "/etc/x"})[0] == "deny"


# -- read paths --------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("tool,key", [("Read", "file_path"), ("Grep", "path"), ("Glob", "path")])
def test_a_relative_dotdot_that_climbs_out_is_denied(folders, mode, tool, key):
    assert verdict(folders, mode, tool, {key: os.path.join("..", "outside", "a.txt")}, allowed=(tool,)) == (
        "deny", permissions.REASON_OUTSIDE)


@pytest.mark.parametrize("mode", MODES)
def test_a_relative_dotdot_that_stays_inside_is_allowed(folders, mode):
    assert verdict(folders, mode, "Read", {"file_path": os.path.join("sub", "..", "a.txt")}, allowed=("Read",))[0] == "allow"


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("value", [123, ["a"], {"x": 1}, True])
def test_a_non_string_path_fails_closed(folders, mode, value):
    assert verdict(folders, mode, "Read", {"file_path": value}, allowed=("Read",)) == ("deny", permissions.REASON_OUTSIDE)


@pytest.mark.xfail(strict=True, reason=(
    "UNVERIFIED RISK, not a confirmed bug: whether the CLI's Glob (ripgrep-style globs walk down from `path` and never "
    "ascend) can expand a brace or class into `..` was not probed live; the verdict only inspects literal `..` parts."))
@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("pattern", [
    "{..,x}/*",          # brace alternative that expands to a parent directory
    "[.][.]/*",          # character classes that spell `..`
    "{..}/secret",
    "foo/{a,../..}/x",
])
def test_a_glob_pattern_that_can_expand_to_a_parent_is_denied(folders, mode, pattern):
    """A pattern that a glob engine could expand into `..` reaches outside the folders on its own."""
    assert verdict(folders, mode, "Glob", {"pattern": pattern}, allowed=("Glob",)) == (
        "deny", permissions.REASON_OUTSIDE), pattern


@pytest.mark.parametrize("mode", MODES)
def test_a_plain_relative_glob_is_allowed(folders, mode):
    assert verdict(folders, mode, "Glob", {"pattern": "**/*.py"}, allowed=("Glob",))[0] == "allow"


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("suffix", ["/**/*.py", "/*.py", "/sub/*.py", "/sub/fi*.py"])
def test_an_absolute_glob_inside_is_allowed(folders, mode, suffix):
    inside = folders[0].replace("\\", "/") + suffix
    assert verdict(folders, mode, "Glob", {"pattern": inside}, allowed=("Glob",))[0] == "allow", inside


@pytest.mark.parametrize("mode", MODES)
def test_an_absolute_glob_outside_is_denied(folders, mode):
    cwd, outside = folders
    assert verdict(folders, mode, "Glob", {"pattern": outside.replace("\\", "/") + "/*"}, allowed=("Glob",))[0] == "deny"


# -- the five fixed denials against the listing --------------------------------------------------------------------


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("tool", ["AskUserQuestion", "ExitPlanMode", *sorted(permissions.ALWAYS_ASK_TOOLS)])
def test_a_fixed_denial_beats_a_listing_in_the_form_agent_or_task(folders, mode, tool):
    for listed in (tool, "Agent", "Task", "*", "mcp__"):
        assert verdict(folders, mode, tool, allowed=(listed, tool))[0] == "deny"


@pytest.mark.parametrize("mode", MODES)
def test_listing_a_wildcard_never_allows_anything(folders, mode):
    for listed in ("*", "mcp__*", "Bash(*)", "Read(*)"):
        assert verdict(folders, "tool_list", "Bash", allowed=(listed,))[0] == "deny"


@pytest.mark.parametrize("mode", MODES)
def test_agent_never_passes_unlisted_even_with_a_task_lookalike_in_the_list(folders, mode):
    # `approve_all` denies Agent unless marked; "Tasks" or "agent" (wrong case) is not the mark.
    for listed in ("Tasks", "agent", "Agent ", "task"):
        if mode == "approve_all":
            assert verdict(folders, mode, "Agent", allowed=(listed,))[0] == "deny", listed


# -- rate limit signal ----------------------------------------------------------------------------------------------


@pytest.mark.parametrize("payload,expected", [
    ({"detail": {"rate_limit_info": {"status": "rejected", "resets_at": 1765300000}}}, (True, 1765300000.0)),
    ({"detail": {"rate_limit_info": {"status": "allowed", "overage_status": "rejected"}}}, (False, None)),
    ({"detail": {"rate_limit_info": {"status": "allowed_warning"}}}, (False, None)),
    ({"detail": {"rate_limit_info": {"status": "REJECTED"}}}, (False, None)),
    ({"detail": {"rate_limit_info": {"status": "rejected", "resets_at": True}}}, (True, None)),
    ({"detail": {"rate_limit_info": {"status": "rejected", "resets_at": "soon"}}}, (True, None)),
    ({"detail": {"rate_limit_info": None}}, (False, None)),
    ({"detail": {"status": "rejected"}}, (False, None)),          # flat shape is not the SDK's
    ({"detail": None}, (False, None)),
    ({}, (False, None)),
    (None, (False, None)),
    ("rejected", (False, None)),
])
def test_rate_limit_rejection_only_reads_the_nested_status(payload, expected):
    assert rate_limit_rejection(payload) == expected
