"""Contract between the codex notify adapter and POST /api/hooks/stop.

The body comes from the adapter's own builder (`_request_body` + `_codex_block`)
and goes to the real route: renaming a key on either side breaks this file.
"""

import importlib.util
import json
import os

import pytest

from tests.test_hook_stop_codex_title import _attention, _register, client  # noqa: F401  (fixture)

ADAPTER_PATH = os.path.join(
    os.path.dirname(os.path.dirname(__file__)), "app", "codex_notify_adapter.py"
)
NOTIFY_FIXTURE = os.path.join(os.path.dirname(__file__), "fixtures", "codex_notify", "notify.jsonl")


@pytest.fixture(scope="module")
def adapter():
    spec = importlib.util.spec_from_file_location("codex_notify_adapter_contract", ADAPTER_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _payloads():
    with open(NOTIFY_FIXTURE, encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def _title_payload(adapter):
    return next(p for p in _payloads()
                if p.get("thread-id") and p["input-messages"][-1].startswith(adapter.CODEX_TITLE_PROMPT_PREFIX))


def _real_payload(adapter):
    return next(p for p in _payloads()
                if p.get("thread-id") and len(p["input-messages"]) == 1
                and not p["input-messages"][-1].startswith(adapter.CODEX_TITLE_PROMPT_PREFIX))


def _send(client, adapter, session_id, payload):
    body = adapter._request_body(session_id, adapter._safe_codex_block(payload))
    assert client.post("/api/hooks/stop", json=body).status_code == 200


def test_adapter_title_body_is_ignored_by_hook_stop(client, adapter):
    sid = _register(client, "contract-title")
    _send(client, adapter, sid, _title_payload(adapter))
    assert _attention(client, "contract-title") is False
    assert "contract-title" not in client.main_mod._codex_pinned_threads


def test_adapter_real_turn_body_marks_attention_and_pins_its_thread(client, adapter):
    sid = _register(client, "contract-real")
    payload = _real_payload(adapter)
    _send(client, adapter, sid, payload)
    assert _attention(client, "contract-real") is True
    assert client.main_mod._codex_pinned_threads["contract-real"] == payload["thread-id"]


def test_adapter_body_without_payload_is_the_plain_stop(client, adapter):
    sid = _register(client, "contract-plain")
    _send(client, adapter, sid, {})
    assert _attention(client, "contract-plain") is True
    assert "contract-plain" not in client.main_mod._codex_pinned_threads
