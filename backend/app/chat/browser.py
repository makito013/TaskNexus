"""Browser access of the chat (Claude in Chrome, card 349): the rules, with no I/O and no SDK.

- `browser_verdict` is the gate of every `mcp__claude-in-chrome__*` call, read by the PreToolUse hook and again by
  `can_use_tool`, always before the "allow everything" shortcut. It never changes the state, so it can run twice.
- `BrowserState` is what the chat knows about the chosen browser. It lives in memory, owned by the runtime, for as long
  as the process of the chat. With two or more browsers listed, only a card approved by the user chooses one.
- The CLI decides whether Chrome exists for an agent; nothing here looks at names, profiles or paths.

`permissions` and `config` read this module and `engine` reads `config`, so it imports none of them. The only setting it
reads is the list of hosts this app answers to (`request_guard`), when an address is judged.
"""
from __future__ import annotations

import json
import logging
import re
import unicodedata
from collections import Counter
from dataclasses import dataclass
from typing import Iterator

from ..request_guard import GuardPolicy, host_allowed
from .agents import expanded_env

logger = logging.getLogger(__name__)

SERVER_NAME = "claude-in-chrome"
TOOL_PREFIX = f"mcp__{SERVER_NAME}__"
HOOK_MATCHER = TOOL_PREFIX + ".*"
LIST_TOOL = TOOL_PREFIX + "list_connected_browsers"
SELECT_TOOL = TOOL_PREFIX + "select_browser"
SWITCH_TOOL = TOOL_PREFIX + "switch_browser"
BATCH_TOOL = TOOL_PREFIX + "browser_batch"
NAVIGATE_TOOL = TOOL_PREFIX + "navigate"

# The product modes the gate tells apart (the names of `engine`, pinned by a test: see the import note above).
PLAN = "plan"
FULL_ACCESS = "fullAccess"

PASS, ASK, DENY = "pass", "ask", "deny"
# The reason of every ask; it travels in `permissionDecisionReason` and in `permission.request`.
ASK_REASON = "browser_action"

# What "allow the browser in this conversation" covers: a closed list. JavaScript, uploads, GIFs and any tool a newer
# CLI adds always ask. `navigate` and `browser_batch` are judged by their input as well.
GRANTABLE_TOOLS = frozenset(TOOL_PREFIX + name for name in (
    "read_page", "find", "form_input", "computer", "navigate", "browser_batch", "get_page_text", "tabs_context_mcp",
    "tabs_create_mcp", "tabs_close_mcp", "read_console_messages", "read_network_requests", "resize_window",
))
# Never inside a batch: they would change the browser, or hide a change, behind the gate of the selection.
_FORBIDDEN_IN_BATCH = frozenset({"select_browser", "switch_browser", "browser_batch"})


def is_browser_tool(tool_name: object) -> bool:
    return isinstance(tool_name, str) and tool_name.startswith(TOOL_PREFIX)


# -- the input of the tools ------------------------------------------------------------------------------------


def _without_invisible(text: str) -> str:
    """`text` with no blank, control or formatting character anywhere."""
    return "".join(char for char in text if not char.isspace() and unicodedata.category(char)[0] != "C")


def selected_device(tool_input: object) -> str | None:
    """The `deviceId` of a `select_browser`, or None when it names none."""
    device_id = tool_input.get("deviceId") if isinstance(tool_input, dict) else None
    return device_id if isinstance(device_id, str) and device_id.strip() else None


def _batch_actions(tool_input: object) -> list[dict] | None:
    """The `{name, input}` items of a `browser_batch`, or None when any of them cannot be read."""
    actions = tool_input.get("actions") if isinstance(tool_input, dict) else None
    if not isinstance(actions, list) or not actions:
        return None
    for action in actions:
        if not isinstance(action, dict) or not isinstance(action.get("input", {}), dict):
            return None
        if not isinstance(action.get("name"), str) or not action["name"].strip():
            return None
    return actions


def _batch_is_forbidden(tool_input: object) -> bool:
    actions = _batch_actions(tool_input)
    if actions is None:
        return True
    names = (_without_invisible(unicodedata.normalize("NFKC", action["name"])).casefold().removeprefix(TOOL_PREFIX)
             for action in actions)
    return any(name in _FORBIDDEN_IN_BATCH for name in names)


# What a URL parser strips from both ends: C0 controls and space.
_URL_EDGES = "".join(map(chr, range(33)))

# Names that only a local network resolves.
_LOCAL_SUFFIXES = (".localhost", ".local", ".lan", ".internal", ".home.arpa", ".localdomain", ".home")


def _host_is_public(host: str) -> bool:
    """Whether `host` (lower case, no port) is clearly a public name, and not one this app answers to. Chrome reads as an
    IP forms that `ipaddress` refuses (`127.1`, `2130706433`, `0x7f.1`), so a last label that does not start with a letter
    is never a name. Nothing is resolved: a public name that points to a local address is not noticed."""
    name = host.rstrip(".")
    return (re.fullmatch(r"[a-z0-9._-]+\.[a-z][a-z0-9_-]*", name) is not None
            and not name.endswith(_LOCAL_SUFFIXES)
            and not host_allowed(name, GuardPolicy.from_env().hosts))


def _url_is_grantable(url: object) -> bool:
    """A public address, with `http(s)://` or no scheme, `back` or `forward`. Everything else asks:
    - any other scheme (`javascript:`, `file:`) and what could be read as one: `host:port` with no scheme, a leading slash;
    - local addresses and those of this app, whose screen could approve the cards of the agent (owner decision D1).
    The host is what Chrome would read. So no NFKC here: it would turn a fullwidth `/` or `?`, which Chrome keeps inside
    the authority, into the end of it. An authority that is not plain ASCII asks.
    Only what a URL parser removes is removed: a character unknown to the Unicode of this Python may be a letter or a
    digit for a newer browser."""
    if not isinstance(url, str):
        return False
    if url.strip().casefold() in ("back", "forward"):
        return True
    plain = re.sub(r"[\t\r\n]", "", url).strip(_URL_EDGES)
    scheme = re.match(r"https?://", plain, re.IGNORECASE)
    authority = re.split(r"[/\\?#]", plain[scheme.end():] if scheme else plain, maxsplit=1)[0]
    if not authority.isascii() or (scheme is None and ":" in authority):
        return False
    host = authority.lower().rpartition("@")[2]
    return _host_is_public(re.sub(r":\d*$", "", host))


def _call_is_grantable(tool_name: str, tool_input: object) -> bool:
    if tool_name not in GRANTABLE_TOOLS:
        return False
    if tool_name == NAVIGATE_TOOL:
        return isinstance(tool_input, dict) and _url_is_grantable(tool_input.get("url"))
    if tool_name == BATCH_TOOL:
        actions = _batch_actions(tool_input)
        return actions is not None and all(_batch_action_is_grantable(action) for action in actions)
    return True


def _batch_action_is_grantable(action: dict) -> bool:
    tool_name = TOOL_PREFIX + action["name"].removeprefix(TOOL_PREFIX)
    return (action.keys() <= {"name", "input"} and tool_name != BATCH_TOOL
            and _call_is_grantable(tool_name, action.get("input", {})))


def session_grant_possible(tool_name: str, tool_input: object, mode: str) -> bool:
    """Whether the card may offer "allow the browser in this conversation", and whether such a grant covers the call.
    The one source for the button, for refusing `scope: "session"` and for the gate."""
    return mode != PLAN and _call_is_grantable(tool_name, tool_input)


# -- what the tools answer -------------------------------------------------------------------------------------

# Observed on the CLI 2.1.357 (the second one and the failure are texts of its binary).
SELECTED_TEXTS = ('Selected browser "', "is already the one in use, so nothing changed")
SELECT_FAILED_TEXT = "No connected browser has deviceId"
NO_BROWSERS_TEXT = "No browsers are connected"
MAX_LISTING_CHARS = 64 * 1024
_NAME_MAX = 60
_DEVICE_KEY = re.compile(r'"deviceId"\s*:')
_JSON_START = re.compile(r"[\[{]")


@dataclass(frozen=True)
class Browser:
    device_id: str
    name: str | None = None
    in_use: bool = False


class _Unreadable(Exception):
    """The answer holds something that looks like a browser and cannot be read whole."""


def _is_error(response: object) -> bool:
    return isinstance(response, dict) and bool(response.get("isError") or response.get("is_error"))


def _texts(response: object) -> list[str]:
    """Every text of a tool response: a list of blocks (the observed form), `{"content": ...}` or a plain string."""
    if isinstance(response, dict):
        response = response.get("content")
    if isinstance(response, str):
        return [response]
    if not isinstance(response, list):
        return []
    return [block["text"] for block in response if isinstance(block, dict) and isinstance(block.get("text"), str)]


def _json_values(text: str) -> Iterator[object]:
    """Every JSON array or object in `text`, whatever is written around them. A `deviceId` left outside them means a
    piece that did not decode (an answer cut short): unreadable, or two browsers could be taken for one."""
    decoder = json.JSONDecoder()
    position, outside = 0, ""
    while match := _JSON_START.search(text, position):
        outside += text[position:match.start()]
        try:
            value, position = decoder.raw_decode(text, match.start())
        except (ValueError, RecursionError):
            position = match.end()  # not JSON from here: ordinary text, or a piece cut short
            continue
        yield value
    if _DEVICE_KEY.search(outside + text[position:]):
        raise _Unreadable


def _listed_entries(value: object) -> Iterator[dict]:
    """The items of every list of browsers inside `value`. A list with one item that names no device, or a browser
    outside a list, is unreadable: the count would be wrong."""
    if isinstance(value, dict):
        if "deviceId" in value:
            raise _Unreadable
        for item in value.values():
            yield from _listed_entries(item)
    elif isinstance(value, list):
        if any(isinstance(item, dict) and "deviceId" in item for item in value):
            if not all(selected_device(item) for item in value):
                raise _Unreadable
            yield from value
        else:
            for item in value:
                yield from _listed_entries(item)


def _says_none(text: str) -> bool:
    """The answer of the tool with no browser connected: its sentence, or a text that is only an empty list."""
    if NO_BROWSERS_TEXT in text:
        return True
    try:
        value = json.loads(text)
    except ValueError:
        return False
    return value == [] or isinstance(value, dict) and value.get("browsers") == []


def _clean_name(raw: object) -> str | None:
    """A name fit for a card and for one line of a prompt: printable, single blanks, short. None when there is none."""
    if not isinstance(raw, str):
        return None
    printable = "".join(char if char.isprintable() else " " for char in raw)
    return " ".join(printable.split())[:_NAME_MAX].strip() or None


def parse_listing(response: object) -> tuple[Browser, ...] | None:
    """The browsers of a `list_connected_browsers` answer, or None when it cannot be read whole. It reads every text
    block; only `deviceId` is required. An empty listing is `()`, which is not the same as unreadable."""
    texts = _texts(response)
    if _is_error(response) or sum(map(len, texts)) > MAX_LISTING_CHARS:
        return None
    found: dict[str, Browser] = {}
    try:
        says_none = any(_says_none(text) for text in texts)
        for item in (item for text in texts for value in _json_values(text) for item in _listed_entries(value)):
            known = found.get(item["deviceId"], Browser(item["deviceId"]))
            found[known.device_id] = Browser(
                known.device_id, _clean_name(item.get("name")) or known.name, item.get("inUse") is True or known.in_use,
            )
    except (_Unreadable, RecursionError):
        return None
    if bool(found) == says_none:  # neither browsers nor "none", or both at once
        return None
    return tuple(found.values())


# -- the choice -------------------------------------------------------------------------------------------------


@dataclass
class BrowserState:
    """The browser the chat acts on, and what it knows about it. Contrary evidence always wins."""

    has_listed: bool = False
    # The last listing; None after `has_listed` means it could not be read.
    listed: tuple[Browser, ...] | None = None
    # Being selected, not confirmed yet. Never set together with `selected_id`.
    pending_id: str | None = None
    selected_id: str | None = None
    selected_by: str | None = None  # "card" | "auto"
    # The user already chose by card in this conversation: from then on nothing is defined without one.
    card_chosen: bool = False
    # A browser tool failed: nothing acts until a new listing.
    stale: bool = False
    # "Allow the browser in this conversation".
    granted: bool = False
    # Grows with every change of `pending_id` or `selected_id`: how a card knows the browser is no longer the same.
    generation: int = 0

    def _set_choice(self, *, pending: str | None = None, selected: str | None = None) -> None:
        if (pending, selected) != (self.pending_id, self.selected_id):
            self.generation += 1
        self.pending_id, self.selected_id = pending, selected
        # Only a selection with no past choice by card goes without one, so this tells the two apart.
        self.selected_by = None if selected is None else "card" if self.card_chosen else "auto"

    def _drop(self) -> None:
        self._set_choice()
        self.granted = self.stale = False

    def _confirm_pending(self) -> None:
        self._set_choice(selected=self.pending_id)
        self.stale = False

    def begin_selection(self, device_id: str, *, by_card: bool) -> None:
        """A `select_browser` is about to run (it passed the gate, or its card was approved). The old choice goes
        first: if the answer never arrives, nothing acts on a browser that may have changed."""
        self.granted = False
        self.card_chosen = self.card_chosen or by_card
        self._set_choice(pending=device_id)

    def on_selection_result(self, tool_input: object, response: object) -> None:
        """PostToolUse of `select_browser`. With no known text it stays pending (closed)."""
        device_id, text = selected_device(tool_input), "\n".join(_texts(response))
        failed = _is_error(response) or SELECT_FAILED_TEXT in text
        succeeded = not failed and any(known in text for known in SELECTED_TEXTS)
        if self.pending_id is not None and device_id == self.pending_id:
            if succeeded:
                self._confirm_pending()
            elif failed:
                self._set_choice()
        elif succeeded and self.selected_id is not None and device_id != self.selected_id:
            # Two selections approved at once, answered out of order: the CLI is on the other browser now.
            self._drop()

    def on_failure(self, tool_name: str) -> None:
        """PostToolUseFailure of any browser tool."""
        self.stale = True
        if tool_name == SELECT_TOOL and self.pending_id is not None:
            self._set_choice()

    def on_listing(self, response: object) -> None:
        """PostToolUse of `list_connected_browsers`."""
        self.has_listed = True
        self.listed = parse_listing(response)
        if self.listed is None:
            self.granted = False
            if self.selected_id is not None and (self.selected_by == "auto" or self.stale):
                self._drop()
            return
        self.stale = False
        ids = {browser.device_id for browser in self.listed}
        in_use = {browser.device_id for browser in self.listed if browser.in_use}
        current = self.selected_id or self.pending_id
        # Against the choice first, so that nothing below can confirm what this listing contradicts.
        if current is not None and (
            current not in ids or in_use - {current} or not self.card_chosen and len(ids) > 1
        ):
            self._drop()
        if self.pending_id is not None and self.pending_id in in_use:
            self._confirm_pending()
        if self.selected_id is None and not self.card_chosen and len(ids) == 1:
            self._set_choice(selected=next(iter(ids)))

    def clear(self) -> None:
        """`/clear`: a new conversation in the same process lists and chooses again. `generation` keeps growing, so a
        card of the old conversation never matches."""
        self._drop()
        self.has_listed, self.listed, self.card_chosen = False, None, False
        self.generation += 1

    def grant(self, generation: int) -> bool:
        """Turn on "allow the browser in this conversation" for the card opened at `generation`."""
        if self.selected_id is None or generation != self.generation:
            return False
        self.granted = True
        return True

    def _labels(self) -> dict[str, str | None]:
        """The name of each listed browser; equal names get the end of their device id, to be told apart."""
        listed = self.listed or ()
        times = Counter((browser.name or "").casefold() for browser in listed)
        return {
            browser.device_id: f"{browser.name} (…{browser.device_id[-4:]})"
            if browser.name and times[browser.name.casefold()] > 1 else browser.name
            for browser in listed
        }

    def card_names(self, tool_name: str, tool_input: object) -> tuple[str | None, list[str]]:
        """For a card: the name of the browser it is about (the one to select, or the one in use for an action; None
        when it is not known) and the names of the other listed ones."""
        target = selected_device(tool_input) if tool_name == SELECT_TOOL else self.selected_id
        labels = self._labels()
        others = [label or f"(…{device_id[-4:]})" for device_id, label in labels.items() if device_id != target]
        return labels.get(target), others

    def listing_context(self) -> str | None:
        """What the model reads next to a listing of two or more, after `on_listing`. None for any other listing."""
        if self.listed is None or len(self.listed) < 2:
            return None
        if self.selected_id is None:
            return (
                "Two or more browsers are connected and the user has not chosen one in this conversation, even if one "
                "is marked as in use or picked last. Ask the user before selecting; do not offer switch_browser. Then "
                "call select_browser with the deviceId of the chosen one."
            )
        name = self._labels()[self.selected_id]
        in_use = f'"{name}"' if name else "The browser chosen before"
        return (
            f"{in_use} is still the browser of this conversation. Keep using it and do not ask again nor call "
            "select_browser, unless the user wants another one."
        )


# -- the gate --------------------------------------------------------------------------------------------------

_LIST_THEN_SELECT = "Call list_connected_browsers, then select_browser with a deviceId from that list"
_NO_CHROME = "Browser access is not available in this chat. Tell the user; do not switch to another browser silently."
_NO_SWITCH = f"switch_browser is not used here. {_LIST_THEN_SELECT}; ask the user which one when there are two or more."
_BAD_BATCH = (
    "This browser_batch did not run: it needs a non-empty list of {name, input} actions, with no select_browser, "
    "switch_browser or browser_batch among them. Call those on their own."
)
_LIST_FIRST = f"No browser was listed yet in this conversation. {_LIST_THEN_SELECT}."
_UNKNOWN_DEVICE = (
    "select_browser needs a deviceId from the last list_connected_browsers. List again and use one of those. If none "
    "is connected, tell the user how to connect one: Chrome open, with the Claude extension signed in to the same "
    "claude.ai account."
)
_NOT_SETTLED = (
    f"No browser is settled for this conversation. {_LIST_THEN_SELECT}. With one browser connected, listing is enough. "
    "With two or more, ask the user which one before selecting."
)
_CHECK_AGAIN = (
    "A browser tool failed, so the browser of this conversation must be checked. Call list_connected_browsers and try "
    "again; call select_browser with a deviceId from that list only if the action is still denied."
)
_MUST_SELECT = (
    "No browser is settled for this conversation, and calling list_connected_browsers again will not settle it. Call "
    "select_browser with a deviceId from the listing; the user may have to approve it. With two or more browsers, ask "
    "the user which one before that."
)
_NONE_CONNECTED = (
    "The last list_connected_browsers found no browser. Tell the user how to connect one (Chrome open, with the Claude "
    "extension signed in to the same claude.ai account) and list again after that."
)
_NOT_SETTLED_SUBAGENT = (
    "No browser is settled for this conversation. Do not choose one yourself: stop here and tell the main agent that "
    "the browser must be chosen first (list_connected_browsers, then select_browser, with the user's answer)."
)
_CARD_TOO_OLD = (
    "The browser of this conversation changed while the approval was open, so this action did not run. Check which "
    "browser is in use and request it again."
)


def _selection_verdict(state: BrowserState, tool_input: object) -> tuple[str, str | None]:
    """Rules 5a to 5e. The mode does not matter: with two or more browsers the card is the only guarantee."""
    if not state.has_listed:
        return DENY, _LIST_FIRST
    device_id = selected_device(tool_input)
    if device_id is None:
        return DENY, _UNKNOWN_DEVICE
    if state.listed is None:
        return ASK, ASK_REASON
    if all(browser.device_id != device_id for browser in state.listed):
        return DENY, _UNKNOWN_DEVICE
    if len(state.listed) == 1 and not state.card_chosen:
        return PASS, None
    return ASK, ASK_REASON


def _not_settled_reason(state: BrowserState, agent_id: str | None) -> str:
    """Rule 6: the step that gets out of this state. Listing alone settles a browser only while none was chosen by
    card; sending the model back to it in the other states would go round in circles."""
    if agent_id is not None:
        return _NOT_SETTLED_SUBAGENT
    if state.stale:
        return _CHECK_AGAIN if state.card_chosen else _NOT_SETTLED
    if not state.has_listed:
        return _NOT_SETTLED
    return _NONE_CONNECTED if state.listed == () else _MUST_SELECT


def browser_verdict(
    state: BrowserState, tool_name: str, tool_input: object, *, chrome: bool, mode: str, agent_id: str | None = None,
) -> tuple[str, str | None]:
    """The gate table of card 349, read from the top down: ("pass", None), ("ask", ASK_REASON) or ("deny", text for the
    model). `mode` is the product mode the gates read; `chrome` is whether this process was started with the browser."""
    if not chrome:
        return DENY, _NO_CHROME
    if tool_name == LIST_TOOL:
        return PASS, None
    if tool_name == SWITCH_TOOL:
        return DENY, _NO_SWITCH
    if tool_name == BATCH_TOOL and _batch_is_forbidden(tool_input):
        return DENY, _BAD_BATCH
    if tool_name == SELECT_TOOL:
        return _selection_verdict(state, tool_input)
    if state.selected_id is None or state.stale:
        return DENY, _not_settled_reason(state, agent_id)
    if mode == FULL_ACCESS:
        return PASS, None
    if state.granted and session_grant_possible(tool_name, tool_input, mode):
        return PASS, None
    return ASK, ASK_REASON


def recheck_approved_card(
    state: BrowserState, tool_name: str, tool_input: object, *, generation: int, chrome: bool, mode: str,
    agent_id: str | None = None,
) -> str | None:
    """A card opened at `generation` was approved now: None when the approval still stands, else the text of the denial.
    An action is refused when the browser changed meanwhile; a selection only when its device cannot be chosen."""
    verdict, reason = browser_verdict(state, tool_name, tool_input, chrome=chrome, mode=mode, agent_id=agent_id)
    if verdict == DENY:
        return reason
    if tool_name != SELECT_TOOL and generation != state.generation:
        return _CARD_TOO_OLD
    return None


# -- who gets the browser ----------------------------------------------------------------------------------------

SWITCH_ENV = "CHAT_CHROME_ENABLED"
_SWITCH_ON = frozenset({"", "1", "true", "on", "yes"})
_SWITCH_OFF = frozenset({"0", "false", "off", "no"})


def switch_enabled(value: str | None, source: str) -> bool:
    """The value of `CHAT_CHROME_ENABLED` in one place (`source`, for the log). Unknown values turn it off: whoever
    wrote one meant to change the default. The value itself is never logged."""
    plain = (value or "").strip().casefold()
    if plain not in _SWITCH_ON | _SWITCH_OFF:
        logger.warning("chat: %s has an unknown value in %s; browser access is off there", SWITCH_ENV, source)
    return plain in _SWITCH_ON


def chrome_requested(agent, unattended: object | None, enabled: bool) -> bool:
    """Whether the chat asks the CLI for the browser: any Claude agent, with a person there, unless the general switch
    (`enabled`) or the one of the agent is off. The CLI then decides whether the browser exists for that agent."""
    if agent.ia != "claude" or unattended is not None or not enabled:
        return False
    return switch_enabled(expanded_env(agent).get(SWITCH_ENV), f"the environment of agent {agent.id}")


# -- the state shown by `/chrome` ----------------------------------------------------------------------------------

READING_CONNECTED, READING_PENDING, READING_ABSENT = "connected", "pending", "absent"
READING_STOPPED, READING_UNKNOWN = "stopped", "unknown"
_READINGS = {
    "connected": READING_CONNECTED, "pending": READING_PENDING, "failed": READING_STOPPED, "disabled": READING_STOPPED,
}

DISABLED, START_FAILED = "disabled", "start_failed"  # the values of `ChatSpec.chrome_off_reason` too
CONNECTING, UNCONFIRMED, UNAVAILABLE, CONNECTED = "connecting", "unconfirmed", "unavailable", "connected"


def server_reading(mcp_status: object) -> str:
    """What one `get_mcp_status()` says about the browser server. Information only, never an authorization."""
    servers = mcp_status.get("mcpServers") if isinstance(mcp_status, dict) else None
    if not isinstance(servers, list):
        return READING_UNKNOWN
    for server in servers:
        if isinstance(server, dict) and server.get("name") == SERVER_NAME:
            return _READINGS.get(str(server.get("status")), READING_UNKNOWN)
    return READING_ABSENT


def reading_is_final(reading: str) -> bool:
    """Absent and pending can still change (the list is empty right after the start), so whoever polls goes on."""
    return reading in (READING_CONNECTED, READING_STOPPED)


def chrome_status(chrome: bool, off_reason: str | None, reading: str | None) -> str:
    """The state to tell the user, from the last reading completed in time (None: there was none)."""
    if not chrome:
        return START_FAILED if off_reason == START_FAILED else DISABLED
    return {
        READING_CONNECTED: CONNECTED, READING_PENDING: CONNECTING, READING_ABSENT: UNAVAILABLE,
        READING_STOPPED: UNAVAILABLE,
    }.get(reading, UNCONFIRMED)


_CONNECT_HELP = (
    "install or enable the Claude extension in Chrome, signed in to the same claude.ai account and organization as this "
    "agent; restart the browser the first time; and check whether the network or a proxy blocks "
    "bridge.claudeusercontent.com"
)
_STATUS_TEXTS = {
    DISABLED: f"Browser access is turned off by {SWITCH_ENV}, for the whole installation or for this agent.",
    START_FAILED: (
        "The chat could not start with browser access, so it was opened without it. To try again: create a new chat or, "
        'in this same chat, use "Abrir no terminal" and then "Abrir no chat". If it keeps happening, turn it off for '
        f"this agent with {SWITCH_ENV}=0."
    ),
    CONNECTING: "The browser connection is still starting. Try again in a moment.",
    UNCONFIRMED: "The state of the browser connection could not be confirmed yet. Try again in a moment.",
    UNAVAILABLE: (
        "The Claude Code CLI did not offer browser access to this agent. The probable causes, none of them confirmed: "
        "the agent has no claude.ai /login; it uses an API key, a token or another provider; a policy of the "
        "organization; or it runs in WSL."
    ),
    CONNECTED: (
        "The browser server is connected, which does not prove that a browser is. Call list_connected_browsers now "
        "(find the mcp__claude-in-chrome__ tools with ToolSearch if they are not loaded). With browsers listed, name "
        "them, say which one is in use and offer to choose another. With none listed, explain how to connect one: "
        f"{_CONNECT_HELP}."
    ),
}


_CHROME_COMMAND = re.compile(r"/chrome(?:\s+(.*))?", re.DOTALL | re.IGNORECASE)


def chrome_command_request(text: str) -> str | None:
    """The text typed after `/chrome` (empty when it came alone), or None when the message is not that command."""
    match = _CHROME_COMMAND.fullmatch(text)
    return None if match is None else match.group(1) or ""


def chrome_command_prompt(status: str, request: str = "") -> str:
    """What the model receives in place of `/chrome` (with `request`, the text typed after it)."""
    prompt = (
        "The user typed /chrome to see the state of browser access (Claude in Chrome) in this chat. Tell them, in their "
        f"language and in a few words: {_STATUS_TEXTS[status]}"
    )
    request = request.strip()
    return f"{prompt}\n\nThen handle this request of the user, as far as that state allows: {request}" if request else prompt


# -- the prompt of a chat with a person: one ASCII line each, since they travel in the command line --------------------

_NO_SILENT_SWITCH = "do not switch silently to Playwright or another browser"
# Written before the CLI connects, so it cannot say whether the browser is there.
SYSTEM_PROMPT = (
    "Browser access: to act on the user's own browser, use the mcp__claude-in-chrome__ tools and prefer them to "
    "Playwright. They load on demand: look for them with ToolSearch before concluding that they are missing. If they are "
    "missing, say that Chrome is not available right now and may still be connecting, suggest typing /chrome, and "
    f"{_NO_SILENT_SWITCH}. If they are there: call list_connected_browsers before anything else. With two or more "
    "browsers, ask the user which one with AskUserQuestion before calling select_browser, never offer an option that "
    "calls switch_browser, and with more than four name all of them in the text of the question. With one, say its name "
    f"before acting. With none, explain how to connect one: {_CONNECT_HELP}. Work in a new tab. Do not say that a browser "
    "is on this computer because of isLocal; only onThisComputer proves it. If the extension asks for permission for a "
    "site, ask the user to approve it on the computer where that browser runs."
)
# Only when the switch is off or the chat had to start again without the browser.
SYSTEM_PROMPT_OFF = (
    "Browser access: Claude in Chrome is not available in this chat. If the user asks for their own browser, say so, "
    f"suggest typing /chrome to see why, and {_NO_SILENT_SWITCH}."
)
