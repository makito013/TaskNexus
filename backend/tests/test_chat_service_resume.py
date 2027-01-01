"""`ChatService.resume_unattended` (card 443): a run goes on in the chat it already has, under the same policy, and never
in a conversation somebody else is working in. Real app and stores, scripted engine."""
from __future__ import annotations

import asyncio
import importlib
import logging
import os
import sqlite3
import time
from functools import partial

import pytest
from fastapi.testclient import TestClient

from app.chat import external_session
from app.chat.engine import EngineMessage, ResumeFailed, SpawnFailed, UnattendedPolicy
from app.chat.errors import ChatError
from app.chat.naming import claude_config_dir as real_claude_config_dir
from app.chat.service import AUTOMATION_RUN_ENV, RESUME_MESSAGE
from app.process_tree import ProcessIdentity
from tests.chat_fakes import assistant_text, default_on_query, init_message, result_message, task_message
from tests.test_chat_endpoints import OTHER_UUID, PROJECT, _boot, env, wait_until  # noqa: F401  (fixture)
from tests.test_chat_external_session import write_record
from tests.test_chat_service_unattended import Observer, _call, _code, _create, _row

ORIGINAL = "run the automation"


@pytest.fixture
def profile(tmp_path, monkeypatch):
    folder = tmp_path / "claude-profile"
    (folder / "sessions").mkdir(parents=True)
    monkeypatch.setattr("app.chat.naming.claude_config_dir", lambda agent: folder)
    return folder


def _policy(mode="tool_list", tools=("Read",), run_id="run-1"):
    return UnattendedPolicy(mode=mode, allowed_tools=tuple(tools), run_id=run_id)


def _resume(env, key, ended_at, *, observer=None, policy=None, run_id="run-1", model=None, message=ORIGINAL):
    observer = observer or Observer()
    env.client.portal.call(partial(
        env.main.chat_service.resume_unattended, key, model=model, policy=policy or _policy(), run_id=run_id,
        original_message=message, last_ended_at=ended_at, observer=observer,
    ))
    return observer


def _ended_run(env, *, reason="run_finished", **create):
    """A run whose first attempt is over and waits: `(key, the end of the attempt)`."""
    key, observer = _create(env, **create)
    wait_until(lambda: observer.settled)
    ended_at = time.time()
    _call(env, env.main.chat_service.end_unattended, key, reason)
    time.sleep(0.02)  # what a person does next is later than the end, whatever the resolution of the clock
    return key, ended_at


def _claude_id(env, key):
    return _call(env, env.main.chat_service.store.get, key)


def _hidden(env, key):
    return env.sql("SELECT hidden_at FROM chat_sessions WHERE session_key = ?", (key,))[0][0] is not None


def _untouched(env, key, before):
    """Nothing was sent, started, closed nor written in the chat."""
    return (env.engine.spawns, env.events(key)["last_seq"], _row(env, key), _hidden(env, key)) == before


def _photo(env, key):
    return env.engine.spawns, env.events(key)["last_seq"], _row(env, key), _hidden(env, key)


def _person_writes(env, key, text="a word from a person"):
    turns = env.kinds(key).count("turn.ended")
    _call(env, env.main.chat_service.send, key, text)
    wait_until(lambda: env.kinds(key).count("turn.ended") > turns)


# -- the ordinary resume --------------------------------------------------------------------------------------


@pytest.mark.parametrize("mode,cli_mode", [("tool_list", "default"), ("approve_all", "acceptEdits")])
def test_the_run_goes_on_in_the_same_conversation_under_the_same_policy(env, profile, mode, cli_mode):
    key, ended_at = _ended_run(env, mode=mode)
    first = env.engine.specs[-1]
    observer = _resume(env, key, ended_at, policy=_policy(mode=mode))
    wait_until(lambda: observer.settled)

    spec = env.engine.specs[-1]
    assert (spec.resume, spec.session_id) == (first.session_id, None)
    assert spec.unattended == first.unattended == _policy(mode=mode) and spec.permission_mode == cli_mode
    assert env.engine.last.queries == [RESUME_MESSAGE]
    assert observer.settled[0]["is_error"] is False and observer.closed == []
    assert _row(env, key)[1] == "run-1" and _row(env, key)[2] is not None
    assert _claude_id(env, key) == first.session_id  # an ordinary resume keeps the id
    assert env.engine.violations == []


def test_the_end_of_a_notice_of_the_cli_is_not_the_end_of_the_resumed_run(env, profile):
    """Contingency C1, as the real CLI does after a cut with a shell in the background."""
    async def notice_first(process, text):
        process.push(init_message(process.session_id), result_message(num_turns=0, cost_usd=0, terminal_reason=None),
                     init_message(process.session_id), assistant_text("done"), result_message(num_turns=3))

    key, ended_at = _ended_run(env)
    env.engine.on_query = notice_first
    observer = _resume(env, key, ended_at)
    wait_until(lambda: observer.settled)

    assert [(end["worked"], end["num_turns"]) for end in observer.settled] == [(True, 3)]


def test_the_resume_message_warns_that_an_earlier_command_may_still_run():
    assert "pode ainda estar rodando" in RESUME_MESSAGE and "verifique antes de repeti-lo" in RESUME_MESSAGE


def test_the_chat_is_back_in_the_lists_and_closed_to_the_person_while_it_runs(env, profile):
    key, ended_at = _ended_run(env)
    assert _hidden(env, key)
    observer = _resume(env, key, ended_at)
    wait_until(lambda: observer.settled)
    service = env.main.chat_service

    assert key in [entry["session_key"] for entry in env.sessions()]
    assert _code(lambda: _call(env, service.send, key, "hello")) == "automation_running"
    assert _code(lambda: _call(env, service.set_permission_mode, key, "fullAccess")) == "automation_running"
    _call(env, service.end_unattended, key, "run_finished")
    assert _hidden(env, key) and _row(env, key)[2:] == (None, "default")


def test_an_attempt_that_did_no_work_gets_the_original_message_again(env, profile):
    async def refused(process, text):
        process.push(init_message(process.session_id), result_message(is_error=True, api_error_status=429))

    env.engine.on_query = refused
    key, ended_at = _ended_run(env)
    env.engine.on_query = default_on_query
    _person_writes(env, key)  # an answer to the person is not work of the run
    _resume(env, key, ended_at)

    assert env.engine.last.queries == [ORIGINAL]


@pytest.mark.parametrize("before_the_limit,message", [
    ([], ORIGINAL), ([assistant_text("I changed two files")], RESUME_MESSAGE),
])
def test_the_words_of_the_cli_about_the_limit_are_not_work(env, profile, before_the_limit, message):
    """What a refused call leaves in the log: a synthetic message, then the result."""
    async def limited(process, text):
        process.push(init_message(process.session_id), *before_the_limit,
                     EngineMessage(kind="assistant", message_id="limit", model="<synthetic>",
                                   blocks=[{"type": "text", "text": "You've hit your limit"}],
                                   data={"error": "rate_limit"}),
                     result_message(is_error=True, api_error_status=429))

    env.engine.on_query = limited
    key, ended_at = _ended_run(env)
    env.engine.on_query = default_on_query
    _resume(env, key, ended_at)

    assert env.engine.last.queries == [message]


def test_the_model_of_the_run_wins_over_the_one_the_person_chose(env, profile):
    key, ended_at = _ended_run(env)
    _call(env, env.main.chat_service.set_model, key, "opus")
    _resume(env, key, ended_at, model="haiku")

    assert env.engine.specs[-1].model == "haiku"


def test_what_a_person_wrote_meanwhile_stays_in_the_conversation(env, profile):
    key, ended_at = _ended_run(env)
    _call(env, env.main.chat_service.set_permission_mode, key, "acceptEdits")
    _person_writes(env, key)
    persons = env.engine.last
    observer = _resume(env, key, ended_at)
    wait_until(lambda: observer.settled)

    assert persons.closed and persons is not env.engine.last  # the idle process had no policy
    assert env.engine.specs[-1].permission_mode == "default" and env.engine.specs[-1].unattended == _policy()
    assert env.engine.last.queries == [RESUME_MESSAGE]


def test_a_turn_the_cli_opens_by_itself_before_the_message_does_not_end_the_run(env, profile):
    key, ended_at = _ended_run(env)
    gate = {}

    async def hold(process, text):
        gate["process"] = process

    env.engine.on_query = hold
    spawn = env.engine.spawn

    async def spawn_with_a_turn(spec, callbacks):
        process = await spawn(spec, callbacks)
        process.push(init_message(process.session_id), assistant_text("a task ended"), result_message())
        return process

    env.engine.spawn = spawn_with_a_turn
    observer = _resume(env, key, ended_at)
    wait_until(lambda: "process" in gate)
    wait_until(lambda: env.kinds(key).count("turn.ended") == 2)
    assert observer.settled == []

    env.client.portal.call(gate["process"].push, assistant_text("done", message_id="m2"), result_message())
    wait_until(lambda: observer.settled)
    assert len(observer.settled) == 1


def test_a_turn_the_cli_ends_right_before_the_message_goes_does_not_end_the_run(env, profile, monkeypatch):
    """The turn is still open when the process is up, and ends while the resume does its last write."""
    key, ended_at = _ended_run(env)
    gate = {}

    async def hold(process, text):
        gate["process"] = process

    env.engine.on_query = hold
    service = env.main.chat_service
    clear_hidden = service.chat_store.clear_hidden

    async def clear_while_a_turn_ends(session_key):
        await clear_hidden(session_key)
        process, runtime = env.engine.last, service.manager.get(session_key)
        process.push(init_message(process.session_id), assistant_text("a task ended"), result_message())
        while not runtime._settled_told:
            await asyncio.sleep(0.01)

    monkeypatch.setattr(service.chat_store, "clear_hidden", clear_while_a_turn_ends)
    observer = _resume(env, key, ended_at)
    assert gate["process"].queries == [RESUME_MESSAGE] and observer.settled == []

    env.client.portal.call(gate["process"].push, assistant_text("done", message_id="m2"), result_message())
    wait_until(lambda: observer.settled)
    assert len(observer.settled) == 1


# -- the conversation cannot be resumed ------------------------------------------------------------------------


def _reset(env, key):
    assert env.client.post(f"/api/sessions/{key}/reset").status_code == 200


def _reset_and_write(env, key):
    _reset(env, key)
    _person_writes(env, key)


def _clear_command(env, key):
    _person_writes(env, key, "/clear")
    assert "session.id_changed" in env.kinds(key)


def _erase(env, key):
    assert env.client.post(f"/api/sessions/{key}/terminate").status_code == 200


def _to_terminal(env, key):
    _call(env, env.main.chat_service.switch_engine, key, "pty", True)


@pytest.mark.parametrize("act", [_reset, _reset_and_write, _clear_command, _erase, _to_terminal])
def test_a_conversation_the_person_replaced_is_not_resumed(env, profile, act):
    """Contingency C2, plus the chat that is gone or went to the terminal."""
    key, ended_at = _ended_run(env)
    act(env, key)
    spawns = env.engine.spawns

    assert _code(lambda: _resume(env, key, ended_at)) == "resume_unavailable"
    assert env.engine.spawns == spawns


@pytest.mark.parametrize("act", [_reset_and_write, _clear_command])
def test_a_clear_counts_even_before_the_end_of_the_last_attempt(env, profile, act):
    """Another attempt may have ended after the clear without running in this chat: the request is gone either way."""
    key, _ = _ended_run(env)
    act(env, key)
    spawns = env.engine.spawns

    assert _code(lambda: _resume(env, key, time.time())) == "resume_unavailable"
    assert env.engine.spawns == spawns


def test_a_live_terminal_refuses_the_resume_even_with_the_engine_of_a_chat(env, profile, monkeypatch):
    key, ended_at = _ended_run(env)
    _person_writes(env, key)
    before = _photo(env, key)
    monkeypatch.setattr(env.main.chat_service, "pty_is_alive", lambda session_key: True)

    assert _code(lambda: _resume(env, key, ended_at)) == "resume_unavailable"
    assert _untouched(env, key, before) and not env.engine.last.closed  # refused before anything is touched


async def _erase_now(service, key):
    await service.discard_unattended(key)


async def _to_terminal_now(service, key):
    await service.store.set_engine(key, "pty")


@pytest.mark.parametrize("act", [_erase_now, _to_terminal_now])
def test_a_chat_erased_or_taken_to_the_terminal_during_the_resume_is_given_up(env, profile, monkeypatch, act):
    key, ended_at = _ended_run(env)
    service, spawns = env.main.chat_service, env.engine.spawns
    ensure = service.ensure_runtime

    async def ensure_after_the_act(session_key):
        await act(service, session_key)
        return await ensure(session_key)

    monkeypatch.setattr(service, "ensure_runtime", ensure_after_the_act)
    assert _code(lambda: _resume(env, key, ended_at)) == "resume_unavailable"
    assert env.engine.spawns == spawns


def test_a_chat_closed_while_the_resume_connects_is_looked_at_again(env, profile):
    """A reset that passed its check before the resume closes the process that is still coming up."""
    key, ended_at = _ended_run(env)
    service = env.main.chat_service

    async def scenario():
        env.engine.gate = asyncio.Event()
        resume = asyncio.ensure_future(service.resume_unattended(
            key, model=None, policy=_policy(), run_id="run-1", original_message=ORIGINAL, last_ended_at=ended_at,
            observer=Observer(),
        ))
        while env.engine.spawns < 2:
            await asyncio.sleep(0.01)
        close = asyncio.ensure_future(service.manager.close(key, "reset"))
        await asyncio.sleep(0)
        env.engine.gate.set()
        with pytest.raises(ChatError) as raised:
            await resume
        await close
        env.engine.gate = None
        return raised.value.code

    assert env.client.portal.call(scenario) == "conversation_busy"
    assert _row(env, key)[2:] == (None, "default")
    assert all(process.queries != [RESUME_MESSAGE] for process in env.engine.processes)


def test_a_chat_of_another_run_or_of_a_person_is_not_resumed(env, profile):
    key, ended_at = _ended_run(env)
    plain = env.create(first_message="hi")
    wait_until(lambda: "turn.ended" in env.kinds(plain))

    assert _code(lambda: _resume(env, key, ended_at, run_id="run-2")) == "resume_unavailable"
    assert _code(lambda: _resume(env, plain, time.time())) == "resume_unavailable"
    assert _row(env, plain)[2] is None


def test_a_conversation_that_never_started_is_not_resumed(env, profile):
    env.engine.fail_with = SpawnFailed("process_error", "boom")
    with pytest.raises(ChatError) as raised:
        _create(env)
    env.engine.fail_with = None

    assert _code(lambda: _resume(env, raised.value.session_key, time.time())) == "resume_unavailable"


@pytest.mark.parametrize("detail,code", [
    ("No conversation found with session ID x", "resume_unavailable"), ("connect timed out", "resume_failed"),
])
def test_only_a_conversation_the_cli_does_not_have_is_given_up_at_once(env, profile, detail, code):
    """Contingency C4: any other failed connect may be a passing one."""
    key, ended_at = _ended_run(env)
    env.engine.fail_with = ResumeFailed(detail)

    assert _code(lambda: _resume(env, key, ended_at)) == code
    assert _row(env, key)[2:] == (None, "default")
    env.engine.fail_with = None
    _resume(env, key, ended_at)  # nothing was lost
    assert env.engine.last.queries == [RESUME_MESSAGE]


def test_a_process_that_did_not_pick_the_conversation_up_gets_no_message(env, profile, monkeypatch):
    key, ended_at = _ended_run(env)
    service = env.main.chat_service
    ensure = service.ensure_runtime

    async def replaced_meanwhile(session_key):
        await service.store.set(session_key, OTHER_UUID)
        return await ensure(session_key)

    monkeypatch.setattr(service, "ensure_runtime", replaced_meanwhile)
    assert _code(lambda: _resume(env, key, ended_at)) == "resume_unavailable"
    assert env.engine.last.queries == [] and env.engine.last.closed


def test_a_process_under_another_policy_gets_no_message(env, profile, monkeypatch):
    key, ended_at = _ended_run(env)
    service = env.main.chat_service
    ensure = service.ensure_runtime

    async def policy_lost(session_key):
        await service.chat_store.update_chat_session(session_key, unattended_policy=None)
        return await ensure(session_key)

    monkeypatch.setattr(service, "ensure_runtime", policy_lost)
    assert _code(lambda: _resume(env, key, ended_at)) == "spawn_failed"
    assert env.engine.last.queries == [] and env.engine.last.closed


@pytest.mark.parametrize("visible", [True, False])
def test_a_message_the_process_refuses_takes_the_policy_off_and_erases_nothing(env, profile, visible):
    key, ended_at = _ended_run(env)
    if visible:
        _person_writes(env, key)
    answers = env.kinds(key).count("message.assistant")

    async def broken(process, text):
        raise RuntimeError("the CLI refused the query")

    env.engine.on_query = broken
    observer = Observer()
    assert _code(lambda: _resume(env, key, ended_at, observer=observer)) == "process_error"
    assert env.engine.last.closed and observer.settled == observer.closed == []
    assert _row(env, key)[2:] == (None, "default") and _hidden(env, key) is not visible
    assert env.kinds(key).count("message.assistant") == answers

    env.engine.on_query = default_on_query
    _resume(env, key, ended_at)
    assert env.engine.last.queries == [RESUME_MESSAGE]


def test_a_resume_given_up_before_its_message_went_never_sends_it(env, profile):
    """The task of the process is held by something else until the wait for the message runs out."""
    key, ended_at = _ended_run(env)
    service = env.main.chat_service
    release = {}

    async def scenario():
        ensure = service.ensure_runtime
        release["go"] = asyncio.Event()

        async def ensure_with_a_held_owner(session_key):
            runtime = await ensure(session_key)
            runtime.command_timeout = 0.1

            async def held():
                await release["go"].wait()

            runtime._cmd_hold = held
            asyncio.ensure_future(runtime.submit("hold")).add_done_callback(lambda task: task.exception())
            return runtime

        service.ensure_runtime = ensure_with_a_held_owner
        observer = Observer()
        resume = asyncio.ensure_future(service.resume_unattended(
            key, model=None, policy=_policy(), run_id="run-1", original_message=ORIGINAL, last_ended_at=ended_at,
            observer=observer,
        ))
        while (runtime := service.manager.get(key)) is None or runtime.closing_reason is None:
            await asyncio.sleep(0.01)  # until the resume gives up and asks for the close
        release["go"].set()
        with pytest.raises(ChatError) as raised:
            await resume
        service.ensure_runtime = ensure
        return raised.value.code, observer

    code, observer = env.client.portal.call(scenario)
    assert code == "process_error"
    assert env.engine.last.queries == [] and observer.settled == observer.closed == []
    assert _call(env, service.conversation_busy, key) is False  # no listener was left behind


@pytest.mark.parametrize("request_", [
    {"model": "no-such-model"}, {"message": ""}, {"message": "/model opus"},
    {"policy": UnattendedPolicy(mode="everything")},
])
def test_an_invalid_request_leaves_the_chat_as_it_was(env, profile, request_):
    key, ended_at = _ended_run(env)
    before = _photo(env, key)

    with pytest.raises(ChatError):
        _resume(env, key, ended_at, **request_)
    assert _untouched(env, key, before)


# -- capacity ---------------------------------------------------------------------------------------------------


def test_no_slot_leaves_the_chat_as_it_was(env, profile):
    key, ended_at = _ended_run(env)
    before = _photo(env, key)
    env.main.chat_service.manager.max_processes = 0

    assert _code(lambda: _resume(env, key, ended_at)) == "capacity_exceeded"
    assert _untouched(env, key, before)


def test_the_idle_process_of_the_chat_itself_is_a_slot(env, profile):
    key, ended_at = _ended_run(env)
    _person_writes(env, key)
    env.main.chat_service.manager.max_processes = 1

    _resume(env, key, ended_at)
    assert env.engine.last.queries == [RESUME_MESSAGE]


def test_a_slot_lost_at_the_last_moment_is_still_told_as_capacity(env, profile, monkeypatch):
    """Contingency C12."""
    key, ended_at = _ended_run(env)
    events = env.events(key)["last_seq"]
    manager = env.main.chat_service.manager
    manager.max_processes = 0
    monkeypatch.setattr(manager, "can_reserve", lambda: True)

    assert _code(lambda: _resume(env, key, ended_at)) == "capacity_exceeded"
    assert _row(env, key)[2:] == (None, "default")
    assert env.events(key)["last_seq"] >= events and "message.assistant" in env.kinds(key)
    manager.max_processes = 5
    _resume(env, key, ended_at)
    assert env.engine.last.queries == [RESUME_MESSAGE]


# -- somebody is working in the conversation -----------------------------------------------------------------------


def _open_turn(env, key):
    async def hold(process, text):
        process.push(init_message(process.session_id))

    env.engine.on_query = hold
    _call(env, env.main.chat_service.send, key, "a long task")
    return env.engine.last


def _start_shell(env, process, description, task_id="a1"):
    env.client.portal.call(process.push, task_message(
        "started", task_id=task_id, tool_use_id=f"tool-{task_id}", task_type="local_bash", description=description,
        subagent_type=None))


@pytest.mark.parametrize("work", ["turn", "subagent", "shell", "kept and ordinary shell", "approval"])
def test_a_chat_that_is_working_is_not_interrupted(env, profile, work):
    key, ended_at = _ended_run(env)
    if work == "turn":
        process = _open_turn(env, key)
    else:
        _person_writes(env, key)
        process = env.engine.last
        if work == "approval":
            async def ask():
                process.ask_permission("Bash", {"command": "x"})
            env.client.portal.call(ask)
        else:
            if work == "kept and ordinary shell":
                _start_shell(env, process, "[keep-running] dev server", task_id="kept")
            if work == "subagent":
                env.client.portal.call(
                    process.push, task_message("started", tool_use_id="t1", is_backgrounded=True))
            else:
                _start_shell(env, process, "build")
    service = env.main.chat_service
    wait_until(lambda: service.manager.get(key).working)
    before = _photo(env, key)

    assert _call(env, service.conversation_busy, key) is True
    assert _code(lambda: _resume(env, key, ended_at)) == "conversation_busy"
    assert _untouched(env, key, before) and not process.closed
    if work == "approval":
        env.client.portal.call(service.manager.close, key, "shutdown")


def test_a_shell_marked_to_keep_running_does_not_hold_the_resume(env, profile):
    """Contingency C5: a dev server never ends, so waiting for it would fail the run eight days later."""
    key, ended_at = _ended_run(env)
    _person_writes(env, key)
    process, service = env.engine.last, env.main.chat_service
    _start_shell(env, process, "[keep-running] dev server")
    runtime = service.manager.get(key)
    wait_until(lambda: runtime.turn.background_shells)

    assert runtime.working and not runtime.idle  # it still protects the process from the eviction
    assert _call(env, service.conversation_busy, key) is False
    _resume(env, key, ended_at)
    assert process.closed and env.engine.last.queries == [RESUME_MESSAGE]


def test_a_message_that_comes_in_during_the_checks_is_not_cut(env, profile, monkeypatch):
    """The person writes after the first look, while the records of the other processes are read."""
    key, ended_at = _ended_run(env)
    _person_writes(env, key)
    persons = env.engine.last
    service = env.main.chat_service
    look = service._external_session

    async def look_while_the_person_writes(*args):
        async def hold(process, text):
            process.push(init_message(process.session_id))

        env.engine.on_query = hold
        await service.manager.get(key).submit("send", text="one more thing", client_msg_id=None)
        return await look(*args)

    monkeypatch.setattr(service, "_external_session", look_while_the_person_writes)
    assert _code(lambda: _resume(env, key, ended_at)) == "conversation_busy"
    assert not persons.closed and persons.queries[-1] == "one more thing"
    assert env.engine.last is persons and _row(env, key)[2] is None


def test_a_screen_left_open_does_not_hold_the_resume(env, profile):
    from tests.test_chat_ws import open_ws, read_until

    key, ended_at = _ended_run(env)
    _person_writes(env, key)
    with open_ws(env, key) as ws:
        read_until(ws, "replay.complete")
        assert _call(env, env.main.chat_service.conversation_busy, key) is False
        _resume(env, key, ended_at)
    assert env.engine.last.queries == [RESUME_MESSAGE]


def test_an_attempt_still_running_is_not_resumed_over(env, profile):
    key, observer = _create(env)
    wait_until(lambda: observer.settled)

    assert _call(env, env.main.chat_service.conversation_busy, key) is True
    assert _code(lambda: _resume(env, key, time.time())) == "conversation_busy"
    assert not env.engine.last.closed and _row(env, key)[2] is not None


def test_a_policy_left_behind_by_a_close_that_was_cut_does_not_lock_the_chat(env, profile):
    key, ended_at = _ended_run(env)
    with sqlite3.connect(env.db) as conn:
        conn.execute("UPDATE chat_sessions SET unattended_policy = ? WHERE session_key = ?",
                     ('{"mode": "tool_list", "allowed_tools": ["Read"], "run_id": "run-1"}', key))

    _resume(env, key, ended_at)
    assert env.engine.last.queries == [RESUME_MESSAGE]


def test_another_process_in_the_conversation_defers_the_resume_until_it_ends(env, profile):
    key, ended_at = _ended_run(env)
    record = write_record(profile, session_id=_claude_id(env, key))
    before = _photo(env, key)
    service = env.main.chat_service

    assert _call(env, service.conversation_busy, key) is True
    assert _code(lambda: _resume(env, key, ended_at)) == "conversation_busy"
    assert _untouched(env, key, before)

    record.unlink()
    assert _call(env, service.conversation_busy, key) is False
    _resume(env, key, ended_at)
    assert env.engine.last.queries == [RESUME_MESSAGE]


def test_an_idle_terminal_in_the_conversation_does_not_defer_it(env, profile):
    key, ended_at = _ended_run(env)
    write_record(profile, session_id=_claude_id(env, key), status="idle")

    assert _call(env, env.main.chat_service.conversation_busy, key) is False
    _resume(env, key, ended_at)


def test_the_processes_of_the_product_do_not_defer_it(env, profile, monkeypatch):
    """The idle process of the chat before it is closed, its record left behind, and the new one."""
    key, ended_at = _ended_run(env)
    _person_writes(env, key)
    claude_id = _claude_id(env, key)
    monkeypatch.setattr(external_session, "process_identity", lambda pid: ProcessIdentity(pid, 0))  # the fakes "live"
    write_record(profile, pid=env.engine.last.pid, session_id=claude_id)
    spawn = env.engine.spawn

    async def spawn_and_record(spec, callbacks):
        process = await spawn(spec, callbacks)
        write_record(profile, pid=process.pid, session_id=claude_id)
        return process

    env.engine.spawn = spawn_and_record
    assert _call(env, env.main.chat_service.conversation_busy, key) is False
    _resume(env, key, ended_at)
    assert env.engine.last.queries == [RESUME_MESSAGE]


def test_a_process_of_unknown_pid_goes_on_with_a_warning(env, profile, caplog):
    """Nothing could tell its own record from the one of another process: it would wait for itself for ever."""
    key, ended_at = _ended_run(env)
    claude_id = _claude_id(env, key)
    spawn = env.engine.spawn

    async def spawn_without_a_pid(spec, callbacks):
        process = await spawn(spec, callbacks)
        process.pid = None
        write_record(profile, session_id=claude_id)
        return process

    env.engine.spawn = spawn_without_a_pid
    _resume(env, key, ended_at)
    assert env.engine.last.queries == [RESUME_MESSAGE]
    assert "the PID of its process is unknown" in caplog.text


@pytest.mark.parametrize("visible", [True, False])
def test_a_process_that_comes_up_between_connecting_and_sending_stops_the_message(env, profile, caplog, visible):
    key, ended_at = _ended_run(env)
    if visible:
        _person_writes(env, key)
    claude_id = _claude_id(env, key)
    spawn = env.engine.spawn

    async def spawn_with_company(spec, callbacks):
        write_record(profile, session_id=claude_id, status="busy")
        return await spawn(spec, callbacks)

    env.engine.spawn = spawn_with_company
    for _ in range(3):
        (profile / "sessions" / f"{os.getpid()}.json").unlink(missing_ok=True)
        caplog.clear()
        with caplog.at_level(logging.WARNING, logger="app.chat.service"):
            assert _code(lambda: _resume(env, key, ended_at)) == "conversation_busy"
        # Contingency C20: every one of these says which process it was.
        assert f"pid={os.getpid()}, entrypoint=sdk-cli, status=busy" in caplog.text
        assert env.engine.last.queries == [] and env.engine.last.closed
    assert _row(env, key)[2:] == (None, "default")
    assert _hidden(env, key) is not visible  # a chat the person is using stays in the lists

    env.engine.spawn = spawn
    (profile / "sessions" / f"{os.getpid()}.json").unlink()
    _resume(env, key, ended_at)
    assert env.engine.last.queries == [RESUME_MESSAGE]


def test_the_records_are_read_in_the_profile_of_the_agent(env, tmp_path, monkeypatch):
    monkeypatch.setattr("app.chat.naming.claude_config_dir", real_claude_config_dir)
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "default-profile"))
    other = tmp_path / "other-profile"
    env.add_agent(id="other", env={"CLAUDE_CONFIG_DIR": str(other)})
    observer = Observer()
    key = env.client.portal.call(partial(
        env.main.chat_service.create_unattended, project_ref=PROJECT, agent_id="other", model=None, policy=_policy(),
        run_id="run-1", first_message=ORIGINAL, observer=observer,
    ))
    wait_until(lambda: observer.settled)
    _call(env, env.main.chat_service.end_unattended, key, "run_finished")
    busy = partial(_call, env, env.main.chat_service.conversation_busy, key)

    write_record(tmp_path / "default-profile", session_id=_claude_id(env, key))
    assert busy() is False
    write_record(other, session_id=_claude_id(env, key))
    assert busy() is True


def test_a_question_that_fails_is_a_no(env, profile, monkeypatch, caplog):
    """Contingency C6: an error here would otherwise stop the whole queue of the runner."""
    key, _ = _ended_run(env)
    service = env.main.chat_service

    async def broken(session_key):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(service.store, "get", broken)
    assert _call(env, service.conversation_busy, key) is False
    assert "could not tell whether the conversation is busy" in caplog.text
    monkeypatch.undo()
    assert _call(env, service.conversation_busy, "nope::claude::zzzzzz") is False


def test_a_search_that_breaks_does_not_stop_the_resume(env, profile, monkeypatch):
    key, ended_at = _ended_run(env)

    def broken(*args):
        raise RuntimeError("unexpected")

    monkeypatch.setattr(env.main.chat_service.external_sessions, "find_busy", broken)
    _resume(env, key, ended_at)
    assert env.engine.last.queries == [RESUME_MESSAGE]


# -- the person and the resume at the same moment (contingency C3) ----------------------------------------------------


def _resume_while_waiting(env, key, ended_at, command, waits_in):
    """Run `command` of the person up to `waits_in` (past its first check), resume the run, then let it go on."""
    service = env.main.chat_service
    original = getattr(service, waits_in)

    async def scenario():
        reached, go_on = asyncio.Event(), asyncio.Event()

        async def held(*args):
            setattr(service, waits_in, original)
            reached.set()
            await go_on.wait()
            return await original(*args)

        setattr(service, waits_in, held)
        person = asyncio.ensure_future(command(service))
        await reached.wait()
        await service.resume_unattended(
            key, model=None, policy=_policy(), run_id="run-1", original_message=ORIGINAL, last_ended_at=ended_at,
            observer=Observer(),
        )
        go_on.set()
        with pytest.raises(ChatError) as raised:
            await person
        return raised.value.code

    return env.client.portal.call(scenario)


def test_a_message_that_met_the_resume_never_reaches_the_process_of_the_run(env, profile):
    key, ended_at = _ended_run(env)
    code = _resume_while_waiting(env, key, ended_at, lambda s: s.send(key, "do this too"), "_reject_ui_command")

    assert code == "automation_running"
    assert env.engine.last.queries == [RESUME_MESSAGE]


@pytest.mark.parametrize("command", [
    lambda service, key: service.set_model(key, "opus"),
    lambda service, key: service.set_permission_mode(key, "fullAccess"),
    lambda service, key: service.switch_engine(key, "pty", True),
])
def test_a_switch_that_met_the_resume_never_reaches_the_run(env, profile, command):
    key, ended_at = _ended_run(env)
    service = env.main.chat_service
    refuse = service._refuse_during_run

    async def scenario():
        first_check = asyncio.Event()

        async def checked(session_key):
            await refuse(session_key)
            first_check.set()

        service._refuse_during_run = checked
        # The person waits for the lock with the first check behind them; the run took the chat meanwhile.
        async with service.session_lock(key):
            person = asyncio.ensure_future(command(service, key))
            await asyncio.wait_for(first_check.wait(), 5)
            await service.chat_store.update_chat_session(key, unattended_policy=_policy().to_json())
        with pytest.raises(ChatError) as raised:
            await person
        return raised.value.code

    assert env.client.portal.call(scenario) == "automation_running"
    assert _row(env, key)[3] == "default"
    assert _call(env, service.store.get_engine, key) == "chat"
    assert "model.changed" not in env.kinds(key) and "mode.changed" not in env.kinds(key)


def test_a_cancelled_resume_leaves_no_policy_behind(env, profile):
    key, ended_at = _ended_run(env)

    async def scenario():
        env.engine.gate = asyncio.Event()  # the connect never ends
        resume = asyncio.ensure_future(env.main.chat_service.resume_unattended(
            key, model=None, policy=_policy(), run_id="run-1", original_message=ORIGINAL, last_ended_at=ended_at,
            observer=Observer(),
        ))
        while env.engine.spawns < 2:
            await asyncio.sleep(0.01)
        resume.cancel()
        with pytest.raises(asyncio.CancelledError):
            await resume
        env.engine.gate = None

    env.client.portal.call(scenario)
    assert _row(env, key)[2:] == (None, "default") and _hidden(env, key)
    _resume(env, key, ended_at)
    assert env.engine.last.queries == [RESUME_MESSAGE]


# -- the mark of the process ---------------------------------------------------------------------------------------


def test_every_process_of_an_automation_chat_is_marked_with_or_without_a_policy(env, profile):
    key, ended_at = _ended_run(env)
    _person_writes(env, key)  # no policy here
    _resume(env, key, ended_at)

    assert [spec.unattended is not None for spec in env.engine.specs] == [True, False, True]
    assert [spec.env.get(AUTOMATION_RUN_ENV) for spec in env.engine.specs] == ["run-1"] * 3


def test_an_ordinary_chat_is_never_marked(env):
    _create(env)  # the same agent: its environment must not keep the mark
    env.create(first_message="hi")
    wait_until(lambda: len(env.engine.specs) == 2)

    assert AUTOMATION_RUN_ENV not in env.engine.specs[-1].env


def test_the_backend_drops_a_mark_it_inherited(tmp_path, monkeypatch):
    """A backend restarted by the agent of an automation would mark every chat and terminal it opens."""
    with _boot(tmp_path, monkeypatch, {AUTOMATION_RUN_ENV: "run-of-somebody"}):
        import app.main as main_mod

        importlib.reload(main_mod)
        with TestClient(main_mod.app):
            assert AUTOMATION_RUN_ENV not in os.environ
