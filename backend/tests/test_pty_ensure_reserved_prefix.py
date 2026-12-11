"""D1.4 (ADR-AUT-04, contingency C18): the V2 never spawns on a key reserved to automation runs. The refusal is an
OSError, so the WebSocket answers `spawn_failed` and stays open (no reconnect storm) and `.../continue` and
`.../paste` answer their friendly status, never a 500."""
import asyncio
import json
from unittest.mock import patch

import pytest

from app.automation_pty_host import ReservedSessionKeyError
from tests.registry_helpers import make_client

KEY = "automation:abc123"


@pytest.fixture
def booted(tmp_path):
    with make_client(tmp_path, env_extra={"AUTOMATION_MAX_CONCURRENT": "3"}) as (client, main_mod):
        yield client, main_mod


def test_ensure_pty_refuses_the_reserved_key_before_anything_else(booted):
    _client, main_mod = booted
    with patch.object(main_mod.pty_manager, "spawn", side_effect=AssertionError("never spawns")):
        with pytest.raises(ReservedSessionKeyError):
            asyncio.run(main_mod._ensure_pty(KEY, "automation:abc123", None))
    assert main_mod.pty_manager.get(KEY) is None


def test_the_v2_websocket_reports_spawn_failed_and_keeps_the_socket_open(booted):
    client, main_mod = booted
    with patch.object(main_mod.pty_manager, "spawn", side_effect=AssertionError("never spawns")):
        with client.websocket_connect(f"/ws/pty/{KEY}") as ws:
            ws.send_text(json.dumps({"type": "init", "project_id": "automation:abc123", "cols": 80, "rows": 24}))
            frame = json.loads(ws.receive_text())
            assert frame["type"] == "spawn_failed" and frame["session_key"] == KEY
            ws.send_text("still open")  # the handler idles instead of closing: no storm
    assert main_mod.pty_manager.get(KEY) is None


@pytest.mark.parametrize("path, body", [("continue", None), ("paste", {"text": "x"})])
def test_continue_and_paste_answer_a_friendly_status_and_never_a_500(booted, path, body):
    client, main_mod = booted
    with patch.object(main_mod.pty_manager, "spawn", side_effect=AssertionError("never spawns")):
        response = client.post(f"/api/sessions/{KEY}/{path}", json=body) if body else client.post(f"/api/sessions/{KEY}/{path}")
    assert response.status_code == 200
    assert response.json()["status"] == "provisioning_failed"
    assert main_mod.pty_manager.get(KEY) is None


def test_an_ordinary_key_is_not_reserved(booted):
    _client, main_mod = booted
    assert not main_mod.is_reserved_automation_key("meu-projeto::claude")
