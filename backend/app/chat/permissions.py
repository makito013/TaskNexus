"""Permission policy of the chat (ADR-44): no SDK import, no I/O beyond resolving paths.

Rules that never bend:
- "Allow for this conversation" only ever means `destination: "session"`: nothing is written
  to any settings file, user, project or local (DP4, CA06a).
- Of the SDK's `suggestions` only `addRules` with `behavior: "allow"` survive, rewritten to
  the session destination. Modes, directories, deny/ask rules and replace/remove are dropped.
- "Allow for this conversation" exists only for a closed list of file-editing tools
  (`SESSION_ALLOWED_TOOLS`); every other tool (Bash, PowerShell, Task, connectors, tools a new
  CLI adds) can only be allowed once. See `allow_session_possible`.
- A denial tells the model not to work around it (A14).
"""
from __future__ import annotations

import asyncio
import os
from typing import Iterable

from . import browser
from .engine import ALLOWED_PERMISSION_MODES, CLI_PERMISSION_MODES, FULL_ACCESS, PermissionDecision

QUESTION_TOOL = "AskUserQuestion"
PLAN_TOOL = "ExitPlanMode"
SESSION_DESTINATION = "session"
# The only tools "allow for this conversation" may be offered for: edits of one file, whose
# `file_path` the PreToolUse gate below keeps inside the conversation's folders. `MultiEdit`
# is in the CLI's tool list too. `NotebookEdit` is left out on purpose (it takes
# `notebook_path`, and a notebook cell can run code).
SESSION_ALLOWED_TOOLS = frozenset({"Write", "Edit", "MultiEdit"})
# Every tool of the CLI that writes a file by path. The PreToolUse edit gate runs over all of them
# (folders and protected paths), and `init.tools` of the real CLI is pinned against this list by the
# opt-in contract test: a new editing tool that shows up unlisted would be approved in silence by
# the "accept edits" mode.
EDIT_GATED_TOOLS = frozenset({"Write", "Edit", "MultiEdit", "NotebookEdit"})
# Where each of them keeps its path in `tool_input` (default: `file_path`).
EDIT_PATH_KEYS = {"NotebookEdit": "notebook_path"}
# The shells ask on EVERY call while the mode is "accept edits": that mode approves some of their commands that
# write (`touch`, `cp`, `echo >`, `mkdir`: proved on the real CLI for `Bash`). `Monitor` runs a shell command
# (`input.command`) and the CLI groups it with the shells for permissions, so it asks in the same cases; this is a
# safe-side decision, the approval of its commands in "accept edits" was not shown on its own (see 03b-provas-fase2.md).
ACCEPT_EDITS_ASK_TOOLS = frozenset({"Bash", "Monitor", "PowerShell"})
# Tools the CLI approves in silence in EVERY mode (proved on the real CLI in `default`, `plan` and `acceptEdits`) and
# whose effect the chat must not leave unasked: the worktree pair and the scheduler write under `.git` and `.claude` on
# their own; `ScheduleWakeup` also writes `.claude/scheduled_tasks.lock` and re-invokes the agent; `SendMessage` reaches
# other Claude sessions on the machine; `DesignSync` reads and writes claude.ai projects and local files. They are not
# edit tools (no path to check), so the gate asks on every call, in any mode, and "allow for this conversation" never
# covers them.
ALWAYS_ASK_TOOLS = frozenset({
    "EnterWorktree", "ExitWorktree", "CronCreate", "ScheduleWakeup", "SendMessage", "DesignSync",
})
# Why the gate asks. These codes travel in `permissionDecisionReason` and in `permission.request`.
REASON_OUTSIDE = "outside_folders"
REASON_PROTECTED = "protected_path"
REASON_SHELL = "shell_in_accept_edits"
REASON_PROTECTED_TOOL = "protected_tool"
# An action in the user's browser, or the choice of one (card 349). The rules are in `browser`.
REASON_BROWSER = browser.ASK_REASON
GATE_REASONS = frozenset({REASON_OUTSIDE, REASON_PROTECTED, REASON_SHELL, REASON_PROTECTED_TOOL, REASON_BROWSER})


ACCEPT_EDITS = "acceptEdits"


class ScopeNotAllowed(Exception):
    """`session` was asked for a tool that cannot be remembered."""


def classify(tool_name: str) -> str:
    """tool | question | plan: which kind of card the request needs."""
    if tool_name == QUESTION_TOOL:
        return "question"
    if tool_name == PLAN_TOOL:
        return "plan"
    return "tool"


# -- the "allow everything" mode (card 316) ------------------------------------------------------


def cli_permission_mode(mode: str) -> str:
    """The mode the CLI process runs in for a product mode: the one mapping, used when the process is spawned and
    when its mode is switched. "Allow everything" runs the CLI in "acceptEdits" (the gates of the product approve
    the rest, see `full_access_allows`), so `bypassPermissions` and `dontAsk` can never reach the CLI. Anything that
    is not a product mode raises."""
    if mode not in ALLOWED_PERMISSION_MODES:
        raise ValueError(f"not a permission mode of the product: {mode!r}")
    cli_mode = ACCEPT_EDITS if mode == FULL_ACCESS else mode
    if cli_mode not in CLI_PERMISSION_MODES:  # a new product mode that forgot its mapping fails here, never at the CLI
        raise ValueError(f"no CLI mode for {mode!r}")
    return cli_mode


def full_access_allows(mode: str, tool_name: str) -> bool:
    """The single rule of the "allow everything" mode: every tool call passes with no request (shells, edits in any
    folder, protected paths, `ALWAYS_ASK_TOOLS`, connector tools of the allowlist), read by the PreToolUse gates and
    by `can_use_tool` alike. A question or a plan is not an approval (the user's answer is the input of the tool), so
    it still goes to the user. Connector tools OUTSIDE the allowlist stay denied by their own gate."""
    return mode == FULL_ACCESS and classify(tool_name) == "tool"


def gate_mode_during_switch(previous: str, chosen: str, *, applied: bool = False) -> str:
    """The mode the gates read while a switch from `previous` to `chosen` is not confirmed: never looser than either
    side. A CLI in "acceptEdits" on either side (where it approves edits and some shell writes) means the gates read
    "acceptEdits"; otherwise the side the CLI is on (`previous` before it is told, `chosen` once it `applied` the
    switch). Never "allow everything": that mode counts only once the CLI, the row and the screen all have it."""
    if ACCEPT_EDITS in (cli_permission_mode(previous), cli_permission_mode(chosen)):
        return ACCEPT_EDITS
    return chosen if applied else previous


def product_mode_for_screen(reported: str | None, product_mode: str) -> str | None:
    """The mode to show for the one the CLI reports in its `init`: the product mode when the CLI is exactly where that
    mode puts it (full access runs the CLI in "acceptEdits"), else what the CLI said."""
    try:
        if reported is not None and cli_permission_mode(product_mode) == reported:
            return product_mode
    except ValueError:
        pass
    return reported


def _session_rule(rules: list[dict]) -> dict:
    return {
        "type": "addRules",
        "rules": rules,
        "behavior": "allow",
        "destination": SESSION_DESTINATION,
    }


def sanitize_suggestions(raw: object) -> list[dict]:
    """Keep only what "allow for this conversation" may remember (see the module docstring)."""
    if not isinstance(raw, (list, tuple)):
        return []
    kept: list[dict] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        if item.get("type") != "addRules" or item.get("behavior") != "allow":
            continue
        rules = []
        for rule in item.get("rules") or []:
            if isinstance(rule, dict) and isinstance(rule.get("toolName"), str) and rule["toolName"]:
                content = rule.get("ruleContent")
                rules.append({
                    "toolName": rule["toolName"],
                    "ruleContent": content if isinstance(content, str) else None,
                })
        if rules:
            kept.append(_session_rule(rules))
    return kept


def minimal_session_rule(tool_name: str) -> dict:
    """The narrowest rule the CLI honours for this tool: the whole tool, with no content."""
    return _session_rule([{"toolName": tool_name, "ruleContent": None}])


def deny_message(reason: str | None = None) -> str:
    """English text for the model, steering it away from workarounds (A14)."""
    base = (
        "The user denied this action. Do not try to achieve the same effect another way "
        "(another tool, a shell command or a different path); ask the user how to proceed."
    )
    reason = (reason or "").strip()
    return f"{base} User's note: {reason}" if reason else base


def effective_session_rules(tool_name: str, suggestions: list[dict]) -> list[dict]:
    """The session rules `build_decision` applies for "allow for this conversation"."""
    return suggestions or [minimal_session_rule(tool_name)]


def allow_session_possible(
    tool_name: str, suggestions: list[dict], connector: str | None, *, restricted: bool = False
) -> bool:
    """Single source of truth for the card's `allow_session` and for refusing `scope: "session"`.

    A closed list: only the file-editing tools of `SESSION_ALLOWED_TOOLS` can be allowed for the
    conversation (decision of 2026-11-10). A shell (`Bash`, `PowerShell`), `Task`, `Skill`,
    `NotebookEdit`, the question and plan tools, connector tools and any tool a newer CLI
    adds fail to the safe side: once only.

    Even for a listed tool the rule must be for the whole tool, on listed tools only: the CLI
    (observed live on 2.1.318 and 2.1.319, SDK 0.1.69) silently ignores a session rule that
    carries a `ruleContent`, so the button would promise what it cannot deliver, and a
    suggestion that names another tool would remember more than the card shows.

    `restricted` is set for a request the gate asked about for a protected path or, in the "accept
    edits" mode, for a shell: a conversation rule must never cover those.
    """
    if restricted or connector is not None or tool_name not in SESSION_ALLOWED_TOOLS:
        return False
    return all(rule.get("ruleContent") is None and rule.get("toolName") in SESSION_ALLOWED_TOOLS
               for update in effective_session_rules(tool_name, suggestions)
               for rule in update["rules"])


_WIN32_PATH_PREFIXES = (r"\\?" + "\\", r"\\." + "\\", r"\??" + "\\")


def _without_win32_prefix(raw: str) -> str:
    r"""`\\?\C:\x` and `\\.\C:\x` name `C:\x`, and `\\?\UNC\srv\share` names `\\srv\share`: the spelling that
    skips Win32's own normalisation. A path is judged by its plain name, so a protected path written this way is
    still a protected path and not "a folder it does not know" (slashes either way, any case of `UNC`)."""
    if raw[:4].replace("/", "\\") not in _WIN32_PATH_PREFIXES:
        return raw
    rest = raw[4:]
    if rest[:4].replace("/", "\\").upper() == "UNC\\":
        return "\\\\" + rest[4:]
    return rest


def _spelled_with_win32_prefix(tool_name: str, tool_input: object) -> bool:
    key = EDIT_PATH_KEYS.get(tool_name, "file_path")
    raw = tool_input.get(key) if isinstance(tool_input, dict) else None
    return isinstance(raw, str) and _without_win32_prefix(raw) != raw


def _raw_edit_path(tool_name: str, tool_input: object) -> str | None:
    r"""The path of a file-editing tool when it is a clean absolute string, else None.

    Only a clean absolute path passes: the CLI hands the hook one, but this must not depend on it.
    `~`, a relative path, quotes or blanks at the ends are raw forms that a later layer could read
    differently from here. The Win32 prefix (`\\?\`) is taken off first: it is the same path.
    """
    key = EDIT_PATH_KEYS.get(tool_name, "file_path")
    raw = tool_input.get(key) if isinstance(tool_input, dict) else None
    if not isinstance(raw, str) or not raw.strip() or "\x00" in raw or raw != raw.strip():
        return None
    raw = _without_win32_prefix(raw)
    return raw if os.path.isabs(raw) else None


def _canonical(path: str) -> str:
    # `realpath` may hand back the `\?\` spelling for a path that does not exist yet (Windows, Python 3.12): it has
    # to be the same plain name as the folders it is compared with, or it would read as "outside".
    return os.path.normcase(_without_win32_prefix(os.path.realpath(path)))


def _lexical(path: str) -> str:
    return os.path.normcase(os.path.normpath(path))


def _relative_parts(base: str, target: str) -> list[str] | None:
    """The components of `target` below `base`, or None when it is not below it (both already
    normalised the same way, so a prefix of a name never counts as inside)."""
    try:
        if os.path.commonpath([base, target]) != base:
            return None
    except ValueError:  # another drive, or a mix of absolute and relative
        return None
    return [part for part in target[len(base):].replace("/", os.sep).split(os.sep) if part]


# Device names that lead to the network when written after a Win32 prefix (`\\?\Mup\srv\share`, the WebDAV redirector).
_NETWORK_DEVICE_NAMES = frozenset({"unc", "mup", "webdavredirector", "davwwwroot", "lanmanredirector"})


def _plain_text(path: str) -> str:
    """The path as plain text, Win32 prefix off and one kind of slash: judged by its characters alone."""
    return _without_win32_prefix(path).replace("/", "\\")


def _is_network_text(path: str) -> bool:
    r"""A network path by its TEXT only (no disk, no network): UNC in any mix of slashes (`\\h\s`, `//h/s`, `\/h/s`),
    the prefixed UNC forms (`\\?\UNC\h\s` and the like, which `_without_win32_prefix` turns into `\\h\s`), and a
    device name that leads to the network after a prefix. Windows only: elsewhere a double slash is an ordinary path."""
    if os.name != "nt":
        return False
    plain = _plain_text(path)
    if plain.startswith("\\\\"):
        return True
    if path[:4].replace("/", "\\") in _WIN32_PATH_PREFIXES and plain[1:2] != ":":  # prefixed, not a drive path
        return bool({part.casefold() for part in plain.split("\\") if part} & _NETWORK_DEVICE_NAMES)
    return False


def _unrooted_network_target(raw: object, roots: Iterable[str]) -> bool:
    r"""True when `raw` is a network path that is not, by its text, under a folder of the conversation that is itself
    a network path.

    Such a target is refused as outside the folders WITHOUT any call that resolves or queries the file system for
    it: `realpath` on `\\host\share\x` makes the server open an SMB or WebDAV connection to a host the MODEL chose,
    before anybody approved anything (it can hand the Windows network credential to that host, and a host that does
    not answer blocks a thread for tens of seconds). A network folder the USER registered (the folder of the chat or
    an extra folder) is legitimate, and so is a target inside it: the server already talks to that host, so the usual
    checks run for it. The comparison is by text (`normpath`), so `\\h\s\proj\..\x` is not inside `\\h\s\proj`; a link
    on the share that points elsewhere is the usual check's business, as for any other root."""
    if not isinstance(raw, str) or not _is_network_text(raw):
        return False
    target = _lexical(_plain_text(raw))
    for root in roots:
        if _is_network_text(root) and _relative_parts(_lexical(_plain_text(root)), target) is not None:
            return False
    return True


def edit_path_verdict(tool_name: str, tool_input: object, cwd: str, add_dirs: Iterable[str]) -> str | None:
    """PreToolUse gate for the tools of `EDIT_GATED_TOOLS`: "ask" when the file is not inside `cwd`
    or one of `add_dirs`, else None.

    Without it a rule remembered for the conversation would also cover files anywhere on the
    machine (Decision 2 of 2026-11-10). Paths are compared after `realpath` (so `..`, links and
    junctions cannot hide an escape) and `normcase` (Windows ignores case and accepts `/`).
    Anything that is not a clean absolute path inside the folders asks.
    """
    if tool_name not in EDIT_GATED_TOOLS:
        return None
    raw = _raw_edit_path(tool_name, tool_input)
    if raw is None or _unrooted_network_target(raw, (cwd, *add_dirs)):
        return "ask"
    try:
        target = _canonical(raw)
        for root in (cwd, *add_dirs):
            if _relative_parts(_canonical(root), target) is not None:
                return None
    except (ValueError, OSError):
        pass  # embedded NUL, an unreadable link: outside
    return "ask"


def _folded(parts: list[str]) -> list[str]:
    return [part.rstrip(". ").casefold() for part in parts]


def _protected_name(parts: list[str]) -> bool:
    """`.git` (folder or file) or `.claude` as any component, or `.mcp.json` as the last. Windows
    stores `.git.` and `.claude ` as `.git` and `.claude`, so trailing dots and blanks go first."""
    names = _folded(parts)
    return any(name in (".git", ".claude") for name in names) or bool(names and names[-1] == ".mcp.json")


def _root_is_protected(root: str) -> bool:
    """The folder of the chat (or an extra folder) is itself, or sits inside, a configuration or version-control
    folder, so everything under it is protected (QA finding 1: the check below the root alone missed it).

    Any `.git` component of the root protects it. A `.claude` component protects it too, with ONE exception, the
    legitimate case of contingency C9: `.claude/worktrees/<name>[/...]`, where a chat opened in a worktree
    that a tool made under `.claude` edits ordinary files. A root that is `.claude/worktrees` itself (no
    `<name>`) or `.claude` with any other subfolder (`.claude/agents`) is protected. Inside such a worktree a
    `.claude` or `.git` folder of its own is still found by the check below the root, and a second `.claude`
    or `.git` component in the root's own path is judged again by this same rule.
    """
    names = _folded([part for part in root.replace("/", os.sep).split(os.sep) if part])
    for index, name in enumerate(names):
        if name == ".git":
            return True
        if name == ".claude" and not (index + 2 < len(names) and names[index + 1] == "worktrees"):
            return True
    return False


def protected_path_verdict(tool_name: str, tool_input: object, cwd: str, add_dirs: Iterable[str]) -> str | None:
    """P1: "ask" when a file-editing tool targets a path the agent must never change in silence:
    `.claude/**` (settings, hooks, agents, commands, skills), `.git` (folder, or the file a worktree
    leaves) and `.mcp.json` at any depth, inside `cwd` or one of `add_dirs`. In every mode.

    The names are looked for in the path RELATIVE to the folder that holds it; the folder's own path counts only
    through `_root_is_protected` (a `cwd` under `.claude/worktrees/x` is not protected, nor is an ordinary file in
    it; a `cwd` that is `.claude`, `.git` or inside one, is).
    Two readings are checked: the canonical one (`realpath`, which resolves links and junctions, so
    a `lnk` to `.claude` is seen as `.claude`) and the lexical one (`normpath` of the raw text, so a
    link NAMED `.git` that points elsewhere still counts). A path outside the folders is not this
    gate's business (`edit_path_verdict` asks for it first). Input it cannot read, or a target it cannot resolve,
    fails closed; a folder it cannot resolve is skipped, so it never hides a match under another folder.
    """
    if tool_name not in EDIT_GATED_TOOLS:
        return None
    raw = _raw_edit_path(tool_name, tool_input)
    if raw is None or _unrooted_network_target(raw, (cwd, *add_dirs)):
        return "ask"
    # NTFS alternate data streams (`settings.json::$DATA`, `.git::$INDEX_ALLOCATION`) name the same
    # file or folder through a colon after the drive letter.
    if ":" in os.path.splitdrive(raw)[1]:
        return "ask"
    roots = [cwd, *add_dirs]
    try:
        readings = ((_canonical, _canonical(raw)), (_lexical, _lexical(raw)))
    except (ValueError, OSError):
        return "ask"  # the target itself cannot be read: it does not pass in silence
    for normalise, target in readings:
        for root in roots:
            try:
                parts = _relative_parts(normalise(root), target)
            except (ValueError, OSError):
                continue  # one unreadable folder cannot hold the target, and must not hide the others
            if parts is not None and (_protected_name(parts) or _root_is_protected(normalise(root))):
                return "ask"
    return None


def edit_gate_reason(tool_name: str, tool_input: object, cwd: str, add_dirs: Iterable[str]) -> str | None:
    """Why the edit gate asks, or None: outside the folders first, then a protected path.

    A path written with a Win32 prefix is the exception to the order: the prefix makes the system read each name
    literally (`cfg.` is not `cfg`), so no plain-name reading can vouch for it. It is classified as protected when
    its plain name is, and otherwise it asks as outside the folders: it never passes in silence."""
    if tool_name in EDIT_GATED_TOOLS and isinstance(tool_input, dict):
        text = tool_input.get(EDIT_PATH_KEYS.get(tool_name, "file_path"))
        if _unrooted_network_target(text, (cwd, *add_dirs)):
            # Decided by the text alone, before anything resolves it (see `_unrooted_network_target`), prefixed or
            # not: what lives on a host the user never registered is outside the folders, protected name or not.
            return REASON_OUTSIDE
    if _spelled_with_win32_prefix(tool_name, tool_input):
        if protected_path_verdict(tool_name, tool_input, cwd, add_dirs) == "ask":
            return REASON_PROTECTED
        return REASON_OUTSIDE
    if edit_path_verdict(tool_name, tool_input, cwd, add_dirs) == "ask":
        return REASON_OUTSIDE
    if protected_path_verdict(tool_name, tool_input, cwd, add_dirs) == "ask":
        return REASON_PROTECTED
    return None


# `realpath` of a path on a network share that does not answer blocks for tens of seconds (it is a synchronous
# call into the OS). The resolution runs in a worker thread, and the gate waits this long for it.
PATH_RESOLVE_TIMEOUT_SECONDS = 5.0


async def edit_gate_reason_off_loop(
    tool_name: str, tool_input: object, cwd: str, add_dirs: Iterable[str], timeout: float | None = None,
) -> str | None:
    """`edit_gate_reason` without holding up the event loop (every other chat and socket lives on it): the path
    is resolved in a worker thread. A resolution that does not finish in time asks (`outside_folders`): failing
    closed, the same way as a path that cannot be read. A cancellation (the CLI withdrew the call) propagates
    as it is: nothing is answered, so nothing is let through. The abandoned thread ends when the OS answers."""
    if tool_name not in EDIT_GATED_TOOLS:
        return None
    try:
        return await asyncio.wait_for(
            asyncio.to_thread(edit_gate_reason, tool_name, tool_input, cwd, tuple(add_dirs)),
            PATH_RESOLVE_TIMEOUT_SECONDS if timeout is None else timeout,
        )
    except asyncio.TimeoutError:
        return REASON_OUTSIDE


async def build_decision_off_loop(**kwargs) -> PermissionDecision:
    """`build_decision` for a request that may resolve a path (an allow for the conversation, which rechecks the
    stored input): in a worker thread and with the same limit. When the path cannot be resolved in time the
    conversation rule is refused (`ScopeNotAllowed`): the user can still allow it once."""
    if kwargs.get("behavior") != "allow" or kwargs.get("scope") != "session" or kwargs.get("cwd") is None:
        return build_decision(**kwargs)
    try:
        return await asyncio.wait_for(asyncio.to_thread(build_decision, **kwargs), PATH_RESOLVE_TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        raise ScopeNotAllowed("the path could not be checked in time; allow it once") from None


def build_decision(
    *,
    tool_name: str,
    tool_input: dict,
    suggestions: list[dict],
    connector: str | None,
    behavior: str,
    scope: str = "once",
    message: str | None = None,
    interrupt: bool = False,
    answers: dict | None = None,
    cwd: str | None = None,
    add_dirs: Iterable[str] = (),
) -> PermissionDecision:
    """Turn what the user decided into what the engine answers. `suggestions` are the
    already sanitised ones stored with the request. With `cwd`, "allow for this conversation" is
    also refused for a protected path, recomputed here from the stored `tool_input` so it never
    depends on what the client claims."""
    if behavior == "deny":
        return PermissionDecision(
            behavior="deny", message=deny_message(message), interrupt=bool(interrupt)
        )
    if scope not in ("once", "session"):
        raise ScopeNotAllowed(f"unknown scope: {scope}")
    if scope == "session":
        protected = cwd is not None and edit_gate_reason(tool_name, tool_input, cwd, add_dirs) == REASON_PROTECTED
        if not allow_session_possible(tool_name, suggestions, connector, restricted=protected):
            raise ScopeNotAllowed("this tool can only be allowed once")

    updated_input = None
    if answers is not None and classify(tool_name) == "question":
        updated_input = {**tool_input, "answers": answers}
    updated_permissions: list[dict] = []
    if scope == "session":
        updated_permissions = effective_session_rules(tool_name, suggestions)
    return PermissionDecision(
        behavior="allow", updated_input=updated_input, updated_permissions=updated_permissions
    )


# -- the unattended policy of an automation chat (ADR-AUT-01, table C3 of the architecture) ------------------------

# Nothing in this section asks: with nobody there, a request would stop the run. The verdict is "allow" or "deny"
# with a reason code; the hook returns "deny" or no opinion (never "allow", so the user's own deny rules still hold).
REASON_NO_USER = "no_user_present"
REASON_CONNECTOR_NOT_ALLOWED = "connector_not_allowed"
REASON_NOT_IN_ALLOWLIST = "not_in_allowlist"
REASON_UNKNOWN_TOOL = "unknown_tool"
REASON_BROWSER_UNATTENDED = "browser_not_allowed"
UNATTENDED_REASONS = frozenset({
    REASON_NO_USER, REASON_PROTECTED_TOOL, REASON_CONNECTOR_NOT_ALLOWED, REASON_OUTSIDE, REASON_PROTECTED,
    REASON_NOT_IN_ALLOWLIST, REASON_UNKNOWN_TOOL, REASON_BROWSER_UNATTENDED,
})
# Allowed in both modes without being listed: they touch no file and reach nobody.
UNATTENDED_INFRA_TOOLS = frozenset({"ToolSearch", "TodoWrite"})
# The tools that read files, and where each keeps its path (no path = the conversation's folder).
READ_PATH_KEYS = {"Read": "file_path", "Glob": "path", "Grep": "path", "NotebookRead": "notebook_path"}
# The shell family: the shells and `TaskStop`, which only stops a background task the session itself started (so it
# widens no reach). Without it a background shell that never ends would hold a run until its time limit (card 339).
UNATTENDED_SHELL_TOOLS = ACCEPT_EDITS_ASK_TOOLS | frozenset({"TaskStop"})
# The tools "tool list" knows: an unlisted one is `not_in_allowlist`, any other name is `unknown_tool`. The claude.ai
# connectors and the product's MCP tools are known too, by prefix.
KNOWN_UNATTENDED_TOOLS = EDIT_GATED_TOOLS | frozenset(READ_PATH_KEYS) | UNATTENDED_SHELL_TOOLS | UNATTENDED_INFRA_TOOLS
# Sub-agents, skills and the web: known as well.
KNOWN_OPT_IN_TOOLS = frozenset({"Agent", "Task", "Skill", "WebFetch", "WebSearch"})
# The hook sees a sub-agent as `Agent`, `permission_denials` names it `Task` (phase A, CA04a): one tool, two names.
_SAME_TOOL = {"Agent": "Task", "Task": "Agent"}
_GLOB_WILDCARDS = "*?[{"
_CLAUDEAI_TOOL_PREFIX = "mcp__claude_ai_"


def unattended_cli_mode(policy) -> str:
    """The mode the CLI runs in for an automation chat: `tool_list` -> "default", `approve_all` -> "acceptEdits".
    Never "plan", "bypassPermissions" nor "dontAsk"; anything else raises."""
    mapping = {"tool_list": "default", "approve_all": ACCEPT_EDITS}
    mode = getattr(policy, "mode", None)
    if mode not in mapping:
        raise ValueError(f"not an unattended mode: {mode!r}")
    return mapping[mode]


def product_tool_prefixes(server_names) -> tuple[str, ...]:
    """The tool prefixes of the product's own MCP servers (the keys of `ChatSpec.mcp_servers`)."""
    from .connectors import tool_prefix

    return tuple(tool_prefix(name) for name in server_names if isinstance(name, str) and name)


def unattended_deny_message(reason: str | None) -> str:
    """English text for the model: nobody is there, do not work around it, finish as far as possible."""
    if reason == REASON_NO_USER:
        return "No user is present to answer. Write the question or the plan in your final answer instead."
    return (
        f"No user is present in this automated run, so this action was denied ({reason}). Do not try to reach the "
        "same effect another way. If you need a decision, state the question in your final answer and finish the "
        "task as far as you can."
    )


def _read_target(raw: object, cwd: str) -> str | None:
    """The absolute path a read tool's path names, or None when it cannot be judged (fails closed). No path at all
    is the conversation's folder; a relative one is read from it, as the CLI does."""
    if raw is None or raw == "":
        return cwd
    if not isinstance(raw, str) or "\x00" in raw or raw != raw.strip() or raw.startswith("~"):
        return None
    plain = _without_win32_prefix(raw)
    return plain if os.path.isabs(plain) else os.path.join(cwd, plain)


def _inside_folders(target: str, roots: tuple[str, ...]) -> bool:
    """`target` below one of `roots`, after links and junctions (`realpath`), with no network call for a host the
    user never registered (`_unrooted_network_target`, judged by text first)."""
    if _unrooted_network_target(target, roots):
        return False
    try:
        canonical = _canonical(target)
        return any(_relative_parts(_canonical(root), canonical) is not None for root in roots)
    except (ValueError, OSError):
        return False


def _glob_pattern_escapes(pattern: object, roots: tuple[str, ...]) -> bool:
    """A `Glob` pattern reaches outside the folders on its own: a `..` component, `~`, or an absolute pattern whose
    fixed part (before the first wildcard) is not inside. A relative pattern is relative to the checked `path`."""
    if pattern is None or pattern == "":
        return False
    if not isinstance(pattern, str) or "\x00" in pattern or pattern.startswith("~"):
        return True
    parts = [part for part in pattern.replace("\\", "/").split("/") if part]
    if any(part.rstrip(" ") == ".." for part in parts):
        return True
    plain = _without_win32_prefix(pattern)
    drive_relative = os.name == "nt" and len(plain) >= 2 and plain[1] == ":" and not os.path.isabs(plain)
    if drive_relative or plain.startswith(("/", "\\")) and not os.path.isabs(plain):
        return True  # `C:x` or a rooted path without a drive: never judged, denied
    if not os.path.isabs(plain):
        return False
    fixed = plain
    for index, char in enumerate(plain):
        if char in _GLOB_WILDCARDS:
            head = plain[:index]
            # `<dir>/*.py`: the prefix already names a folder; only a partial name (`<dir>/fi*`) loses its last part.
            fixed = head if head.endswith(("/", "\\")) else os.path.dirname(head)
            break
    return not fixed or not _inside_folders(fixed, roots)


def read_gate_reason(tool_name: str, tool_input: object, cwd: str, add_dirs) -> str | None:
    """`outside_folders` when a read tool reaches a file or folder outside `cwd` and `add_dirs`, else None."""
    if tool_name not in READ_PATH_KEYS:
        return None
    if not isinstance(tool_input, dict):
        return REASON_OUTSIDE
    roots = (cwd, *add_dirs)
    target = _read_target(tool_input.get(READ_PATH_KEYS[tool_name]), cwd)
    if target is None or not _inside_folders(target, roots):
        return REASON_OUTSIDE
    if tool_name == "Glob" and _glob_pattern_escapes(tool_input.get("pattern"), roots):
        return REASON_OUTSIDE
    return None


def _listed(tool_name: str, allowed: tuple[str, ...]) -> bool:
    return tool_name in allowed or _SAME_TOOL.get(tool_name) in allowed


def unattended_verdict(
    policy, tool_name: str, tool_input: object, cwd: str, add_dirs, connector_policy,
    product_prefixes: tuple[str, ...] = (),
) -> tuple[str, str | None]:
    """The rule of an automation chat, read from the top down (table C3): ("allow", None) or ("deny", reason).

    "Approve everything" allows every tool and path; only what waits for a person, and the user's own browser (it is
    signed in to their accounts, and nobody is there to choose or approve), are denied. In "tool list" the fixed
    denials come first and no `allowed_tools` entry beats them.
    Resolves paths (blocking): the hook and `can_use_tool` call `unattended_verdict_off_loop`."""
    allowed = tuple(policy.allowed_tools)
    tool_name = str(tool_name or "")
    # 1. Nobody to answer.
    if tool_name in (QUESTION_TOOL, PLAN_TOOL):
        return "deny", REASON_NO_USER
    if browser.is_browser_tool(tool_name):  # before the shortcut below, and no `allowed_tools` entry beats it
        return "deny", REASON_BROWSER_UNATTENDED
    if policy.mode == "approve_all":
        return ("allow", None) if tool_name.strip() else ("deny", REASON_UNKNOWN_TOOL)
    # 2. Tools that act outside every gate.
    if tool_name in ALWAYS_ASK_TOOLS:
        return "deny", REASON_PROTECTED_TOOL
    # 3. claude.ai connectors: only the agent's allowlist.
    is_connector = tool_name.startswith(_CLAUDEAI_TOOL_PREFIX)
    if is_connector:
        from .connectors import gate_pre_tool_use

        if gate_pre_tool_use(tool_name, connector_policy) != "ask":
            return "deny", REASON_CONNECTOR_NOT_ALLOWED
    # 4-5. Files only inside the folders of the conversation, never on a protected path.
    if tool_name in EDIT_GATED_TOOLS:
        reason = edit_gate_reason(tool_name, tool_input, cwd, tuple(add_dirs))
        if reason is not None:
            return "deny", reason
    if tool_name in READ_PATH_KEYS:
        reason = read_gate_reason(tool_name, tool_input, cwd, tuple(add_dirs))
        if reason is not None:
            return "deny", reason
    # 6. Infrastructure.
    if tool_name in UNATTENDED_INFRA_TOOLS:
        return "allow", None
    # 7-10. The default set of "approve everything"; listed one by one in "tool list".
    in_default_set = (
        tool_name in KNOWN_UNATTENDED_TOOLS or is_connector
        or bool(product_prefixes) and tool_name.startswith(tuple(product_prefixes))
    )
    if in_default_set:
        return ("allow", None) if _listed(tool_name, allowed) else ("deny", REASON_NOT_IN_ALLOWLIST)
    # 11. Sub-agents, skills and the web.
    if tool_name in KNOWN_OPT_IN_TOOLS:
        return ("allow", None) if _listed(tool_name, allowed) else ("deny", REASON_NOT_IN_ALLOWLIST)
    # 12. Anything else, a tool a newer CLI adds included.
    return ("allow", None) if _listed(tool_name, allowed) else ("deny", REASON_UNKNOWN_TOOL)


async def unattended_verdict_off_loop(
    policy, tool_name: str, tool_input: object, cwd: str, add_dirs, connector_policy,
    product_prefixes: tuple[str, ...] = (), timeout: float | None = None,
) -> tuple[str, str | None]:
    """`unattended_verdict` without holding up the event loop: the whole verdict runs in a worker thread when the
    tool has a path to resolve. Not finished in time: denied (`outside_folders`), the same as an unreadable path.
    A cancellation propagates as it is: nothing is answered, so nothing is let through."""
    args = (policy, tool_name, tool_input, cwd, tuple(add_dirs), connector_policy, tuple(product_prefixes))
    resolves_paths = policy.mode != "approve_all" and (tool_name in EDIT_GATED_TOOLS or tool_name in READ_PATH_KEYS)
    if not resolves_paths:
        return unattended_verdict(*args)
    try:
        return await asyncio.wait_for(
            asyncio.to_thread(unattended_verdict, *args),
            PATH_RESOLVE_TIMEOUT_SECONDS if timeout is None else timeout,
        )
    except asyncio.TimeoutError:
        return "deny", REASON_OUTSIDE
