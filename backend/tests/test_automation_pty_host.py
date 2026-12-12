"""AutomationPtyHost (ADR-AUT-04, C6, contingencies C16/C17): reserved key, kill of the tree before the handles,
end of the tee on kill, retention of a dead session, one reader at a time, a 16 KB output tail."""
import asyncio
import os
import sys
import tempfile

import pytest

from app.automation_pty_host import (
    AUTOMATION_KEY_PREFIX, OUTPUT_TAIL_BYTES, AutomationPtyHost, ReservedSessionKeyError, is_reserved_key,
    retention_seconds_from_env,
)
from app.pty_tee import PtyTee


class FakeProcess:
    """A headless PTYProcess without a process: the test drives its output and its end."""

    instances: list = []

    def __init__(self, argv, *, cwd, cols, rows, extra_env, literal_env, headless, on_exit):
        assert headless is True
        self.argv = argv
        argv[0] = "rewritten-by-pywinpty"  # what PtyProcess.spawn does to the list it gets
        self.cwd = cwd
        self.extra_env = extra_env
        self.literal_env = literal_env
        self.on_exit = on_exit
        self.tee = PtyTee()
        self.terminated = 0
        self.written = []
        self.sizes = []
        self._winpty_proc = self.proc = type("Handle", (), {"pid": 4321})()
        FakeProcess.instances.append(self)

    def exit(self, code):
        self.on_exit(code)

    def terminate(self):
        self.terminated += 1

    async def write(self, data):
        self.written.append(data)

    def resize(self, cols, rows):
        self.sizes.append((cols, rows))


def _host(events=None, **kwargs):
    events = events if events is not None else []

    async def kill_tree(pid):
        events.append(("kill_tree", pid))
        return True

    return AutomationPtyHost(
        process_factory=FakeProcess, kill_tree=kill_tree, identity_of=lambda pid: None, **kwargs,
    ), events


@pytest.mark.asyncio
async def test_spawn_uses_the_reserved_key_and_a_copy_of_the_argv():
    host, _ = _host()
    argv = ["C:/node.exe", "codex.js", "--", "prompt"]
    hosted = host.spawn("a1", argv, tempfile.gettempdir(), env={"CODEX_HOME": "x"}, literal_env={"TN_RUN_ID": "r"})
    assert hosted.key == f"{AUTOMATION_KEY_PREFIX}a1"
    assert is_reserved_key(hosted.key)
    assert argv[0] == "C:/node.exe"  # contingency C17: the caller's list is never rewritten
    assert hosted.proc.extra_env == {"CODEX_HOME": "x"}
    assert hosted.proc.literal_env == {"TN_RUN_ID": "r"}
    assert hosted.pid == 4321 and hosted.alive
    with pytest.raises(ValueError):
        host.spawn("a1", argv, tempfile.gettempdir())


def test_the_reserved_key_error_is_an_oserror():
    assert issubclass(ReservedSessionKeyError, OSError)
    assert not is_reserved_key("project::agent")


@pytest.mark.asyncio
async def test_a_natural_exit_closes_the_tee_with_the_code_and_marks_the_end():
    host, _ = _host()
    hosted = host.spawn("a1", ["x"], tempfile.gettempdir())
    sub = hosted.tee.subscribe()
    hosted.tee.publish(b"out")
    hosted.proc.exit(3)
    assert hosted.exited.is_set() and hosted.exit_code == 3
    assert [sub.queue.get_nowait(), sub.queue.get_nowait()] == [b"out", None]


@pytest.mark.asyncio
async def test_kill_kills_the_tree_before_releasing_the_handles_and_ends_the_tee_itself():
    events = []
    host, _ = _host(events)
    hosted = host.spawn("a1", ["x"], tempfile.gettempdir())
    original_terminate = hosted.proc.terminate

    def terminate():
        events.append(("terminate",))
        original_terminate()

    hosted.proc.terminate = terminate
    sub = hosted.tee.subscribe()
    await host.kill("a1")
    assert events == [("kill_tree", 4321), ("terminate",)]
    assert hosted.exited.is_set() and hosted.exit_code is None
    assert sub.queue.get_nowait() is None  # contingency C16: the reader hears the end
    await host.kill("a1")  # idempotent
    assert events == [("kill_tree", 4321), ("terminate",)]
    hosted.proc.exit(0)  # an EOF that races the kill is not a natural exit
    assert hosted.exit_code is None


@pytest.mark.asyncio
async def test_a_second_kill_while_the_first_runs_waits_for_it():
    release = asyncio.Event()
    calls = []

    async def slow_kill_tree(pid):
        calls.append(pid)
        await release.wait()

    host = AutomationPtyHost(process_factory=FakeProcess, kill_tree=slow_kill_tree, identity_of=lambda pid: None)
    hosted = host.spawn("a1", ["x"], tempfile.gettempdir())
    first = asyncio.ensure_future(host.kill("a1"))
    await asyncio.sleep(0)
    second = asyncio.ensure_future(host.kill("a1"))
    await asyncio.sleep(0.01)
    assert not second.done()
    release.set()
    await asyncio.gather(first, second)
    assert calls == [4321] and hosted.exited.is_set()


@pytest.mark.asyncio
async def test_kill_still_releases_the_terminal_when_taskkill_fails():
    async def failing(pid):
        raise RuntimeError("taskkill exploded")

    host = AutomationPtyHost(process_factory=FakeProcess, kill_tree=failing, identity_of=lambda pid: None)
    hosted = host.spawn("a1", ["x"], tempfile.gettempdir())
    await host.kill("a1")
    assert hosted.proc.terminated == 1 and hosted.exited.is_set()


@pytest.mark.asyncio
@pytest.mark.parametrize("first", ["false", "raises"])
async def test_kill_fallback_uses_kill_tree_async(first):
    """ADR-AUT-19: when the first taskkill fails, the second try is the async one again (off the loop), before the
    handles are released; `terminate()` (whose own taskkill would run on the loop) only comes after both."""
    events = []

    async def kill_tree(pid):
        events.append(("kill_tree", pid))
        if len(events) == 1:
            if first == "raises":
                raise RuntimeError("taskkill could not run")
            return False
        return True

    host = AutomationPtyHost(process_factory=FakeProcess, kill_tree=kill_tree, identity_of=lambda pid: None)
    hosted = host.spawn("a1", ["x"], tempfile.gettempdir())
    hosted.proc.terminate = lambda: events.append(("terminate",))

    await host.kill("a1")

    assert events == [("kill_tree", 4321), ("kill_tree", 4321), ("terminate",)]
    assert hosted.exited.is_set()


@pytest.mark.asyncio
async def test_a_kill_that_works_the_first_time_has_no_fallback():
    events = []
    host, _ = _host(events)
    hosted = host.spawn("a1", ["x"], tempfile.gettempdir())

    await host.kill("a1")

    assert events == [("kill_tree", 4321)] and hosted.proc.terminated == 1


@pytest.mark.asyncio
async def test_a_dead_session_is_kept_for_the_retention_and_then_dropped():
    host, _ = _host(retention_seconds=0.05)
    hosted = host.spawn("a1", ["x"], tempfile.gettempdir())
    hosted.proc.exit(0)
    assert host.get("a1") is hosted
    await asyncio.sleep(0.1)
    assert host.get("a1") is None
    assert host.output_tail("a1") is None


@pytest.mark.asyncio
async def test_a_live_session_is_never_dropped_by_the_retention():
    host, _ = _host(retention_seconds=0.01)
    hosted = host.spawn("a1", ["x"], tempfile.gettempdir())
    await asyncio.sleep(0.05)
    assert host.get("a1") is hosted and hosted.alive


@pytest.mark.asyncio
async def test_output_tail_is_the_last_16_kb_decoded_with_replacement():
    host, _ = _host()
    hosted = host.spawn("a1", ["x"], tempfile.gettempdir())
    hosted.tee.publish(b"A" * 40_000)
    hosted.tee.publish("é".encode("utf-8") * 10)
    tail = host.output_tail("a1")
    assert len(tail.encode("utf-8")) <= OUTPUT_TAIL_BYTES
    assert tail.endswith("é" * 10)
    hosted.tee.publish(b"\xff")
    assert host.output_tail("a1").endswith("\ufffd")


@pytest.mark.asyncio
async def test_one_reader_at_a_time_and_takeover_returns_the_previous_one():
    host, _ = _host()
    hosted = host.spawn("a1", ["x"], tempfile.gettempdir())
    first, second = object(), object()
    assert host.claim_reader(hosted, first, takeover=False) == (True, None)
    assert host.claim_reader(hosted, second, takeover=False) == (False, None)
    assert host.claim_reader(hosted, second, takeover=True) == (True, first)
    host.release_reader(hosted, first)  # a stale release does not free the new reader
    assert hosted.reader is second
    host.release_reader(hosted, second)
    assert hosted.reader is None


@pytest.mark.asyncio
async def test_write_and_resize_reach_only_a_live_process():
    host, _ = _host()
    hosted = host.spawn("a1", ["x"], tempfile.gettempdir())
    await hosted.write(b"y")
    hosted.resize(100, 30)
    hosted.proc.exit(0)
    await hosted.write(b"z")
    hosted.resize(90, 20)
    assert hosted.proc.written == [b"y"] and hosted.proc.sizes == [(100, 30)]


@pytest.mark.asyncio
async def test_shutdown_kills_every_live_tree_and_forgets_the_sessions():
    events = []
    host, _ = _host(events)
    host.spawn("a1", ["x"], tempfile.gettempdir())
    dead = host.spawn("a2", ["x"], tempfile.gettempdir())
    dead.proc.exit(0)
    await host.shutdown()
    assert events == [("kill_tree", 4321)]
    assert host.get("a1") is None and host.get("a2") is None


def test_the_host_never_imports_the_conversation_store():
    import app.automation_pty_host as module

    source = open(module.__file__, encoding="utf-8").read()
    assert "ConversationStore" not in source.replace("no row in the `ConversationStore`", "")
    assert "pty_manager." not in source.replace("from .pty_manager import", "").replace("V2 `pty_manager.shutdown()`", "")


@pytest.mark.parametrize("raw, expected", [(None, 600), ("", 600), ("x", 600), ("0", 600), ("-5", 600), ("30", 30)])
def test_retention_from_env(raw, expected):
    assert retention_seconds_from_env(raw) == expected


@pytest.mark.skipif(sys.platform != "win32", reason="real ConPTY")
@pytest.mark.asyncio
async def test_a_real_kill_ends_the_tree_and_the_panel_hears_the_end():
    host = AutomationPtyHost()
    cmd = os.path.join(os.environ["SystemRoot"], "System32", "cmd.exe")
    hosted = host.spawn("real", [cmd, "/c", "ping -n 30 127.0.0.1 >nul"], tempfile.gettempdir())
    sub = hosted.tee.subscribe()
    assert hosted.identity is not None and hosted.identity.pid == hosted.pid
    await host.kill("real")
    from app.process_tree import process_identity

    assert process_identity(hosted.pid) is None
    items = []
    while not sub.queue.empty():
        items.append(sub.queue.get_nowait())
    assert items[-1] is None
    await host.shutdown()


@pytest.mark.asyncio
async def test_a_process_gone_without_an_eof_is_ended_by_its_exit_status_after_the_grace():
    """ConPTY gives no EOF to a child that printed nothing: the host ends it from the exit status."""
    status = {"code": None}

    async def kill_tree(pid):
        raise AssertionError("a dead root is never taskkilled")

    host = AutomationPtyHost(
        process_factory=FakeProcess, kill_tree=kill_tree, identity_of=lambda pid: None,
        exit_status=lambda proc: status["code"], exit_poll_seconds=0.01, exit_grace_seconds=0.05,
    )
    hosted = host.spawn("silent", ["x"], tempfile.gettempdir())
    sub = hosted.tee.subscribe()
    await asyncio.sleep(0.05)
    assert hosted.alive  # still running: no status yet

    status["code"] = 4
    await asyncio.wait_for(hosted.exited.wait(), 2)

    assert hosted.exit_code == 4 and hosted.proc.terminated == 1
    assert await sub.queue.get() is None
    await host.shutdown()


@pytest.mark.asyncio
async def test_a_natural_eof_within_the_grace_wins_over_the_exit_status():
    host = AutomationPtyHost(
        process_factory=FakeProcess, kill_tree=lambda pid: None, identity_of=lambda pid: None,
        exit_status=lambda proc: 7, exit_poll_seconds=0.01, exit_grace_seconds=1.0,
    )
    hosted = host.spawn("natural", ["x"], tempfile.gettempdir())
    await asyncio.sleep(0.05)  # the status is already there; the grace is running
    hosted.proc.exit(0)
    await asyncio.sleep(0.05)

    assert hosted.exit_code == 0 and hosted.proc.terminated == 0
    await host.shutdown()
