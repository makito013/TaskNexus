"""`AutomationPtyHost`: the owner of the terminals of automation runs (ADR-AUT-04, C6).

These sessions live outside the V2 `pty_manager`: key `automation:<attempt_id>` (reserved: `_ensure_pty` refuses it),
no row in the `ConversationStore`, no `CLEANUP_DELAY`, and no spawn when a panel connects. A live session ends only
through its executor (end, cancel, time limit) or the shutdown. A dead one is kept for the retention window so a panel
can still read its ring, then dropped. At most one panel reads a session at a time; the executor's own watching does not
count as a reader.
"""
from __future__ import annotations

import asyncio
import logging
import os
import sys
from dataclasses import dataclass, field
from typing import Any, Callable

from .api_errors import CodedOSError
from .process_tree import ProcessIdentity, kill_tree_async, process_identity
from .pty_manager import PTYProcess

logger = logging.getLogger(__name__)

AUTOMATION_KEY_PREFIX = "automation:"
DEFAULT_RETENTION_SECONDS = 600
OUTPUT_TAIL_BYTES = 16_384
# A process that printed nothing never gets an EOF from ConPTY while the pseudo console is open (measured in phase D:
# `exit 4` and `cmd /c exit 3` hang the reader forever). The host watches the exit status itself and, once the process
# is gone, waits this long for the natural EOF (the last frame) before it ends the session on its own.
EXIT_POLL_SECONDS = 0.25
EXIT_GRACE_SECONDS = 1.0


class ReservedSessionKeyError(CodedOSError):
    """A V2 terminal was asked for a key reserved to automation runs. An OSError, so every V2 caller of `_ensure_pty`
    (the WebSocket, `.../continue`, `.../paste`) already turns it into its friendly failure (contingency C18)."""


def is_reserved_key(session_key: str) -> bool:
    return session_key.startswith(AUTOMATION_KEY_PREFIX)


def retention_seconds_from_env(raw: str | None) -> int:
    """`AUTOMATION_PTY_RETENTION_SECONDS`; a value that is not a positive number falls back to the default."""
    try:
        value = int(str(raw).strip()) if raw is not None else DEFAULT_RETENTION_SECONDS
    except ValueError:
        return DEFAULT_RETENTION_SECONDS
    return value if value > 0 else DEFAULT_RETENTION_SECONDS


@dataclass(eq=False)
class HostedPty:
    attempt_id: str
    key: str
    proc: Any  # PTYProcess(headless=True)
    pid: int | None
    identity: ProcessIdentity | None
    exited: asyncio.Event = field(default_factory=asyncio.Event)
    exit_code: int | None = None
    killing: bool = False
    reader: Any = None  # the one panel reading it
    watcher: asyncio.Task | None = None

    @property
    def tee(self):
        return self.proc.tee

    @property
    def alive(self) -> bool:
        return not self.exited.is_set()

    def identity_ref(self) -> dict | None:
        return {"pid": self.identity.pid, "created": self.identity.created} if self.identity else None

    async def write(self, data: bytes) -> None:
        if self.alive:
            await self.proc.write(data)

    def resize(self, cols: int, rows: int) -> None:
        if self.alive:
            self.proc.resize(cols, rows)


def exit_status_of(proc) -> int | None:
    """The exit code of a finished Windows PTY child, None while it runs (or off Windows). `pty.get_exitstatus()` has
    no side effect, unlike `isalive()`."""
    pty = getattr(getattr(proc, "_winpty_proc", None), "pty", None)
    if pty is None:
        return None
    try:
        return pty.get_exitstatus()
    except Exception:  # noqa: BLE001 - a released handle: nothing to report
        return None


def safe_env(env: dict[str, str] | None) -> dict[str, str]:
    """A copy of `env` that cannot add variables to the child. The Windows environment block is a run of `NAME=value`
    entries separated by NUL, so a NUL inside a value (a card title, say) would start an entry of its own choosing:
    NUL is stripped from every value. A name with NUL or `=`, or an empty one, is refused (`ValueError`); the product
    never builds one (parameter names are `[a-z][a-z0-9_]*`)."""
    clean: dict[str, str] = {}
    for name, value in (env or {}).items():
        if not isinstance(name, str) or not name or "\x00" in name or "=" in name:
            raise ValueError("an environment variable name is invalid")
        clean[name] = str(value).replace("\x00", "")
    return clean


def _pid_of(proc) -> int | None:
    if sys.platform == "win32":
        handle = getattr(proc, "_winpty_proc", None)
    else:
        handle = getattr(proc, "proc", None)
    return getattr(handle, "pid", None)


class AutomationPtyHost:
    def __init__(
        self, *, retention_seconds: int = DEFAULT_RETENTION_SECONDS,
        process_factory: Callable[..., Any] = PTYProcess,
        kill_tree: Callable[[int], Any] = kill_tree_async,
        identity_of: Callable[[int], ProcessIdentity | None] = process_identity,
        exit_status: Callable[[Any], int | None] = exit_status_of,
        exit_poll_seconds: float = EXIT_POLL_SECONDS, exit_grace_seconds: float = EXIT_GRACE_SECONDS,
    ):
        self.retention_seconds = retention_seconds
        self._process_factory = process_factory
        self._kill_tree = kill_tree
        self._identity_of = identity_of
        self._exit_status = exit_status
        self._exit_poll_seconds = exit_poll_seconds
        self._exit_grace_seconds = exit_grace_seconds
        self._sessions: dict[str, HostedPty] = {}
        self._timers: dict[str, asyncio.TimerHandle] = {}

    def spawn(self, attempt_id: str, argv: list[str], cwd: str, *, env: dict[str, str] | None = None,
              literal_env: dict[str, str] | None = None, cols: int = 120, rows: int = 40) -> HostedPty:
        """Start the process of an attempt. `env` is the agent's env (expanded like the V2 does); `literal_env`
        reaches the child untouched (the TN_* values of a card) but for NUL, which `safe_env` strips from both.
        Raises OSError when it cannot start, ValueError on an invalid variable name."""
        if attempt_id in self._sessions:
            raise ValueError("this attempt already has a terminal")
        extra_env, literal_env = safe_env(env), safe_env(literal_env)
        proc = self._process_factory(
            list(argv),  # pywinpty rewrites argv[0] of the list it gets (contingency C17)
            cwd=cwd, cols=cols, rows=rows, extra_env=extra_env, literal_env=literal_env,
            headless=True, on_exit=lambda code: self._on_exit(attempt_id, code),
        )
        pid = _pid_of(proc)
        hosted = HostedPty(
            attempt_id=attempt_id, key=f"{AUTOMATION_KEY_PREFIX}{attempt_id}", proc=proc, pid=pid,
            identity=self._identity_of(pid) if pid else None,
        )
        self._sessions[attempt_id] = hosted
        hosted.watcher = asyncio.ensure_future(self._watch_exit(hosted))
        logger.info("automation terminal %s started (pid %s)", attempt_id, pid)
        return hosted

    async def _watch_exit(self, hosted: HostedPty) -> None:
        """End a session whose process is gone but whose output never reached EOF (a silent process)."""
        while hosted.alive:
            await asyncio.sleep(self._exit_poll_seconds)
            code = self._exit_status(hosted.proc)
            if code is None:
                continue
            try:
                await asyncio.wait_for(asyncio.shield(hosted.exited.wait()), self._exit_grace_seconds)
                return  # the natural EOF came: `on_exit` already ended it
            except asyncio.TimeoutError:
                pass
            if not hosted.alive or hosted.killing:
                return
            logger.info("automation terminal %s: the process ended without an EOF; closing it", hosted.attempt_id)
            try:
                hosted.proc.terminate()  # the root is dead: only the handles are released
            except Exception:  # noqa: BLE001
                logger.warning("automation terminal %s: releasing the terminal failed", hosted.attempt_id, exc_info=True)
            self._finish(hosted, code)
            return

    def get(self, attempt_id: str) -> HostedPty | None:
        return self._sessions.get(attempt_id)

    def live_count(self) -> int:
        return sum(1 for hosted in self._sessions.values() if hosted.alive)

    def output_tail(self, attempt_id: str) -> str | None:
        """The last 16 KB of output, as text (a broken UTF-8 sequence at the cut becomes a replacement char)."""
        hosted = self._sessions.get(attempt_id)
        if hosted is None:
            return None
        return hosted.tee.tail(OUTPUT_TAIL_BYTES).decode("utf-8", errors="replace")

    async def kill(self, attempt_id: str) -> None:
        """End the attempt's whole process tree. Idempotent; a second call waits for the first one.

        The tree dies first, off the loop, while its root is still alive (`taskkill /T` cannot reach the children of
        a dead root); `terminate()` then only releases the handles. `terminate()` never reports an EOF, so the host
        closes the tee and marks the end itself (contingency C16); an `on_exit` racing the kill is ignored.

        A kill cancelled midway (the runner's cancel confirmation timing out, a shutdown cancelling the attempt's task)
        still releases the handles and ends the session before the cancellation propagates: otherwise `killing` would
        stay set, the session would never end and every later kill (`close`, `shutdown`) would wait forever. In that
        case `terminate()` kills the tree itself when its root is still alive (`PTYProcess._kill_winpty_tree`)."""
        hosted = self._sessions.get(attempt_id)
        if hosted is None or not hosted.alive:
            return
        if hosted.killing:
            await hosted.exited.wait()
            return
        hosted.killing = True
        try:
            if hosted.pid and not await self._kill_tree_once(hosted):
                # The fallback runs off the loop too (ADR-AUT-19): without it, the release below would leave the tree
                # to `terminate()`, whose own taskkill runs synchronously on the loop (up to 3 s) while the root lives.
                await self._kill_tree_once(hosted)
        except asyncio.CancelledError:
            logger.warning("automation terminal %s: the kill was cancelled; releasing the terminal now", attempt_id)
            raise
        finally:
            self._release(hosted)

    async def _kill_tree_once(self, hosted: HostedPty) -> bool:
        """One `taskkill /T` of the attempt's tree. False when it reported a failure (an explicit False or an error);
        the handles are released whatever it says."""
        try:
            return await self._kill_tree(hosted.pid) is not False
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            logger.warning("automation terminal %s: killing the process tree failed", hosted.attempt_id, exc_info=True)
            return False

    def _release(self, hosted: HostedPty) -> None:
        try:
            hosted.proc.terminate()
        except Exception:  # noqa: BLE001
            logger.warning("automation terminal %s: releasing the terminal failed", hosted.attempt_id, exc_info=True)
        self._finish(hosted, None)

    def _on_exit(self, attempt_id: str, exit_code: int | None) -> None:
        hosted = self._sessions.get(attempt_id)
        if hosted is None or hosted.killing or not hosted.alive:
            return
        self._finish(hosted, exit_code)

    def _finish(self, hosted: HostedPty, exit_code: int | None) -> None:
        if not hosted.alive:
            return
        if hosted.watcher is not None and hosted.watcher is not asyncio.current_task():
            hosted.watcher.cancel()
        hosted.exit_code = exit_code
        hosted.tee.close(exit_code)
        hosted.exited.set()
        logger.info("automation terminal %s ended (exit code %s)", hosted.attempt_id, exit_code)
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._timers[hosted.attempt_id] = loop.call_later(self.retention_seconds, self._discard, hosted)

    def _discard(self, hosted: HostedPty) -> None:
        self._timers.pop(hosted.attempt_id, None)
        if self._sessions.get(hosted.attempt_id) is hosted:
            del self._sessions[hosted.attempt_id]

    # -- the panel's reader (one at a time) --------------------------------------------------------------------

    def claim_reader(self, hosted: HostedPty, reader: Any, takeover: bool) -> tuple[bool, Any]:
        """`(claimed, previous)`: without `takeover` a session that has a reader is refused; with it, the new reader
        replaces the old one, which the caller closes (4409)."""
        previous = hosted.reader
        if previous is not None and previous is not reader and not takeover:
            return False, None
        hosted.reader = reader
        return True, previous if previous is not reader else None

    def release_reader(self, hosted: HostedPty, reader: Any) -> None:
        if hosted.reader is reader:
            hosted.reader = None

    async def shutdown(self) -> None:
        """Kill every live tree (before the V2 `pty_manager.shutdown()`) and forget the dead ones."""
        for timer in self._timers.values():
            timer.cancel()
        self._timers.clear()
        live = [hosted.attempt_id for hosted in self._sessions.values() if hosted.alive]
        await asyncio.gather(*(self.kill(attempt_id) for attempt_id in live), return_exceptions=True)
        self._sessions.clear()


def default_retention_seconds() -> int:
    return retention_seconds_from_env(os.getenv("AUTOMATION_PTY_RETENTION_SECONDS"))
