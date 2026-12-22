"""The keep-running marker and the instruction that teaches it (card 95)."""
import pytest

from app.background_notice import (
    KEEP_RUNNING_INSTRUCTION,
    KEEP_RUNNING_MARKER,
    is_keep_running,
    with_keep_running_instruction,
)


@pytest.mark.parametrize("description", [
    "[keep-running] dev server",
    "   [keep-running] dev server",
    "[KEEP-RUNNING] dev server",
])
def test_a_description_starting_with_the_marker_is_released(description):
    assert is_keep_running(description) is True


@pytest.mark.parametrize("description", [
    "dev server [keep-running]",
    "keep-running dev server",
    "",
    None,
    42,
    ["[keep-running]"],
])
def test_anything_else_keeps_holding(description):
    assert is_keep_running(description) is False


def test_the_instruction_survives_a_cmd_wrapper():
    assert KEEP_RUNNING_MARKER in KEEP_RUNNING_INSTRUCTION
    assert KEEP_RUNNING_INSTRUCTION.isascii()
    assert not set('\r\n"%&|<>') & set(KEEP_RUNNING_INSTRUCTION)


def test_the_instruction_follows_the_agent_prompt():
    assert with_keep_running_instruction("You are X.") == f"You are X. {KEEP_RUNNING_INSTRUCTION}"


@pytest.mark.parametrize("system_prompt", [None, ""])
def test_without_an_agent_prompt_only_the_instruction_goes(system_prompt):
    assert with_keep_running_instruction(system_prompt) == KEEP_RUNNING_INSTRUCTION
