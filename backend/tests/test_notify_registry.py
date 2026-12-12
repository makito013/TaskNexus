"""The `notify` of a codex automation (ADR-AUT-05, C7), with the events codex 0.153.2 really sent (the Phase A fixture)
turned into the block the adapter posts: the title turn never pins, the real turn pins its thread only with the hash of
the prompt sent, a wrong hash is a `prompt_echo_mismatch`, a pinned attempt only hears its own thread, an unknown token
changes nothing and the route always answers 200."""
import json
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.automation.api import create_automation_router
from app.automation.notify_registry import NotifyRegistry, prompt_sha256
from app.codex_notify_adapter import _codex_block

FIXTURE = Path(__file__).parent / "fixtures" / "codex_notify" / "notify.jsonl"


def _events():
    return [json.loads(line) for line in FIXTURE.read_text(encoding="utf-8").splitlines() if line.strip()]


def _block(event):
    return _codex_block(event)


@pytest.fixture
def events():
    rows = _events()
    real = rows[2]  # the first real turn with a thread id
    title = rows[3]  # a title turn
    second = rows[4]  # the second turn of the same thread as `real` (2 input messages)
    assert len(real["input-messages"]) == 1 and real["thread-id"] == second["thread-id"]
    return real, title, second


def _register(registry, prompt):
    ends = []
    entry = registry.register("attempt-1", prompt_sha256(prompt), ends.append)
    return entry, ends


def test_the_title_turn_never_pins_and_the_real_turn_pins_its_thread(events):
    real, title, _ = events
    registry = NotifyRegistry()
    entry, ends = _register(registry, real["input-messages"][0])

    assert registry.deliver(entry.token, _block(title)) == "title"
    assert ends == [] and entry.thread_id is None and entry.prompt_echo_ok is None
    assert registry.deliver(entry.token, _block(real)) == "turn_end"
    assert ends == [real["thread-id"]]
    assert entry.thread_id == real["thread-id"] and entry.prompt_echo_ok is True


def test_a_hash_that_is_not_the_prompt_sent_is_a_mismatch_and_pins_nothing(events):
    real, _, _ = events
    registry = NotifyRegistry()
    entry, ends = _register(registry, "a different prompt")

    assert registry.deliver(entry.token, _block(real)) == "mismatch"
    assert ends == [] and entry.thread_id is None and entry.prompt_echo_ok is False


def test_the_first_turn_needs_a_single_input_message(events):
    real, _, second = events
    registry = NotifyRegistry()
    entry, ends = _register(registry, second["input-messages"][-1])

    # Same hash as the last message, but two input messages: not the first turn of this run.
    assert registry.deliver(entry.token, _block(second)) == "mismatch"
    assert ends == []


def test_once_pinned_only_the_same_thread_counts(events):
    real, title, second = events
    registry = NotifyRegistry()
    entry, ends = _register(registry, real["input-messages"][0])
    registry.deliver(entry.token, _block(real))

    other = dict(second, **{"thread-id": "another-thread"})
    assert registry.deliver(entry.token, _block(other)) == "other_thread"
    assert registry.deliver(entry.token, _block(title)) == "title"
    assert registry.deliver(entry.token, _block(second)) == "turn_end"
    assert ends == [real["thread-id"], real["thread-id"]]


def test_second_turn_same_thread_is_delivered(events):
    """Phase D (CA24): the custom step of "Ao finalizar" is a second turn of the pinned thread, and its `notify` (two
    input messages, so never a first turn) ends it like the first one did."""
    real, _, second = events
    registry = NotifyRegistry()
    entry, ends = _register(registry, real["input-messages"][0])

    assert registry.deliver(entry.token, _block(real)) == "turn_end"
    assert registry.deliver(entry.token, _block(second)) == "turn_end"
    assert ends == [real["thread-id"], second["thread-id"]] and entry.thread_id == real["thread-id"]


@pytest.mark.parametrize("token", [None, "", 42, "not-a-token"])
def test_an_unknown_token_changes_nothing(events, token):
    real, _, _ = events
    registry = NotifyRegistry()
    entry, ends = _register(registry, real["input-messages"][0])

    assert registry.deliver(token, _block(real)) == "unknown_token"
    assert ends == [] and entry.prompt_echo_ok is None


def test_an_event_without_the_codex_block_changes_nothing():
    registry = NotifyRegistry()
    entry, ends = _register(registry, "x")

    assert registry.deliver(entry.token, None) == "no_block"
    assert ends == []


def test_an_unregistered_attempt_hears_nothing(events):
    real, _, _ = events
    registry = NotifyRegistry()
    entry, ends = _register(registry, real["input-messages"][0])
    registry.unregister(entry)

    assert registry.deliver(entry.token, _block(real)) == "unknown_token"
    assert ends == []


def test_every_token_is_random_and_long():
    registry = NotifyRegistry()
    tokens = {registry.register(f"a{i}", "h", lambda _t: None).token for i in range(50)}

    assert len(tokens) == 50 and all(len(token) >= 43 for token in tokens)


# -- the route --------------------------------------------------------------------------------------------------


@pytest.fixture
def route():
    registry = NotifyRegistry()
    app = FastAPI()
    app.include_router(create_automation_router(service=None, notify_registry=registry))
    with TestClient(app) as client:
        yield client, registry


def test_the_route_delivers_the_adapter_body_and_answers_200(route, events):
    client, registry = route
    real, _, _ = events
    entry, ends = _register(registry, real["input-messages"][0])

    # The adapter posts the token where the V2 has its session id (C7: same adapter, same body shape).
    response = client.post("/api/hooks/automation-notify", json={"session_id": entry.token, "codex": _block(real)})

    assert response.status_code == 200 and response.json() == {"status": "ok"}
    assert ends == [real["thread-id"]]


@pytest.mark.parametrize("body", [
    b"not json", b"[]", b"null", json.dumps({"session_id": "wrong"}).encode(),
    json.dumps({"token": "wrong", "codex": {"title_turn": False}}).encode(),
])
def test_the_route_always_answers_200_and_a_bad_body_or_token_has_no_effect(route, events, body):
    client, registry = route
    real, _, _ = events
    entry, ends = _register(registry, real["input-messages"][0])

    response = client.post("/api/hooks/automation-notify", content=body, headers={"Content-Type": "application/json"})

    assert response.status_code == 200 and response.json() == {"status": "ok"}
    assert ends == [] and entry.prompt_echo_ok is None


def test_a_failure_inside_the_registry_still_answers_200(route):
    client, registry = route

    def boom(*args):
        raise RuntimeError("boom")

    registry.deliver = boom
    response = client.post("/api/hooks/automation-notify", json={"session_id": "x", "codex": {}})

    assert response.status_code == 200
