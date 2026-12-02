"""The product's "allow everything" mode (card 316): one rule in `permissions`, and the one mapping of a product
mode to the mode the CLI process runs in."""
from __future__ import annotations

import pytest

from app.chat import permissions
from app.chat.engine import ALLOWED_PERMISSION_MODES, CLI_PERMISSION_MODES, FULL_ACCESS

FREED_TOOLS = [
    "Bash", "PowerShell", "Monitor", "Write", "Edit", "MultiEdit", "NotebookEdit",
    *sorted(permissions.ALWAYS_ASK_TOOLS), "WebFetch", "Task", "mcp__claude_ai_Drive__read",
]


def test_the_product_has_four_modes_and_the_cli_only_three():
    assert FULL_ACCESS == "fullAccess"
    assert ALLOWED_PERMISSION_MODES == ("default", "acceptEdits", "plan", "fullAccess")
    assert CLI_PERMISSION_MODES == ("default", "acceptEdits", "plan")
    for refused in ("bypassPermissions", "dontAsk"):
        assert refused not in ALLOWED_PERMISSION_MODES


@pytest.mark.parametrize("mode,cli_mode", [
    ("default", "default"), ("acceptEdits", "acceptEdits"), ("plan", "plan"), ("fullAccess", "acceptEdits"),
])
def test_every_product_mode_maps_to_a_mode_the_cli_may_run_in(mode, cli_mode):
    assert permissions.cli_permission_mode(mode) == cli_mode


@pytest.mark.parametrize("mode", ["bypassPermissions", "dontAsk", "auto", "", "FULLACCESS", None])
def test_no_other_mode_maps_to_anything(mode):
    with pytest.raises(ValueError):
        permissions.cli_permission_mode(mode)


@pytest.mark.parametrize("tool_name", FREED_TOOLS)
def test_full_access_frees_every_tool(tool_name):
    assert permissions.full_access_allows(FULL_ACCESS, tool_name) is True


@pytest.mark.parametrize("mode", ["default", "acceptEdits", "plan", "bypassPermissions", "dontAsk", ""])
@pytest.mark.parametrize("tool_name", FREED_TOOLS)
def test_no_other_mode_frees_anything(mode, tool_name):
    assert permissions.full_access_allows(mode, tool_name) is False


@pytest.mark.parametrize("tool_name", [permissions.QUESTION_TOOL, permissions.PLAN_TOOL])
def test_a_question_or_a_plan_still_goes_to_the_user(tool_name):
    """Not an approval: the user's answer IS the tool's input."""
    assert permissions.full_access_allows(FULL_ACCESS, tool_name) is False


@pytest.mark.parametrize("previous,chosen,window", [
    ("default", "acceptEdits", "acceptEdits"), ("acceptEdits", "default", "acceptEdits"),
    ("default", "plan", "default"), ("plan", "default", "plan"),
    ("default", "fullAccess", "acceptEdits"), ("fullAccess", "default", "acceptEdits"),
    ("acceptEdits", "fullAccess", "acceptEdits"), ("fullAccess", "acceptEdits", "acceptEdits"),
    ("plan", "fullAccess", "acceptEdits"), ("fullAccess", "plan", "acceptEdits"),
])
def test_while_a_switch_is_in_flight_the_gates_read_the_stricter_side_and_never_full_access(previous, chosen, window):
    assert permissions.gate_mode_during_switch(previous, chosen) == window


@pytest.mark.parametrize("previous,chosen,strict", [
    ("default", "plan", "plan"), ("plan", "default", "default"), ("acceptEdits", "default", "acceptEdits"),
    ("default", "fullAccess", "acceptEdits"), ("fullAccess", "default", "acceptEdits"), ("fullAccess", "plan", "acceptEdits"),
])
def test_after_the_cli_applied_a_switch_the_row_could_not_store_the_gates_keep_the_stricter_side(previous, chosen, strict):
    assert permissions.gate_mode_during_switch(previous, chosen, applied=True) == strict


@pytest.mark.parametrize("reported,product,shown", [
    ("acceptEdits", "fullAccess", "fullAccess"),  # the CLI runs full access in acceptEdits: the screen says the product's
    ("acceptEdits", "acceptEdits", "acceptEdits"),
    ("default", "default", "default"),
    ("plan", "plan", "plan"),
    ("default", "fullAccess", "default"),  # a CLI that is not where full access puts it is reported as it is
    (None, "fullAccess", None),
])
def test_the_mode_the_cli_reports_is_shown_as_the_product_mode_it_stands_for(reported, product, shown):
    assert permissions.product_mode_for_screen(reported, product) == shown


def test_a_new_conversation_may_start_in_the_three_modes_of_the_cli_but_never_in_full_access():
    from app.chat.engine import CREATION_PERMISSION_MODES

    assert CREATION_PERMISSION_MODES == ("default", "acceptEdits", "plan")
    assert FULL_ACCESS not in CREATION_PERMISSION_MODES
