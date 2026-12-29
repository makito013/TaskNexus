"""Browser access (card 349), the seams between the layers: the hooks the CLI receives driven with the callbacks of a real
runtime, an automation chat, the process that ends and `/chrome` with no process alive. No SDK process, no browser."""
from __future__ import annotations

import asyncio
import re

import pytest

from app.chat import browser
from app.chat.engine import SpawnFailed, UnattendedPolicy
from app.chat.errors import ChatCommandError
from app.chat.runtime import ChatRuntime
from app.chat.sdk_engine import AgentSdkEngine
from tests.chat_fakes import Rig
from tests.test_chat_endpoints import env, wait_until  # noqa: F401  (fixture)
from tests.test_chat_runtime_browser import (
    HOME, READ, SCRIPT, WORK, answer, callbacks, card, grant, list_browsers, listing, selected, start,
)

sdk = pytest.importorskip("claude_agent_sdk")

LIST, SELECT = browser.LIST_TOOL, browser.SELECT_TOOL


@pytest.fixture
def db(tmp_path):
    return tmp_path / "chat.db"


async def fire(rig: Rig, event: str, tool: str, tool_input: dict, **data) -> list[dict]:
    """What the CLI does at `event`: run every registered hook whose matcher takes the tool. Only the answers with an
    opinion are returned."""
    options = AgentSdkEngine._build_options(sdk, rig.runtime.spec, callbacks(rig), lambda line: None)
    answers = []
    for matcher in options.hooks.get(event, []):
        if matcher.matcher is None or re.fullmatch(matcher.matcher, tool):
            for hook in matcher.hooks:
                answers.append(await hook({"tool_name": tool, "tool_input": tool_input, **data}, "toolu_1", None))
    return [a["hookSpecificOutput"] for a in answers if a]


async def gate(rig: Rig, tool: str, tool_input: dict, **data) -> str:
    """The decision of the PreToolUse hooks together, or "none" when none of them has an opinion."""
    decisions = {a["permissionDecision"] for a in await fire(rig, "PreToolUse", tool, tool_input, **data)}
    return next((d for d in ("deny", "ask", "allow") if d in decisions), "none")


# -- the registered hooks with the runtime behind them ----------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("mode,settled", [("fullAccess", "none"), ("default", "ask"), ("acceptEdits", "ask"), ("plan", "ask")])
async def test_through_the_real_hooks_nothing_acts_before_the_approved_selection_is_confirmed(db, mode, settled):
    batch = {"actions": [{"name": "computer", "input": {}}]}

    async def actions() -> set[str]:
        return {await gate(rig, READ, {}), await gate(rig, SCRIPT, {"text": "1"}), await gate(rig, browser.BATCH_TOOL, batch)}

    async with Rig(db) as rig:
        runtime = await start(rig, mode)
        before_listing = await actions(), await gate(rig, SELECT, {"deviceId": HOME})
        assert await gate(rig, LIST, {}) == "none"
        (told,) = await fire(rig, "PostToolUse", LIST, {}, tool_response=listing(WORK, HOME, in_use=WORK))
        listed = await actions()
        assert await gate(rig, SELECT, {"deviceId": HOME}) == "ask"
        permission_id, waiting, _ = await card(rig, runtime, SELECT, {"deviceId": HOME})
        card_open = await actions()
        await runtime.decide(permission_id, behavior="allow")
        assert (await answer(waiting)).behavior == "allow"
        approved = await actions()
        await fire(rig, "PostToolUse", SELECT, {"deviceId": HOME}, tool_response=selected(HOME))
        confirmed = await actions()
        await fire(rig, "PostToolUseFailure", READ, {}, error="the browser is gone")
        failed = await actions()

    assert before_listing == ({"deny"}, "deny")
    assert "Ask the user" in told["additionalContext"]
    assert listed == card_open == approved == failed == {"deny"} and confirmed == {settled}


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["approve_all", "tool_list"])
@pytest.mark.parametrize("tool", [LIST, SELECT, READ, browser.TOOL_PREFIX + "new_tool"])
async def test_an_automation_is_denied_by_the_registered_gate_and_by_can_use_tool(db, mode, tool):
    async with Rig(db) as rig:
        runtime = await rig.start(unattended=UnattendedPolicy(mode, allowed_tools=(tool,)))
        hook = await gate(rig, tool, {"deviceId": WORK})
        decision = await answer(rig.engine.last.ask_permission(tool, {"deviceId": WORK}))
        assert not runtime.pending

    assert hook == decision.behavior == "deny"


@pytest.mark.asyncio
async def test_a_live_grant_does_not_count_when_the_cli_itself_is_in_plan_mode(db):
    async with Rig(db) as rig:
        runtime = await start(rig)
        list_browsers(rig, listing(WORK))
        await grant(rig, runtime)
        assert await gate(rig, READ, {}, permission_mode="default") == "none"
        in_plan = await gate(rig, READ, {}, permission_mode="plan")

    assert in_plan in ("ask", "deny")


@pytest.mark.asyncio
async def test_a_call_made_while_the_cli_plans_opens_a_card_that_can_only_be_allowed_once(db):
    """The hook asks and `can_use_tool` reads the gate again: the mode of the CLI must reach that second reading."""
    async with Rig(db) as rig:
        runtime = await start(rig)
        list_browsers(rig, listing(WORK))
        await grant(rig, runtime)
        assert await gate(rig, READ, {}, permission_mode="plan") == "ask"
        waiting = rig.engine.last.ask_permission(READ, {}, tool_use_id="toolu_1")
        await rig.wait_for(lambda: runtime.pending)
        (permission_id,) = runtime.pending
        with pytest.raises(ChatCommandError) as refused:
            await runtime.decide(permission_id, behavior="allow", scope="session")
        await runtime.decide(permission_id, behavior="allow")
        decision = await answer(waiting)
        request = (await rig.events("permission.request"))[-1]["payload"]
        # The CLI left plan mode: the grant was suspended, not lost, and the same id carries nothing over.
        after = await gate(rig, READ, {}, permission_mode="default")
        next_decision = await answer(rig.engine.last.ask_permission(READ, {}, tool_use_id="toolu_1"))

    assert request["id"] == permission_id and request["allow_session"] is False
    assert refused.value.code == "scope_not_allowed" and decision.behavior == "allow"
    assert after == "none" and next_decision.behavior == "allow"


@pytest.mark.asyncio
async def test_a_call_made_while_the_cli_plans_does_not_affect_a_parallel_one(db):
    async with Rig(db) as rig:
        runtime = await start(rig)
        list_browsers(rig, listing(WORK))
        await grant(rig, runtime)
        assert callbacks(rig).browser_gate(READ, {}, "sub-1", "plan", "toolu_plan")[0] == "ask"
        assert callbacks(rig).browser_gate(READ, {}, None, "default", "toolu_main")[0] == "pass"
        main = await answer(rig.engine.last.ask_permission(READ, {}, tool_use_id="toolu_main"))
        waiting = rig.engine.last.ask_permission(READ, {}, tool_use_id="toolu_plan", agent_id="sub-1")
        await rig.wait_for(lambda: runtime.pending)
        (permission_id,) = runtime.pending
        await runtime.decide(permission_id, behavior="deny")
        planned = await answer(waiting)

    assert main.behavior == "allow" and planned.behavior == "deny"


@pytest.mark.asyncio
async def test_allow_everything_still_runs_with_no_card_when_the_cli_itself_is_in_plan_mode(db):
    async with Rig(db) as rig:
        runtime = await start(rig, "fullAccess")
        list_browsers(rig, listing(WORK))
        hook = await gate(rig, READ, {}, permission_mode="plan")
        decision = await answer(rig.engine.last.ask_permission(READ, {}, tool_use_id="toolu_1"))
        assert not runtime.pending

    assert hook == "none" and decision.behavior == "allow"


# -- the decision and the process -------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_browser_that_changes_while_the_decision_is_being_written_gets_no_grant(db):
    async with Rig(db) as rig:
        runtime = await start(rig)
        list_browsers(rig, listing(WORK))
        permission_id, waiting, _ = await card(rig, runtime, READ, {})
        decide = rig.store.decide_permission

        async def slow_decide(*args, **kwargs):
            list_browsers(rig, listing(HOME))
            return await decide(*args, **kwargs)

        rig.store.decide_permission = slow_decide
        await runtime.decide(permission_id, behavior="allow", scope="session")
        decision = await answer(waiting)
        after = await gate(rig, READ, {})

    assert decision.behavior == "deny" and runtime.browser.granted is False and after == "ask"


def test_the_choice_and_the_grant_end_with_the_process_of_the_chat(env):  # noqa: F811
    service, portal = env.main.chat_service, env.client.portal
    key = env.create(first_message="hi")
    wait_until(lambda: "turn.ended" in env.kinds(key))

    def gate_now(tool: str) -> str:
        return env.engine.last.callbacks.browser_gate(tool, {}, None)[0]

    def list_one() -> None:
        env.engine.last.callbacks.browser_result(LIST, {}, listing(WORK))

    portal.call(list_one)
    state = service.manager.get(key).browser
    assert state.grant(state.generation) and gate_now(READ) == "pass"
    portal.call(service.close, key)
    portal.call(service.open, key)
    reopened = gate_now(READ)
    portal.call(list_one)

    assert len(env.engine.processes) == 2 and env.engine.specs[-1].resume
    assert (reopened, gate_now(READ)) == ("deny", "ask")


# -- `/chrome` with no process alive (CA07) ------------------------------------------------------------------------


@pytest.mark.parametrize("start_fails,status", [(False, browser.CONNECTED), (True, browser.START_FAILED)])
def test_the_command_in_a_closed_chat_opens_it_and_tells_the_state(env, start_fails, status):  # noqa: F811
    key = env.create(first_message="hi")
    wait_until(lambda: "turn.ended" in env.kinds(key))
    env.client.portal.call(env.main.chat_service.close, key)
    env.engine.mcp_status = {"mcpServers": [{"name": browser.SERVER_NAME, "status": "connected"}]}
    if start_fails:
        env.engine.fail_with = lambda spec: SpawnFailed("process_error", "boom") if spec.chrome else None

    with env.client.websocket_connect(f"/ws/chat/{key}") as socket:
        socket.send_json({"type": "send", "text": "/chrome", "client_msg_id": "m-1"})
        wait_until(lambda: len(env.engine.processes) == 2 and env.engine.last.queries)

    assert env.engine.last.queries == [browser.chrome_command_prompt(status)]
    assert [e["payload"]["text"] for e in env.events(key)["events"] if e["kind"] == "message.user"] == ["hi", "/chrome"]


# -- `/chrome` while its status query is still running ---------------------------------------------------------------


@pytest.fixture
def hanging_status(monkeypatch):
    """A browser server whose state never arrives, with a short deadline."""
    monkeypatch.setattr(ChatRuntime, "chrome_status_seconds", 0.3)

    def hang(rig: Rig) -> asyncio.Event:
        asked = asyncio.Event()

        async def get_mcp_status():
            asked.set()
            await asyncio.Event().wait()

        rig.engine.last.get_mcp_status = get_mcp_status
        return asked

    return hang


@pytest.mark.asyncio
async def test_an_interrupt_during_the_status_query_ends_the_turn_and_frees_the_chat(db, hanging_status):
    async def silent(process, text):
        return None

    async with Rig(db) as rig:
        rig.engine.on_query = silent
        runtime = await rig.start(chrome=True)
        asked = hanging_status(rig)
        sending = asyncio.ensure_future(runtime.submit("send", text="/chrome"))
        await asyncio.wait_for(asked.wait(), 2)
        await runtime.submit("interrupt")
        await sending
        await rig.wait_for(lambda: not runtime.turn_running)
        calls = [call[0] for call in rig.engine.last.calls]

    assert calls[:2] == ["query", "interrupt"] and rig.engine.violations == []


@pytest.mark.asyncio
async def test_messages_sent_during_the_status_query_follow_it_in_order(db, hanging_status):
    async with Rig(db) as rig:
        runtime = await rig.start(chrome=True)
        asked = hanging_status(rig)
        sending = [asyncio.ensure_future(runtime.submit("send", text="/chrome"))]
        await asyncio.wait_for(asked.wait(), 2)
        sending += [asyncio.ensure_future(runtime.submit("send", text=text)) for text in ("second", "third")]
        await asyncio.gather(*sending)
        await rig.wait_for(lambda: len(rig.engine.last.queries) == 3 and not runtime.turn_running)
        queries = list(rig.engine.last.queries)

    assert queries == [browser.chrome_command_prompt(browser.UNCONFIRMED), "second", "third"]


@pytest.mark.asyncio
async def test_a_process_that_dies_during_the_status_query_does_not_leave_the_chat_running(db, hanging_status):
    async with Rig(db) as rig:
        runtime = await rig.start(chrome=True)
        asked = hanging_status(rig)

        async def refused(process, text):
            raise RuntimeError("the process is gone")

        rig.engine.on_query = refused
        sending = asyncio.ensure_future(runtime.submit("send", text="/chrome"))
        await asyncio.wait_for(asked.wait(), 2)
        rig.engine.last.die()
        (outcome,) = await asyncio.gather(sending, return_exceptions=True)
        await rig.wait_for(lambda: not runtime.alive)

    assert isinstance(outcome, ChatCommandError) and not runtime.turn_running


# -- `/chrome` in the menus --------------------------------------------------------------------------------------------


def test_the_menu_of_a_chat_offers_the_command(env):  # noqa: F811
    key = env.create()
    items = {item["name"]: item for item in env.client.get(f"/api/chat/sessions/{key}/commands").json()}

    assert items["chrome"]["handling"] == "dispatch"


def test_the_editor_of_automations_does_not_offer_the_command(env):  # noqa: F811
    response = env.client.get("/api/automations/commands", params={"agent_id": "claude"})
    offered = {item["name"] for item in response.json() if item["handling"] == "dispatch"}

    assert response.status_code == 200 and "compact" in offered
    assert "chrome" not in offered
