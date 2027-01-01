"""The browser rules of the chat (card 349): the gate table, the life of the choice, the listing reader, eligibility
and the state shown by `/chrome`. Every device id and name here is made up."""
from __future__ import annotations

import json
import logging
import subprocess
import sys
from types import SimpleNamespace

import pytest

from app import request_guard
from app.chat import browser, engine
from app.chat.browser import BrowserState, browser_verdict

A, B, C = "dev-aaaa-0001", "dev-bbbb-0002", "dev-cccc-0003"
P = browser.TOOL_PREFIX
LIST, SELECT, SWITCH, BATCH = P + "list_connected_browsers", P + "select_browser", P + "switch_browser", P + "browser_batch"
MODES = ("default", "acceptEdits", "plan", "fullAccess")
OTHER_MODES = ("default", "acceptEdits", "plan")
SELECTED_TEXT = 'Selected browser "Work Chrome".'
SAME_TEXT = "Work Chrome is already the one in use, so nothing changed."
MISSING_TEXT = f'No connected browser has deviceId "{A}". Call list_connected_browsers to see currently connected browsers.'

GRANTABLE_CALLS = [
    ("read_page", {}), ("find", {"query": "x"}), ("form_input", {"ref": "ref_1", "value": "x"}),
    ("computer", {"action": "left_click"}), ("navigate", {"url": "https://example.com"}), ("get_page_text", {}),
    ("tabs_context_mcp", {}), ("tabs_create_mcp", {}), ("tabs_close_mcp", {}), ("read_console_messages", {}),
    ("read_network_requests", {}), ("resize_window", {"width": 800, "height": 600}),
    ("browser_batch", {"actions": [{"name": "computer", "input": {"action": "screenshot"}}]}),
]
CARD_CALLS = [
    ("javascript_tool", {"text": "1"}), ("file_upload", {"paths": ["a"]}), ("upload_image", {}), ("gif_creator", {}),
    ("navigate", {"url": "javascript:alert(1)"}), ("some_tool_a_new_cli_adds", {}),
    ("browser_batch", {"actions": [{"name": "javascript_tool", "input": {}}]}),
    ("navigate", {"url": "http://localhost:5173/"}),
    ("browser_batch", {"actions": [{"name": "navigate", "input": {"url": "http://127.0.0.1:8000/"}}]}),
]


def entry(device_id, in_use=None, name="Work Chrome", **extra):
    data = {"deviceId": device_id, "name": name, "osPlatform": "win32", "connectedAt": 1, "isLocal": True, **extra}
    if in_use is not None:
        data["inUse"] = in_use
    return data


def text(*parts):
    return [{"type": "text", "text": part} for part in parts]


def listing(*entries):
    return text(json.dumps(list(entries)))


UNREADABLE = text("something else entirely")


def listed(*entries, state=None):
    state = state or BrowserState()
    state.on_listing(listing(*entries))
    return state


def choose_by_card(state, device_id, response=None):
    state.begin_selection(device_id, by_card=True)
    state.on_selection_result({"deviceId": device_id}, response or text(SELECTED_TEXT))
    return state


def two_with_a_chosen():
    return choose_by_card(listed(entry(A), entry(B, name="Home Edge")), A)


def verdict(state, tool, tool_input=None, mode="default", chrome=True, agent_id=None):
    return browser_verdict(state, tool, tool_input or {}, chrome=chrome, mode=mode, agent_id=agent_id)


def kind(*args, **kwargs):
    return verdict(*args, **kwargs)[0]


# -- names ---------------------------------------------------------------------------------------------------


def test_the_prefix_and_the_matcher_name_the_same_tools():
    assert browser.HOOK_MATCHER == P + ".*" and P == "mcp__claude-in-chrome__"
    assert browser.is_browser_tool(P + "navigate") and browser.is_browser_tool(P + "anything_new")
    for other in ("Bash", "mcp__playwright__browser_navigate", "mcp__claude_ai_Docs__x", "", None):
        assert browser.is_browser_tool(other) is False


def test_the_mode_names_are_those_of_the_product():
    assert browser.FULL_ACCESS == engine.FULL_ACCESS
    assert {browser.PLAN, browser.FULL_ACCESS} <= set(engine.ALLOWED_PERMISSION_MODES)


def test_the_module_loads_no_other_module_of_the_chat_that_would_import_it_back():
    # `permissions` and `config` import it, and `engine` imports `config`.
    code = "import sys, app.chat.browser; print(sorted(m for m in sys.modules if m.startswith('app.chat.')))"
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True).stdout
    for name in ("engine", "config", "permissions", "runtime", "service"):
        assert f"app.chat.{name}'" not in out


# -- the gate table ------------------------------------------------------------------------------------------


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("tool", [LIST, SELECT, SWITCH, BATCH, P + "navigate", P + "unknown"])
def test_rule_1_without_chrome_everything_is_denied(mode, tool):
    state = two_with_a_chosen()
    state.grant(state.generation)
    decision, reason = verdict(state, tool, {"deviceId": A, "url": "https://example.com"}, mode, chrome=False)
    assert decision == "deny" and reason


@pytest.mark.parametrize("mode", MODES)
def test_rule_2_the_listing_always_passes(mode):
    stale = two_with_a_chosen()
    stale.on_failure(P + "computer")
    for state in (BrowserState(), stale, two_with_a_chosen()):
        assert verdict(state, LIST, mode=mode) == ("pass", None)


@pytest.mark.parametrize("mode", MODES)
def test_rule_3_switch_browser_is_denied_and_teaches_the_way(mode):
    decision, reason = verdict(two_with_a_chosen(), SWITCH, mode=mode)
    assert decision == "deny" and "list_connected_browsers" in reason and "select_browser" in reason


BAD_BATCHES = [
    {}, {"actions": None}, {"actions": []}, {"actions": "[]"}, {"actions": {"name": "find"}}, None, "text",
    {"actions": ["find"]}, {"actions": [{}]}, {"actions": [{"name": ""}]}, {"actions": [{"name": 3, "input": {}}]},
    {"actions": [{"name": "find", "input": "x"}]}, {"actions": [{"name": "find", "input": {}}, None]},
    *({"actions": [{"name": "find", "input": {}}, {"name": name, "input": {}}]} for name in (
        "select_browser", "switch_browser", "browser_batch", SELECT, SWITCH, BATCH, " select_browser ",
        "Select_Browser", "select_browser\u200b", P.upper() + "SWITCH_BROWSER")),
]


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("tool_input", BAD_BATCHES)
def test_rule_4_a_batch_that_selects_nests_or_cannot_be_read_is_denied(mode, tool_input):
    state = two_with_a_chosen()
    state.grant(state.generation)
    assert browser_verdict(state, BATCH, tool_input, chrome=True, mode=mode)[0] == "deny"


@pytest.mark.parametrize("mode", MODES)
def test_rule_5a_a_selection_with_no_listing_is_denied(mode):
    decision, reason = verdict(BrowserState(), SELECT, {"deviceId": A}, mode)
    assert decision == "deny" and "list_connected_browsers" in reason


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("entries", [[], [entry(B)], [entry(B), entry(C)]])
def test_rule_5b_a_device_that_is_not_in_the_listing_is_denied(mode, entries):
    assert kind(listed(*entries), SELECT, {"deviceId": A}, mode) == "deny"


@pytest.mark.parametrize("mode", MODES)
def test_rule_5c_with_an_unreadable_listing_the_selection_asks(mode):
    state = BrowserState()
    state.on_listing(UNREADABLE)
    assert verdict(state, SELECT, {"deviceId": A}, mode) == ("ask", browser.ASK_REASON)
    assert state.card_names(SELECT, {"deviceId": A}) == (None, [])


@pytest.mark.parametrize("tool_input", [{}, None, "x", {"deviceId": None}, {"deviceId": 3}, {"deviceId": " "}])
def test_a_selection_that_names_no_device_is_denied_even_with_an_unreadable_listing(tool_input):
    unreadable = BrowserState()
    unreadable.on_listing(UNREADABLE)
    for state in (unreadable, listed(entry(A))):
        assert browser_verdict(state, SELECT, tool_input, chrome=True, mode="fullAccess")[0] == "deny"


@pytest.mark.parametrize("mode", MODES)
def test_rule_5d_the_only_browser_is_selected_with_no_card(mode):
    assert verdict(listed(entry(A)), SELECT, {"deviceId": A}, mode) == ("pass", None)


@pytest.mark.parametrize("mode", MODES)
def test_rule_5e_two_browsers_or_a_past_choice_by_card_ask_in_every_mode(mode):
    two = listed(entry(A, True), entry(B, False))
    survivor = listed(entry(B), state=two_with_a_chosen())
    assert verdict(two, SELECT, {"deviceId": A}, mode) == ("ask", browser.ASK_REASON)
    assert verdict(survivor, SELECT, {"deviceId": B}, mode) == ("ask", browser.ASK_REASON)
    assert kind(two_with_a_chosen(), SELECT, {"deviceId": A}, mode) == "ask"  # selecting the same one again


def pending_choice():
    state = listed(entry(A), entry(B))
    state.begin_selection(A, by_card=True)
    return state


def stale_choice():
    state = two_with_a_chosen()
    state.on_failure(P + "computer")
    return state


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("make", [BrowserState, lambda: listed(), lambda: listed(entry(A, True), entry(B)),
                                  pending_choice, stale_choice],
                         ids=["never-listed", "none", "two-last-picked", "pending", "stale"])
@pytest.mark.parametrize("name,tool_input", GRANTABLE_CALLS + CARD_CALLS)
def test_rule_6_with_no_settled_browser_every_action_is_denied(mode, make, name, tool_input):
    decision, reason = verdict(make(), P + name, tool_input, mode)
    assert decision == "deny" and "list_connected_browsers" in reason


def unreadable_only():
    state = BrowserState()
    state.on_listing(UNREADABLE)
    return state


@pytest.mark.parametrize("make,says,never_says", [
    (BrowserState, "listing is enough", "will not settle"),
    # Listing again changes nothing in these: saying it does would send the model round in circles.
    (lambda: listed(entry(B), state=two_with_a_chosen()), "will not settle", "listing is enough"),
    (lambda: listed(entry(A), state=pending_choice()), "will not settle", "listing is enough"),
    (lambda: listed(entry(A), entry(B)), "will not settle", "listing is enough"),
    (unreadable_only, "will not settle", "listing is enough"),
    (stale_choice, "only if", "listing is enough"),
    (listed, "how to connect", "listing is enough"),
], ids=["never-listed", "survivor-after-a-card", "pending-with-one", "two", "unreadable", "stale-by-card", "none"])
def test_rule_6_says_the_step_that_gets_out_of_each_state(make, says, never_says):
    _, reason = verdict(make(), P + "find")
    assert says in reason and never_says not in reason
    assert "main agent" in verdict(make(), P + "find", agent_id="agent-1")[1]


def test_rule_6_sends_a_sub_agent_back_to_the_main_agent():
    _, main = verdict(BrowserState(), P + "find")
    _, sub = verdict(BrowserState(), P + "find", agent_id="agent-1")
    assert "main agent" in sub and "main agent" not in main


@pytest.mark.parametrize("name,tool_input", GRANTABLE_CALLS + CARD_CALLS)
def test_rule_7_full_access_passes_every_action(name, tool_input):
    assert verdict(two_with_a_chosen(), P + name, tool_input, "fullAccess") == ("pass", None)


@pytest.mark.parametrize("name,tool_input", GRANTABLE_CALLS)
def test_rule_8_the_grant_passes_the_closed_list_except_in_plan(name, tool_input):
    state = two_with_a_chosen()
    assert state.grant(state.generation) is True
    for mode in ("default", "acceptEdits"):
        assert verdict(state, P + name, tool_input, mode) == ("pass", None)
        assert browser.session_grant_possible(P + name, tool_input, mode) is True
    assert verdict(state, P + name, tool_input, "plan") == ("ask", browser.ASK_REASON)
    assert browser.session_grant_possible(P + name, tool_input, "plan") is False


@pytest.mark.parametrize("mode", OTHER_MODES)
@pytest.mark.parametrize("granted", [False, True])
@pytest.mark.parametrize("name,tool_input", CARD_CALLS)
def test_rule_9_the_other_actions_ask_even_with_the_grant(mode, granted, name, tool_input):
    state = two_with_a_chosen()
    if granted:
        state.grant(state.generation)
    assert verdict(state, P + name, tool_input, mode) == ("ask", browser.ASK_REASON)
    assert browser.session_grant_possible(P + name, tool_input, mode) is False


@pytest.mark.parametrize("mode", OTHER_MODES)
@pytest.mark.parametrize("name,tool_input", GRANTABLE_CALLS)
def test_rule_9_without_the_grant_every_action_asks(mode, name, tool_input):
    assert verdict(two_with_a_chosen(), P + name, tool_input, mode) == ("ask", browser.ASK_REASON)


def test_the_verdict_never_changes_the_state():
    state = listed(entry(A))
    before = repr(state)
    for tool in (LIST, SELECT, SWITCH, BATCH, P + "navigate"):
        verdict(state, tool, {"deviceId": A})
    assert repr(state) == before


def test_a_selection_never_offers_the_conversation_grant():
    for name in ("select_browser", "switch_browser", "list_connected_browsers"):
        assert browser.session_grant_possible(P + name, {"deviceId": A}, "default") is False
    assert browser.session_grant_possible("Write", {}, "default") is False


# -- addresses and batches -------------------------------------------------------------------------------------


@pytest.mark.parametrize("url", [
    "https://example.com", "http://example.com/a?b=c:d", "HTTPS://Example.com", " https://example.com ", "example.com",
    "example.com/a:b", "example.com/?q=javascript:1", "back", "forward", "Back",
    "https://example.com:8443/x", "https://example.com:/x", "https://example.com./", "https://user@example.com",
    "https://user:pw@example.com/", "https://localhost@example.com", "https://example.com/@localhost",
    "https://example.com?@localhost", "example.com#@localhost", "https://example.com\\@localhost",
    "https://example.com/busca?q=a\u00e7\u00e3o", "example.com/\uff20x", "https://xn--caf-dma.example/", "https://1.example.com",
    "https://localhost.example.com", "https://notlocal.example", "https://ts.net.example.com",
    "https://home.example.com", "https://localdomain.example.com",
])
def test_addresses_the_grant_covers(url):
    assert browser.session_grant_possible(P + "navigate", {"url": url}, "default") is True


@pytest.mark.parametrize("url", [
    "javascript:alert(1)", "JavaScript:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "java\nscript:x",
    "\x00javascript:x", "java\u200bscript:x", "javascript\uff1aalert(1)", "javascript :x", "javascript:1/alert(1)",
    "file:///C:/a.txt", "FILE:///etc/passwd", "data:text/html,x", "about:blank", "chrome://settings", "blob:https://x",
    "view-source:https://example.com", "ftp://example.com", "https:example.com", "http:/example.com", "https://",
    "localhost:3000", "example.com:8080", "C:/a.txt", "/etc/passwd", "\\\\host\\share", "//host/x", "?x", "#x",
    "", "  ", None, 3, ["https://example.com"],
])
def test_addresses_that_always_ask(url):
    assert browser.session_grant_possible(P + "navigate", {"url": url}, "default") is False


LOCAL_URLS = [
    "http://localhost:3000/x", "https://LOCALHOST", "localhost", "localhost/x", "http://localhost./", "http://a.localhost/",
    "http://127.0.0.1:8000/", "127.0.0.1/x", "http://127.0.0.1./", "http://127.1/", "http://2130706433/", "http://0x7f.1/",
    "http://0x7f000001", "http://0177.0.0.1/", "http://127.0.0.0x1/", "http://192.168.0.10/", "http://8.8.8.8/", "8.8.8.8",
    "http://[::1]/", "http://[::1]:8000/", "http://[::ffff:127.0.0.1]/", "[::1]/x", "http://printer/", "intranet/x",
    "http://nas.local/", "nas.local.", "http://nas.lan/", "http://nas.internal/", "http://nas.home.arpa/",
    "http://nas.home/", "http://nas.localdomain/", "http://localhost.localdomain./",
    "https://host.tail0000.ts.net/", "host.tail0000.ts.net", "https://HOST.tail0000.TS.NET.:8443/x",
]
DISGUISED_LOCAL_URLS = [
    "https://example.com@localhost", "https://example.com:x@localhost/", "https://a@b@localhost/", "example.com@localhost/x",
    "http://localhost\\@example.com", "http://localhost\\.example.com", "http://localhost#.example.com",
    "http://localhost?.example.com", "http://%6cocalhost/", "http://local%68ost.example/", "http://loc\u200balhost/",
    "http://local\nhost/", "http://loc\u00adalhost/", "ht\ttp://localhost/", "http://\uff4cocalhost/",
    "http://127\u30020\u30020\u30021/", "http://\u2460.example.com/",
    # Chrome keeps these four inside the authority, so the host is what follows the "@".
    "http://example.com\uff0f@localhost:5173/", "http://example.com\uff1f@localhost:5173/",
    "http://example.com\uff03@localhost:5173/", "http://example.com\uff3c@localhost:5173/",
    "example.com\uff0f@localhost/x",
    "http://example.com:80:80/", "http://example.com:x/", "http://@/", "http://./", "http://*.example.com/",
    "ba\u200bck",
    # Unassigned in the Unicode of Python 3.12, letters and digits for a newer URL parser.
    "http://a.\U0001cce1ocalhost/", "http:/\U0001ccf2\U0001ccf1/example.com",
]


@pytest.mark.parametrize("url", LOCAL_URLS + DISGUISED_LOCAL_URLS)
def test_a_local_address_always_asks_alone_and_in_a_batch(url):
    assert browser.session_grant_possible(P + "navigate", {"url": url}, "default") is False
    batch = {"actions": [{"name": "computer", "input": {}}, {"name": "navigate", "input": {"url": url}}]}
    assert browser.session_grant_possible(BATCH, batch, "default") is False


@pytest.mark.parametrize("variable,value", [
    ("CHAT_ALLOWED_HOSTS", "other.example,nexus.example"), ("CHAT_ALLOWED_ORIGINS", "https://nexus.example:8443"),
    ("HOOK_CALLBACK_BASE_URL", "https://nexus.example/hooks"),
])
def test_the_configured_hosts_of_this_app_ask_and_are_read_at_call_time(monkeypatch, variable, value):
    urls = ["https://nexus.example/", "https://NEXUS.example.:8443/x", "nexus.example", "https://x@nexus.example"]
    monkeypatch.delenv(variable, raising=False)
    assert all(browser.session_grant_possible(P + "navigate", {"url": url}, "default") for url in urls)
    monkeypatch.setenv(variable, value)
    assert not any(browser.session_grant_possible(P + "navigate", {"url": url}, "default") for url in urls)
    assert browser.session_grant_possible(P + "navigate", {"url": "https://sub.nexus.example"}, "default") is True


def test_the_name_of_this_machine_asks_even_with_a_dot(monkeypatch):
    monkeypatch.setattr(request_guard, "LOCAL_NAMES", frozenset({"localhost", "machine.example"}))
    assert browser.session_grant_possible(P + "navigate", {"url": "http://machine.example:8000/"}, "default") is False


def test_a_navigate_with_no_input_asks():
    assert browser.session_grant_possible(P + "navigate", {}, "default") is False
    assert browser.session_grant_possible(P + "navigate", None, "default") is False


@pytest.mark.parametrize("actions,covered", [
    ([{"name": "computer", "input": {}}, {"name": "navigate", "input": {"url": "https://example.com"}}], True),
    ([{"name": "tabs_create_mcp"}], True),
    ([{"name": P + "find", "input": {}}], True),
    ([{"name": "computer", "input": {}}, {"name": "navigate", "input": {"url": "file:///a"}}], False),
    ([{"name": "computer", "input": {}}, {"name": "javascript_tool", "input": {}}], False),
    ([{"name": "computer", "input": {}}, {"name": "file_upload", "input": {}}], False),
    ([{"name": "new_tool", "input": {}}], False),
    ([{"name": "Computer", "input": {}}], False),
    ([{"name": "computer", "input": {}, "tool": "javascript_tool"}], False),
])
def test_a_batch_is_covered_only_when_every_action_is(actions, covered):
    assert browser.session_grant_possible(BATCH, {"actions": actions}, "default") is covered
    state = two_with_a_chosen()
    state.grant(state.generation)
    assert kind(state, BATCH, {"actions": actions}) == ("pass" if covered else "ask")


# -- the listing reader ------------------------------------------------------------------------------------------


def ids(response):
    found = browser.parse_listing(response)
    return None if found is None else [item.device_id for item in found]


def test_the_reader_takes_the_observed_form():
    found = browser.parse_listing(listing(entry(A, True), entry(B, False, name="Home Edge")))
    assert [(b.device_id, b.name, b.in_use) for b in found] == [(A, "Work Chrome", True), (B, "Home Edge", False)]


def test_the_reader_takes_json_with_text_around_it_and_in_other_containers():
    raw = json.dumps([entry(A), entry(B)])
    assert ids(text("2 browsers are connected [see below]:\n" + raw + "\nNone is selected {yet}.")) == [A, B]
    assert ids(text("intro", raw, "outro")) == [A, B]
    assert ids(text(json.dumps({"browsers": [entry(A)], "note": "x"}))) == [A]
    assert ids(raw) == [A, B]
    assert ids({"content": text(raw)}) == [A, B]
    assert ids([{"type": "image"}, *text(raw)]) == [A, B]


def test_two_blocks_are_merged_and_a_repeated_device_counts_once():
    assert ids(text(json.dumps([entry(A)]), json.dumps([entry(B)]))) == [A, B]
    found = browser.parse_listing(text(json.dumps([entry(A, False)]), json.dumps([entry(A, True)])))
    assert [(b.device_id, b.in_use) for b in found] == [(A, True)]


@pytest.mark.parametrize("value,expected", [(None, False), ("true", False), (1, False), (False, False), (True, True)])
def test_only_a_true_in_use_counts(value, expected):
    assert browser.parse_listing(listing(entry(A, inUse=value)))[0].in_use is expected


@pytest.mark.parametrize("response", [
    listing(), text('{"browsers": []}'), text("  [] "),
    text("No browsers are connected. Open Chrome with the extension."),
])
def test_an_empty_listing_is_read_as_empty_not_as_unreadable(response):
    assert browser.parse_listing(response) == ()


ONE_JSON, TWO_JSON = json.dumps([entry(A)]), json.dumps([entry(A), entry(B)])


@pytest.mark.parametrize("response", [
    None, 3, [], {}, "", UNREADABLE, text("[1, 2]"), text("nothing here []"), [{"type": "image"}],
    text(TWO_JSON[:-20]), text(TWO_JSON[:-1]),  # cut short: never read as one browser
    text(ONE_JSON, TWO_JSON[:-10]),
    text(json.dumps([entry(A), {"name": "no id"}])), text(json.dumps([entry(A), entry("")])),
    text(json.dumps([entry(A), entry(3)])), text(json.dumps([entry(A), "x"])),
    text(json.dumps(entry(A))),  # a lone object is not a list
    text(ONE_JSON + "\nNo browsers are connected."),  # it contradicts itself
    {"content": text(ONE_JSON), "isError": True}, {"content": text(ONE_JSON), "is_error": True},
    text("[" * 5000), text(ONE_JSON + " " * browser.MAX_LISTING_CHARS),
])
def test_what_cannot_be_read_whole_is_unreadable(response):
    assert browser.parse_listing(response) is None


def test_repeated_names_are_told_apart_and_odd_ones_are_cleaned():
    state = listed(entry(A), entry(B), entry(C, name="Lab\n\u202eEdge"))
    assert state.card_names(SELECT, {"deviceId": A}) == (
        "Work Chrome (…0001)", ["Work Chrome (…0002)", "Lab Edge"])
    unnamed = listed(entry(A, name=None), entry(B, name="x" * 500))
    chosen, others = unnamed.card_names(SELECT, {"deviceId": A})
    assert chosen is None and len(others[0]) <= 80


# -- the life of the choice --------------------------------------------------------------------------------------------


def choice(state):
    return state.selected_id, state.selected_by, state.pending_id


def test_a_new_state_has_nothing():
    state = BrowserState()
    assert (state.has_listed, state.listed, choice(state), state.card_chosen, state.stale, state.granted,
            state.generation) == (False, None, (None, None, None), False, False, False, 0)


def test_one_browser_is_defined_alone():
    state = listed(entry(A))
    assert choice(state) == (A, "auto", None) and state.generation == 1
    assert state.card_names(P + "find", {}) == ("Work Chrome", [])


def test_with_several_the_one_in_use_never_defines_itself():
    assert choice(listed(entry(A, True), entry(B, False))) == (None, None, None)


def test_beginning_a_selection_drops_the_choice_and_the_grant_before_the_tool_runs():
    state = two_with_a_chosen()
    state.grant(state.generation)
    before = state.generation
    state.begin_selection(B, by_card=True)
    assert choice(state) == (None, None, B) and state.granted is False and state.generation > before
    again = state.generation
    state.begin_selection(B, by_card=True)  # the gate runs twice
    assert state.generation == again and state.pending_id == B


@pytest.mark.parametrize("response", [text(SELECTED_TEXT), text(SAME_TEXT), text("note", SELECTED_TEXT), SELECTED_TEXT])
def test_the_success_texts_confirm_the_pending_device(response):
    state = choose_by_card(listed(entry(A), entry(B)), A, response)
    assert choice(state) == (A, "card", None) and state.card_chosen


def test_a_selection_that_passed_with_no_card_is_automatic():
    state = listed(entry(A))
    state.begin_selection(A, by_card=False)
    state.on_selection_result({"deviceId": A}, text(SELECTED_TEXT))
    assert choice(state) == (A, "auto", None) and state.card_chosen is False


def test_the_failure_text_wins_and_frees_the_pending_one():
    state = choose_by_card(listed(entry(A), entry(B)), A, text(MISSING_TEXT + " " + SELECTED_TEXT))
    assert choice(state) == (None, None, None) and state.card_chosen


@pytest.mark.parametrize("flag", ["isError", "is_error"])
def test_an_error_response_never_confirms(flag):
    state = choose_by_card(listed(entry(A), entry(B)), A, {"content": text(SELECTED_TEXT), flag: True})
    assert choice(state) == (None, None, None)


@pytest.mark.parametrize("response", [text("ok"), None, [], {}])
def test_with_no_known_signal_it_stays_pending(response):
    state = listed(entry(A), entry(B))
    state.begin_selection(A, by_card=True)
    state.on_selection_result({"deviceId": A}, response)
    assert choice(state) == (None, None, A)


@pytest.mark.parametrize("answered", [SELECTED_TEXT, MISSING_TEXT])
def test_an_answer_about_another_device_changes_nothing(answered):
    state = listed(entry(A), entry(B))
    state.begin_selection(B, by_card=True)
    state.on_selection_result({"deviceId": A}, text(answered))
    assert choice(state) == (None, None, B)


def test_a_success_with_nothing_pending_defines_nothing():
    state = listed(entry(A), entry(B))
    state.on_selection_result({"deviceId": A}, text(SELECTED_TEXT))
    assert choice(state) == (None, None, None)


def test_two_selections_answered_out_of_order_leave_nothing_settled():
    state = listed(entry(A), entry(B))
    state.begin_selection(A, by_card=True)
    state.begin_selection(B, by_card=True)
    state.on_selection_result({"deviceId": B}, text(SELECTED_TEXT))
    assert state.selected_id == B
    state.on_selection_result({"deviceId": A}, text(SELECTED_TEXT))  # the CLI is on A now
    assert choice(state) == (None, None, None)


def test_a_new_listing_with_the_device_in_use_confirms_it():
    state = pending_choice()
    listed(entry(A, True), entry(B, False), state=state)
    assert choice(state) == (A, "card", None)


def test_a_listing_with_no_signal_keeps_the_choice_by_card_pending():
    state = pending_choice()
    listed(entry(A), entry(B), state=state)
    assert choice(state) == (None, None, A)
    listed(entry(A), state=state)  # alone in the list is not a confirmation after a card
    assert choice(state) == (None, None, A)


@pytest.mark.parametrize("entries", [
    [entry(A), entry(B)], [entry(A, True), entry(B, False)], [entry(B), entry(A)], [entry(A)],
])
def test_the_choice_and_the_grant_hold_while_nothing_contradicts_them(entries):
    state = two_with_a_chosen()
    state.grant(state.generation)
    before = state.generation
    listed(*entries, state=state)
    assert choice(state) == (A, "card", None) and state.granted and state.generation == before


@pytest.mark.parametrize("entries", [
    [entry(A, False), entry(B, True)], [entry(A, True), entry(B, True)], [entry(B)], [entry(B), entry(C)], [],
])
def test_contrary_evidence_drops_the_choice_and_the_grant(entries):
    state = two_with_a_chosen()
    state.grant(state.generation)
    before = state.generation
    listed(*entries, state=state)
    assert choice(state) == (None, None, None) and not state.granted and state.generation > before


@pytest.mark.parametrize("entries", [[entry(A, False), entry(B, True)], [entry(A, True), entry(B, True)], [entry(B)]])
def test_contrary_evidence_drops_a_pending_choice_too(entries):
    state = pending_choice()
    listed(*entries, state=state)
    assert choice(state) == (None, None, None)


def test_when_the_one_chosen_by_card_is_gone_the_one_left_needs_a_card():
    state = listed(entry(B, True), state=two_with_a_chosen())
    assert choice(state) == (None, None, None)
    assert kind(state, P + "find", mode="fullAccess") == "deny"
    assert kind(state, SELECT, {"deviceId": B}, "fullAccess") == "ask"


def test_a_second_browser_drops_the_automatic_choice():
    state = listed(entry(A, True))
    state.grant(state.generation)
    listed(entry(A, True), entry(B, False), state=state)
    assert choice(state) == (None, None, None) and not state.granted
    assert kind(state, P + "find", mode="fullAccess") == "deny"


def test_a_second_browser_drops_an_automatic_selection_still_pending():
    state = listed(entry(A))
    state.begin_selection(A, by_card=False)
    listed(entry(A, True), entry(B, False), state=state)
    assert choice(state) == (None, None, None)
    state.on_selection_result({"deviceId": A}, text(SELECTED_TEXT))
    assert choice(state) == (None, None, None)


def test_another_only_browser_replaces_the_automatic_one_without_its_grant():
    state = listed(entry(A))
    state.grant(state.generation)
    before = state.generation
    listed(entry(B), state=state)
    assert choice(state) == (B, "auto", None) and not state.granted and state.generation > before


def test_an_unreadable_listing_drops_the_grant_and_keeps_a_confirmed_choice_by_card():
    state = two_with_a_chosen()
    state.grant(state.generation)
    state.on_listing(UNREADABLE)
    assert choice(state) == (A, "card", None) and not state.granted and state.listed is None
    assert kind(state, P + "find") == "ask"


def test_an_unreadable_listing_drops_an_automatic_or_stale_choice_and_leaves_the_pending_one():
    auto = listed(entry(A))
    auto.on_listing(UNREADABLE)
    assert choice(auto) == (None, None, None)
    stale = stale_choice()
    stale.on_listing(UNREADABLE)
    assert choice(stale) == (None, None, None) and stale.stale is False
    pending = pending_choice()
    pending.on_listing(UNREADABLE)
    assert choice(pending) == (None, None, A)


def test_a_failure_asks_for_a_new_listing_and_a_surviving_choice_keeps_its_grant():
    state = two_with_a_chosen()
    state.grant(state.generation)
    state.on_failure(P + "computer")
    assert state.stale and kind(state, P + "find", mode="fullAccess") == "deny"
    listed(entry(A), entry(B), state=state)
    assert not state.stale and kind(state, P + "find") == "pass"


def test_a_failed_selection_frees_the_pending_one_and_another_failure_does_not():
    state = pending_choice()
    state.on_failure(P + "computer")
    assert state.pending_id == A
    state.on_failure(SELECT)
    assert choice(state) == (None, None, None)


def test_failure_unreadable_listing_new_card_and_success_do_not_loop():
    state = two_with_a_chosen()
    state.on_failure(P + "computer")
    state.on_listing(UNREADABLE)
    assert kind(state, P + "find") == "deny"
    assert kind(state, SELECT, {"deviceId": A}) == "ask"
    choose_by_card(state, A)
    assert not state.stale and kind(state, P + "find") == "ask" and kind(state, P + "find", mode="fullAccess") == "pass"


def test_a_confirmation_turns_stale_off():
    state = pending_choice()
    state.on_failure(P + "computer")
    state.on_selection_result({"deviceId": A}, text(SELECTED_TEXT))
    assert not state.stale and state.selected_id == A


def test_clear_forgets_everything_but_the_generation_only_grows():
    state = two_with_a_chosen()
    state.grant(state.generation)
    before = state.generation
    state.clear()
    assert (choice(state), state.card_chosen, state.granted, state.stale) == ((None, None, None), False, False, False)
    assert state.generation > before
    assert kind(state, SELECT, {"deviceId": A}) == "deny"  # the new conversation lists again
    assert choice(listed(entry(A), state=state)) == (A, "auto", None)


# -- the grant and a card that waited ------------------------------------------------------------------------------------


def test_the_grant_needs_the_same_generation_and_a_settled_browser():
    state = two_with_a_chosen()
    assert state.grant(state.generation - 1) is False and state.granted is False
    assert BrowserState().grant(0) is False
    assert state.grant(state.generation) is True and state.granted is True


def recheck(state, tool, tool_input, generation, mode="default"):
    return browser.recheck_approved_card(state, tool, tool_input, generation=generation, chrome=True, mode=mode)


def test_an_action_approved_on_an_unchanged_browser_stands():
    state = two_with_a_chosen()
    assert recheck(state, P + "find", {}, state.generation) is None


def test_an_action_card_is_refused_when_the_browser_changed_or_the_gate_denies_now():
    state = two_with_a_chosen()
    opened = state.generation
    choose_by_card(state, B)
    assert "changed" in recheck(state, P + "find", {}, opened)
    back = choose_by_card(state, A)  # back to the same one: still another choice
    assert recheck(back, P + "find", {}, opened)
    fallen = two_with_a_chosen()
    generation = fallen.generation
    fallen.on_failure(P + "computer")
    assert recheck(fallen, P + "find", {}, generation)


def test_a_selection_card_is_judged_by_the_listing_of_now_and_not_by_the_generation():
    state = listed(entry(A), entry(B))
    opened = state.generation
    choose_by_card(state, B)
    assert recheck(state, SELECT, {"deviceId": A}, opened) is None
    listed(entry(B), state=state)
    assert recheck(state, SELECT, {"deviceId": A}, opened)


# -- what the model reads with a listing -----------------------------------------------------------------------------------


def test_the_listing_context_asks_for_the_user_or_names_the_one_in_use():
    state = listed(entry(A, True), entry(B, False, name="Home Edge"))
    asks = state.listing_context()
    assert "ask the user before selecting" in asks.lower() and "do not offer switch_browser" in asks.lower()
    kept = choose_by_card(state, B).listing_context()
    assert "Home Edge" in kept and "ask the user before selecting" not in kept.lower()


def test_there_is_no_listing_context_for_less_than_two_or_an_unreadable_listing():
    unreadable = BrowserState()
    unreadable.on_listing(UNREADABLE)
    for state in (BrowserState(), listed(), listed(entry(A)), unreadable):
        assert state.listing_context() is None


# -- eligibility and the switch ---------------------------------------------------------------------------------------------


def agent(ia="claude", env=None, **extra):
    return SimpleNamespace(**{"id": "claude", "name": "Claude", "ia": ia, "env": env or {}, **extra})


@pytest.mark.parametrize("who,unattended,enabled,expected", [
    (agent(), None, True, True),
    (agent(id="zz-9", name="Any Name", env={"CLAUDE_CONFIG_DIR": "D:/somewhere/else"}), None, True, True),
    (agent(env={"ANTHROPIC_BASE_URL": "https://example.com", "ANTHROPIC_AUTH_TOKEN": "x"}), None, True, True),
    (agent(env={"CHAT_CHROME_ENABLED": "1"}), None, True, True),
    (agent(env={"CHAT_CHROME_ENABLED": "0"}), None, True, False),
    (agent(env={"CHAT_CHROME_ENABLED": "1"}), None, False, False),  # the general switch wins
    (agent(), None, False, False),
    (agent(), object(), True, False),
    (agent(ia="codex"), None, True, False),
])
def test_who_gets_the_browser(who, unattended, enabled, expected):
    assert browser.chrome_requested(who, unattended, enabled) is expected


def test_the_switch_of_an_agent_is_expanded_like_the_rest_of_its_environment(monkeypatch):
    monkeypatch.setenv("TN_TEST_SWITCH", "off")
    assert browser.chrome_requested(agent(env={"CHAT_CHROME_ENABLED": "$TN_TEST_SWITCH"}), None, True) is False


@pytest.mark.parametrize("value", [None, "", "  ", "1", "true", "on", "yes", "TRUE", " On "])
def test_values_that_leave_the_switch_on(value, caplog):
    assert browser.switch_enabled(value, "here") is True and not caplog.records


@pytest.mark.parametrize("value", ["0", "false", "off", "no", "OFF", " No "])
def test_values_that_turn_the_switch_off(value, caplog):
    assert browser.switch_enabled(value, "here") is False and not caplog.records


def test_any_other_value_turns_it_off_and_is_logged_without_the_value(caplog):
    with caplog.at_level(logging.WARNING):
        assert browser.switch_enabled("secret-ish", "agent x") is False
    assert "CHAT_CHROME_ENABLED" in caplog.text and "agent x" in caplog.text and "secret-ish" not in caplog.text


# -- the state shown by /chrome -----------------------------------------------------------------------------------------------


def servers(*pairs):
    return {"mcpServers": [{"name": name, "status": status} for name, status in pairs]}


@pytest.mark.parametrize("status,reading,final,shown", [
    (servers(("claude-in-chrome", "connected")), "connected", True, "connected"),
    (servers(("claude-in-chrome", "pending")), "pending", False, "connecting"),
    (servers(("claude-in-chrome", "failed")), "stopped", True, "unavailable"),
    (servers(("claude-in-chrome", "disabled")), "stopped", True, "unavailable"),
    (servers(("claude-in-chrome", "a-new-status")), "unknown", False, "unconfirmed"),
    (servers(("playwright", "connected")), "absent", False, "unavailable"),
    (servers(), "absent", False, "unavailable"),
    ({}, "unknown", False, "unconfirmed"),
    (None, "unknown", False, "unconfirmed"),
    ({"mcpServers": [None, "x"]}, "absent", False, "unavailable"),
])
def test_the_reading_of_the_server_status(status, reading, final, shown):
    got = browser.server_reading(status)
    assert got == reading
    assert browser.reading_is_final(got) is final
    assert browser.chrome_status(True, None, got) == shown


def test_the_status_with_no_reading_or_with_chrome_off():
    assert browser.chrome_status(True, None, None) == "unconfirmed"
    assert browser.chrome_status(False, "disabled", None) == "disabled"
    assert browser.chrome_status(False, "start_failed", "connected") == "start_failed"
    assert browser.chrome_status(False, None, None) == "disabled"


STATUSES = ("disabled", "start_failed", "connecting", "unconfirmed", "unavailable", "connected")


@pytest.mark.parametrize("status", STATUSES)
def test_every_state_has_its_text_and_none_leaks_or_suggests_closing(status):
    alone = browser.chrome_command_prompt(status)
    assert alone and "Encerrar" not in alone and "manifest" not in alone.lower()
    assert "@" not in alone and ".claude/" not in alone and "\\" not in alone
    with_request = browser.chrome_command_prompt(status, "abra example.com")
    assert with_request.startswith(alone) and "abra example.com" in with_request


def test_the_texts_say_what_each_state_must():
    prompt = browser.chrome_command_prompt
    assert "CHAT_CHROME_ENABLED" in prompt("disabled")
    failed = prompt("start_failed")
    assert all(part in failed for part in ("new chat", "Abrir no terminal", "Abrir no chat", "CHAT_CHROME_ENABLED=0"))
    assert "/login" in prompt("unavailable") and "probable" in prompt("unavailable") and "WSL" in prompt("unavailable")
    connected = prompt("connected")
    assert "list_connected_browsers" in connected and "bridge.claudeusercontent.com" in connected
    assert "same claude.ai account and organization" in connected


@pytest.mark.parametrize("line", [browser.SYSTEM_PROMPT, browser.SYSTEM_PROMPT_OFF])
def test_the_prompts_of_the_chat_are_one_ascii_line(line):
    assert line.isascii() and "\n" not in line and line == line.strip() and not line.startswith("-")


def test_the_conditional_prompt_carries_the_rules_and_the_fixed_one_only_the_absence():
    rules = browser.SYSTEM_PROMPT
    for part in ("mcp__claude-in-chrome__", "ToolSearch", "/chrome", "Playwright", "AskUserQuestion", "switch_browser",
                 "list_connected_browsers", "onThisComputer", "isLocal", "new tab", "more than four"):
        assert part in rules, part
    assert "not available" in browser.SYSTEM_PROMPT_OFF and "/chrome" in browser.SYSTEM_PROMPT_OFF
    assert "AskUserQuestion" not in browser.SYSTEM_PROMPT_OFF
