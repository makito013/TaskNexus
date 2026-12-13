"""What a codex run needs before anything starts (ADR-AUT-08, P1, P2, P9): the agent's `cmd` is exactly
`[<absolute>\\node.exe, <absolute>\\codex.js]`, the folder is already trusted in the codex config, and the command line
fits. Read only: the codex config file is never written.
"""
from __future__ import annotations

import os
import subprocess
import sys
import tomllib

from .executors.base import PreflightError

MAX_COMMAND_LINE_CHARS = 30_000
MAX_ENV_VALUE_UNITS = 32_767
_NODE_NAMES = ("node.exe",) if sys.platform == "win32" else ("node", "node.exe")

CODEX_CMD_HELP = (
    "the codex agent's command must be the full path of node.exe followed by the full path of codex.js"
)
UNTRUSTED_HELP = "open codex in this folder once and trust it"


def _has_control_character(value: str) -> bool:
    return any(ord(char) < 32 or ord(char) == 127 for char in value)


def validate_codex_cmd(cmd: list[str] | None) -> tuple[str, str]:
    """`(node, codex_js)` or `PreflightError(codex_cmd_not_configured)`. Never the `codex.cmd` shim: through it the
    command line is parsed by cmd.exe and a card title could run as a command."""
    if not isinstance(cmd, (list, tuple)) or len(cmd) != 2 or not all(isinstance(part, str) for part in cmd):
        raise PreflightError("codex_cmd_not_configured", CODEX_CMD_HELP)
    node, script = cmd
    for part in (node, script):
        if not part or part.startswith("-") or _has_control_character(part) or not os.path.isabs(part):
            raise PreflightError("codex_cmd_not_configured", CODEX_CMD_HELP)
        if not os.path.isfile(part):
            raise PreflightError("codex_cmd_not_configured", CODEX_CMD_HELP)
    if os.path.basename(node).lower() not in _NODE_NAMES or not script.lower().endswith(".js"):
        raise PreflightError("codex_cmd_not_configured", CODEX_CMD_HELP)
    return node, script


def codex_home(agent_env: dict[str, str]) -> str:
    """The `CODEX_HOME` of the agent (already expanded like the PTY does), or the user's `~/.codex`."""
    value = (agent_env or {}).get("CODEX_HOME")
    return os.path.expanduser(value) if value else os.path.join(os.path.expanduser("~"), ".codex")


def _same_folder(a: str, b: str) -> bool:
    return os.path.normcase(os.path.normpath(a)) == os.path.normcase(os.path.normpath(b))


def is_project_trusted(cwd: str, home: str) -> bool:
    """`projects.'<folder>'.trust_level == "trusted"` in `<home>/config.toml`, the folder compared case- and
    separator-insensitively (codex writes the key in lower case on Windows). A missing or unreadable file is "no"."""
    path = os.path.join(home, "config.toml")
    try:
        with open(path, "rb") as handle:
            config = tomllib.load(handle)
    except (OSError, tomllib.TOMLDecodeError, UnicodeDecodeError):
        return False
    projects = config.get("projects")
    if not isinstance(projects, dict):
        return False
    return any(
        isinstance(entry, dict) and entry.get("trust_level") == "trusted" and _same_folder(key, cwd)
        for key, entry in projects.items()
    )


def utf16_units(text: str) -> int:
    """How long Windows sees a string: its limits count UTF-16 code units, and a character outside the BMP (an
    emoji) takes two of them."""
    return len(text.encode("utf-16-le")) // 2


def check_command_line(argv: list[str]) -> None:
    """The command line Windows will receive (`list2cmdline`) stays under the limit, in UTF-16 units, with room to
    spare below the 32 767 of `CreateProcess`; otherwise `prompt_too_long` before anything starts (a limit counted in
    Python characters let an emoji-heavy prompt through and the start failed as a retryable `spawn_failed`)."""
    if utf16_units(subprocess.list2cmdline(argv)) > MAX_COMMAND_LINE_CHARS:
        raise PreflightError("prompt_too_long", f"the command line is over {MAX_COMMAND_LINE_CHARS} characters")


def check_env_values(env: dict[str, str]) -> None:
    """Each environment value of a run (`TN_*`) fits the 32 767 UTF-16 units Windows allows for one variable;
    otherwise `prompt_too_long` before anything starts."""
    for name, value in env.items():
        if utf16_units(value) > MAX_ENV_VALUE_UNITS:
            raise PreflightError("prompt_too_long", f"the value of {name} is over {MAX_ENV_VALUE_UNITS} characters")
