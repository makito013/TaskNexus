"""app/process_tree.py: the taskkill argv, PID-reuse safety, and ONE real tree kill."""

import subprocess
import sys
import time
from unittest.mock import MagicMock, patch

import pytest

from app import process_tree
from app.process_tree import ProcessIdentity, kill_tree, kill_tree_if_same, process_identity

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="taskkill / Win32 only")


@windows_only
def test_kill_tree_builds_the_taskkill_argv_without_a_shell():
    with patch("app.process_tree.subprocess.run", return_value=MagicMock(returncode=0)) as run:
        assert kill_tree(4321, timeout=2.0) is True
    args, kwargs = run.call_args
    assert args[0] == ["taskkill", "/PID", "4321", "/T", "/F"]
    assert kwargs["shell"] is False
    assert kwargs["timeout"] == 2.0


@windows_only
def test_kill_tree_treats_a_missing_pid_as_success():
    with patch("app.process_tree.subprocess.run", return_value=MagicMock(returncode=128)):
        assert kill_tree(4321) is True


@windows_only
def test_kill_tree_reports_other_failures_without_raising():
    with patch("app.process_tree.subprocess.run", return_value=MagicMock(returncode=1)):
        assert kill_tree(4321) is False


@windows_only
def test_kill_tree_survives_a_taskkill_timeout():
    boom = subprocess.TimeoutExpired(cmd="taskkill", timeout=1)
    with patch("app.process_tree.subprocess.run", side_effect=boom):
        assert kill_tree(4321, timeout=1.0) is False


@windows_only
def test_kill_tree_survives_taskkill_missing():
    with patch("app.process_tree.subprocess.run", side_effect=FileNotFoundError):
        assert kill_tree(4321) is False


@pytest.mark.parametrize("bad", [0, -1, None, "12"])
def test_kill_tree_rejects_a_bad_pid_without_running_anything(bad):
    with patch("app.process_tree.subprocess.run") as run:
        assert kill_tree(bad) is False
    run.assert_not_called()


def test_kill_tree_if_same_does_not_kill_when_the_creation_time_differs():
    stale = ProcessIdentity(pid=4321, created=111)
    with patch.object(process_tree, "process_identity", return_value=ProcessIdentity(4321, 222)), \
            patch.object(process_tree, "kill_tree") as kill:
        assert kill_tree_if_same(stale) is False
    kill.assert_not_called()


def test_kill_tree_if_same_does_not_kill_a_dead_pid():
    with patch.object(process_tree, "process_identity", return_value=None), \
            patch.object(process_tree, "kill_tree") as kill:
        assert kill_tree_if_same(ProcessIdentity(4321, 111)) is False
    kill.assert_not_called()


def test_kill_tree_if_same_kills_the_matching_process():
    identity = ProcessIdentity(4321, 111)
    with patch.object(process_tree, "process_identity", return_value=identity), \
            patch.object(process_tree, "kill_tree", return_value=True) as kill:
        assert kill_tree_if_same(identity, timeout=3.0) is True
    kill.assert_called_once_with(4321, 3.0)


@pytest.mark.asyncio
async def test_kill_tree_async_runs_off_the_loop():
    with patch.object(process_tree, "kill_tree", return_value=True) as kill:
        assert await process_tree.kill_tree_async(99, timeout=1.0) is True
    kill.assert_called_once_with(99, 1.0)


def _alive(pid):
    return process_identity(pid) is not None


@windows_only
def test_real_kill_tree_ends_the_root_and_its_child():
    """The one test with the real OS (a 100% mocked taskkill proves nothing):
    `cmd /c ping` is a root with a child; both must be gone after kill_tree."""
    proc = subprocess.Popen(
        ["cmd", "/c", "ping -n 30 127.0.0.1 > nul"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    child_pid = None
    try:
        deadline = time.time() + 5
        while time.time() < deadline and child_pid is None:
            child_pid = _find_child(proc.pid)
            time.sleep(0.1)
        assert child_pid is not None, "ping child never appeared"
        identity = process_identity(proc.pid)
        assert identity is not None and _alive(child_pid)

        assert kill_tree(proc.pid, timeout=10.0) is True

        deadline = time.time() + 5
        while time.time() < deadline and (_alive(proc.pid) or _alive(child_pid)):
            time.sleep(0.1)
        assert not _alive(proc.pid)
        assert not _alive(child_pid)
        # A dead root is "success" for kill_tree, "not ours" for the identity guard.
        assert kill_tree(proc.pid, timeout=10.0) is True
        assert kill_tree_if_same(identity) is False
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.wait(timeout=5)


def _find_child(parent_pid):
    out = subprocess.run(
        ["powershell", "-NoProfile", "-NonInteractive", "-Command",
         f"(Get-CimInstance Win32_Process -Filter 'ParentProcessId={parent_pid}').ProcessId"],
        capture_output=True, text=True, timeout=15,
    ).stdout.split()
    return int(out[0]) if out else None
