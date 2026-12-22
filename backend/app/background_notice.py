"""Which background shells hold the "finished" notice (card 95). Shared by the PTY Stop hook and the SDK chat.

A shell holds the notice by default. The agent releases it by starting the Bash `description` with the marker, for a
command meant to stay running for the user. The `command` is never read: local hooks may rewrite it.
"""
from __future__ import annotations

KEEP_RUNNING_MARKER = "[keep-running]"

# One line of plain ASCII without `" % & | < >`: `claude` may be a .CMD, and cmd.exe parses its argv again.
KEEP_RUNNING_INSTRUCTION = (
    "When you start a background Bash command, the user is only notified that you finished after that command ends. "
    "If the command is meant to stay running for the user (a dev server, a watcher, a tunnel) and you will not wait "
    f"for its result, start the Bash description with {KEEP_RUNNING_MARKER} so the user is notified right away. "
    "Never use it for builds, tests or anything whose result you or a subagent will still check. "
    "When in doubt, do not use it."
)


def is_keep_running(description: object) -> bool:
    """Whether a shell description starts with the marker (any case, leading blanks ignored)."""
    return isinstance(description, str) and description.lstrip().lower().startswith(KEEP_RUNNING_MARKER)


def with_keep_running_instruction(system_prompt: str | None) -> str:
    """The text for `--append-system-prompt`: the agent's prompt, if any, followed by the instruction. Joined with a
    space, not a line break, for the same cmd.exe reason."""
    return f"{system_prompt} {KEEP_RUNNING_INSTRUCTION}" if system_prompt else KEEP_RUNNING_INSTRUCTION
