"""The terminal profile against the real Windows PowerShell in a real headless PTY (CA14 as adjusted by R5, ADR-AUT-11,
contingency C19). Opt-in: `AUTOMATION_PTY_REAL=1`. No AI CLI is started."""
from __future__ import annotations

import asyncio
import os
import re
import sys
import tempfile
import time
from types import SimpleNamespace

import pytest

from app.automation.executors.base import AttemptSpec, Failed, TurnEnded
from app.automation.executors.pty import PtyExecutor, TerminalProfile
from app.automation_pty_host import AutomationPtyHost
from app.process_tree import process_identity

pytestmark = [
    pytest.mark.slow,
    pytest.mark.skipif(
        os.getenv("AUTOMATION_PTY_REAL") != "1" or sys.platform != "win32",
        reason="real PowerShell in a PTY: opt-in with AUTOMATION_PTY_REAL=1 (Windows)",
    ),
]

AGENT = SimpleNamespace(id="pwsh", ia="terminal", cmd=["powershell"], env={})


def _spec(script: str, attempt_id: str, extra_env: dict | None = None) -> AttemptSpec:
    return AttemptSpec(
        attempt_id=attempt_id, run_id="run", attempt_no=1, agent_id="pwsh", project_ref="p",
        cwd=tempfile.gettempdir(), add_dirs=(), prompt=None, script=script, extra_env=extra_env or {}, policy=None,
        model=None, max_duration_seconds=60, idle_end_seconds=None,
    )


async def _run(script: str, *, extra_env: dict | None = None, timeout: float = 30.0):
    """Start the script, wait for the first event of the executor; `(event, output, exit_code)`."""
    host = AutomationPtyHost()
    executor = PtyExecutor(TerminalProfile(), host=host, get_agent=lambda _id: AGENT)
    events: asyncio.Queue = asyncio.Queue()
    attempt_id = f"real-{time.monotonic_ns()}"
    handle = await executor.start(_spec(script, attempt_id, extra_env), events.put_nowait)
    try:
        event = await asyncio.wait_for(events.get(), timeout)
        output = host.output_tail(attempt_id)
        return event, output, handle.final_fields()["exit_code"]
    finally:
        await handle.close()
        await host.shutdown()


@pytest.mark.asyncio
async def test_a_native_exit_code_is_the_exit_code_of_the_run():
    event, _, code = await _run("cmd /c exit 3")
    assert code == 3 and event == Failed(kind="nonzero_exit", detail="exit code 3", exit_code=3)


@pytest.mark.asyncio
async def test_a_successful_script_exits_0():
    event, output, code = await _run("Write-Output ok")
    assert code == 0 and event == TurnEnded(outcome="ok") and "ok" in output


@pytest.mark.asyncio
async def test_a_failed_cmdlet_fails_the_run():
    event, _, code = await _run(r"Get-Item C:\nao\existe")
    assert isinstance(event, Failed) and event.kind == "nonzero_exit" and code == 1


@pytest.mark.asyncio
async def test_read_host_fails_at_once_under_noninteractive():
    started = time.monotonic()
    event, _, code = await _run("$answer = Read-Host 'question'")
    assert isinstance(event, Failed) and code != 0
    assert time.monotonic() - started < 20  # it never waits for an answer


@pytest.mark.asyncio
async def test_the_card_values_arrive_literal_in_the_env():
    title = 'x" & %USERPROFILE% $HOME %PATH% — 🙂'
    script = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Write-Output ('<' + $env:TN_CARD_TITLE + '>')"
    event, output, code = await _run(script, extra_env={"TN_CARD_TITLE": title})
    assert code == 0 and event == TurnEnded(outcome="ok")
    assert f"<{title}>" in re.sub(r"\x1b\[[0-9;?]*[A-Za-z]|\r|\n", "", output)


@pytest.mark.asyncio
async def test_a_native_program_waiting_for_stdin_is_killed_with_its_tree_at_the_time_limit():
    """`cmd /c pause` waits for a key: only the time limit ends it (the runner calls `cancel("timeout")`)."""
    host = AutomationPtyHost()
    executor = PtyExecutor(TerminalProfile(), host=host, get_agent=lambda _id: AGENT)
    events: asyncio.Queue = asyncio.Queue()
    script = (
        "$child = Start-Process -FilePath cmd.exe -ArgumentList '/c','pause' -NoNewWindow -PassThru; "
        "Write-Output \"CHILD=$($child.Id)\"; $child.WaitForExit()"
    )
    handle = await executor.start(_spec(script, "real-pause"), events.put_nowait)
    try:
        deadline = time.monotonic() + 20
        child = None
        while child is None and time.monotonic() < deadline:
            await asyncio.sleep(0.2)
            found = re.search(r"CHILD=(\d+)", host.output_tail("real-pause") or "")
            child = int(found.group(1)) if found else None
        assert child is not None and process_identity(child) is not None
        root = handle.refs["process_pid"]
        assert events.empty()  # still waiting for the key

        await handle.cancel("timeout")

        await asyncio.sleep(0.5)
        assert process_identity(child) is None and process_identity(root) is None
        assert events.empty()  # a killed process is not reported as an outcome of its own
    finally:
        await handle.close()
        await host.shutdown()


# -- phase 2 (C): how the real ends are classified for a retry (contract C13) --------------------------------------


async def _runner_rig(tmp_path):
    from app.automation.events import EventBus
    from app.automation.executors.base import ExecutorRegistry
    from app.automation.runner import AutomationRunner
    from app.automation.store import AutomationStore
    from tests.test_automation_runner import make_deps

    store = AutomationStore(db_path=str(tmp_path / "real.db"))
    await store.initialize()
    host = AutomationPtyHost()
    registry = ExecutorRegistry()
    registry.register(PtyExecutor(TerminalProfile(), host=host, get_agent=lambda _id: AGENT))
    deps = make_deps(get_agent=lambda agent_id: AGENT if agent_id == "pwsh" else None,
                     resolve_folder=lambda ref, agent_id: (tempfile.gettempdir(), []))
    runner = AutomationRunner(store=store, registry=registry, deps=deps, events=EventBus(), max_concurrent=1)
    runner.start()
    automation_base = {
        "name": "Real", "product": "board", "trigger_type": "manual", "params": [], "agent_id": "pwsh",
        "agent_kind": "terminal", "model": None, "folder_ref": "proj", "use_card_folder": False,
        "permission_mode": "tool_list", "allowed_tools": [], "approve_all_confirmed_at": None,
        "max_duration_seconds": 60, "idle_end_seconds": None, "enabled": True, "retry_max": 2,
    }
    return SimpleNamespace(store=store, host=host, runner=runner, automation_base=automation_base)


async def _settled(store, run_id, timeout=30.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        run = await store.get_run(run_id)
        if run["status"] not in ("queued", "running"):
            return run
        await asyncio.sleep(0.2)
    raise AssertionError("the run did not settle in time")


@pytest.mark.asyncio
async def test_exit_3_is_classified_retryable(tmp_path):
    from app.automation.models import TriggerContext

    rig = await _runner_rig(tmp_path)
    try:
        automation = await rig.store.create_automation({**rig.automation_base, "command": "exit 3"})
        run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
        settled = await _settled(rig.store, run["id"])
        attempt = (await rig.store.attempts_of(run["id"]))[0]
        assert settled["status"] == "waiting_retry" and settled["next_attempt_at"] - time.time() > 30
        assert attempt["error_kind"] == "nonzero_exit" and attempt["exit_code"] == 3
    finally:
        await rig.runner.shutdown()
        await rig.host.shutdown()
        await rig.store.close()


@pytest.mark.asyncio
async def test_pause_timeout_is_not_retryable(tmp_path, monkeypatch):
    from app.automation.models import TriggerContext
    from tests.test_automation_pty_executor import _shrink_wait_for

    monkeypatch.setattr(asyncio, "wait_for", _shrink_wait_for(asyncio.wait_for, 60, 3.0))
    rig = await _runner_rig(tmp_path)
    try:
        automation = await rig.store.create_automation({**rig.automation_base, "command": "cmd /c pause"})
        run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
        settled = await _settled(rig.store, run["id"])
        assert settled["status"] == "failed" and settled["failure_kind"] == "timeout"
        assert settled["warnings"] == [] and settled["next_attempt_at"] is None
        attempt = (await rig.store.attempts_of(run["id"]))[0]
        assert process_identity(attempt["process_pid"]) is None  # the tree died at the time limit
    finally:
        await rig.runner.shutdown()
        await rig.host.shutdown()
        await rig.store.close()
