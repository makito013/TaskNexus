"""What the editor offers and what the server accepts: the variables, the tools of a tool list, and the check of the
slash command a prompt starts with (pure; the command list itself comes from the caller)."""
from __future__ import annotations

import re
from typing import Literal

from ..chat import commands as chat_commands
from ..chat import permissions
from .errors import AutomationError

# (name, label in Portuguese for the user, source, kind). `free_text` is text a person typed (it enters the prompt as
# delimited data); `controlled` is a vocabulary the product controls (it enters raw only when the value matches the
# format of its field: see `templating.enters_raw`).
_VARIABLES = (
    ("card.title", "Nome do card", "card", "free_text"),
    ("card.description", "Descrição do card", "card", "free_text"),
    ("card.id", "Id do card", "card", "controlled"),
    ("card.column", "Coluna do card", "card", "controlled"),
    ("card.type", "Tipo do card", "card", "controlled"),
    ("card.priority", "Prioridade do card", "card", "controlled"),
    ("card.due_date", "Prazo do card", "card", "controlled"),
    ("card.project", "Projeto do card", "card", "controlled"),
    ("card.previous_column", "Coluna anterior do card", "card", "controlled"),
    ("trigger.date", "Data do disparo", "trigger", "controlled"),
    ("run.id", "Id da execução", "run", "controlled"),
)
PARAM_PREFIX = "param."
PREVIOUS_COLUMN = "card.previous_column"
# The trigger events that move a card between columns: only they give `card.previous_column` a value (RF04).
MOVE_EVENTS = ("moved", "entered_column", "left_column")


def env_name(variable: str) -> str:
    """`card.title` -> `TN_CARD_TITLE`, `param.target_column` -> `TN_PARAM_TARGET_COLUMN`."""
    return "TN_" + variable.replace(".", "_").upper()


def variables() -> list[dict]:
    return [
        {"name": name, "label": label, "source": source, "kind": kind, "env": env_name(name)}
        for name, label, source, kind in _VARIABLES
    ]


FIXED_VARIABLES = {name: kind for name, _label, _source, kind in _VARIABLES}
CARD_VARIABLES = frozenset(name for name in FIXED_VARIABLES if name.startswith("card."))
_ALWAYS = tuple(name for name in FIXED_VARIABLES if name != PREVIOUS_COLUMN)
# The fixed variables each trigger gives a value to (`manual` is "Run now"). A command that uses one its trigger never
# fills is refused when the automation is saved (`variable_not_available_for_trigger`), never at run time.
VARIABLES_BY_TRIGGER = {
    "manual": _ALWAYS,
    "created": _ALWAYS,
    "field_changed": _ALWAYS,
    **{event: (*_ALWAYS, PREVIOUS_COLUMN) for event in MOVE_EVENTS},
    # Phase 3 (decision T9): a time trigger has no card, but "N days before the due date" fires for one.
    "schedule": ("trigger.date", "run.id"),
    "before_due": _ALWAYS,
}


def trigger_has_card(trigger_type: str, trigger_config: dict | None) -> bool:
    """Contract C19.1: whether a run of this trigger may carry a card, so "the card's folder" can stand in for a saved
    folder. "Run now" (manual) may get one; a card event always has one; of the time triggers only "N days before the
    due date" fires for a card. Mirrored by `triggerHasCard` of the editor."""
    if trigger_type in ("manual", "card_event"):
        return True
    if trigger_type == "schedule":
        return isinstance(trigger_config, dict) and trigger_config.get("kind") == "before_due"
    return False

# (name, group, label in Portuguese). `approve_all_default` is whether "approve everything" already approves it.
_TOOLS = (
    ("Read", "read", "Ler arquivos dentro das pastas do projeto"),
    ("Glob", "read", "Procurar arquivos por nome nas pastas do projeto"),
    ("Grep", "read", "Procurar texto nos arquivos das pastas do projeto"),
    ("Write", "edit", "Criar arquivos dentro das pastas do projeto"),
    ("Edit", "edit", "Editar arquivos dentro das pastas do projeto"),
    ("MultiEdit", "edit", "Fazer várias edições num arquivo dentro das pastas do projeto"),
    ("NotebookEdit", "edit", "Editar notebooks dentro das pastas do projeto"),
    ("Bash", "shell", "Rodar comandos no Bash"),
    ("PowerShell", "shell", "Rodar comandos no PowerShell"),
    ("Monitor", "shell", "Acompanhar a saída de um comando em segundo plano"),
    ("TaskStop", "shell", "Encerrar um comando em segundo plano que a própria execução abriu"),
    ("Agent", "subagents", "Abrir subagentes"),
    ("Skill", "subagents", "Usar skills"),
    ("WebFetch", "web", "Abrir uma página da web"),
    ("WebSearch", "web", "Pesquisar na web"),
    # Lot 3.5 F4 (ADR-AUT-34): the card tools a list may grant; both act on the card with the stamp of the run or of its
    # agent. Unchecked by default and never granted by a migration nor by another option. `ver_card`/`listar_cards` stay
    # out (card text as a tool result).
    ("mcp__escritorio-cards__mover_card", "board", "Mover um card de coluna no Board"),
    ("mcp__escritorio-cards__perguntar_card", "board", "Criar perguntas num card para você responder"),
)
TOOL_NAMES = frozenset(name for name, _group, _label in _TOOLS)
_MCP_TOOL = re.compile(r"^mcp__[A-Za-z0-9_\-]{1,64}__[A-Za-z0-9_\-]{1,64}$")
# Never allowed in a list: they would never be permitted (no user to answer; tools that act outside every gate).
NEVER_LISTED = frozenset({permissions.QUESTION_TOOL, permissions.PLAN_TOOL}) | permissions.ALWAYS_ASK_TOOLS


def tools() -> list[dict]:
    return [
        {
            "name": name, "group": group, "label": label,
            "approve_all_default": True,
        }
        for name, group, label in _TOOLS
    ]


def validate_allowed_tools(names: list[str]) -> list[str]:
    """The list as stored (duplicates dropped, order kept). A tool of the catalog or a well-formed `mcp__` name
    passes; the ones no run would ever be allowed to use are refused with their own code."""
    clean: list[str] = []
    for name in names:
        if name in NEVER_LISTED:
            raise AutomationError("tool_not_allowed", f"{name} cannot be allowed in an automation", field="allowed_tools")
        if name not in TOOL_NAMES and not _MCP_TOOL.match(name):
            raise AutomationError("tool_unknown", f"unknown tool: {name[:80]}", field="allowed_tools")
        if name not in clean:
            clean.append(name)
    return clean


# -- slash commands ---------------------------------------------------------------------------------------------


def first_token(text: str) -> str:
    return text.split(None, 1)[0] if text.strip() else ""


def slash_name(prompt: str) -> str:
    """The command a prompt starts with (`/orquestrador-review 12` -> `orquestrador-review`), else an empty string."""
    prompt = prompt.lstrip()
    return chat_commands.command_name(prompt) if prompt.startswith("/") else ""


SlashVerdict = Literal["none", "dispatch", "not_dispatchable", "unknown"]


def classify_slash_command(prompt: str, available: list[dict]) -> SlashVerdict:
    """Contract C19.7: what the slash command a prompt starts with is, against the commands of the folders. In order:
    no command (`none`); a command with `handling: dispatch` (`dispatch`); one the app handles itself (`ui`) or that
    only works in a terminal (`not_dispatchable`, a refusal); else a name nobody has (`unknown`: a warning, the CLI takes
    it as plain text). The terminal-only names need their own branch: the catalog hides them, so they never appear in
    `available` and would otherwise be `unknown`."""
    name = slash_name(prompt)
    if not name:
        return "none"
    item = next((entry for entry in available if entry["name"].lower() == name), None)
    if item is not None:
        return "dispatch" if item["handling"] == "dispatch" else "not_dispatchable"
    if name in chat_commands.TERMINAL_ONLY:
        return "not_dispatchable"
    return "unknown"


def check_slash_command(prompt: str, available: list[dict], field: str = "command") -> None:
    """The refusal of `classify_slash_command`: only `command_not_dispatchable` blocks (an unknown name is a warning
    since lot 3.5, never `command_not_found`)."""
    if classify_slash_command(prompt, available) == "not_dispatchable":
        raise AutomationError(
            "command_not_dispatchable", f"/{slash_name(prompt)} is not a command the app runs", field=field,
        )


def has_variable_in_command_name(text: str) -> bool:
    """`/{{card.title}}`: the name of a slash command can never be a variable (ADR-AUT-07, CA2.7)."""
    text = text.lstrip()
    return text.startswith("/") and "{{" in first_token(text)
