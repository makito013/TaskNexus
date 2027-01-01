"""ChatRuntime and browser access (card 349): the gate before every shortcut, the cards of selection and of action, the
grant of the conversation and what drops it. Scripted engine, called in the order of the real CLI: the PreToolUse
gate, `can_use_tool`, the tool, then its PostToolUse."""
from __future__ import annotations

import asyncio
import json

import pytest

from app.chat import browser
from app.chat.runtime import ChatCommandError
from tests.chat_fakes import KEY, Rig, init_message

pytestmark = pytest.mark.asyncio

PREFIX = browser.TOOL_PREFIX
READ, CLICK, SCRIPT = PREFIX + "read_page", PREFIX + "computer", PREFIX + "javascript_tool"
NAVIGATE = browser.NAVIGATE_TOOL
WORK, HOME = "device-0001", "device-0002"
NAMES = {WORK: "Work Chrome", HOME: "Home Chrome"}
MODES = ("default", "acceptEdits", "plan", "fullAccess")


@pytest.fixture
def db(tmp_path):
    return tmp_path / "chat.db"


def listing(*ids: str, in_use: str | None = None) -> list[dict]:
    items = [{"deviceId": i, "name": NAMES[i], **({"inUse": True} if i == in_use else {})} for i in ids]
    return [{"type": "text", "text": json.dumps(items) if items else browser.NO_BROWSERS_TEXT}]


def selected(device_id: str) -> list[dict]:
    return [{"type": "text", "text": f'Selected browser "{NAMES[device_id]}".'}]


UNREADABLE = [{"type": "text", "text": "something else"}]


async def start(rig: Rig, mode: str = "default", chrome: bool = True):
    return await rig.start(chrome=chrome, permission_mode=mode)


def callbacks(rig: Rig):
    return rig.engine.last.callbacks


def list_browsers(rig: Rig, response) -> str | None:
    assert callbacks(rig).browser_gate(browser.LIST_TOOL, {}, None) == ("pass", None)
    return callbacks(rig).browser_result(browser.LIST_TOOL, {}, response)


async def card(rig: Rig, runtime, tool: str, tool_input: dict, **extra):
    """The call reaches the gate, which asks, and `can_use_tool` opens a card. Returns (id, waiting task, request)."""
    assert callbacks(rig).browser_gate(tool, tool_input, None) == ("ask", "browser_action")
    before = set(runtime.pending)
    waiting = rig.engine.last.ask_permission(tool, tool_input, **extra)
    await rig.wait_for(lambda: set(runtime.pending) - before)
    (permission_id,) = set(runtime.pending) - before

    async def published():
        return [e["payload"] for e in await rig.events("permission.request") if e["payload"]["id"] == permission_id]

    while not await published():
        await asyncio.sleep(0.01)
    return permission_id, waiting, (await published())[0]


async def answer(waiting):
    return await asyncio.wait_for(waiting, 2)


async def no_card(rig: Rig, runtime, tool: str, tool_input: dict, **extra):
    """The decision of a call that must be settled with nobody asked."""
    decision = await answer(rig.engine.last.ask_permission(tool, tool_input, **extra))
    assert not runtime.pending
    return decision


async def select_by_card(rig: Rig, runtime, device_id: str) -> None:
    permission_id, waiting, _ = await card(rig, runtime, browser.SELECT_TOOL, {"deviceId": device_id})
    await runtime.decide(permission_id, behavior="allow")
    assert (await answer(waiting)).behavior == "allow"
    callbacks(rig).browser_result(browser.SELECT_TOOL, {"deviceId": device_id}, selected(device_id))


async def grant(rig: Rig, runtime) -> None:
    permission_id, waiting, _ = await card(rig, runtime, READ, {})
    await runtime.decide(permission_id, behavior="allow", scope="session")
    assert (await answer(waiting)).behavior == "allow"


# -- the gate comes before "allow everything" ------------------------------------------------------------------


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("tool", [browser.LIST_TOOL, browser.SELECT_TOOL, READ, SCRIPT])
async def test_without_browser_access_every_call_is_denied_in_every_mode(db, mode, tool):
    async with Rig(db) as rig:
        runtime = await start(rig, mode, chrome=False)
        verdict, reason = callbacks(rig).browser_gate(tool, {}, None)
        decision = await no_card(rig, runtime, tool, {})

    assert verdict == "deny" and decision.behavior == "deny"
    assert decision.message == reason and not decision.interrupt


@pytest.mark.parametrize("mode", MODES)
async def test_an_action_with_no_browser_settled_is_denied_even_in_full_access(db, mode):
    async with Rig(db) as rig:
        runtime = await start(rig, mode)
        before_listing = await no_card(rig, runtime, READ, {})
        list_browsers(rig, listing(WORK, HOME, in_use=WORK))
        with_two = await no_card(rig, runtime, READ, {})
        gate = callbacks(rig).browser_gate(READ, {}, None)

    assert before_listing.behavior == with_two.behavior == gate[0] == "deny"


async def test_the_browser_verdict_is_read_before_the_full_access_rule(db, monkeypatch):
    from app.chat import permissions

    def never(*args):
        raise AssertionError("the shortcut was read for a browser tool")

    async with Rig(db) as rig:
        runtime = await start(rig, "fullAccess")
        monkeypatch.setattr(permissions, "full_access_allows", never)
        assert (await no_card(rig, runtime, READ, {})).behavior == "deny"
        list_browsers(rig, listing(WORK))
        assert (await no_card(rig, runtime, READ, {})).behavior == "allow"


async def test_a_verdict_that_cannot_be_computed_never_allows(db, monkeypatch):
    def broken(*args, **kwargs):
        raise RuntimeError("boom")

    async with Rig(db) as rig:
        runtime = await start(rig, "fullAccess")
        list_browsers(rig, listing(WORK))
        monkeypatch.setattr(browser, "browser_verdict", broken)
        with pytest.raises(RuntimeError):
            callbacks(rig).browser_gate(READ, {}, None)
        with pytest.raises(RuntimeError):
            await no_card(rig, runtime, READ, {})


async def test_full_access_runs_actions_with_no_card_but_two_browsers_still_need_the_selection_card(db):
    async with Rig(db) as rig:
        runtime = await start(rig, "fullAccess")
        list_browsers(rig, listing(WORK, HOME, in_use=WORK))
        await select_by_card(rig, runtime, HOME)
        decision = await no_card(rig, runtime, SCRIPT, {"text": "1"})
        requests = await rig.events("permission.request")

    assert decision.behavior == "allow" and len(requests) == 1


# -- one browser, two browsers -----------------------------------------------------------------------------------


@pytest.mark.parametrize("mode", MODES)
async def test_the_only_browser_is_selected_with_no_card_and_its_actions_still_ask(db, mode):
    async with Rig(db) as rig:
        runtime = await start(rig, mode)
        assert list_browsers(rig, listing(WORK)) is None
        tool_input = {"deviceId": WORK}
        assert callbacks(rig).browser_gate(browser.SELECT_TOOL, tool_input, None) == ("pass", None)
        assert (await no_card(rig, runtime, browser.SELECT_TOOL, tool_input)).behavior == "allow"
        # Until the selection answers, nothing acts: it may have changed the browser.
        assert callbacks(rig).browser_gate(READ, {}, None)[0] == "deny"
        callbacks(rig).browser_result(browser.SELECT_TOOL, tool_input, selected(WORK))
        verdict = callbacks(rig).browser_gate(READ, {}, None)[0]

    assert verdict == ("pass" if mode == "fullAccess" else "ask")


async def test_the_selection_card_names_the_browser_and_the_others_and_offers_no_grant(db):
    async with Rig(db) as rig:
        runtime = await start(rig)
        context = list_browsers(rig, listing(WORK, HOME, in_use=WORK))
        permission_id, waiting, request = await card(rig, runtime, browser.SELECT_TOOL, {"deviceId": HOME})
        with pytest.raises(ChatCommandError) as refused:
            await runtime.decide(permission_id, behavior="allow", scope="session")
        await runtime.decide(permission_id, behavior="deny")
        denied = await answer(waiting)
        after = callbacks(rig).browser_gate(READ, {}, None)[0]

    assert "Ask the user" in context
    assert request["reason"] == "browser_action" and request["kind"] == "tool"
    assert request["browser_name"] == "Home Chrome" and request["other_browser_names"] == ["Work Chrome"]
    assert request["allow_session"] is False and refused.value.code == "scope_not_allowed"
    assert denied.behavior == "deny" and after == "deny"


async def test_after_the_approved_selection_a_new_listing_tells_the_model_to_keep_it(db):
    async with Rig(db) as rig:
        runtime = await start(rig)
        list_browsers(rig, listing(WORK, HOME))
        await select_by_card(rig, runtime, HOME)
        context = list_browsers(rig, listing(WORK, HOME, in_use=HOME))
        _, waiting, request = await card(rig, runtime, READ, {})
        await runtime.close("terminated")
        await answer(waiting)

    assert "Home Chrome" in context and "do not ask again" in context
    assert request["browser_name"] == "Home Chrome" and request["other_browser_names"] == ["Work Chrome"]


async def test_an_unreadable_listing_opens_a_selection_card_with_no_name(db):
    async with Rig(db) as rig:
        runtime = await start(rig)
        list_browsers(rig, UNREADABLE)
        permission_id, waiting, request = await card(rig, runtime, browser.SELECT_TOOL, {"deviceId": WORK})
        await runtime.decide(permission_id, behavior="allow")
        await answer(waiting)

    assert request["browser_name"] is None and request["other_browser_names"] == []


async def test_a_request_of_another_tool_carries_no_browser_field(db):
    async with Rig(db) as rig:
        runtime = await start(rig)
        waiting = rig.engine.last.ask_permission("Write", {"file_path": "a.txt"})
        await rig.wait_for(lambda: rig.pending_calls)
        request = (await rig.events("permission.request"))[0]["payload"]
        await runtime.close("terminated")
        await answer(waiting)

    assert "browser_name" not in request and "other_browser_names" not in request


# -- the action card and the grant of the conversation -------------------------------------------------------------


@pytest.mark.parametrize("mode", ["default", "acceptEdits", "plan"])
async def test_an_action_asks_and_a_refusal_never_runs_it(db, mode):
    async with Rig(db) as rig:
        runtime = await start(rig, mode)
        list_browsers(rig, listing(WORK))
        permission_id, waiting, request = await card(rig, runtime, CLICK, {"action": "left_click"})
        await runtime.decide(permission_id, behavior="deny")
        decision = await answer(waiting)

    assert decision.behavior == "deny" and rig.pending_calls == [KEY]
    assert request["allow_session"] is (mode != "plan") and request["suggestions_available"] is False


async def test_the_session_grant_covers_the_next_actions_and_sends_no_rule_to_the_cli(db):
    # What the CLI suggests for any MCP tool: remembered there, it would walk around this gate.
    suggestions = [{"type": "addRules", "behavior": "allow", "destination": "session",
                    "rules": [{"toolName": READ, "ruleContent": None}]}]
    async with Rig(db) as rig:
        runtime = await start(rig)
        list_browsers(rig, listing(WORK))
        permission_id, waiting, request = await card(rig, runtime, READ, {}, suggestions=suggestions)
        assert request["allow_session"] is True
        await runtime.decide(permission_id, behavior="allow", scope="session")
        decision = await answer(waiting)
        row = await rig.store.get_permission(permission_id)
        next_gate = callbacks(rig).browser_gate(CLICK, {"action": "left_click"}, None)
        next_decision = await no_card(rig, runtime, CLICK, {"action": "left_click"})
        script_id, script, script_request = await card(rig, runtime, SCRIPT, {"text": "1"})
        with pytest.raises(ChatCommandError) as refused:
            await runtime.decide(script_id, behavior="allow", scope="session")
        await runtime.decide(script_id, behavior="allow")
        await answer(script)
        resolved = [e["payload"]["scope"] for e in await rig.events("permission.resolved")]

    assert decision.behavior == "allow" and decision.updated_permissions == [] and row["suggestions"] == []
    assert next_gate == ("pass", None) and next_decision.behavior == "allow"
    assert script_request["allow_session"] is False and refused.value.code == "scope_not_allowed"
    assert resolved == ["session", "once"]


@pytest.mark.parametrize("tool,tool_input", [
    (NAVIGATE, {"url": "http://localhost:5173/"}),
    (browser.BATCH_TOOL, {"actions": [{"name": "navigate", "input": {"url": "http://127.0.0.1:8000/"}}]}),
])
async def test_a_local_address_asks_despite_the_grant_and_can_only_be_allowed_once(db, tool, tool_input):
    async with Rig(db) as rig:
        runtime = await start(rig)
        list_browsers(rig, listing(WORK))
        await grant(rig, runtime)
        permission_id, waiting, request = await card(rig, runtime, tool, tool_input)
        with pytest.raises(ChatCommandError) as refused:
            await runtime.decide(permission_id, behavior="allow", scope="session")
        await runtime.decide(permission_id, behavior="allow")
        decision = await answer(waiting)
        again = callbacks(rig).browser_gate(tool, tool_input, None)[0]
        public = await no_card(rig, runtime, NAVIGATE, {"url": "https://example.com/"})

    assert request["allow_session"] is False and refused.value.code == "scope_not_allowed"
    assert decision.behavior == "allow" and again == "ask"
    assert public.behavior == "allow"


async def test_an_approval_for_once_grants_nothing(db):
    async with Rig(db) as rig:
        runtime = await start(rig)
        list_browsers(rig, listing(WORK))
        permission_id, waiting, _ = await card(rig, runtime, READ, {})
        await runtime.decide(permission_id, behavior="allow")
        assert (await answer(waiting)).behavior == "allow"
        assert callbacks(rig).browser_gate(READ, {}, None)[0] == "ask"


async def test_the_grant_does_not_count_in_plan_mode_nor_can_it_be_given_there(db):
    async with Rig(db) as rig:
        runtime = await start(rig)
        list_browsers(rig, listing(WORK))
        await grant(rig, runtime)
        permission_id, waiting, _ = await card(rig, runtime, SCRIPT, {})
        await runtime.submit("set_permission_mode", mode="plan")
        assert callbacks(rig).browser_gate(READ, {}, None)[0] == "ask"
        await runtime.decide(permission_id, behavior="deny")
        await answer(waiting)
        permission_id, waiting, _ = await card(rig, runtime, READ, {})
        with pytest.raises(ChatCommandError) as refused:
            await runtime.decide(permission_id, behavior="allow", scope="session")
        await runtime.decide(permission_id, behavior="deny")
        await answer(waiting)

    assert refused.value.code == "scope_not_allowed"


async def test_an_unknown_scope_is_refused(db):
    async with Rig(db) as rig:
        runtime = await start(rig)
        list_browsers(rig, listing(WORK))
        permission_id, waiting, _ = await card(rig, runtime, READ, {})
        with pytest.raises(ChatCommandError) as refused:
            await runtime.decide(permission_id, behavior="allow", scope="always")
        await runtime.decide(permission_id, behavior="deny", scope="session")
        assert (await answer(waiting)).behavior == "deny"
        assert callbacks(rig).browser_gate(READ, {}, None)[0] == "ask"

    assert refused.value.code == "scope_not_allowed"


# -- a card that outlives what it was about --------------------------------------------------------------------------


async def _second_browser_appears(rig, runtime):
    list_browsers(rig, listing(WORK, HOME, in_use=HOME))


async def _clear(rig, runtime):
    before = len(rig.id_changes)
    rig.engine.last.push(init_message("22222222-2222-4222-8222-222222222222"))
    await rig.wait_for(lambda: len(rig.id_changes) > before)


async def _dropped_then_settled_again(rig, runtime):
    list_browsers(rig, listing(HOME))


@pytest.mark.parametrize("change", [_second_browser_appears, _clear, _dropped_then_settled_again])
@pytest.mark.parametrize("scope", ["once", "session"])
async def test_an_action_approved_after_the_browser_changed_does_not_run_and_grants_nothing(db, change, scope):
    async with Rig(db) as rig:
        runtime = await start(rig)
        await runtime.submit("send", text="hi")
        await rig.wait_for(lambda: not runtime.turn_running)
        list_browsers(rig, listing(WORK))
        permission_id, waiting, _ = await card(rig, runtime, READ, {})
        await change(rig, runtime)
        await runtime.decide(permission_id, behavior="allow", scope=scope)
        decision = await answer(waiting)
        after = callbacks(rig).browser_gate(READ, {}, None)[0]

    assert decision.behavior == "deny" and decision.message and not decision.interrupt
    assert after != "pass" and runtime.browser.granted is False


@pytest.mark.parametrize("scope,after_listing", [("once", "ask"), ("session", "pass")])
async def test_an_action_approved_after_a_failure_waits_for_a_listing_that_keeps_the_browser(db, scope, after_listing):
    """The browser is the same, so the grant stands; it covers nothing until a listing confirms that browser."""
    async with Rig(db) as rig:
        runtime = await start(rig)
        list_browsers(rig, listing(WORK))
        permission_id, waiting, _ = await card(rig, runtime, READ, {})
        callbacks(rig).browser_failure(CLICK)
        await runtime.decide(permission_id, behavior="allow", scope=scope)
        decision = await answer(waiting)
        before_listing = callbacks(rig).browser_gate(READ, {}, None)[0]
        list_browsers(rig, listing(WORK))
        gate = callbacks(rig).browser_gate(READ, {}, None)[0]

    assert decision.behavior == before_listing == "deny" and gate == after_listing


async def test_the_browser_that_changes_while_the_card_is_being_written_is_noticed(db):
    """The state is read once with the verdict, before the first await: what changes after it counts as a change."""
    async with Rig(db) as rig:
        runtime = await start(rig)
        list_browsers(rig, listing(WORK))
        create = rig.store.create_permission

        async def slow_create(row):
            list_browsers(rig, listing(HOME))
            await create(row)

        rig.store.create_permission = slow_create
        permission_id, waiting, request = await card(rig, runtime, READ, {})
        await runtime.decide(permission_id, behavior="allow")
        decision = await answer(waiting)

    assert request["browser_name"] == "Work Chrome" and decision.behavior == "deny"


async def test_a_selection_approved_after_its_browser_left_is_denied_and_starts_nothing(db):
    async with Rig(db) as rig:
        runtime = await start(rig)
        list_browsers(rig, listing(WORK, HOME))
        permission_id, waiting, _ = await card(rig, runtime, browser.SELECT_TOOL, {"deviceId": HOME})
        list_browsers(rig, listing(WORK))
        await runtime.decide(permission_id, behavior="allow")
        decision = await answer(waiting)

    assert decision.behavior == "deny"
    assert runtime.browser.pending_id is None and runtime.browser.card_chosen is False


async def test_a_selection_approved_by_card_closes_the_gate_until_it_is_confirmed(db):
    async with Rig(db) as rig:
        runtime = await start(rig, "fullAccess")
        list_browsers(rig, listing(WORK, HOME))
        permission_id, waiting, _ = await card(rig, runtime, browser.SELECT_TOOL, {"deviceId": HOME})
        await runtime.decide(permission_id, behavior="allow")
        await answer(waiting)
        while_selecting = callbacks(rig).browser_gate(READ, {}, None)[0]
        callbacks(rig).browser_result(browser.SELECT_TOOL, {"deviceId": HOME}, selected(HOME))
        confirmed = callbacks(rig).browser_gate(READ, {}, None)[0]

    assert (while_selecting, confirmed) == ("deny", "pass")


# -- what drops the choice and the grant ------------------------------------------------------------------------------


async def test_clear_forgets_the_choice_and_the_grant_even_when_its_event_cannot_be_written(db):
    async with Rig(db) as rig:
        runtime = await start(rig)
        await runtime.submit("send", text="hi")
        await rig.wait_for(lambda: not runtime.turn_running)
        list_browsers(rig, listing(WORK))
        await grant(rig, runtime)
        assert callbacks(rig).browser_gate(READ, {}, None)[0] == "pass"
        publish = rig.hub.publish

        async def failing_publish(kind, payload):
            if kind == "session.id_changed":
                raise OSError("disk full")
            return await publish(kind, payload)

        rig.hub.publish = failing_publish
        await runtime.submit("send", text="/clear")
        await rig.wait_for(lambda: not runtime.turn_running)
        gate = callbacks(rig).browser_gate(READ, {}, None)[0]

    assert gate == "deny" and runtime.browser.has_listed is False


async def test_a_new_selection_drops_the_grant(db):
    async with Rig(db) as rig:
        runtime = await start(rig)
        list_browsers(rig, listing(WORK, HOME))
        await select_by_card(rig, runtime, WORK)
        await grant(rig, runtime)
        assert callbacks(rig).browser_gate(READ, {}, None)[0] == "pass"
        await select_by_card(rig, runtime, HOME)
        assert callbacks(rig).browser_gate(READ, {}, None)[0] == "ask"


async def test_the_chosen_browser_that_leaves_never_hands_the_actions_to_the_other(db):
    async with Rig(db) as rig:
        runtime = await start(rig, "fullAccess")
        list_browsers(rig, listing(WORK, HOME))
        await select_by_card(rig, runtime, WORK)
        list_browsers(rig, listing(HOME, in_use=HOME))
        denied = await no_card(rig, runtime, READ, {})
        gate = callbacks(rig).browser_gate(browser.SELECT_TOOL, {"deviceId": HOME}, None)

    assert denied.behavior == "deny" and gate[0] == "ask"


async def test_failure_unreadable_listing_new_card_and_success_go_round_no_circle(db):
    async with Rig(db) as rig:
        runtime = await start(rig, "fullAccess")
        list_browsers(rig, listing(WORK, HOME))
        await select_by_card(rig, runtime, WORK)
        callbacks(rig).browser_failure(READ)
        assert callbacks(rig).browser_gate(READ, {}, None)[0] == "deny"
        list_browsers(rig, UNREADABLE)
        assert callbacks(rig).browser_gate(READ, {}, None)[0] == "deny"
        await select_by_card(rig, runtime, WORK)
        decision = await no_card(rig, runtime, READ, {})

    assert decision.behavior == "allow"


@pytest.mark.parametrize("tool,method", [(browser.LIST_TOOL, "on_listing"), (browser.SELECT_TOOL, "on_selection_result")])
async def test_an_answer_that_cannot_be_processed_closes_the_gate(db, monkeypatch, tool, method):
    def broken(*args):
        raise RuntimeError("boom")

    async with Rig(db) as rig:
        runtime = await start(rig, "fullAccess")
        list_browsers(rig, listing(WORK))
        assert callbacks(rig).browser_gate(READ, {}, None)[0] == "pass"
        monkeypatch.setattr(runtime.browser, method, broken)
        assert callbacks(rig).browser_result(tool, {"deviceId": WORK}, listing(WORK)) is None
        assert callbacks(rig).browser_gate(READ, {}, None)[0] == "deny"


async def test_a_subagent_is_told_to_hand_the_choice_back(db):
    async with Rig(db) as rig:
        runtime = await start(rig, "fullAccess")
        decision = await no_card(rig, runtime, READ, {}, agent_id="sub-1")
        gate = callbacks(rig).browser_gate(READ, {}, "sub-1")

    assert decision.behavior == "deny" and "main agent" in decision.message and gate == ("deny", decision.message)


async def test_another_conversation_starts_with_no_grant(tmp_path):
    async with Rig(tmp_path / "one.db") as one, Rig(tmp_path / "two.db", session_key="proj::claude::zzz999") as two:
        first, second = await start(one), await start(two)
        list_browsers(one, listing(WORK))
        list_browsers(two, listing(WORK))
        await grant(one, first)
        gates = [callbacks(rig).browser_gate(READ, {}, None)[0] for rig in (one, two)]
        assert second.browser is not first.browser

    assert gates == ["pass", "ask"]
