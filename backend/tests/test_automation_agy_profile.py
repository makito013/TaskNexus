"""`AgyProfile` (lot 3.5, contract C23.4/C23.5, ADR-AUT-35): the agy in one-shot mode over the real `PtyExecutor` and
`AutomationPtyHost` with a fake process. The fixed argv, the executable it accepts, the time limit it gives the agy,
the refusal of a command line Windows would not take, how each exit maps to an event (with the tail the ConPTY wraps)
and the whole path through the real runner and store. No real `agy` runs here: the binary is for the live proof."""
from __future__ import annotations

import asyncio
import subprocess
import time
from types import SimpleNamespace

import pytest
import pytest_asyncio

from app.automation.errors import AutomationError
from app.automation.events import EventBus
from app.automation.executors.base import (
    AttemptSpec, Closed, ExecutorRegistry, ExitInfo, Failed, PreflightError, TurnEnded,
)
from app.automation.executors.pty import (
    AGY_DETAIL_MAX_CHARS, AgyProfile, PtyExecutor, agy_argv, agy_print_timeout, resolve_agy,
)
from app.automation.models import TriggerContext
from app.automation.runner import AutomationRunner, RunnerDeps
from app.automation.store import AutomationStore
from app.automation_pty_host import AutomationPtyHost
from tests.test_automation_pty_host import FakeProcess

# The CA5.4 battery (the spike's CA05c): what a card or a command may carry, never run by a shell on the way.
BATTERY = (
    "linha 1\nlinha 2\r\nlinha 3 \"aspas\" ‘curvas’ “duplas” 'simples' %USERPROFILE% %PATH% & | > < ^ ! "
    "x&echo.>arquivo fix \" & echo X> arquivo & \" bug — – ação ç ã é 🙂 \\\"barra\\ -comeca-com-traco"
)


class RecordingProcess(FakeProcess):
    """The fake process, keeping the argv exactly as the host handed it (pywinpty rewrites argv[0] of its list)."""

    def __init__(self, argv, **kwargs):
        self.received = list(argv)
        super().__init__(argv, **kwargs)


@pytest.fixture
def world(tmp_path):
    work = tmp_path / "work"
    work.mkdir()
    exe = tmp_path / "bin" / "agy.EXE"
    exe.parent.mkdir()
    exe.write_bytes(b"")
    agents = {
        "agy": SimpleNamespace(id="agy", ia="gemini", cmd=[str(exe), "--ignored", "-p", "ignored"], env={"AGY_VAR": "1"}),
        "alias": SimpleNamespace(id="alias", ia="Antigravity", cmd=[str(exe)], env={}),
        "codex": SimpleNamespace(id="codex", ia="codex", cmd=[str(exe)], env={}),
    }
    return SimpleNamespace(work=work, exe=exe, bin=exe.parent, agents=agents)


@pytest_asyncio.fixture
async def host():
    kills = []

    async def kill_tree(pid):
        kills.append(pid)
        return True

    FakeProcess.instances.clear()
    host = AutomationPtyHost(process_factory=RecordingProcess, kill_tree=kill_tree, identity_of=lambda pid: None)
    host.kills = kills
    yield host
    await host.shutdown()


def spec(world, *, agent_id="agy", prompt="Responda só OK.", max_duration=300, attempt_id="att-1"):
    return AttemptSpec(
        attempt_id=attempt_id, run_id="run-1", attempt_no=1, agent_id=agent_id, project_ref="proj",
        cwd=str(world.work), add_dirs=(), prompt=prompt, script=None, extra_env={}, policy=None, model=None,
        max_duration_seconds=max_duration, idle_end_seconds=None,
    )


def executor(world, host, monotonic=time.monotonic):
    return PtyExecutor(AgyProfile(), host=host, get_agent=world.agents.get, idle_poll_seconds=0.01, monotonic=monotonic)


# -- the argv ---------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_argv_is_fixed_and_prompt_is_last(world, host):
    agy = executor(world, host)
    prompt = "-p --model x responda"  # a prompt that starts with "-" stays the value of -p

    await agy.start(spec(world, prompt=prompt, max_duration=300), lambda event: None)

    proc = FakeProcess.instances[-1]
    assert proc.received == [
        str(world.exe), "--dangerously-skip-permissions", "--output-format", "text", "--print-timeout", "280s",
        "-p", prompt,
    ]
    assert "--ignored" not in proc.received  # nothing of the agent's own command beyond the executable
    assert proc.cwd == str(world.work)
    assert proc.extra_env == {"AGY_VAR": "1"} and proc.literal_env == {}


@pytest.mark.asyncio
async def test_battery_argv_reaches_host_intact(world, host):
    agy = executor(world, host)

    await agy.start(spec(world, prompt=BATTERY), lambda event: None)

    proc = FakeProcess.instances[-1]
    assert proc.received[-2:] == ["-p", BATTERY]
    assert proc.received[0] == str(world.exe)
    assert all(name not in part.lower() for part in proc.received[:-1] for name in ("cmd.exe", "powershell", "pwsh"))
    # The one command line Windows gets parses back to the very same items (no shell between the card and the agy).
    assert _split_windows(subprocess.list2cmdline(proc.received)) == proc.received
    assert not any(path.name in ("arquivo", "X") for path in world.work.iterdir())


def test_the_command_line_round_trips_through_the_windows_rules():
    """`list2cmdline` is what the PTY builds; `CommandLineToArgvW` rules give back each item intact."""
    argv = ["C:\\bin\\agy.exe", "-p", BATTERY]
    assert _split_windows(subprocess.list2cmdline(argv)) == argv


def _split_windows(line: str) -> list[str]:
    """The parsing rules of the Microsoft C runtime (`CommandLineToArgvW`): backslashes before a quote, quotes."""
    items, current, quoted, slashes, started = [], [], False, 0, False
    for char in line:
        if char == "\\":
            slashes += 1
            started = True
            continue
        if char == '"':
            current.append("\\" * (slashes // 2))
            if slashes % 2:
                current.append('"')
            else:
                quoted = not quoted
            slashes, started = 0, True
            continue
        current.append("\\" * slashes)
        slashes = 0
        if char in " \t" and not quoted:
            if started:
                items.append("".join(current))
            current, started = [], False
            continue
        current.append(char)
        started = True
    current.append("\\" * slashes)
    if started:
        items.append("".join(current))
    return items


@pytest.mark.parametrize("max_duration,expected", [(60, 40), (61, 41), (300, 280), (1800, 1780), (21_600, 21_580)])
def test_print_timeout_is_max_duration_minus_20_with_floor_40(max_duration, expected):
    assert agy_print_timeout(max_duration) == expected


def test_argv_carries_the_print_timeout_of_the_spec(world):
    argv = agy_argv(str(world.exe), spec(world, max_duration=60))
    assert argv[argv.index("--print-timeout") + 1] == "40s"


# -- the executable ---------------------------------------------------------------------------------------------


def test_executable_resolution(world, monkeypatch):
    monkeypatch.setattr("app.automation.executors.pty.shutil.which", lambda name: str(world.exe) if name == "agy" else None)
    assert resolve_agy(["agy"]) == str(world.exe)  # a bare name through the PATH
    assert resolve_agy([str(world.exe)]) == str(world.exe)  # `.EXE` in capitals is an exe

    for name in ("agy.cmd", "agy.bat", "agy.ps1", "agy"):
        shim = world.bin / name
        shim.write_bytes(b"")
        with pytest.raises(PreflightError) as caught:
            resolve_agy([str(shim)])
        assert caught.value.code == "agy_cmd_unsupported"
    for cmd in ([str(world.bin / "missing.exe")], [], None, [""], [str(world.exe) + "\n"], ["nothing-on-path"], [7]):
        with pytest.raises(PreflightError) as caught:
            resolve_agy(cmd)
        assert caught.value.code == "agy_cmd_unsupported"


def test_a_shim_found_first_on_the_path_is_refused_never_replaced(world, monkeypatch):
    """Contingency C113: `which("agy")` may answer the `.cmd` first; the profile never looks for another file."""
    shim = world.bin / "agy.cmd"
    shim.write_bytes(b"")
    monkeypatch.setattr("app.automation.executors.pty.shutil.which", lambda name: str(shim))
    with pytest.raises(PreflightError) as caught:
        resolve_agy(["agy"])
    assert caught.value.code == "agy_cmd_unsupported"


@pytest.mark.asyncio
async def test_unavailable_reason_and_kind_aliases(world, host):
    agy = executor(world, host)
    assert agy.agent_kind == "gemini"
    assert agy.unavailable_reason(world.agents["agy"]) is None
    assert agy.unavailable_reason(SimpleNamespace(cmd=["C:/x/agy.cmd"])) == "agy_cmd_unsupported"
    await agy.preflight(spec(world, agent_id="alias"))  # `Antigravity` is the gemini kind
    with pytest.raises(PreflightError) as caught:
        await agy.preflight(spec(world, agent_id="codex"))
    assert caught.value.code == "agent_unavailable"


# -- the size of the prompt -------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_prompt_too_long_is_refused_in_preflight(world, host):
    agy = executor(world, host)
    # 15 100 emoji are 15 100 characters (under the 20 000 of a command) and 30 200 UTF-16 units on the line.
    with pytest.raises(PreflightError) as caught:
        await agy.preflight(spec(world, prompt="😀" * 15_100 + " Responda só OK."))
    assert caught.value.code == "prompt_too_long"
    with pytest.raises(PreflightError) as caught:
        await agy.preflight(spec(world, prompt=""))
    assert caught.value.code == "prompt_too_long"
    await agy.preflight(spec(world, prompt="ç" * 29_000))  # BMP characters: one unit each, under the limit
    assert FakeProcess.instances == []


@pytest.mark.asyncio
async def test_start_refuses_a_prompt_too_long_without_a_process(world, host):
    agy = executor(world, host)
    with pytest.raises(PreflightError):
        await agy.start(spec(world, prompt="😀" * 15_100), lambda event: None)
    assert FakeProcess.instances == []


# -- how it ends ------------------------------------------------------------------------------------------------

_TIMEOUT_LINE = 'AGY_ERROR: {"status":"DEADLINE_EXCEEDED","retryable":false,"reason":"print_timeout"}'
_UNAVAILABLE_LINE = 'AGY_ERROR: {"status":"UNAVAILABLE","code":503,"retryable":true,"error_id":"e-1"}'


def _wrapped(text: str, cols: int = 120) -> str:
    """The ConPTY's look of a line: its preamble, the line cut at `cols` with CRLF and a colour reset in between."""
    cut = [text[index:index + cols] for index in range(0, len(text), cols)]
    return "\x1b[?9001h\x1b[?1004h\x1b[?25l\x1b[2J\x1b[m\x1b[H\x1b]0;agy\x07" + "\x1b[m\r\n".join(cut) + "\r\n\x1b[?25h"


@pytest.mark.parametrize("info,expected", [
    (ExitInfo(None), Closed(exit_code=None)),
    (ExitInfo(0, 5.0, "OK"), TurnEnded(outcome="ok")),
    (ExitInfo(3, 10.0, f"[agy] print timeout\r\n{_TIMEOUT_LINE}\r\n", 280),
     Failed(kind="timeout", detail="the agy reached its print timeout", exit_code=3)),
    (ExitInfo(3, 10.0, _wrapped("x" * 100 + _TIMEOUT_LINE), 280),
     Failed(kind="timeout", detail="the agy reached its print timeout", exit_code=3)),
    (ExitInfo(3, 278.5, "garbled \x1b[31m", 280), Failed(kind="timeout", detail="the agy reached its print timeout", exit_code=3)),
    (ExitInfo(3, 12.0, _wrapped("y" * 110 + _UNAVAILABLE_LINE), 280), Failed(kind="agent_error", detail="UNAVAILABLE", exit_code=3)),
    (ExitInfo(3, 12.0, "no error line at all", 280), Failed(kind="agent_error", detail="agy error", exit_code=3)),
    (ExitInfo(1, 2.0, "invalid --model"), Failed(kind="nonzero_exit", detail="exit code 1", exit_code=1)),
    (ExitInfo(2, 1.0, "flag needs an argument"), Failed(kind="nonzero_exit", detail="exit code 2", exit_code=2)),
    (ExitInfo(7, 1.0, ""), Failed(kind="nonzero_exit", detail="exit code 7", exit_code=7)),
])
def test_exit_mapping(info, expected):
    assert AgyProfile.exit_event(info) == expected


def test_agent_error_detail_is_the_status_only_redacted_and_short():
    status = "A" * 300
    event = AgyProfile.exit_event(ExitInfo(3, 1.0, f'AGY_ERROR: {{"status":"{status}","message":"C:\\Users\\bruno\\x"}}', 280))
    assert event.kind == "agent_error" and len(event.detail) == AGY_DETAIL_MAX_CHARS and set(event.detail) == {"A"}
    # The message of the line (a path, the text of the service) never reaches the detail: only the canonical status.
    event = AgyProfile.exit_event(ExitInfo(3, 1.0, 'AGY_ERROR: {"message":"C:\\Users\\bruno\\secret","status":"INTERNAL"}', 280))
    assert event.detail == "INTERNAL"


def test_a_print_timeout_word_outside_the_error_line_is_not_a_timeout():
    """The answer of the agent may say "print_timeout"; only the `AGY_ERROR:` line (or the elapsed time) counts."""
    event = AgyProfile.exit_event(ExitInfo(3, 5.0, f"the docs talk about print_timeout\r\n{_UNAVAILABLE_LINE}", 280))
    assert event.kind == "agent_error"


def test_no_idle_end_and_no_notify(world):
    profile = AgyProfile()
    assert profile.idle_seconds(spec(world)) is None
    launch = profile.launch(spec(world), world.agents["agy"], on_turn_end=None)
    assert launch.notify is None and launch.time_limit_seconds == 280
    profile.release(launch.notify)  # nothing to let go


@pytest.mark.asyncio
async def test_the_handle_hands_the_tail_elapsed_time_and_limit_to_the_profile(world, host):
    """Contract C23.5 through the real handle: the 4 KB tail of the tee, the elapsed time on the executor's clock."""
    now = [1000.0]
    agy = executor(world, host, monotonic=lambda: now[0])
    events = []
    await agy.start(spec(world, max_duration=60), events.append)
    proc = FakeProcess.instances[-1]
    proc.tee.publish(("z" * 5000).encode("utf-8"))
    proc.tee.publish(_wrapped(_TIMEOUT_LINE).encode("utf-8"))
    now[0] += 41.0
    proc.exit(3)
    await asyncio.sleep(0.01)

    assert events == [Failed(kind="timeout", detail="the agy reached its print timeout", exit_code=3)]


@pytest.mark.asyncio
async def test_the_elapsed_time_alone_decides_a_timeout_without_a_readable_line(world, host):
    now = [0.0]
    agy = executor(world, host, monotonic=lambda: now[0])
    events = []
    await agy.start(spec(world, max_duration=60), events.append)
    now[0] = 38.5  # >= 40 - 2
    FakeProcess.instances[-1].exit(3)
    await asyncio.sleep(0.01)
    assert [event.kind for event in events] == ["timeout"]


# -- through the real runner and store --------------------------------------------------------------------------


@pytest_asyncio.fixture
async def rig(tmp_path, world, host):
    store = AutomationStore(db_path=str(tmp_path / "a.db"))
    await store.initialize()
    registry = ExecutorRegistry()
    registry.register(executor(world, host))

    async def get_card(card_id):
        return None

    async def list_columns():
        return []

    deps = RunnerDeps(
        get_card=get_card, list_columns=list_columns, get_agent=world.agents.get,
        resolve_folder=lambda ref, agent_id: (str(world.work), []), same_scope=lambda a, b: True,
        project_exists=lambda ref: True,
    )
    runner = AutomationRunner(store=store, registry=registry, deps=deps, events=EventBus(), max_concurrent=3)
    runner.start()
    yield SimpleNamespace(store=store, runner=runner, host=host)
    await runner.shutdown()
    await store.close()


async def _automation(store, *, max_duration=300, retry_max=0):
    return await store.create_automation({
        "name": "A", "product": "board", "trigger_type": "manual", "command": "Responda só OK.", "params": [],
        "agent_id": "agy", "agent_kind": "gemini", "model": None, "folder_ref": "proj", "use_card_folder": False,
        "permission_mode": "approve_all", "allowed_tools": [], "approve_all_confirmed_at": 1.0,
        "max_duration_seconds": max_duration, "idle_end_seconds": None, "enabled": True, "retry_max": retry_max,
    })


async def _wait(predicate, timeout=5.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = await predicate()
        if value:
            return value
        await asyncio.sleep(0.01)
    raise AssertionError("timed out")


async def _running_attempt(store, run_id, number=1):
    async def attempt():
        rows = await store.attempts_of(run_id)
        return rows[number - 1] if len(rows) >= number and rows[number - 1]["status"] == "running" else None
    return await _wait(attempt)


async def _settled(store, run_id):
    async def run():
        row = await store.get_run(run_id)
        return row if row["status"] not in ("queued", "running") else None
    return await _wait(run)


@pytest.mark.asyncio
async def test_an_agy_run_succeeds_on_exit_0_and_keeps_its_output(rig):
    automation = await _automation(rig.store)
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    attempt = await _running_attempt(rig.store, run["id"])
    proc = FakeProcess.instances[-1]
    assert proc.received[-2:] == ["-p", "Responda só OK."]
    proc.tee.publish(b"OK\r\n")
    proc.exit(0)

    final = await _settled(rig.store, run["id"])
    row = (await rig.store.attempts_of(run["id"]))[0]
    assert final["status"] == "succeeded" and final["failure_kind"] is None
    assert row["agent_kind"] == "gemini" and row["exit_code"] == 0 and row["output_tail"] == "OK\r\n"
    assert row["pty_key"] == f"automation:{attempt['id']}"


@pytest.mark.asyncio
async def test_its_own_print_timeout_fails_as_timeout_and_never_retries(rig):
    automation = await _automation(rig.store, max_duration=60, retry_max=3)
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    await _running_attempt(rig.store, run["id"])
    proc = FakeProcess.instances[-1]
    proc.tee.publish(_wrapped(_TIMEOUT_LINE).encode("utf-8"))
    proc.exit(3)

    final = await _settled(rig.store, run["id"])
    assert final["status"] == "failed" and final["failure_kind"] == "timeout"
    assert len(await rig.store.attempts_of(run["id"])) == 1


@pytest.mark.asyncio
async def test_an_agent_error_waits_for_a_retry_with_the_redacted_status(rig):
    automation = await _automation(rig.store, retry_max=2)
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    await _running_attempt(rig.store, run["id"])
    proc = FakeProcess.instances[-1]
    proc.tee.publish(_UNAVAILABLE_LINE.encode("utf-8"))
    proc.exit(3)

    waiting = await _settled(rig.store, run["id"])
    row = (await rig.store.attempts_of(run["id"]))[0]
    assert waiting["status"] == "waiting_retry"
    assert row["error_kind"] == "agent_error" and row["error_detail"] == "UNAVAILABLE" and row["exit_code"] == 3


@pytest.mark.asyncio
@pytest.mark.parametrize("code", [1, 2])
async def test_a_refused_value_or_flag_fails_without_a_retry(rig, code):
    automation = await _automation(rig.store, retry_max=2)
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    await _running_attempt(rig.store, run["id"])
    FakeProcess.instances[-1].exit(code)

    final = await _settled(rig.store, run["id"])
    assert final["status"] == "failed" and final["failure_kind"] == "nonzero_exit"


@pytest.mark.asyncio
async def test_cancelling_a_running_agy_kills_the_tree(rig):
    automation = await _automation(rig.store)
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    await _running_attempt(rig.store, run["id"])

    await rig.runner.cancel(run["id"])
    final = await _settled(rig.store, run["id"])
    assert final["status"] == "cancelled" and rig.host.kills == [4321]


@pytest.mark.asyncio
async def test_the_runner_time_limit_still_kills_the_tree(rig, monkeypatch):
    """The agy that never ends by itself (a background task, a question nobody answers): the maximum duration ends it."""
    automation = await _automation(rig.store, max_duration=60)
    original = asyncio.wait_for

    async def wait_for(awaitable, timeout):
        if timeout is not None and 59 < timeout <= 60:
            timeout = 0.05
        return await original(awaitable, timeout)

    monkeypatch.setattr(asyncio, "wait_for", wait_for)
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))

    final = await _settled(rig.store, run["id"])
    assert final["status"] == "failed" and final["failure_kind"] == "timeout"
    assert rig.host.kills == [4321]


@pytest.mark.asyncio
async def test_an_agy_shim_is_refused_before_any_process(rig, world):
    (world.bin / "agy.cmd").write_bytes(b"")
    world.agents["agy"].cmd = [str(world.bin / "agy.cmd")]
    automation = await _automation(rig.store)

    with pytest.raises(AutomationError) as caught:
        await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    assert caught.value.code == "agy_cmd_unsupported"
    assert FakeProcess.instances == []


@pytest.mark.asyncio
async def test_a_prompt_too_long_is_refused_at_admission_without_a_process(rig, world):
    automation = await _automation(rig.store)
    await rig.store.update_automation(automation["id"], {"command": "😀" * 15_100 + " Responda só OK."})

    with pytest.raises(AutomationError) as caught:
        await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    assert caught.value.code == "prompt_too_long"
    assert FakeProcess.instances == []
