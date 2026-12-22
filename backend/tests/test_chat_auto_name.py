"""Card 413: a chat opened by a person is named by its first request, then by the title of the CLI; a claude terminal
is named at the end of a turn. Real app, scripted engine, scripted transcript reader."""
from __future__ import annotations

import asyncio
import threading
import time
import uuid
from functools import partial
from unittest.mock import AsyncMock

import pytest

from app.chat.naming import TranscriptNames
from tests.test_chat_endpoints import PROJECT, env, wait_until  # noqa: F401  (fixture)
from tests.test_chat_service_unattended import _create

FIRST = "ajustar o menu lateral"


class Reader:
    def __init__(self, names=TranscriptNames()):
        self.names = names
        self.calls = []

    def __call__(self, session_id, config_dir):
        self.calls.append(session_id)
        if isinstance(self.names, Exception):
            raise self.names
        return self.names


@pytest.fixture
def reader(env):
    service = env.main.chat_service
    service.transcript_reader = Reader()
    service.title_delays = (0.01,)
    return service.transcript_reader


def _call(env, fn, *args):
    return env.client.portal.call(fn, *args)


def _send(env, key, text):
    _call(env, env.main.chat_service.send, key, text)


def _name(env, key):
    return env.sql("SELECT display_name FROM sessions WHERE session_key = ?", (key,))[0][0]


def _idle(env):
    wait_until(lambda: not env.main.chat_service._naming_tasks)


def _accepted(env, key, text):
    wait_until(lambda: any(e["kind"] == "message.user" and e["payload"]["text"] == text
                           for e in env.events(key)["events"]))


def test_a_chat_created_with_a_message_is_listed_with_its_name(env, reader):
    key = env.create(first_message=f"/orquestrador {FIRST}")

    assert env.session(key)["display_name"] == FIRST


def test_an_empty_chat_is_named_by_its_first_message(env, reader):
    key = env.create()
    assert not _name(env, key)

    _send(env, key, FIRST)

    assert _name(env, key) == FIRST


def test_a_bare_command_names_nothing_and_the_next_text_does(env, reader):
    key = env.create()
    _send(env, key, "/compact")
    assert not _name(env, key)

    _send(env, key, FIRST)

    assert _name(env, key) == FIRST


def test_an_old_unnamed_chat_takes_the_name_of_its_first_message(env, reader):
    key = env.create()
    _send(env, key, FIRST)
    _idle(env)
    _call(env, env.main.store.rename, key, "")

    _send(env, key, "ok")

    assert _name(env, key) == FIRST


def test_a_rename_of_the_person_stays(env, reader):
    key = env.create()
    _call(env, env.main.store.rename, key, "Meu nome")

    _send(env, key, FIRST)
    _idle(env)

    assert _name(env, key) == "Meu nome" and reader.calls == []


def test_the_title_of_the_cli_replaces_the_clip(env, reader):
    reader.names = TranscriptNames("Ajuste do menu")
    key = env.create(first_message=FIRST)

    wait_until(lambda: _name(env, key) == "Ajuste do menu")


def test_a_rename_during_the_wait_for_the_title_wins(env, reader):
    reader.names = TranscriptNames("Ajuste do menu")
    env.main.chat_service.title_delays = (0.5,)
    key = env.create()
    _send(env, key, FIRST)
    assert _name(env, key) == FIRST

    _call(env, env.main.store.rename, key, "Meu nome")
    _idle(env)

    assert reader.calls and _name(env, key) == "Meu nome"


def test_without_a_title_the_clip_stays(env, reader):
    key = env.create()
    _send(env, key, FIRST)
    _idle(env)

    assert reader.calls and _name(env, key) == FIRST


def test_a_message_with_a_command_never_waits_for_a_title(env, reader):
    reader.names = TranscriptNames("Another")
    key = env.create()

    _send(env, key, f"/orquestrador {FIRST}")
    _idle(env)

    assert reader.calls == [] and _name(env, key) == FIRST


def test_a_failing_name_write_never_fails_the_message(env, reader, monkeypatch):
    key = env.create()
    monkeypatch.setattr(env.main.store, "rename_if", AsyncMock(side_effect=RuntimeError("locked")))

    _send(env, key, FIRST)

    _accepted(env, key, FIRST)


def test_a_failing_reader_keeps_the_clip(env, reader):
    reader.names = RuntimeError("unreadable")
    key = env.create()

    _send(env, key, FIRST)
    _idle(env)

    _accepted(env, key, FIRST)
    assert _name(env, key) == FIRST


def test_shutdown_cancels_the_waiting_titles(env, reader):
    env.main.chat_service.title_delays = (60,)
    key = env.create()
    _send(env, key, FIRST)

    _call(env, env.main.chat_service.stop_naming)

    assert not env.main.chat_service._naming_tasks


@pytest.mark.parametrize("name", [None, "Task title"])
def test_a_person_continuing_an_automation_chat_never_renames_it(env, reader, name):
    key, observer = _create(env)
    wait_until(lambda: observer.settled)
    _call(env, env.main.chat_service.end_unattended, key, "run_finished")
    if name:
        _call(env, env.main.store.rename, key, name)

    _send(env, key, FIRST)

    assert _name(env, key) == name


def test_a_cancelled_name_write_still_commits(env):
    store = env.main.store
    key = env.create()

    async def cancel_midway():
        task = asyncio.ensure_future(store.rename_if(key, "Written"))
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        return store._conn.in_transaction

    assert _call(env, cancel_midway) is False
    assert _name(env, key) == "Written"


# -- the claude terminal ---------------------------------------------------------------------------------------

TERMINAL_KEY = f"{PROJECT}::claude"


@pytest.fixture
def terminal(env, reader):
    session_id = str(uuid.uuid4())
    _call(env, env.main.store.create_if_absent, TERMINAL_KEY, session_id, "pty")
    return session_id


def _stop(env, session_id, **body):
    assert env.client.post("/api/hooks/stop", json={"session_id": session_id, **body}).status_code == 200


def test_a_terminal_takes_the_title_and_the_push_carries_it(env, reader, terminal, monkeypatch):
    reader.names = TranscriptNames("Ajuste do menu", (FIRST,))
    seen = []

    async def push(key, kind):
        seen.append(await env.main.store.get_display_name(key))

    monkeypatch.setattr(env.main, "_dispatch_push_for_session", push)

    _stop(env, terminal)

    assert _name(env, TERMINAL_KEY) == "Ajuste do menu" and seen == ["Ajuste do menu"]


def test_a_terminal_without_a_title_takes_the_clip(env, reader, terminal):
    reader.names = TranscriptNames(None, ("/clear", FIRST))

    _stop(env, terminal)

    assert _name(env, TERMINAL_KEY) == FIRST


def test_a_terminal_is_named_while_background_work_still_runs(env, reader, terminal):
    reader.names = TranscriptNames("Ajuste do menu")

    _stop(env, terminal, background_tasks=[{"type": "shell", "status": "running"}])

    assert _name(env, TERMINAL_KEY) == "Ajuste do menu"


def test_a_terminal_that_has_a_name_keeps_it(env, reader, terminal):
    reader.names = TranscriptNames("Ajuste do menu")
    _call(env, env.main.store.rename, TERMINAL_KEY, "Meu nome")

    _stop(env, terminal)

    assert _name(env, TERMINAL_KEY) == "Meu nome" and reader.calls == []


def test_a_codex_turn_reads_no_transcript(env, reader, terminal):
    _stop(env, terminal, codex={"thread_id": "th", "turn_id": "t", "title_turn": False})

    assert reader.calls == []


def test_a_slow_reader_does_not_hold_the_hook(env, reader, terminal):
    release = threading.Event()
    env.main.chat_service.transcript_reader = lambda *args: release.wait(10) and TranscriptNames("Late")
    env.main.chat_service.terminal_read_timeout = 0.05
    try:
        started = time.monotonic()
        _stop(env, terminal)
        assert time.monotonic() - started < 3
    finally:
        release.set()
    assert not _name(env, TERMINAL_KEY)
