"""`PtyExecutor`: a run of a codex agent, of the agy or of a raw terminal, in a headless PTY owned by
`AutomationPtyHost` (ADR-AUT-04, ADR-AUT-05, ADR-AUT-11, ADR-AUT-35). One executor, three profiles:

* `TerminalProfile`: the user's script plus an epilogue that turns the result into the exit code, sent to PowerShell
  by `-EncodedCommand` (UTF-16LE base64), so no character of the script is ever parsed by a command line. The values
  of the card reach the script only as `$env:TN_*`, literal (never `%VAR%`-expanded). The run ends with the process:
  0 is `succeeded`, anything else `failed(nonzero_exit)`.
* `CodexProfile`: `[node.exe, codex.js, *overrides, "--", prompt]` (never the `codex.cmd` shim; `--` keeps a prompt
  that starts with `-` from becoming an option). The end of the turn comes from codex's `notify`, matched by the
  `NotifyRegistry`; the process ending first is `process_exited`, and no output for `idle_end_seconds` after the first
  byte is `no_turn_end` (a turn that fails, e.g. a 429 of the service, sends no `notify`).
* `AgyProfile`: `[agy.exe, --dangerously-skip-permissions, --output-format text, --print-timeout <T>s, -p, prompt]`
  (the native `.EXE`, never a shim). The run ends with the process: 0 is `succeeded`, 3 is its own time limit or a
  failure of the service (`agent_error`), anything else `nonzero_exit` (contract C23).

`cancel` and `close` kill the whole process tree (`host.kill`). Logs hold ids and codes only (RNF05).

The custom text of "Ao finalizar" (ADR-AUT-16, contract C11) reaches codex as typed input of a second turn: one line
(line breaks become spaces, control characters go), written, then Enter in a second write a moment later
(contingency C49: the TUI takes a burst of input that ends in Enter as a paste). The turn ends with the next `notify`
of the pinned thread; the inactivity end counts again from the `send`. The terminal takes no second turn.
"""
from __future__ import annotations

import asyncio
import base64
import logging
import os
import dataclasses
import re
import shutil
import time
from dataclasses import dataclass, field
from typing import Any, Callable

from .. import capabilities
from ..codex_env import check_command_line, check_env_values, codex_home, is_project_trusted, validate_codex_cmd
from ..notify_registry import NotifyEntry, NotifyRegistry, prompt_sha256
from ...chat.agents import expanded_env
from ...chat.errors import public_detail
from .base import (
    AttemptSpec, CapabilityUnavailable, Closed, ExecutorCapabilities, ExitInfo, Failed, PreflightError, Sink,
    StartError, TurnEnded, agent_kind_of,
)

logger = logging.getLogger(__name__)

MAX_SCRIPT_CHARS = 8_000
# ADR-AUT-11. On its own line: a script whose last line is a `# comment` must not swallow it.
TERMINAL_EPILOGUE = "$ok = $?; if ($LASTEXITCODE) { exit $LASTEXITCODE }; if (-not $ok) { exit 1 }; exit 0"
TERMINAL_SHELLS = ("powershell.exe", "pwsh.exe")
DEFAULT_IDLE_END_SECONDS = capabilities.IDLE_END_LIMITS["codex"][2]
# A token of `secrets.token_urlsafe(32)` has 43 characters: the preflight measures the real command line with it.
_PLACEHOLDER_TOKEN = "x" * 43
# The second turn of codex (contingencies C37, C49): the longest text it takes, and the pause between the text and Enter.
FOLLOWUP_MAX_CHARS = 4_000
SUBMIT_GAP_SECONDS = 0.3
_LINE_BREAKS = re.compile(r"\r\n|\r|\n")
_CONTROLS = re.compile(r"[\x00-\x1f\x7f-\x9f]")
# The agy (contract C23): its time limit is the maximum duration minus a margin, never under a floor; code 3 with an
# `AGY_ERROR:` line is its own failure. The ConPTY wraps lines and adds escape sequences to the tail (contingency C110).
AGY_CMD_HELP = "the Antigravity agent's command must be the full path of agy.exe (not a .cmd, .bat or .ps1)"
AGY_PRINT_TIMEOUT_MARGIN_SECONDS = 20
AGY_PRINT_TIMEOUT_FLOOR_SECONDS = 40
AGY_TIMEOUT_SLACK_SECONDS = 2  # a code 3 this close to the limit is the limit, even without a readable error line
AGY_ERROR_EXIT_CODE = 3
AGY_ERROR_MARK = "AGY_ERROR:"
AGY_DETAIL_MAX_CHARS = 120
EXIT_TAIL_BYTES = 4_096
_ANSI_CSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
_ANSI_OSC = re.compile(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")
_AGY_STATUS = re.compile(r'"status"\s*:\s*"([A-Z_]+)"')


def followup_text(text: str) -> str:
    """The custom text as one line of typed input: line breaks become spaces, C0/C1 control characters (and DEL)
    go. Over `FOLLOWUP_MAX_CHARS`, or empty once cleaned, it is refused (`ValueError`), never cut."""
    line = _CONTROLS.sub("", _LINE_BREAKS.sub(" ", text))
    if not line.strip():
        raise ValueError("the follow-up text is empty")
    if len(line) > FOLLOWUP_MAX_CHARS:
        raise ValueError(f"the follow-up text is over {FOLLOWUP_MAX_CHARS} characters")
    return line


# -- terminal -------------------------------------------------------------------------------------------------------


def resolve_shell(cmd) -> str:
    """The absolute path of the agent's PowerShell (`powershell`/`pwsh`, bare or absolute). Only the first item of the
    agent's command counts: the arguments are always the executor's own."""
    first = cmd[0] if isinstance(cmd, (list, tuple)) and cmd and isinstance(cmd[0], str) else ""
    path = first if os.path.isabs(first) else (shutil.which(first) if first else None)
    if not path or not os.path.isfile(path) or os.path.basename(path).lower() not in TERMINAL_SHELLS:
        raise PreflightError("terminal_shell_unsupported", "the terminal agent must run powershell or pwsh")
    return path


def encoded_command(script: str) -> str:
    return base64.b64encode(f"{script}\n{TERMINAL_EPILOGUE}".encode("utf-16-le")).decode("ascii")


def terminal_argv(shell: str, script: str) -> list[str]:
    return [shell, "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded_command(script)]


@dataclass
class Launch:
    argv: list[str]
    env: dict[str, str]  # the agent's env, expanded by the PTY like the V2 does
    literal_env: dict[str, str] = field(default_factory=dict)  # TN_*: reaches the child untouched
    notify: NotifyEntry | None = None
    time_limit_seconds: int | None = None  # the limit the process is given itself (the agy's `--print-timeout`)


class TerminalProfile:
    agent_kind = "terminal"

    def unavailable_reason(self, agent) -> str | None:
        try:
            resolve_shell(agent.cmd)
        except PreflightError as exc:
            return exc.code
        return None

    def preflight(self, spec: AttemptSpec, agent) -> None:
        self._argv(spec, agent)

    def _argv(self, spec: AttemptSpec, agent) -> list[str]:
        shell = resolve_shell(agent.cmd)
        if spec.script is None or len(spec.script) > MAX_SCRIPT_CHARS:
            raise PreflightError("prompt_too_long", f"the command is at most {MAX_SCRIPT_CHARS} characters")
        argv = terminal_argv(shell, spec.script)
        check_command_line(argv)  # contingency C20: 8 000 emoji do not fit, 8 000 BMP characters do
        check_env_values(spec.extra_env)  # each TN_* is one Windows environment variable
        return argv

    def launch(self, spec: AttemptSpec, agent, on_turn_end) -> Launch:
        return Launch(argv=self._argv(spec, agent), env=dict(agent.env or {}), literal_env=dict(spec.extra_env))

    def release(self, entry) -> None:
        """Nothing to release: a terminal has no notify."""

    @staticmethod
    def exit_event(info: ExitInfo):
        exit_code = info.exit_code
        if exit_code is None:
            return Closed(exit_code=None)
        if exit_code == 0:
            return TurnEnded(outcome="ok")
        return Failed(kind="nonzero_exit", detail=f"exit code {exit_code}", exit_code=exit_code)

    @staticmethod
    def idle_seconds(spec: AttemptSpec) -> int | None:
        return None


# -- codex ----------------------------------------------------------------------------------------------------------


class CodexProfile:
    agent_kind = "codex"

    def __init__(
        self, *, notify_registry: NotifyRegistry,
        build_overrides: Callable[[str, str, list[str]], list[str]],
        notify_argv_for: Callable[[str], list[str]],
    ):
        self._registry = notify_registry
        self._build_overrides = build_overrides  # (session_id, cwd, notify_argv) -> ["-c", "k=v", ...]
        self._notify_argv_for = notify_argv_for  # token -> the argv of the notify adapter

    def unavailable_reason(self, agent) -> str | None:
        try:
            validate_codex_cmd(agent.cmd)
        except PreflightError as exc:
            return exc.code
        return None

    def preflight(self, spec: AttemptSpec, agent) -> None:
        node, script = validate_codex_cmd(agent.cmd)
        if not spec.prompt:
            raise PreflightError("prompt_too_long", "the prompt is empty")
        if not is_project_trusted(spec.cwd, codex_home(expanded_env(agent))):
            raise PreflightError(
                "codex_project_not_trusted", "open codex in this folder once and trust it before running it here",
            )
        check_command_line(self._argv(spec, node, script, _PLACEHOLDER_TOKEN))

    def _argv(self, spec: AttemptSpec, node: str, script: str, token: str) -> list[str]:
        # The Escritório MCP servers get the reserved key of the attempt as their session id, never the token.
        overrides = self._build_overrides(f"automation:{spec.attempt_id}", spec.cwd, self._notify_argv_for(token))
        return [node, script, *overrides, "--", spec.prompt]

    def launch(self, spec: AttemptSpec, agent, on_turn_end) -> Launch:
        node, script = validate_codex_cmd(agent.cmd)
        entry = self._registry.register(spec.attempt_id, prompt_sha256(spec.prompt), on_turn_end)
        try:
            argv = self._argv(spec, node, script, entry.token)
            check_command_line(argv)
        except BaseException:
            self._registry.unregister(entry)
            raise
        return Launch(argv=argv, env=dict(agent.env or {}), literal_env=dict(spec.extra_env), notify=entry)

    def release(self, entry: NotifyEntry | None) -> None:
        if entry is not None:
            self._registry.unregister(entry)

    @staticmethod
    def exit_event(info: ExitInfo):
        return Closed(exit_code=info.exit_code)  # before the end of the turn: `process_exited`

    @staticmethod
    def idle_seconds(spec: AttemptSpec) -> int | None:
        return spec.idle_end_seconds or DEFAULT_IDLE_END_SECONDS


# -- agy (Antigravity) ----------------------------------------------------------------------------------------------


def resolve_agy(cmd) -> str:
    """The absolute path of the agent's `agy.exe` (contract C23.4): only the first item of its command counts, a bare
    name is looked up on the PATH. Anything but an existing `.exe` (a `.cmd`/`.bat`/`.ps1` shim would put cmd.exe or
    PowerShell between the card and the process) is `agy_cmd_unsupported`; a shim found first on the PATH is refused,
    never replaced by another file (contingency C113)."""
    first = cmd[0] if isinstance(cmd, (list, tuple)) and cmd and isinstance(cmd[0], str) else ""
    if not first or _CONTROLS.search(first):
        raise PreflightError("agy_cmd_unsupported", AGY_CMD_HELP)
    path = first if os.path.isabs(first) else shutil.which(first)
    if not path or _CONTROLS.search(path) or not path.lower().endswith(".exe") or not os.path.isfile(path):
        raise PreflightError("agy_cmd_unsupported", AGY_CMD_HELP)
    return path


def agy_print_timeout(max_duration_seconds: int) -> int:
    """`--print-timeout`, in seconds: the maximum duration minus a margin (more than the 3-10 s the agy takes to start
    and to exit), never under the floor. The agy then ends by itself, with code 3 and its partial output, before the
    runner kills the tree at the maximum duration, which stays the last guarantee."""
    return max(max_duration_seconds - AGY_PRINT_TIMEOUT_MARGIN_SECONDS, AGY_PRINT_TIMEOUT_FLOOR_SECONDS)


def agy_argv(agy_exe: str, spec: AttemptSpec) -> list[str]:
    """The fixed argv of a run (contract C23.4). `-p` and the prompt always come last: the value of `-p` takes a text
    that starts with `-`, and no item of the agent's own command reaches it."""
    return [
        agy_exe, "--dangerously-skip-permissions", "--output-format", "text",
        "--print-timeout", f"{agy_print_timeout(spec.max_duration_seconds)}s", "-p", spec.prompt,
    ]


def _agy_error_text(tail: str) -> str:
    """The tail as one line without the ConPTY's escape sequences and line breaks (contingency C110): the PTY wraps the
    `AGY_ERROR:` line at 120 columns."""
    return _LINE_BREAKS.sub("", _ANSI_OSC.sub("", _ANSI_CSI.sub("", tail)))


class AgyProfile:
    """The agy in one-shot mode (contract C23, ADR-AUT-35): `agy.exe -p <prompt>` with full permission, in the folder
    of the run, ended by the exit of its process (no notify, no inactivity end)."""

    agent_kind = "gemini"

    def unavailable_reason(self, agent) -> str | None:
        try:
            resolve_agy(agent.cmd)
        except PreflightError as exc:
            return exc.code
        return None

    def preflight(self, spec: AttemptSpec, agent) -> None:
        self._argv(spec, agent)

    def _argv(self, spec: AttemptSpec, agent) -> list[str]:
        agy_exe = resolve_agy(agent.cmd)
        if not spec.prompt:
            raise PreflightError("prompt_too_long", "the prompt is empty")
        argv = agy_argv(agy_exe, spec)
        check_command_line(argv)  # 30 000 UTF-16 units; the spawn fails a little over 32 000 (spike, item 6)
        return argv

    def launch(self, spec: AttemptSpec, agent, on_turn_end) -> Launch:
        return Launch(
            argv=self._argv(spec, agent), env=dict(agent.env or {}), literal_env=dict(spec.extra_env),
            time_limit_seconds=agy_print_timeout(spec.max_duration_seconds),
        )

    def release(self, entry) -> None:
        """Nothing to release: the agy has no notify."""

    @staticmethod
    def exit_event(info: ExitInfo):
        """Contract C23.5: 0 is the end of the turn; 3 is its own time limit (the `print_timeout` reason of its
        `AGY_ERROR:` line, or a run that lasted up to the limit) or else a failure of the service or of the agent; any
        other code is a value, a flag or an input it refused."""
        code = info.exit_code
        if code is None:
            return Closed(exit_code=None)
        if code == 0:
            return TurnEnded(outcome="ok")
        if code != AGY_ERROR_EXIT_CODE:
            return Failed(kind="nonzero_exit", detail=f"exit code {code}", exit_code=code)
        text = _agy_error_text(info.tail)
        error_at = text.rfind(AGY_ERROR_MARK)
        error = text[error_at:] if error_at >= 0 else ""
        limit = info.time_limit_seconds
        if "print_timeout" in error or (limit is not None and info.elapsed_seconds >= limit - AGY_TIMEOUT_SLACK_SECONDS):
            return Failed(kind="timeout", detail="the agy reached its print timeout", exit_code=code)
        status = _AGY_STATUS.search(error)
        detail = public_detail(status.group(1) if status else "agy error")[:AGY_DETAIL_MAX_CHARS]
        return Failed(kind="agent_error", detail=detail, exit_code=code)

    @staticmethod
    def idle_seconds(spec: AttemptSpec) -> int | None:
        return None


# -- the handle -----------------------------------------------------------------------------------------------------


class PtyHandle:
    def __init__(self, *, host, hosted, profile, launch: Launch, sink: Sink, idle_seconds: int | None,
                 idle_poll_seconds: float, monotonic: Callable[[], float] = time.monotonic,
                 submit_gap_seconds: float = SUBMIT_GAP_SECONDS):
        self._host = host
        self._hosted = hosted
        self._profile = profile
        self._launch = launch
        self._sink = sink
        self._idle_seconds = idle_seconds
        self._idle_poll_seconds = idle_poll_seconds
        self._monotonic = monotonic  # the clock of the tee's `last_byte_at`
        self._started_at = monotonic()  # the elapsed time of `ExitInfo` (contingency C109)
        self._submit_gap_seconds = submit_gap_seconds
        self._silenced = False  # after cancel/close/shutdown nothing more reaches the runner
        self.generation = 0  # the turn: 0 for the prompt of the argv, n after the n-th `send`
        self._idle_since: float | None = None  # when the inactivity end started counting again (the last `send`)
        self._idle_task: asyncio.Task | None = None
        self.on_closed: Callable[[PtyHandle], None] | None = None
        self.refs: dict[str, Any] = {
            "pty_key": hosted.key, "process_pid": hosted.pid, "process_identity": hosted.identity_ref(),
        }
        if launch.notify is not None:
            self.refs["prompt_sha256"] = launch.notify.prompt_sha256
        self._tasks: list[asyncio.Task] = [asyncio.ensure_future(self._watch_exit())]
        self._arm_idle()

    @property
    def attempt_id(self) -> str:
        return self._hosted.attempt_id

    def emit(self, event) -> None:
        if not self._silenced:
            self._sink(event)

    def silence(self) -> None:
        self._silenced = True

    async def _watch_exit(self) -> None:
        await self._hosted.exited.wait()
        # The process ending during the second turn is the end of that turn, not of the main one.
        self.emit(dataclasses.replace(self._profile.exit_event(self._exit_info()), generation=self.generation))

    def _exit_info(self) -> ExitInfo:
        """Contract C23.5: what the profile reads of the end of the process. A tail that cannot be read is empty (only
        the agy reads it, and then it falls back to the elapsed time)."""
        try:
            tail = self._hosted.tee.tail(EXIT_TAIL_BYTES).decode("utf-8", errors="replace")
        except Exception:  # noqa: BLE001 - the end of the process is reported whatever happened to its output
            tail = ""
        return ExitInfo(
            exit_code=self._hosted.exit_code, elapsed_seconds=self._monotonic() - self._started_at, tail=tail,
            time_limit_seconds=self._launch.time_limit_seconds,
        )

    def _arm_idle(self) -> None:
        if not self._idle_seconds:
            return
        self._idle_task = asyncio.ensure_future(self._watch_idle(self.generation))
        self._tasks.append(self._idle_task)

    async def _watch_idle(self, generation: int) -> None:
        """No byte in the tee for `idle_seconds`, counted only after the first byte (a TUI that has not drawn yet is
        still starting) or, for a second turn, from its `send`. Polls the tee's clock instead of reading it: the
        executor is not a reader. The event carries the turn this watcher was armed for."""
        tee = self._hosted.tee
        while self._hosted.alive:
            await asyncio.sleep(self._idle_poll_seconds)
            marks = [mark for mark in (tee.last_byte_at, self._idle_since) if mark is not None]
            if marks and self._monotonic() - max(marks) >= self._idle_seconds:
                self.emit(Failed(
                    kind="no_turn_end", detail=f"no output for {self._idle_seconds} s", generation=generation,
                ))
                return

    def quiesce(self) -> None:
        """Stop the inactivity watch of the turn before (contract C11): after the main turn ended it would report
        `no_turn_end` while the second turn is still running. Idempotent."""
        if self._idle_task is not None and not self._idle_task.done():
            self._idle_task.cancel()
        self._idle_task = None

    async def send(self, text: str) -> int:
        """The custom text as the next turn (contract C11, contingency C49): the text, then Enter in a second write
        `submit_gap_seconds` later. The inactivity end counts again from here. Returns the generation of the turn;
        `CapabilityUnavailable` for the terminal, `ValueError` for a text it refuses, `RuntimeError` when the
        process is gone."""
        if not capabilities.CAPABILITIES[self._profile.agent_kind].send_followup:
            raise CapabilityUnavailable("this agent takes no second turn")
        line = followup_text(text)
        if self._silenced or not self._hosted.alive:
            raise RuntimeError("the terminal of the attempt is not running")
        self.quiesce()
        self.generation += 1
        await self._hosted.write(line.encode("utf-8"))
        await asyncio.sleep(self._submit_gap_seconds)
        if not self._hosted.alive:
            raise RuntimeError("the terminal of the attempt ended before Enter")
        await self._hosted.write(b"\r")
        self._idle_since = self._monotonic()
        self._arm_idle()
        return self.generation

    async def cancel(self, reason: str) -> None:
        self.silence()
        await self._host.kill(self.attempt_id)

    async def close(self) -> None:
        """Kill the tree and let go of everything the attempt holds; a close cancelled midway still lets go (the
        host ends the session on its own, see `AutomationPtyHost.kill`)."""
        self.silence()
        try:
            await self._host.kill(self.attempt_id)
        finally:
            self._stop_watchers()
            self._profile.release(self._launch.notify)
            if self.on_closed is not None:
                self.on_closed(self)

    def _stop_watchers(self) -> None:
        for task in self._tasks:
            if not task.done():
                task.cancel()

    def final_fields(self) -> dict:
        """What the attempt row keeps at its end: the output tail, the exit code and, for codex, the proof that the
        prompt arrived intact and the thread it pinned."""
        fields = {"output_tail": self._host.output_tail(self.attempt_id), "exit_code": self._hosted.exit_code}
        entry = self._launch.notify
        if entry is not None:
            fields["prompt_echo_ok"] = entry.prompt_echo_ok
            fields["codex_thread_id"] = entry.thread_id
        return fields


# -- the executor ---------------------------------------------------------------------------------------------------


class PtyExecutor:
    def __init__(self, profile, *, host, get_agent: Callable[[str], Any], idle_poll_seconds: float = 5.0,
                 monotonic: Callable[[], float] = time.monotonic, submit_gap_seconds: float = SUBMIT_GAP_SECONDS):
        self.profile = profile
        self.agent_kind = profile.agent_kind
        self._host = host
        self._get_agent = get_agent
        self._idle_poll_seconds = idle_poll_seconds
        self._monotonic = monotonic
        self._submit_gap_seconds = submit_gap_seconds
        self._handles: set[PtyHandle] = set()

    def capabilities(self) -> ExecutorCapabilities:
        return capabilities.CAPABILITIES[self.agent_kind]

    def has_capacity(self) -> bool:
        return True  # the runner's own limit is the only one for a PTY

    def unavailable_reason(self, agent) -> str | None:
        """Why this agent cannot run automations now (`GET /capabilities`), or None."""
        return self.profile.unavailable_reason(agent)

    def _agent(self, agent_id: str):
        agent = self._get_agent(agent_id)
        if agent is None or agent_kind_of(agent.ia) != self.agent_kind:
            raise PreflightError("agent_unavailable", "the agent of this automation is not available")
        return agent

    async def preflight(self, spec: AttemptSpec) -> tuple:
        """The profile's checks; a terminal or codex attempt has no warning of its own (contract C20)."""
        self.profile.preflight(spec, self._agent(spec.agent_id))
        return ()

    async def start(self, spec: AttemptSpec, sink: Sink) -> PtyHandle:
        agent = self._agent(spec.agent_id)
        self.profile.preflight(spec, agent)  # the folder or the agent may have changed while the run waited
        box: dict[str, PtyHandle] = {}

        def on_turn_end(thread_id: str | None) -> None:
            handle = box.get("handle")
            if handle is not None:
                handle.emit(TurnEnded(outcome="ok", generation=handle.generation))

        launch = self.profile.launch(spec, agent, on_turn_end)
        try:
            hosted = self._host.spawn(
                spec.attempt_id, launch.argv, spec.cwd, env=launch.env, literal_env=launch.literal_env,
            )
        except Exception as exc:  # noqa: BLE001 - OSError, winpty's own error, a missing cwd
            self.profile.release(launch.notify)
            logger.warning("automation attempt %s: starting the terminal failed (%s)", spec.attempt_id, type(exc).__name__)
            raise StartError("spawn_failed", type(exc).__name__) from None
        handle = PtyHandle(
            host=self._host, hosted=hosted, profile=self.profile, launch=launch, sink=sink,
            idle_seconds=self.profile.idle_seconds(spec), idle_poll_seconds=self._idle_poll_seconds,
            monotonic=self._monotonic, submit_gap_seconds=self._submit_gap_seconds,
        )
        box["handle"] = handle
        self._handles.add(handle)
        handle.on_closed = self._handles.discard
        return handle

    async def reconcile(self, attempt: dict) -> None:
        """Nothing of a previous boot is left here: the runner kills the tree by its identity."""

    def shutdown(self) -> None:
        for handle in self._handles:
            handle.silence()
