"""What the editor offers and the server accepts: tools of a list and the slash command of a prompt (CA09)."""
from __future__ import annotations

import pytest

from app.automation import catalog
from app.automation.errors import AutomationError

AVAILABLE = [
    {"name": "orquestrador-review", "handling": "dispatch"},
    {"name": "model", "handling": "ui"},
    {"name": "Mixed-Case", "handling": "dispatch"},
]


def test_tools_of_the_catalog_and_wellformed_mcp_names_pass_and_duplicates_collapse():
    assert catalog.validate_allowed_tools(["Read", "Bash", "Read", "TaskStop", "mcp__escritorio-cards__card_get"]) == [
        "Read", "Bash", "TaskStop", "mcp__escritorio-cards__card_get"]
    assert catalog.validate_allowed_tools([]) == []


@pytest.mark.parametrize("name,code", [
    ("Nope", "tool_unknown"), ("mcp__only_two", "tool_unknown"),
    ("mcp__bad name__x", "tool_unknown"), ("mcp____x", "tool_unknown"), ("read", "tool_unknown"),
    ("AskUserQuestion", "tool_not_allowed"), ("ExitPlanMode", "tool_not_allowed"),
    ("ScheduleWakeup", "tool_not_allowed"), ("SendMessage", "tool_not_allowed"), ("EnterWorktree", "tool_not_allowed"),
])
def test_a_tool_the_run_could_never_use_or_that_does_not_exist_is_refused_with_its_own_code(name, code):
    with pytest.raises(AutomationError) as caught:
        catalog.validate_allowed_tools(["Read", name])
    assert (caught.value.code, caught.value.field) == (code, "allowed_tools")


def test_the_variables_come_with_their_environment_name_and_kind():
    by_name = {v["name"]: v for v in catalog.variables()}
    assert by_name["card.title"] == {"name": "card.title", "label": "Nome do card", "source": "card",
                                     "kind": "free_text", "env": "TN_CARD_TITLE"}
    assert by_name["run.id"]["kind"] == "controlled" and catalog.env_name("param.target_column") == "TN_PARAM_TARGET_COLUMN"


def test_agent_and_skill_are_offered_but_not_approved_by_default_and_task_stop_is_a_shell_tool():
    tools = {t["name"]: t for t in catalog.tools()}
    assert tools["Agent"]["approve_all_default"] is True and tools["Skill"]["approve_all_default"] is True
    assert tools["Bash"]["approve_all_default"] is True and tools["TaskStop"]["group"] == "shell"
    assert "AskUserQuestion" not in tools


def test_catalog_board_group_offers_the_move_and_the_question():
    """Lot 3.5 F4 (ADR-AUT-34) and card 465: the board group, last in the catalog, offers the move and the question;
    "approve everything" already lets them through (they are product tools, not opt-in ones)."""
    tools = catalog.tools()
    board = [t for t in tools if t["group"] == "board"]
    assert board == [{"name": "mcp__escritorio-cards__mover_card", "group": "board",
                      "label": "Mover um card de coluna no Board", "approve_all_default": True},
                     {"name": "mcp__escritorio-cards__perguntar_card", "group": "board",
                      "label": "Criar perguntas num card para você responder", "approve_all_default": True}]
    assert tools[-1]["group"] == "board"
    assert not any(t["name"].startswith("mcp__escritorio-cards__") and t["group"] != "board" for t in tools)
    names = [t["name"] for t in board]
    assert catalog.validate_allowed_tools(names) == names


def test_a_dispatch_command_passes_whatever_its_case():
    catalog.check_slash_command("/orquestrador-review 12", AVAILABLE)
    catalog.check_slash_command("/MIXED-case now", AVAILABLE)
    catalog.check_slash_command("a text that is not a command", AVAILABLE)


@pytest.mark.parametrize("prompt,code", [
    ("/model opus", "command_not_dispatchable"),
    ("/login", "command_not_dispatchable"),
    ("/resume", "command_not_dispatchable"),
])
def test_a_ui_command_and_a_terminal_only_command_are_refused(prompt, code):
    with pytest.raises(AutomationError) as caught:
        catalog.check_slash_command(prompt, AVAILABLE)
    assert caught.value.code == code and caught.value.field == "command"


def test_a_missing_command_is_no_longer_refused():
    # Lot 3.5 (contract C19.7): a name no command has goes on as plain text, with a warning at run time.
    catalog.check_slash_command("/nao-existe", AVAILABLE)
