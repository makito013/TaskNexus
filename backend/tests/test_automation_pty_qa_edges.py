"""QA edges of phase D (PtyExecutor, AutomationPtyHost, notify): the real app wiring, notify tokens across attempts,
races between the ends of a run (notify, exit status watcher, natural EOF, kill), a kill that is interrupted, the
final fields of the attempt on every end, and the codex trust precondition."""
from __future__ import annotations

import asyncio
import sys
import tempfile
import time

import pytest

from app.automation import runner as runner_module
from app.automation.errors import AutomationError
from app.automation.executors.pty import PtyExecutor
from app.automation.models import TriggerContext
from app.automation.notify_registry import NotifyRegistry, prompt_sha256
from app.automation_pty_host import AutomationPtyHost
from tests.registry_helpers import make_client
from tests.test_automation_pty_executor import (  # noqa: F401 - fixtures
    _automation, _final_run, _started, executors, host, rig, spec, world,
)
from tests.test_automation_pty_host import FakeProcess

needs_windows_folder_keys = pytest.mark.skipif(
    sys.platform != "win32",
    reason="the trust fixture writes the folder in lower case with backslashes, which only Windows reads as the same folder",
)


# -- the real app ---------------------------------------------------------------------------------------------------


@pytest.fixture
def booted(tmp_path):
    with make_client(tmp_path, env_extra={"AUTOMATION_MAX_CONCURRENT": "3"}) as (client, main_mod):
        yield client, main_mod


def test_the_real_app_routes_the_notify_to_its_own_registry_and_only_to_the_attempt_of_the_token(booted):
    client, main_mod = booted
    registry = main_mod.automation_notify_registry
    ends_a, ends_b = [], []
    entry_a = registry.register("att-a", prompt_sha256("prompt a"), ends_a.append)
    entry_b = registry.register("att-b", prompt_sha256("prompt b"), ends_b.append)
    try:
        block_a = {"thread_id": "th-a", "input_count": 1, "last_input_sha256": prompt_sha256("prompt a")}

        # The token of B with the turn of A: B hears a mismatch, A hears nothing.
        response = client.post("/api/hooks/automation-notify", json={"session_id": entry_b.token, "codex": block_a})
        assert response.status_code == 200
        assert ends_a == [] and ends_b == [] and entry_b.prompt_echo_ok is False and entry_a.prompt_echo_ok is None

        # A forged token (one character off) changes nothing.
        forged = entry_a.token[:-1] + ("A" if entry_a.token[-1] != "A" else "B")
        assert client.post("/api/hooks/automation-notify", json={"token": forged, "codex": block_a}).status_code == 200
        assert ends_a == []

        response = client.post("/api/hooks/automation-notify", json={"session_id": entry_a.token, "codex": block_a})
        assert response.status_code == 200 and ends_a == ["th-a"] and entry_a.prompt_echo_ok is True
    finally:
        registry.unregister(entry_a)
        registry.unregister(entry_b)


def test_the_real_app_registers_the_codex_and_terminal_executors(booted):
    _client, main_mod = booted
    assert isinstance(main_mod.automation_registry.get("codex"), PtyExecutor)
    assert isinstance(main_mod.automation_registry.get("terminal"), PtyExecutor)


def test_the_v2_codex_overrides_do_not_change_without_a_notify_argv(booted, tmp_path):
    _client, main_mod = booted
    plain = main_mod._build_codex_config_overrides("proj::codex", str(tmp_path))
    assert plain == main_mod._build_codex_config_overrides("proj::codex", str(tmp_path), notify_argv=None)
    notify = [item for item in plain if item.startswith("notify=")]
    assert notify == [f"notify={main_mod._toml_literal_array(main_mod._build_codex_notify_argv('proj::codex'))}"]
    assert "automation-notify" not in " ".join(plain)


def test_the_automation_notify_argv_carries_the_token_and_the_automation_route(booted, tmp_path):
    _client, main_mod = booted
    argv = main_mod._automation_notify_argv("tok-123")
    assert argv[2] == "tok-123" and argv[1].endswith("codex_notify_adapter.py")
    assert argv[3].endswith("/api/hooks/automation-notify")
    overrides = main_mod._build_codex_config_overrides("automation:att", str(tmp_path), notify_argv=argv)
    joined = " ".join(overrides)
    assert "tok-123" in joined and "/api/hooks/stop" not in joined


# -- the notify registry ----------------------------------------------------------------------------------------


def test_a_notify_after_the_attempt_closed_is_an_unknown_token():
    registry = NotifyRegistry()
    ends = []
    entry = registry.register("att", prompt_sha256("p"), ends.append)
    registry.unregister(entry)
    outcome = registry.deliver(entry.token, {"thread_id": "t", "input_count": 1, "last_input_sha256": prompt_sha256("p")})
    assert outcome == "unknown_token" and ends == []


@pytest.mark.parametrize("token", [None, 123, ["x"], {"a": 1}, ""])
def test_a_token_that_is_not_a_string_is_unknown(token):
    registry = NotifyRegistry()
    registry.register("att", prompt_sha256("p"), lambda _t: None)
    assert registry.deliver(token, {"input_count": 1}) == "unknown_token"


# -- races between the ends of a session (host) ---------------------------------------------------------------------


def _drain(queue):
    items = []
    while not queue.empty():
        items.append(queue.get_nowait())
    return items


@pytest.mark.asyncio
async def test_a_late_eof_after_the_watcher_ended_the_session_changes_nothing():
    status = {"code": None}
    host = AutomationPtyHost(
        process_factory=FakeProcess, kill_tree=lambda pid: None, identity_of=lambda pid: None,
        exit_status=lambda proc: status["code"], exit_poll_seconds=0.01, exit_grace_seconds=0.03,
    )
    hosted = host.spawn("late", ["x"], tempfile.gettempdir())
    sub = hosted.tee.subscribe()
    status["code"] = 5
    await asyncio.wait_for(hosted.exited.wait(), 2)
    hosted.proc.exit(0)  # the EOF arrives after the watcher closed the session
    await asyncio.sleep(0.02)

    assert hosted.exit_code == 5 and hosted.proc.terminated == 1
    assert _drain(sub.queue) == [None]  # the tee closed exactly once
    await host.shutdown()


@pytest.mark.asyncio
async def test_a_kill_during_the_grace_of_the_watcher_wins_and_ends_once():
    events = []

    async def kill_tree(pid):
        events.append("kill_tree")

    host = AutomationPtyHost(
        process_factory=FakeProcess, kill_tree=kill_tree, identity_of=lambda pid: None,
        exit_status=lambda proc: 9, exit_poll_seconds=0.01, exit_grace_seconds=0.2,
    )
    hosted = host.spawn("race", ["x"], tempfile.gettempdir())
    sub = hosted.tee.subscribe()
    await asyncio.sleep(0.05)  # the watcher saw the status and is waiting for the EOF
    await host.kill("race")
    await asyncio.sleep(0.3)  # past the grace: the watcher must not end it again

    assert hosted.exit_code is None and hosted.proc.terminated == 1 and events == ["kill_tree"]
    assert _drain(sub.queue) == [None]
    await host.shutdown()


@pytest.mark.asyncio
async def test_a_kill_cancelled_midway_can_still_be_completed():
    calls = []
    never = asyncio.Event()

    async def kill_tree(pid):
        calls.append(pid)
        if len(calls) == 1:
            await never.wait()  # taskkill stuck behind a saturated thread pool, say

    host = AutomationPtyHost(process_factory=FakeProcess, kill_tree=kill_tree, identity_of=lambda pid: None)
    hosted = host.spawn("stuck", ["x"], tempfile.gettempdir())
    with pytest.raises(asyncio.TimeoutError):
        await asyncio.wait_for(host.kill("stuck"), 0.05)  # what the runner's cancel confirmation does

    await asyncio.wait_for(host.kill("stuck"), 1.0)
    assert hosted.exited.is_set()


@pytest.mark.asyncio
async def test_shutdown_returns_after_a_kill_that_was_cancelled_midway():
    never = asyncio.Event()

    async def kill_tree(pid):
        await never.wait()

    host = AutomationPtyHost(process_factory=FakeProcess, kill_tree=kill_tree, identity_of=lambda pid: None)
    host.spawn("stuck", ["x"], tempfile.gettempdir())
    task = asyncio.ensure_future(host.kill("stuck"))
    await asyncio.sleep(0.01)
    task.cancel()  # the runner's task cancelled by its own shutdown while it was killing
    await asyncio.gather(task, return_exceptions=True)

    await asyncio.wait_for(host.shutdown(), 1.0)


# -- through the runner: one final state, the final fields on every end ---------------------------------------------


@pytest.mark.asyncio
@needs_windows_folder_keys
async def test_a_repeated_notify_and_a_later_exit_finish_the_run_once(rig):
    finished = []
    rig.runner.events.subscribe(lambda topic, payload: finished.append(payload) if topic == "run.finished" else None)
    automation = await _automation(rig.store, "codex", "reply ok")
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    await _started(rig.store, run["id"])
    token = next(iter(rig.notify._entries))
    block = {"thread_id": "th", "input_count": 1, "last_input_sha256": prompt_sha256("reply ok")}
    rig.notify.deliver(token, block)
    rig.notify.deliver(token, {"thread_id": "th", "input_count": 2, "last_input_sha256": "x"})  # same thread
    FakeProcess.instances[-1].exit(0)

    final = await _final_run(rig.store, run["id"])
    await asyncio.sleep(0.1)
    assert final["status"] == "succeeded"
    assert [p for p in finished if p["run_id"] == run["id"]] == [{"run_id": run["id"], "status": "succeeded"}]
    assert (await rig.store.get_run(run["id"]))["status"] == "succeeded"


@pytest.mark.asyncio
@needs_windows_folder_keys
async def test_a_mismatched_echo_then_silence_is_no_turn_end_and_records_the_failed_proof(rig, monkeypatch):
    automation = await _automation(rig.store, "codex", "reply ok")
    await rig.store.update_automation(automation["id"], {"idle_end_seconds": 1})
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    await _started(rig.store, run["id"])
    proc = FakeProcess.instances[-1]
    token = next(iter(rig.notify._entries))
    rig.notify.deliver(token, {"thread_id": "th", "input_count": 1, "last_input_sha256": prompt_sha256("other")})
    proc.tee.publish(b"tui frame")
    proc.tee.last_byte_at = time.monotonic() - 5

    final = await _final_run(rig.store, run["id"])
    row = (await rig.store.attempts_of(run["id"]))[0]
    assert final["status"] == "failed" and final["failure_kind"] == "no_turn_end"
    assert row["prompt_echo_ok"] is False and row["codex_thread_id"] is None
    assert row["output_tail"] == "tui frame" and row["exit_code"] is None
    assert proc.terminated == 1 and rig.notify._entries == {}


@pytest.mark.asyncio
@needs_windows_folder_keys
async def test_a_codex_process_that_exits_first_records_its_exit_code(rig):
    automation = await _automation(rig.store, "codex", "reply ok")
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    await _started(rig.store, run["id"])
    FakeProcess.instances[-1].tee.publish(b"boom")
    FakeProcess.instances[-1].exit(2)

    await _final_run(rig.store, run["id"])
    row = (await rig.store.attempts_of(run["id"]))[0]
    assert row["exit_code"] == 2 and row["output_tail"] == "boom" and row["error_kind"] == "process_exited"


@pytest.mark.asyncio
async def test_a_cancelled_terminal_keeps_its_output_tail_and_no_exit_code(rig):
    automation = await _automation(rig.store, "pwsh", "cmd /c pause")
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    await _started(rig.store, run["id"])
    FakeProcess.instances[-1].tee.publish(b"Press any key")
    await rig.runner.cancel(run["id"])

    final = await _final_run(rig.store, run["id"])
    row = (await rig.store.attempts_of(run["id"]))[0]
    assert final["status"] == "cancelled"
    assert row["output_tail"] == "Press any key" and row["exit_code"] is None and row["prompt_echo_ok"] is None


@pytest.mark.asyncio
async def test_a_kill_slower_than_the_cancel_confirmation_still_frees_the_slot(rig, monkeypatch):
    monkeypatch.setattr(runner_module, "CANCEL_CONFIRM_SECONDS", 0.05)
    never = asyncio.Event()

    async def stuck_kill_tree(pid):
        await never.wait()

    rig.host._kill_tree = stuck_kill_tree
    automation = await _automation(rig.store, "pwsh", "cmd /c pause")
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))
    await _started(rig.store, run["id"])
    await rig.runner.cancel(run["id"])
    final = await _final_run(rig.store, run["id"])
    assert final["status"] == "cancelled"

    try:
        deadline = time.monotonic() + 1.0
        while run["id"] in rig.runner._queues and time.monotonic() < deadline:
            await asyncio.sleep(0.02)
        assert run["id"] not in rig.runner._queues
    finally:
        # Unstick the session by hand so the fixtures' shutdown does not hang on the very bug under test.
        for hosted in list(rig.host._sessions.values()):
            hosted.exited.set()


# -- the codex trust precondition -----------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_an_untrusted_folder_is_refused_before_any_row_or_process(rig, world):
    (world.home / "config.toml").write_text("[projects.'c:\\\\elsewhere']\ntrust_level = \"trusted\"\n", encoding="utf-8")
    automation = await _automation(rig.store, "codex", "reply ok")

    with pytest.raises(AutomationError) as caught:
        await rig.runner.enqueue(automation["id"], TriggerContext(source="manual"))

    assert caught.value.code == "codex_project_not_trusted" and caught.value.status == 422
    assert FakeProcess.instances == [] and rig.notify._entries == {}
    assert await rig.store.next_queued() is None


# -- a NUL in a card value (contingency C19: TN_* reach the child literally, one variable each) ----------------------


@pytest.mark.asyncio
async def test_a_nul_in_a_card_value_never_reaches_the_environment_block(world, host):
    terminal, _, _ = executors(world, host)
    title = "harmless\x00COR_ENABLE_PROFILING=1\x00COR_PROFILER_PATH=C:\\evil.dll"
    try:
        await terminal.start(spec(world, script="Write-Output $env:TN_CARD_TITLE",
                                  extra_env={"TN_CARD_TITLE": title}), lambda event: None)
    except Exception:  # noqa: BLE001 - refusing the run is an acceptable answer too
        assert FakeProcess.instances == []
        return
    literal = FakeProcess.instances[-1].literal_env
    assert all("\x00" not in value for value in literal.values())


def test_a_card_title_with_a_nul_is_stored_and_becomes_a_run_value(booted):
    """Reachability of bug 2: the card API keeps a NUL in the title and the run context passes it on unchanged."""
    from app.automation import context

    client, _main_mod = booted
    response = client.post("/api/cards", json={"titulo": "ok\u0000QA_INJECTED=1", "projeto_id": "qa-proj"})
    assert response.status_code == 201, response.text
    card = response.json()
    assert card["titulo"] == "ok\x00QA_INJECTED=1"
    assert context.card_values(card)["card.title"] == "ok\x00QA_INJECTED=1"
