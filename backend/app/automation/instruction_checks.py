"""The checks the text of an instruction passes before it is stored: at save (`service`) and when the store appends
the text of the removed custom final step to it (card 411). Pure: no I/O; a refusal is an `AutomationError`."""
from __future__ import annotations

from . import catalog, templating
from .errors import AutomationError

# The triggers that fire with nobody there to type a parameter: each stored value they use must exist (RF04, RF15),
# with the text of the refusal.
_UNATTENDED_TRIGGERS = {
    "card_event": "An event automation needs a stored value for every parameter it uses.",
    "schedule": "A time automation needs a stored value for every parameter it uses.",
}


def variables_key(trigger_type: str, trigger: dict) -> str:
    """The key of `catalog.VARIABLES_BY_TRIGGER` for a stored trigger (decision T9)."""
    if trigger_type == "card_event":
        return trigger["event"]
    if trigger_type == "schedule":
        return "before_due" if trigger.get("kind") == "before_due" else "schedule"
    return "manual"


def check_variable_syntax(command: str, declared: set[str]) -> None:
    """The instruction of an agent (a terminal script takes no `{{...}}`): every `{{` is a known variable, and the
    name of a slash command is never one."""
    if templating.has_unknown_syntax(command):
        raise AutomationError("variable_unknown", "a {{ in the command is not a valid variable", field="command")
    for name in templating.variables_used(command):
        if not templating.is_known(name, declared):
            raise AutomationError("variable_unknown", f"unknown variable: {name[:60]}", field="command")
    if catalog.has_variable_in_command_name(command):
        raise AutomationError("variable_not_allowed_in_command_name", "the command name cannot be a variable", field="command")


def check_trigger_variables(
    command: str, trigger_type: str, trigger: dict, params: list[dict], template_mode: str,
) -> None:
    """RF04: a command never uses a variable its trigger leaves empty, and an event automation has a stored value
    for every parameter it uses (nobody is there to type it). A terminal reads its values from `$env:TN_*`, which
    the server cannot see in the script: there every declared parameter counts as used. A time automation fires
    with nobody there too (decision T9): it has no card, except "N days before the due date"."""
    offered = set(catalog.VARIABLES_BY_TRIGGER[variables_key(trigger_type, trigger)])
    used = templating.variables_used(command)
    for name in used:
        if name in catalog.FIXED_VARIABLES and name not in offered:
            # The texts of contract C12, word for word.
            detail = (
                "card.previous_column is only set by move triggers." if name == catalog.PREVIOUS_COLUMN
                else f"{name} has no value for this trigger."
            )
            raise AutomationError("variable_not_available_for_trigger", detail, field="command")
    if trigger_type not in _UNATTENDED_TRIGGERS:
        return
    used_params = {name[len(catalog.PARAM_PREFIX):] for name in used if name.startswith(catalog.PARAM_PREFIX)}
    for spec in params:
        if (template_mode == "env" or spec["name"] in used_params) and not spec["value"]:
            raise AutomationError(
                "param_value_required", _UNATTENDED_TRIGGERS[trigger_type], field=f"params.{spec['name']}",
            )
