"""What the editor offers and what the server accepts: the variables, the tools of a tool list, and the check of the
slash command a prompt starts with (pure; the command list itself comes from the caller)."""
from __future__ import annotations

import re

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
    ("trigger.date", "Data do disparo", "trigger", "controlled"),
    ("run.id", "Id da execução", "run", "controlled"),
)
PARAM_PREFIX = "param."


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
)
TOOL_NAMES = frozenset(name for name, _group, _label in _TOOLS)
# The shells of the family (Bash, Monitor, PowerShell, not `TaskStop`, which widens no reach): in a list they give the
# same shell, not confined to the folder, as "approve everything", so saving one asks for the same confirmation.
SHELL_CONFIRMATION_TOOLS = permissions.ACCEPT_EDITS_ASK_TOOLS
_MCP_TOOL = re.compile(r"^mcp__[A-Za-z0-9_\-]{1,64}__[A-Za-z0-9_\-]{1,64}$")
# Never allowed in a list: they would never be permitted (no user to answer; tools that act outside every gate).
NEVER_LISTED = frozenset({permissions.QUESTION_TOOL, permissions.PLAN_TOOL}) | permissions.ALWAYS_ASK_TOOLS


def tools() -> list[dict]:
    return [
        {
            "name": name, "group": group, "label": label,
            "approve_all_default": name not in permissions.APPROVE_ALL_OPT_IN_TOOLS,
            "needs_shell_confirmation": name in SHELL_CONFIRMATION_TOOLS,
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


def lists_a_shell(names: list[str]) -> bool:
    return any(name in SHELL_CONFIRMATION_TOOLS for name in names)


# -- slash commands ---------------------------------------------------------------------------------------------


def first_token(text: str) -> str:
    return text.split(None, 1)[0] if text.strip() else ""


def slash_name(prompt: str) -> str:
    """The command a prompt starts with (`/orquestrador-review 12` -> `orquestrador-review`), else an empty string."""
    prompt = prompt.lstrip()
    return chat_commands.command_name(prompt) if prompt.startswith("/") else ""


def check_slash_command(prompt: str, available: list[dict]) -> None:
    """A slash command is run only when it is a command of the folders with `handling: dispatch`: a name that does
    not exist is `command_not_found`; one the app handles itself (`ui`) or that only works in a terminal is
    `command_not_dispatchable`. Called before any chat is opened (a missing command is no error for the CLI, it just
    answers a text)."""
    name = slash_name(prompt)
    if not name:
        return
    item = next((entry for entry in available if entry["name"].lower() == name), None)
    if item is not None and item["handling"] == "dispatch":
        return
    if item is not None or name in chat_commands.TERMINAL_ONLY:
        raise AutomationError("command_not_dispatchable", f"/{name} is not a command the app runs", field="command")
    raise AutomationError("command_not_found", f"/{name} is not a command of this project", field="command")
