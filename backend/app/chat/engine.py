"""The engine contract of the chat: what a conversation process looks like to the rest of
the backend, with no type from the SDK in sight.

`ChatEngine`/`ChatProcess` are Protocols: `sdk_engine.AgentSdkEngine` is the real one and
`tests/chat_fakes.py` the scripted one. Everything that reaches the `claude` command line
is validated here first (`validate_*`): the SDK turns some options into raw argv
(`--resume`, `--session-id`, `--model`, `--add-dir`). Before 0.2.121 a value that starts with
`-` became a flag of the CLI (GHSA-h4mw-j7qp-8mwm); the pinned SDK binds `--resume` and
`--session-id` to their value, and this validation stays as the product's own guard.
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Awaitable, Callable, Protocol

from .config import DEFAULT_CONNECT_TIMEOUT

# -- values that end up in the CLI argv ------------------------------------------------------

_UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE
)
# A model alias (`haiku`, `opus[1m]`) or id (`claude-sonnet-4-5-20250929`): starts with an
# alphanumeric, so it can never read as an option, and uses a small alphabet.
_MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:\[\]-]{0,63}$")


class ArgvValueError(ValueError):
    """A value that must not reach the CLI. `field` names the option (resume, session_id,
    model, add_dirs)."""

    def __init__(self, field_name: str, message: str):
        super().__init__(f"invalid {field_name}: {message}")
        self.field = field_name


def validate_session_id(value: object, field_name: str = "session_id") -> str:
    """A Claude session id is a UUID. Returns it in canonical (lower case) form."""
    if not isinstance(value, str) or not _UUID_RE.fullmatch(value):
        raise ArgvValueError(field_name, "not a UUID")
    return value.lower()


def is_valid_session_id(value: object) -> bool:
    return isinstance(value, str) and bool(_UUID_RE.fullmatch(value))


def validate_model(value: object) -> str:
    if not isinstance(value, str) or not _MODEL_RE.fullmatch(value):
        raise ArgvValueError("model", "not a model alias or id")
    return value


def is_valid_model(value: object) -> bool:
    return isinstance(value, str) and bool(_MODEL_RE.fullmatch(value))


def validate_add_dirs(paths: object) -> list[str]:
    """Absolute folders (they come from the project registry). Never anything that starts
    with `-`, never a control character."""
    if not isinstance(paths, (list, tuple)):
        raise ArgvValueError("add_dirs", "not a list")
    checked: list[str] = []
    for path in paths:
        if (
            not isinstance(path, str)
            or not path
            or path.startswith("-")
            or any(ord(char) < 32 for char in path)
            or not os.path.isabs(path)
        ):
            raise ArgvValueError("add_dirs", "every folder must be an absolute path")
        checked.append(path)
    return checked


# The modes the CLI process may ever be put in: never bypassPermissions or dontAsk (ADR-40).
CLI_PERMISSION_MODES = ("default", "acceptEdits", "plan")
# The product's own "allow everything" mode (card 316). The CLI never hears this name: it runs in
# "acceptEdits" and the gates of the product approve the rest (`permissions.cli_permission_mode`,
# `permissions.full_access_allows`).
FULL_ACCESS = "fullAccess"
# The modes a conversation may use (stored in `chat_sessions.permission_mode`, shown on screen).
ALLOWED_PERMISSION_MODES = (*CLI_PERMISSION_MODES, FULL_ACCESS)
# The modes a conversation may be CREATED in. "Allow everything" is turned on only by the mode command of the
# chat's socket (the selector of the screen), never as the initial mode of a new conversation (card 316).
CREATION_PERMISSION_MODES = CLI_PERMISSION_MODES
# The policy of an automation chat (ADR-AUT-01) is a dimension of its own, never a value of the tuples above: the
# mode command of the socket and the REST create can therefore never reach it. `tool_list` runs the CLI in
# "default", `approve_all` in "acceptEdits" (`permissions.unattended_cli_mode`).
UNATTENDED_MODES = ("tool_list", "approve_all")
UNATTENDED_CLI_MODES = ("default", "acceptEdits")


# -- errors ----------------------------------------------------------------------------------


class EngineUnavailable(Exception):
    """The SDK package cannot be imported."""

    def __init__(self, detail: str = ""):
        super().__init__(detail)
        self.detail = detail


class SpawnFailed(Exception):
    """The process did not come up. `reason` is one of the `status.reason` codes of the WS
    contract (cli_not_found, cli_version_unsupported, cli_invalid, folder_unavailable,
    agent_unavailable, agent_not_chat_capable, agent_cmd_args_unsupported,
    connector_exposed, capacity_exceeded, process_error)."""

    def __init__(self, reason: str, detail: str = ""):
        super().__init__(f"{reason}: {detail}")
        self.reason = reason
        self.detail = detail


class StartCancelled(SpawnFailed):
    """The start was cancelled from outside: nothing is wrong with the process, so it is never tried another way."""

    def __init__(self):
        super().__init__("process_error", "start cancelled")


class ResumeFailed(Exception):
    """`resume` was asked for and the conversation could not be picked up."""

    def __init__(self, detail: str = ""):
        super().__init__(detail)
        self.detail = detail


# -- spawn --------------------------------------------------------------------------------------


@dataclass(frozen=True)
class ConnectorPolicy:
    """Which claude.ai connectors of the account the conversation may use. `allowed` empty
    (the default) means none: they are switched off at the source."""

    allowed: tuple[str, ...] = ()
    # [{name, tool_prefix}] from the last discovery probe (names only, never URLs or ids).
    known: tuple[dict, ...] = ()
    # The discovery probe needs the connectors loaded and nothing blocked.
    probe: bool = False

    @property
    def mode(self) -> str:
        if self.probe:
            return "probe"
        return "allowlist" if self.allowed else "none"


@dataclass(frozen=True)
class UnattendedPolicy:
    """What an automation chat may do with nobody there to answer (ADR-AUT-01, table C3). Turned on only by
    `ChatService.create_unattended` and `resume_unattended` (no route), for as long as the run is
    active."""

    mode: str  # one of UNATTENDED_MODES
    # Exact tool names, read only in `tool_list`: `approve_all` allows every tool and ignores them.
    allowed_tools: tuple[str, ...] = ()
    run_id: str = ""

    def to_json(self) -> dict:
        return {"mode": self.mode, "allowed_tools": list(self.allowed_tools), "run_id": self.run_id}

    @classmethod
    def from_json(cls, data: object) -> "UnattendedPolicy":
        """The stored form back; raises ValueError for anything that is not one."""
        if not isinstance(data, dict):
            raise ValueError("an unattended policy is an object")
        tools = data.get("allowed_tools") or []
        if not isinstance(tools, list) or not all(isinstance(tool, str) for tool in tools):
            raise ValueError("allowed_tools is a list of names")
        policy = cls(mode=data.get("mode"), allowed_tools=tuple(tools), run_id=str(data.get("run_id") or ""))
        policy.validate()
        return policy

    def validate(self) -> None:
        if self.mode not in UNATTENDED_MODES:
            raise ValueError(f"not an unattended mode: {self.mode!r}")
        if not isinstance(self.allowed_tools, tuple) or not all(
            isinstance(tool, str) and tool for tool in self.allowed_tools
        ):
            raise ValueError("allowed_tools is a tuple of names")


@dataclass
class ChatSpec:
    cli_path: str
    cwd: str
    add_dirs: list[str] = field(default_factory=list)
    env: dict[str, str] = field(default_factory=dict)
    # New conversation: session_id; picking one up again: resume (never both).
    session_id: str | None = None
    resume: str | None = None
    model: str | None = None
    # The PRODUCT mode (one of `ALLOWED_PERMISSION_MODES`); the engine maps it to the CLI's.
    permission_mode: str = "default"
    system_prompt_append: str | None = None
    mcp_servers: dict[str, Any] = field(default_factory=dict)
    setting_sources: tuple[str, ...] = ("user", "project", "local")
    include_partial_messages: bool = True
    connector_policy: ConnectorPolicy = field(default_factory=ConnectorPolicy)
    # Safety net for the empty-allowlist mode: `--strict-mcp-config`, so only the servers
    # in `mcp_servers` load at all (used when the audit still found connectors).
    strict_mcp: bool = False
    connect_timeout: float = DEFAULT_CONNECT_TIMEOUT
    # Set only for an automation chat (ADR-AUT-01): one catch-all gate decides, nothing ever asks the user.
    unattended: UnattendedPolicy | None = None
    # Browser access (card 349): ask the CLI for Claude in Chrome. The CLI decides whether it exists for the agent.
    chrome: bool = False
    # Why `chrome` is off in a chat with a person ("disabled" | "start_failed"); None when it is on.
    chrome_off_reason: str | None = None

    def validate(self) -> None:
        """Raise ArgvValueError for anything that must not reach the command line."""
        if self.resume is not None:
            validate_session_id(self.resume, "resume")
        if self.session_id is not None:
            validate_session_id(self.session_id, "session_id")
        if self.model is not None:
            validate_model(self.model)
        if self.permission_mode not in ALLOWED_PERMISSION_MODES:
            raise ArgvValueError("permission_mode", "not an allowed mode")
        if self.unattended is not None:
            if self.chrome:
                raise ArgvValueError("chrome", "an unattended chat never has browser access")
            try:
                self.unattended.validate()
            except ValueError as exc:
                raise ArgvValueError("unattended", str(exc)) from None
            if self.permission_mode not in UNATTENDED_CLI_MODES:
                # Never "plan" (the CLI writes the plan outside the folders) nor "allow everything".
                raise ArgvValueError("permission_mode", "an unattended chat runs in default or acceptEdits")
        validate_add_dirs(self.add_dirs)

    def validate_for_spawn(self) -> None:
        """`validate()` with the failure a spawn reports: `ResumeFailed` for a bad `resume`,
        `SpawnFailed(process_error)` for any other value. The one place that maps the two."""
        try:
            self.validate()
        except ArgvValueError as exc:
            if exc.field == "resume":
                raise ResumeFailed(str(exc)) from exc
            raise SpawnFailed("process_error", str(exc)) from exc


# -- what the process reports and asks ---------------------------------------------------------


@dataclass
class EngineMessage:
    """One normalised message of the process. `kind` is init | text_delta | assistant |
    user_tool_result | user_text | result | rate_limit | task | system_other.

    Field use by kind:
      init             session_id, model, data (permission_mode, cwd, additional_directories,
                       claude_code_version, api_key_source, mcp_servers, tools, slash_commands)
      text_delta       message_id, text, parent_tool_use_id
      assistant        message_id, model, blocks ([{type: text|tool_use|thinking, ...}]), parent_tool_use_id,
                       data (error: the SDK's `AssistantMessage.error` code, e.g. "rate_limit", or None)
      user_tool_result results ([{tool_use_id, is_error, content}]), parent_tool_use_id
      user_text        text, parent_tool_use_id
      result           data (subtype, is_error, terminal_reason, cost_usd, duration_ms,
                       num_turns, permission_denials, api_error_status)
      rate_limit       data
      task             data (event: started | progress | notification | updated, task_id,
                       tool_use_id (None on `updated`), description, task_type, subagent_type, status, summary,
                       usage {total_tokens, tool_uses, duration_ms}, last_tool_name,
                       is_backgrounded); fields a given event does not carry are None
      system_other     subtype
    """

    kind: str
    session_id: str | None = None
    model: str | None = None
    message_id: str | None = None
    text: str | None = None
    subtype: str | None = None
    blocks: list[dict] = field(default_factory=list)
    results: list[dict] = field(default_factory=list)
    data: dict = field(default_factory=dict)
    # The tool use of the main agent that spawned the author of this message (a sub-agent); None
    # for the main agent itself. The runtime reads it to tell a turn of the main agent from the
    # echo of a background task.
    parent_tool_use_id: str | None = None


@dataclass
class PermissionContext:
    tool_use_id: str | None = None
    # Suggestions as plain dicts ({type, rules, behavior, destination, ...}), unsanitised.
    suggestions: list[dict] = field(default_factory=list)
    # Who asked: the sub-agent that runs the tool, None for the main agent.
    agent_id: str | None = None
    # Why the request exists when a PreToolUse hook of the product turned it into an `ask`
    # (`permissions.GATE_REASONS`); free text from the CLI otherwise.
    decision_reason: str | None = None
    # The path the CLI blocked, when it says so.
    blocked_path: str | None = None


@dataclass
class PermissionDecision:
    """What `can_use_tool` answers; `sdk_engine` turns it into the SDK classes."""

    behavior: str  # "allow" | "deny"
    updated_input: dict | None = None
    # Sanitised rules to remember for the conversation ("session" destination).
    updated_permissions: list[dict] = field(default_factory=list)
    message: str = ""
    interrupt: bool = False


CanUseTool = Callable[[str, dict, PermissionContext], Awaitable[PermissionDecision]]


def _deny_browser(
    tool_name: str, tool_input: object, agent_id: str | None, cli_mode: str | None = None, tool_use_id: str | None = None,
) -> tuple[str, str | None]:
    return "deny", "Browser access is not available in this chat."


@dataclass
class EngineCallbacks:
    can_use_tool: CanUseTool
    # The Stop hook, in process (never through `--settings`, which would push twice).
    on_stop: Callable[[dict], Awaitable[None]]
    # PreToolUse gate for connector tools: "ask" | "deny" | None.
    connector_gate: Callable[[str], str | None] = lambda tool_name: None
    # The permission mode the runtime considers current, read by the hook gates (the shell gate
    # of the "accept edits" mode). A callable because the mode changes during the conversation.
    current_permission_mode: Callable[[], str] = lambda: "default"
    # Text the CLI wrote to stderr (used to tell a refused `resume`).
    on_stderr: Callable[[str], None] = lambda line: None
    # Automation chat only (ADR-AUT-01): the verdict of the one catch-all PreToolUse gate, (tool_name, tool_input,
    # agent_id) -> ("allow" | "deny", reason). The runtime owns it (it logs every denial); None everywhere else.
    unattended_gate: Callable[[str, dict, str | None], Awaitable[tuple[str, str | None]]] | None = None
    # Browser access (card 349), chat with a person only. The verdict of every browser tool, (tool_name, tool_input,
    # agent_id, mode the CLI reports, tool_use_id) -> ("pass" | "ask" | "deny", reason); denied unless the runtime says
    # otherwise. The last two are optional.
    browser_gate: Callable[..., tuple[str, str | None]] = _deny_browser
    # (tool_name, tool_input, tool_response) of a listing or a selection that ran; the text goes to the model.
    browser_result: Callable[[str, object, object], str | None] = lambda tool_name, tool_input, response: None
    # A browser tool failed.
    browser_failure: Callable[[str], None] = lambda tool_name: None


class ChatProcess(Protocol):
    """A live conversation process. Every method is called from the owner task of the
    runtime (ADR-39) and only from there. There is deliberately no toggle of MCP servers:
    the SDK persists that into the user's `~/.claude.json`, so the product never uses it."""

    pid: int | None

    async def query(self, text: str) -> None: ...

    async def interrupt(self) -> None: ...

    async def set_model(self, alias: str) -> None: ...

    # `mode` is a PRODUCT mode; the engine maps it to the CLI's (`permissions.cli_permission_mode`).
    async def set_permission_mode(self, mode: str) -> None: ...

    async def get_mcp_status(self) -> dict: ...

    async def get_server_info(self) -> dict: ...

    def messages(self) -> AsyncIterator[EngineMessage]: ...

    async def close(self) -> None: ...


class ChatEngine(Protocol):
    async def spawn(self, spec: ChatSpec, callbacks: EngineCallbacks) -> ChatProcess:
        """Start (or resume) the process and return once it is connected. Raises
        SpawnFailed, ResumeFailed or EngineUnavailable."""
        ...
