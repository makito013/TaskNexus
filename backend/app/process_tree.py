"""Kill a whole process tree by PID, and only the process we meant to kill.

Why this exists: closing a pywinpty handle ends the root of a PTY but not its
descendants (the codex `node.exe` survived `PTYProcess.terminate()` in the
Phase 0 spike). `taskkill /T /F` ends the tree from a root that is still alive.

Windows reuses PIDs, so anything that kills a PID recorded earlier (the runner
reconciling after a restart) must pair it with the creation time:
`ProcessIdentity` + `kill_tree_if_same`.

Never uses a shell, never kills by image name, never logs an argv.
"""

from __future__ import annotations

import asyncio
import logging
import os
import signal
import subprocess
import sys
from dataclasses import dataclass

log = logging.getLogger(__name__)

# taskkill: 0 = killed, 128 = the PID no longer exists (already what we wanted).
_TASKKILL_OK = (0, 128)


@dataclass(frozen=True)
class ProcessIdentity:
    """A process as (pid, creation time): the pair survives PID reuse."""

    pid: int
    created: int


def _valid_pid(pid: object) -> bool:
    # bool is an int subclass: True would reach taskkill as PID 1.
    return isinstance(pid, int) and not isinstance(pid, bool) and pid > 0


def kill_tree(pid: int, timeout: float = 5.0) -> bool:
    """Kill `pid` and every descendant. True when the tree is gone (or never was).

    Blocking: `taskkill` can take seconds. Call it from a thread (`kill_tree_async`)
    unless the caller is already off the event loop or has a tight `timeout`.
    Never raises; a failure is logged with the PID and the code only.
    """
    if not _valid_pid(pid):
        return False
    if sys.platform == "win32":
        try:
            result = subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"],
                shell=False,
                capture_output=True,
                timeout=timeout,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except subprocess.TimeoutExpired:
            log.warning("kill_tree: taskkill timed out after %.1fs (pid=%s)", timeout, pid)
            return False
        except OSError as exc:
            log.warning("kill_tree: taskkill could not run (pid=%s): %s", pid, exc.__class__.__name__)
            return False
        if result.returncode in _TASKKILL_OK:
            return True
        log.warning("kill_tree: taskkill failed (pid=%s, code=%s)", pid, result.returncode)
        return False
    try:
        os.killpg(os.getpgid(pid), signal.SIGKILL)
    except ProcessLookupError:
        return True
    except OSError as exc:
        log.warning("kill_tree: killpg failed (pid=%s): %s", pid, exc.__class__.__name__)
        return False
    return True


async def kill_tree_async(pid: int, timeout: float = 5.0) -> bool:
    """`kill_tree` off the event loop."""
    return await asyncio.to_thread(kill_tree, pid, timeout)


def process_identity(pid: int) -> ProcessIdentity | None:
    """The identity of a LIVE process, or None (dead, or not inspectable)."""
    if not _valid_pid(pid):
        return None
    if sys.platform == "win32":
        created = _windows_creation_time(pid)
        return None if created is None else ProcessIdentity(pid, created)
    try:
        os.kill(pid, 0)
    except OSError:
        return None
    # No cheap creation time without /proc; POSIX callers get PID-only identity.
    return ProcessIdentity(pid, 0)


def kill_tree_if_same(identity: ProcessIdentity, timeout: float = 5.0) -> bool:
    """Kill the tree only when `identity.pid` is still the same process.

    True when the tree was killed; False when the PID is gone, was reused by
    another process, or taskkill failed.
    """
    current = process_identity(identity.pid)
    if current is None or current != identity:
        return False
    return kill_tree(identity.pid, timeout)


def _windows_creation_time(pid: int) -> int | None:
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
    kernel32.GetProcessTimes.argtypes = [wintypes.HANDLE] + [ctypes.POINTER(wintypes.FILETIME)] * 4
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]

    process_query_limited_information = 0x1000
    still_active = 259
    handle = kernel32.OpenProcess(process_query_limited_information, False, pid)
    if not handle:
        return None
    try:
        code = wintypes.DWORD()
        if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)) or code.value != still_active:
            return None
        times = [wintypes.FILETIME() for _ in range(4)]
        if not kernel32.GetProcessTimes(handle, *[ctypes.byref(t) for t in times]):
            return None
        return (times[0].dwHighDateTime << 32) | times[0].dwLowDateTime
    finally:
        kernel32.CloseHandle(handle)
