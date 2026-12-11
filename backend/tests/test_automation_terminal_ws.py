"""WS /ws/automation-terminal/{attempt_id} (contract C4, ADR-AUT-04): attach, busy, takeover with 4409, ready +
snapshot + live bytes, input and resize, exited, 4404, an internal error becomes an `error` frame. Never spawns."""
import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.automation.api import create_automation_router
from app.automation_pty_host import AutomationPtyHost
from app.pty_tee import OVERFLOW_MARKER
from tests.test_automation_pty_host import FakeProcess


class _NeverSpawns:
    def __call__(self, *args, **kwargs):
        raise AssertionError("the panel must never spawn a process")


@pytest.fixture
def panel():
    async def kill_tree(pid):
        return True

    host = AutomationPtyHost(process_factory=FakeProcess, kill_tree=kill_tree, identity_of=lambda pid: None)
    app = FastAPI()
    app.include_router(create_automation_router(service=None, host=host))
    with TestClient(app) as client:
        hosted = client.portal.call(lambda: host.spawn("a1", ["x"], "."))
        client.portal.call(hosted.tee.publish, b"before-")
        host._process_factory = _NeverSpawns()
        yield client, host, hosted


def _attach(ws, takeover=False, cols=100, rows=30):
    ws.send_text(json.dumps({"type": "attach", "takeover": takeover, "cols": cols, "rows": rows}))


def test_attach_gets_ready_then_the_snapshot_then_live_bytes_and_input_reaches_the_process(panel):
    client, host, hosted = panel
    with client.websocket_connect("/ws/automation-terminal/a1") as ws:
        _attach(ws)
        assert json.loads(ws.receive_text()) == {"type": "ready", "state": "running"}
        assert ws.receive_bytes() == b"before-"
        client.portal.call(hosted.tee.publish, b"live")
        assert ws.receive_bytes() == b"live"
        ws.send_bytes(b"typed")
        ws.send_text(json.dumps({"type": "resize", "cols": 90, "rows": 20}))
        ws.send_text(json.dumps({"type": "resize", "cols": "x", "rows": 20}))  # ignored
        client.portal.call(hosted.tee.publish, b"sync")  # a round trip: the frames above were handled
        assert ws.receive_bytes() == b"sync"
        assert hosted.proc.written == [b"typed"]
        assert hosted.proc.sizes == [(100, 30), (90, 20)]


def test_the_end_of_the_process_sends_exited_and_the_socket_stays_open_read_only(panel):
    client, host, hosted = panel
    with client.websocket_connect("/ws/automation-terminal/a1") as ws:
        _attach(ws)
        ws.receive_text()
        ws.receive_bytes()
        client.portal.call(hosted.proc.exit, 3)
        assert json.loads(ws.receive_text()) == {"type": "exited", "exit_code": 3}
        ws.send_bytes(b"ignored")
        client.portal.call(lambda: None)
        assert hosted.proc.written == []


def test_a_kill_sends_exited_to_the_panel(panel):
    client, host, hosted = panel
    with client.websocket_connect("/ws/automation-terminal/a1") as ws:
        _attach(ws)
        ws.receive_text()
        ws.receive_bytes()
        client.portal.call(host.kill, "a1")
        assert json.loads(ws.receive_text()) == {"type": "exited", "exit_code": None}


def test_a_panel_on_a_dead_attempt_gets_ready_exited_then_the_ring_then_exited(panel):
    client, host, hosted = panel
    client.portal.call(hosted.proc.exit, 0)
    with client.websocket_connect("/ws/automation-terminal/a1") as ws:
        _attach(ws)
        assert json.loads(ws.receive_text()) == {"type": "ready", "state": "exited", "exit_code": 0}
        assert ws.receive_bytes() == b"before-"
        assert json.loads(ws.receive_text()) == {"type": "exited", "exit_code": 0}


def test_a_second_panel_without_takeover_is_busy_and_with_takeover_closes_the_first_with_4409(panel):
    client, host, hosted = panel
    with client.websocket_connect("/ws/automation-terminal/a1") as first:
        _attach(first)
        first.receive_text()
        first.receive_bytes()
        with client.websocket_connect("/ws/automation-terminal/a1") as second:
            _attach(second)
            assert json.loads(second.receive_text()) == {"type": "busy"}
            _attach(second, takeover=True)
            assert json.loads(second.receive_text())["type"] == "ready"
            assert second.receive_bytes() == b"before-"
            with pytest.raises(WebSocketDisconnect) as closed:
                first.receive_bytes()
            assert closed.value.code == 4409
            client.portal.call(hosted.tee.publish, b"to-second")
            assert second.receive_bytes() == b"to-second"
            assert hosted.reader is not None


def test_an_unknown_attempt_is_closed_with_4404_and_nothing_is_spawned(panel):
    client, host, hosted = panel
    with client.websocket_connect("/ws/automation-terminal/missing") as ws:
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_text()
    assert closed.value.code == 4404
    assert host.get("missing") is None


def test_a_panel_that_falls_behind_gets_the_marker_and_is_closed_to_reconnect(panel):
    client, host, hosted = panel
    original = hosted.tee.subscribe
    hosted.tee.subscribe = lambda maxsize=2: original(maxsize=2)
    with client.websocket_connect("/ws/automation-terminal/a1") as ws:
        _attach(ws)
        ws.receive_text()
        ws.receive_bytes()

        def flood():
            for index in range(10):
                hosted.tee.publish(bytes([65 + index]))

        client.portal.call(flood)
        received = []
        with pytest.raises(WebSocketDisconnect) as closed:
            while True:
                received.append(ws.receive_bytes())
        assert received[-1] == OVERFLOW_MARKER
        assert closed.value.code == 1013


def test_an_internal_error_becomes_an_error_frame_and_a_normal_close(panel):
    client, host, hosted = panel

    def explode(*args, **kwargs):
        raise RuntimeError("boom")

    hosted.tee.subscribe = explode
    with client.websocket_connect("/ws/automation-terminal/a1") as ws:
        _attach(ws)
        assert json.loads(ws.receive_text()) == {"type": "error"}
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_text()
    assert closed.value.code == 1000
    assert hosted.reader is None  # released: the next panel can attach
