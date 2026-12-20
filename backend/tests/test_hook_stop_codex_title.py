"""POST /api/hooks/stop with the `codex` block the notify adapter now sends:
the internal title-generation turn never marks attention, and only the first
non-title thread of a session_key counts (C6: the pin dies with the process)."""

import sys
import time
import uuid as uuid_mod
from unittest.mock import patch

import pytest


@pytest.fixture
def client(tmp_path):
    (tmp_path / "meu-projeto" / ".claude").mkdir(parents=True)
    with patch.dict("os.environ", {
        "PROJECTS_ROOT": str(tmp_path),
        "SESSIONS_DB": str(tmp_path / "sessions.db"),
        "CLAUDE_CONFIG_PATH": str(tmp_path / "claude.json"),
        "CLEANUP_DELAY": "0.1",
    }):
        import importlib
        from fastapi.testclient import TestClient
        import app.main as main_mod
        importlib.reload(main_mod)
        from app.main import app
        with TestClient(app) as c:
            c.main_mod = main_mod
            yield c


def _register(client, session_key):
    fixed = uuid_mod.uuid4()
    fake_cmd = [sys.executable, "-c", "import time; time.sleep(10)"]
    with patch("app.main._build_pty_cmd", return_value=fake_cmd):
        with patch("app.main.uuid.uuid4", return_value=fixed):
            with client.websocket_connect(f"/ws/pty/{session_key}") as ws:
                ws.send_json({"type": "init", "project_id": "meu-projeto",
                              "agent_id": None, "cols": 80, "rows": 24})
                time.sleep(0.2)
    return str(fixed)


def _codex(thread_id, title_turn=False, turn_id="t"):
    return {"thread_id": thread_id, "turn_id": turn_id, "input_count": 1,
            "last_input_sha256": "0" * 64, "title_turn": title_turn}


def _attention(client, key):
    return client.get("/api/sessions/persisted").json()[key]["needs_attention"]


def _stop(client, session_id, codex=None):
    body = {"session_id": session_id}
    if codex is not None:
        body["codex"] = codex
    assert client.post("/api/hooks/stop", json=body).status_code == 200


def test_title_turn_marks_no_attention_and_sends_no_push(client):
    sid = _register(client, "ct-title")
    with patch.object(client.main_mod, "_dispatch_push_for_session") as push:
        _stop(client, sid, _codex("th-title", title_turn=True))
        push.assert_not_called()
    assert _attention(client, "ct-title") is False


def test_real_turn_marks_attention_and_dispatches_push(client):
    sid = _register(client, "ct-real")
    with patch.object(client.main_mod, "_dispatch_push_for_session") as push:
        _stop(client, sid, _codex("th-real"))
        push.assert_awaited_once_with("ct-real", "finished")
    assert _attention(client, "ct-real") is True


def test_second_turn_of_the_same_thread_marks_attention_again(client):
    sid = _register(client, "ct-second")
    _stop(client, sid, _codex("th-1", turn_id="a"))
    client.post("/api/sessions/ct-second/ack")
    assert _attention(client, "ct-second") is False
    _stop(client, sid, _codex("th-1", turn_id="b"))
    assert _attention(client, "ct-second") is True


def test_other_thread_after_the_pin_is_ignored(client):
    sid = _register(client, "ct-other")
    _stop(client, sid, _codex("th-user"))
    client.post("/api/sessions/ct-other/ack")
    _stop(client, sid, _codex("th-stranger"))
    assert _attention(client, "ct-other") is False
    assert client.main_mod._codex_pinned_threads["ct-other"] == "th-user"


def test_title_turn_before_the_real_turn_does_not_pin_its_thread(client):
    sid = _register(client, "ct-order")
    _stop(client, sid, _codex("th-title", title_turn=True))
    _stop(client, sid, _codex("th-user"))
    assert _attention(client, "ct-order") is True
    assert client.main_mod._codex_pinned_threads["ct-order"] == "th-user"


def test_body_without_codex_block_is_unchanged(client):
    sid = _register(client, "ct-claude")
    _stop(client, sid)
    assert _attention(client, "ct-claude") is True
    assert "ct-claude" not in client.main_mod._codex_pinned_threads


def test_notify_without_thread_id_marks_attention_and_pins_nothing(client):
    sid = _register(client, "ct-nothread")
    _stop(client, sid, _codex(None))
    assert _attention(client, "ct-nothread") is True
    assert "ct-nothread" not in client.main_mod._codex_pinned_threads


def test_reset_clears_the_pin_so_a_new_thread_marks_attention(client):
    """C6: pin A, reset the conversation, a notify of thread B marks attention."""
    sid = _register(client, "ct-reset")
    _stop(client, sid, _codex("th-A"))
    assert client.main_mod._codex_pinned_threads["ct-reset"] == "th-A"
    assert client.post("/api/sessions/ct-reset/reset").status_code == 200
    assert "ct-reset" not in client.main_mod._codex_pinned_threads
    sid_b = _register(client, "ct-reset")
    client.post("/api/sessions/ct-reset/ack")
    _stop(client, sid_b, _codex("th-B"))
    assert _attention(client, "ct-reset") is True
    assert client.main_mod._codex_pinned_threads["ct-reset"] == "th-B"


def test_terminate_clears_the_pin(client):
    sid = _register(client, "ct-term")
    _stop(client, sid, _codex("th-A"))
    assert client.post("/api/sessions/ct-term/terminate").status_code == 200
    assert "ct-term" not in client.main_mod._codex_pinned_threads


def test_a_fresh_spawn_clears_the_pin(client):
    _register(client, "ct-spawn")
    time.sleep(0.4)  # the grace-period cleanup (CLEANUP_DELAY=0.1) ends the first PTY
    assert client.main_mod.pty_manager.get("ct-spawn") is None
    client.main_mod._codex_pinned_threads["ct-spawn"] = "th-A"
    _register(client, "ct-spawn")  # spawned=True for the same key
    assert "ct-spawn" not in client.main_mod._codex_pinned_threads
