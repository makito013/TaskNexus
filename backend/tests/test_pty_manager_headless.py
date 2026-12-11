"""PTYProcess(headless=True) (ADR-AUT-04, C6): the output goes to the tee only, the exit code is read before close()
and `on_exit` runs once. headless=False keeps the V2 byte path exactly as it was."""
import asyncio
import os
import sys
import tempfile
from unittest.mock import patch

import pytest
import pytest_asyncio

from app.pty_manager import PTYProcess, _PENDING_REAPS

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="ConPTY exit status (Windows)")


@pytest_asyncio.fixture(autouse=True)
async def _drain_pending_reaps():
    yield
    pending = [t for t in _PENDING_REAPS if not t.done()]
    if pending:
        await asyncio.gather(*pending, return_exceptions=True)


class _FakePty:
    def __init__(self, status=0, raises=False):
        self._status = status
        self._raises = raises

    def get_exitstatus(self):
        if self._raises:
            raise RuntimeError("no status")
        return self._status

    def isalive(self):
        return False


class _FakeWinpty:
    """Stands in for the pywinpty process. Its isalive() fails the test: it mutates `closed` (see pty_manager)."""

    def __init__(self, pty):
        self.pty = pty
        self.pid = 4242
        self.closed_with = []

    def isalive(self):
        raise AssertionError("isalive() must never be called")

    def close(self, force=False):
        self.closed_with.append(force)


def _process(**kwargs) -> PTYProcess:
    with patch.object(PTYProcess, "_spawn", lambda self: None):
        return PTYProcess(["x"], cwd=tempfile.gettempdir(), **kwargs)


@pytest.mark.asyncio
async def test_headless_output_goes_to_the_tee_and_never_to_the_queue_or_the_scrollback():
    proc = _process(headless=True)
    sub = proc.tee.subscribe()
    proc._deliver(b"one")
    proc._deliver(b"two")
    assert proc.queue.empty()
    assert proc.snapshot() == b""
    assert [sub.queue.get_nowait(), sub.queue.get_nowait()] == [b"one", b"two"]
    assert proc.tee.subscribe().snapshot == b"onetwo"


@pytest.mark.asyncio
async def test_not_headless_delivers_exactly_like_before_queue_and_scrollback():
    proc = _process()
    assert proc.tee is None
    proc._deliver(b"one")
    proc._deliver(b"two")
    assert [proc.queue.get_nowait(), proc.queue.get_nowait()] == [b"one", b"two"]
    assert proc.snapshot() == b"onetwo"
    before = proc.last_activity
    await asyncio.sleep(0.01)
    proc._deliver(b"x")
    assert proc.last_activity > before


@windows_only
@pytest.mark.asyncio
async def test_eof_reads_the_exit_code_before_close_and_calls_on_exit_once():
    calls = []
    proc = _process(headless=True, on_exit=calls.append)
    fake = _FakeWinpty(_FakePty(status=3))
    proc._winpty_proc = fake
    proc._handle_eof()
    proc._handle_eof()  # a second EOF report does not call on_exit again
    assert calls == [3]
    assert proc.exit_code == 3
    assert fake.closed_with == [True]
    assert proc.queue.empty()  # headless: no b"" sentinel either


@windows_only
@pytest.mark.asyncio
async def test_an_exit_status_that_cannot_be_read_is_none():
    calls = []
    proc = _process(headless=True, on_exit=calls.append)
    proc._winpty_proc = _FakeWinpty(_FakePty(raises=True))
    proc._handle_eof()
    assert calls == [None]
    assert proc.exit_code is None


@windows_only
@pytest.mark.asyncio
async def test_not_headless_eof_still_puts_the_sentinel():
    proc = _process()
    proc._winpty_proc = _FakeWinpty(_FakePty(status=0))
    proc._handle_eof()
    assert proc.queue.get_nowait() == b""
    assert proc.exit_code == 0


@pytest.mark.asyncio
async def test_terminate_of_a_headless_process_leaves_the_queue_empty():
    proc = _process(headless=True)
    proc.terminate()
    assert proc.queue.empty()


@pytest.mark.asyncio
async def test_literal_env_is_merged_after_the_expansion_and_never_expanded(monkeypatch):
    monkeypatch.setenv("TN_SECRET_FOR_TEST", "leaked")
    captured = {}

    def fake_spawn(argv, cwd=None, env=None, dimensions=None):
        captured.update(env)
        raise OSError("stop here")

    proc_cls = "app.pty_manager._DrainingPtyProcess" if sys.platform == "win32" else None
    if proc_cls is None:
        pytest.skip("the Windows spawn path is the one automations use")
    with patch(f"{proc_cls}.spawn", side_effect=fake_spawn):
        with pytest.raises(OSError):
            PTYProcess(
                ["x"], cwd=tempfile.gettempdir(), headless=True,
                extra_env={"AGENT_HOME": "%TN_SECRET_FOR_TEST%"},
                literal_env={"TN_CARD_TITLE": "%TN_SECRET_FOR_TEST% $HOME %PATH%", "AGENT_HOME": "literal wins"},
            )
    assert captured["TN_CARD_TITLE"] == "%TN_SECRET_FOR_TEST% $HOME %PATH%"
    assert captured["AGENT_HOME"] == "literal wins"


@windows_only
@pytest.mark.asyncio
async def test_extra_env_alone_is_still_expanded_like_before(monkeypatch):
    monkeypatch.setenv("TN_SECRET_FOR_TEST", "expanded")
    captured = {}

    def fake_spawn(argv, cwd=None, env=None, dimensions=None):
        captured.update(env)
        raise OSError("stop here")

    with patch("app.pty_manager._DrainingPtyProcess.spawn", side_effect=fake_spawn):
        with pytest.raises(OSError):
            PTYProcess(["x"], cwd=tempfile.gettempdir(), extra_env={"AGENT_HOME": "%TN_SECRET_FOR_TEST%"})
    assert captured["AGENT_HOME"] == "expanded"


@windows_only
@pytest.mark.asyncio
async def test_a_real_headless_process_reports_its_exit_code_and_its_output():
    exited = asyncio.Event()
    codes = []

    def on_exit(code):
        codes.append(code)
        exited.set()

    proc = PTYProcess(
        [os.path.join(os.environ["SystemRoot"], "System32", "cmd.exe"), "/c", "echo headless-ok& exit 3"],
        cwd=tempfile.gettempdir(), headless=True, on_exit=on_exit,
    )
    try:
        await asyncio.wait_for(exited.wait(), 15)
    finally:
        proc.terminate()
    assert codes == [3]
    assert b"headless-ok" in proc.tee.tail(65536)
    assert proc.queue.empty()
