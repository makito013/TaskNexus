"""`/chrome` (card 349, T7): the model receives the state of browser access instead of the command, the log keeps what was
typed, the status is asked for within a deadline and the message always goes out. Scripted engine."""
from __future__ import annotations

import asyncio

import pytest

from app.chat import browser
from app.chat.engine import UnattendedPolicy
from app.chat.runtime import ChatRuntime
from tests.chat_fakes import Rig, assistant_text, init_message, result_message

pytestmark = pytest.mark.asyncio

EMPTY = {"mcpServers": []}
HANG, BOOM = "hang", "boom"


def server(status: str) -> dict:
    return {"mcpServers": [{"name": "other", "status": "connected"}, {"name": browser.SERVER_NAME, "status": status}]}


def prompt(status: str, request: str = "") -> str:
    return browser.chrome_command_prompt(status, request)


@pytest.fixture
def db(tmp_path):
    return tmp_path / "chat.db"


@pytest.fixture(autouse=True)
def short_deadline(monkeypatch):
    monkeypatch.setattr(ChatRuntime, "chrome_status_seconds", 0.3)
    monkeypatch.setattr(ChatRuntime, "chrome_poll_seconds", 0.01)


def script_status(rig: Rig, *answers) -> list:
    """From now on `get_mcp_status` gives these answers in order, the last one for ever. Returns the calls made."""
    process, calls = rig.engine.last, []

    async def get_mcp_status():
        process._check("get_mcp_status")
        answer = answers[min(len(calls), len(answers) - 1)]
        calls.append(answer)
        if answer is HANG:
            await asyncio.Event().wait()
        if answer is BOOM:
            raise RuntimeError("no status")
        return answer

    process.get_mcp_status = get_mcp_status
    return calls


async def send(rig: Rig, text: str, *answers, **spec) -> tuple[list, list]:
    """(what the model received, the status calls) of one message in a new chat."""
    runtime = await rig.start(**{"chrome": True, **spec})
    calls = script_status(rig, *(answers or (EMPTY,)))
    await runtime.submit("send", text=text)
    await rig.wait_for(lambda: not runtime.turn_running)
    assert rig.engine.violations == []
    return rig.engine.last.queries, calls


# -- the command -------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("text,request_text", [
    ("/chrome", ""), ("/chrome ", ""), ("/Chrome", ""), ("/chrome open the page", "open the page"),
    ("/chrome\nopen\nthe page", "open\nthe page"),
])
async def test_the_model_receives_the_state_and_the_log_keeps_what_was_typed(db, text, request_text):
    async with Rig(db) as rig:
        queries, _ = await send(rig, text, server("connected"))
        logged = [e["payload"]["text"] for e in await rig.events("message.user")]

    assert queries == [prompt(browser.CONNECTED, request_text)]
    assert logged == [text]


@pytest.mark.parametrize("text", ["/chrome-browser", "/chromes", "/chrome:x", "see /chrome", "/ chrome", "chrome", "/clear"])
async def test_any_other_text_goes_as_it_is_and_asks_for_no_status(db, text):
    async with Rig(db) as rig:
        queries, calls = await send(rig, text, server("connected"))

    assert queries == [text] and calls == []


# -- the reading and its deadline --------------------------------------------------------------------------------------


@pytest.mark.parametrize("answers,status,most_calls", [
    ((server("connected"),), browser.CONNECTED, 1),
    ((server("failed"),), browser.UNAVAILABLE, 1),
    ((server("disabled"),), browser.UNAVAILABLE, 1),
    ((EMPTY, server("pending"), server("connected")), browser.CONNECTED, 3),
    ((EMPTY,), browser.UNAVAILABLE, None),
    ((server("pending"),), browser.CONNECTING, None),
    ((server("something-new"),), browser.UNCONFIRMED, None),
    ((HANG,), browser.UNCONFIRMED, 1),
    ((server("pending"), HANG), browser.CONNECTING, 2),
    ((EMPTY, HANG), browser.UNAVAILABLE, 2),
    ((BOOM,), browser.UNCONFIRMED, 1),
    ((server("pending"), BOOM), browser.UNCONFIRMED, 2),
])
async def test_the_last_reading_completed_in_time_tells_the_state(db, answers, status, most_calls):
    async with Rig(db) as rig:
        queries, calls = await send(rig, "/chrome", *answers)

    assert queries == [prompt(status)]
    assert len(calls) == most_calls if most_calls else len(calls) > 1  # absent or pending is read again until the deadline


@pytest.mark.parametrize("off_reason", [browser.DISABLED, browser.START_FAILED])
async def test_a_chat_without_browser_access_says_why_and_asks_for_no_status(db, off_reason):
    async with Rig(db) as rig:
        queries, calls = await send(rig, "/chrome", server("connected"), chrome=False, chrome_off_reason=off_reason)

    assert queries == [prompt(off_reason)] and calls == []


async def test_the_start_of_the_chat_does_not_wait_for_the_browser(db, monkeypatch):
    monkeypatch.setattr(ChatRuntime, "chrome_status_seconds", 60.0)
    async with Rig(db) as rig:
        rig.engine.mcp_status = server("pending")
        await asyncio.wait_for(rig.start(chrome=True), 2)


# -- the queue, the turn and the automation chat ------------------------------------------------------------------------


async def test_a_queued_command_reads_the_state_when_it_leaves_the_queue(db):
    async with Rig(db) as rig:
        async def on_query(process, text):  # the result of each turn is pushed by the test
            process.push(init_message(process.session_id), assistant_text("working"))

        rig.engine.on_query = on_query
        runtime = await rig.start(chrome=True)
        process = rig.engine.last
        calls = script_status(rig, server("connected"))
        await runtime.submit("send", text="first")
        await runtime.submit("send", text="/chrome open the page")
        assert calls == [] and runtime.turn.queue[0].text == "/chrome open the page"
        process.push(result_message())
        await rig.wait_for(lambda: len(process.queries) == 2)
        process.push(result_message())
        await rig.wait_for(lambda: not runtime.turn_running)
        logged = [e["payload"]["text"] for e in await rig.events("message.user")]

    assert process.queries == ["first", prompt(browser.CONNECTED, "open the page")]
    assert logged == ["first", "/chrome open the page"] and rig.engine.violations == []


async def test_a_turn_of_the_cli_that_ends_during_the_wait_does_not_leave_the_chat_idle(db):
    async with Rig(db) as rig:
        async def on_query(process, text):
            return None

        rig.engine.on_query = on_query
        runtime = await rig.start(chrome=True)
        script_status(rig, server("pending"))
        sending = asyncio.ensure_future(runtime.submit("send", text="/chrome"))
        await rig.wait_for(lambda: runtime.turn.active)
        rig.engine.last.push(result_message())
        await rig.wait_for(lambda: not runtime.turn.active)
        await sending
        busy = runtime.turn.active
        rig.engine.last.push(result_message())
        await rig.wait_for(lambda: not runtime.turn_running)

    assert busy and rig.engine.last.queries == [prompt(browser.CONNECTING)]


async def test_an_automation_chat_sends_the_command_as_it_is(db):
    async with Rig(db) as rig:
        queries, calls = await send(rig, "/chrome", server("connected"), chrome=False, unattended=UnattendedPolicy("approve_all"))

    assert queries == ["/chrome"] and calls == []
