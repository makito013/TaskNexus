"""The boot of phase 2 (ADR-AUT-17, contingency C51 with the final step of phase D; CA29, CA30): what a restart does
to a run that was running, what it keeps waiting, how the due runs open afterwards, and the boot line. Real stores, fake
executors, an injected clock."""
from __future__ import annotations

import asyncio
import importlib
import os

import pytest
import pytest_asyncio
from fastapi.testclient import TestClient

from app.automation import runner as runner_module
from app.automation.models import TriggerContext
from app.automation.runner import AutomationRunner
from app.automation.store import AutomationStore
from tests.automation_event_rig import automation_values, make_rig
from tests.test_automation_runner_retry import until


@pytest_asyncio.fixture
async def boot_rig(tmp_path):
    rig = await make_rig(tmp_path)
    rig.fresh = None
    yield rig
    if rig.fresh is not None:
        await rig.fresh.shutdown()
    await rig.stop()


async def running_run(rig, *, retry_max=2, attempt_count=1, card_title="Card", snapshot_edit=None):
    """A run whose attempt is live when the server stops: it is `running` in the table and nobody drives it."""
    automation = await rig.automation(trigger_type="manual", retry_max=retry_max, name=f"A {card_title}")
    run = await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=await rig.card(title=card_title)))
    await until(lambda: any(spec.run_id == run["id"] for spec in rig.executor.specs))
    await until(lambda: _attempt_running(rig, run["id"]))
    fields = {"attempt_count": attempt_count}
    if snapshot_edit is not None:
        fields["automation_snapshot"] = snapshot_edit(dict(run["automation_snapshot"]))
    await rig.store.update_run(run["id"], **fields)
    return run


async def _attempt_running(rig, run_id):
    rows = await rig.store.attempts_of(run_id)
    return rows and rows[-1]["status"] == "running"


async def restart(rig, max_concurrent=3) -> dict:
    """Stop the runner as a crash would (no final state) and boot a fresh one on the same table."""
    await rig.runner.shutdown()
    rig.fresh = AutomationRunner(
        store=rig.store, registry=rig.runner.registry, deps=rig.deps, max_concurrent=max_concurrent, clock=rig.clock,
        schedule=rig._schedule,
    )
    return await rig.fresh.reconcile_on_boot()


@pytest.mark.asyncio
@pytest.mark.parametrize("attempt_count,wait", [(1, 60), (2, 300), (3, 900)])
async def test_running_with_retries_left_goes_waiting_with_backoff(boot_rig, attempt_count, wait):
    rig = boot_rig
    run = await running_run(rig, retry_max=3, attempt_count=attempt_count)

    counts = await restart(rig)

    row = await rig.store.get_run(run["id"])
    attempt = (await rig.store.attempts_of(run["id"]))[-1]
    assert counts == {"reconciled": 1, "waiting": 1, "queued": 0}
    assert row["status"] == "waiting_retry" and row["next_attempt_at"] == rig.clock() + wait
    assert row["ended_at"] is None and row["failure_kind"] is None and row["attempt_count"] == attempt_count
    assert attempt["status"] == "interrupted" and attempt["error_kind"] == "server_restart"  # it counts as a try


@pytest.mark.asyncio
async def test_running_without_retries_becomes_interrupted(boot_rig):
    rig = boot_rig
    run = await running_run(rig, retry_max=0)

    counts = await restart(rig)

    row = await rig.store.get_run(run["id"])
    assert counts == {"reconciled": 1, "waiting": 0, "queued": 0}
    assert row["status"] == "interrupted" and row["failure_kind"] == "server_restart" and row["ended_at"] == rig.clock()


@pytest.mark.asyncio
async def test_running_whose_retries_are_used_up_becomes_interrupted(boot_rig):
    rig = boot_rig
    run = await running_run(rig, retry_max=1, attempt_count=2)

    await restart(rig)

    assert (await rig.store.get_run(run["id"]))["status"] == "interrupted"


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel_asked", [False, True])
async def test_running_with_main_outcome_ends_with_on_finish_interrupted(boot_rig, cancel_asked):
    """Phase D (ADR-AUT-17, contingency C51): the main work was written when the server stopped during "Ao finalizar".
    The run ends with that state and `on_finish_interrupted`, never retried (retries are left) and never `cancelled`
    (a cancel asked during the final step stops only the step); the chat of the attempt is closed."""
    rig = boot_rig
    run = await running_run(rig, retry_max=3)
    attempt = (await rig.store.attempts_of(run["id"]))[-1]
    await rig.store.update_attempt(attempt["id"], status="succeeded", ended_at=rig.clock())
    await rig.store.update_run(
        run["id"], main_outcome="succeeded_with_warnings", on_finish_state="running",
        warnings=[{"code": "tools_denied", "tools": ["Bash"]}],
        **({"cancel_requested_at": rig.clock()} if cancel_asked else {}),
    )

    counts = await restart(rig)

    row = await rig.store.get_run(run["id"])
    assert counts == {"reconciled": 1, "waiting": 0, "queued": 0}
    assert row["status"] == "succeeded_with_warnings" and row["on_finish_state"] == "interrupted"
    assert row["warnings"] == [{"code": "tools_denied", "tools": ["Bash"]}, {"code": "on_finish_interrupted"}]
    assert row["failure_kind"] is None and row["ended_at"] == rig.clock() and row["next_attempt_at"] is None
    assert (await rig.store.attempts_of(run["id"]))[-1]["status"] == "succeeded"  # the main work is not rewritten
    assert rig.executor.reconciled == [attempt["id"]]  # its chat is closed even though the attempt row was final
    assert len(rig.executor.specs) == 1  # never retried


@pytest.mark.asyncio
async def test_a_run_whose_reconciliation_raises_is_interrupted_and_the_others_go_on(boot_rig, monkeypatch, caplog):
    rig = boot_rig
    broken = await running_run(rig, retry_max=2, card_title="Secret title")
    healthy = await running_run(rig, retry_max=2, card_title="Other")
    original = AutomationRunner._reconcile_running

    async def reconcile(self, run):
        if run["id"] == broken["id"]:
            raise RuntimeError("boom")
        await original(self, run)

    monkeypatch.setattr(AutomationRunner, "_reconcile_running", reconcile)

    counts = await restart(rig)

    assert counts["reconciled"] == 2
    row = await rig.store.get_run(broken["id"])
    assert row["status"] == "interrupted" and row["failure_kind"] == "server_restart"
    assert (await rig.store.get_run(healthy["id"]))["status"] == "waiting_retry"
    assert broken["id"] in caplog.text and "Secret title" not in caplog.text


@pytest.mark.asyncio
async def test_a_run_whose_interrupted_state_cannot_be_written_stays_running_and_the_boot_ends(boot_rig, monkeypatch):
    rig = boot_rig
    broken = await running_run(rig, retry_max=2, card_title="Broken")
    healthy = await running_run(rig, retry_max=2, card_title="Other")
    original_reconcile, original_update = AutomationRunner._reconcile_running, rig.store.update_run

    async def reconcile(self, run):
        if run["id"] == broken["id"]:
            raise RuntimeError("boom")
        await original_reconcile(self, run)

    async def update_run(run_id, **fields):
        if run_id == broken["id"]:
            raise RuntimeError("database is locked")
        return await original_update(run_id, **fields)

    monkeypatch.setattr(AutomationRunner, "_reconcile_running", reconcile)
    monkeypatch.setattr(rig.store, "update_run", update_run)

    counts = await restart(rig)

    assert counts["reconciled"] == 2
    assert (await rig.store.get_run(broken["id"]))["status"] == "running"  # left for the next boot
    assert (await rig.store.get_run(healthy["id"]))["status"] == "waiting_retry"


@pytest.mark.parametrize("value,expected", [(2, 2), ("2", 2), ("many", 0), (None, 0), (-1, 0), (True, 0), ([], 0)])
def test_count_reads_a_cap_or_counter_as_zero_when_it_is_not_a_number(value, expected):
    assert runner_module._count(value) == expected


@pytest.mark.asyncio
async def test_phase1_snapshot_without_retry_max_is_interrupted(boot_rig):
    rig = boot_rig

    def phase1(snapshot):
        for key in ("retry_max", "on_finish", "trigger_config"):
            snapshot.pop(key, None)
        return snapshot

    run = await running_run(rig, retry_max=6, snapshot_edit=phase1)
    assert "retry_max" not in (await rig.store.get_run(run["id"]))["automation_snapshot"]

    await restart(rig)

    row = await rig.store.get_run(run["id"])
    assert row["status"] == "interrupted" and row["failure_kind"] == "server_restart"


@pytest.mark.asyncio
async def test_running_with_a_cancel_request_is_cancelled_never_waiting(boot_rig):
    rig = boot_rig
    run = await running_run(rig, retry_max=3)
    await rig.store.update_run(run["id"], cancel_requested_at=rig.clock())

    counts = await restart(rig)

    row = await rig.store.get_run(run["id"])
    assert counts["waiting"] == 0
    assert row["status"] == "cancelled" and row["failure_kind"] == "user_cancelled" and row["next_attempt_at"] is None


@pytest.mark.asyncio
async def test_an_attempt_that_had_failed_on_its_own_keeps_its_own_code_at_the_boot(boot_rig):
    """A stop between the write of the attempt and the write of the run: the refusal the attempt recorded decides,
    never a retry the restart would invent."""
    rig = boot_rig
    run = await running_run(rig, retry_max=3)
    attempt = (await rig.store.attempts_of(run["id"]))[-1]
    await rig.store.update_attempt(attempt["id"], status="failed", error_kind="timeout", ended_at=rig.clock())

    await restart(rig)

    row = await rig.store.get_run(run["id"])
    assert row["status"] == "interrupted"
    assert (await rig.store.attempts_of(run["id"]))[-1]["error_kind"] == "timeout"


@pytest.mark.asyncio
async def test_future_waiting_keeps_next_attempt_at(boot_rig):
    rig = boot_rig
    run = await running_run(rig, retry_max=3)
    later = rig.clock() + 900
    await rig.store.update_run(run["id"], status="waiting_retry", next_attempt_at=later)
    attempt = (await rig.store.attempts_of(run["id"]))[-1]
    await rig.store.update_attempt(attempt["id"], status="failed", error_kind="process_exited", ended_at=rig.clock())
    opened = len(rig.executor.specs)

    counts = await restart(rig)
    await asyncio.sleep(0.05)

    row = await rig.store.get_run(run["id"])
    assert counts == {"reconciled": 0, "waiting": 1, "queued": 0}
    assert row["status"] == "waiting_retry" and row["next_attempt_at"] == later
    assert len(rig.executor.specs) == opened
    assert rig.timers[-1] == pytest.approx(900)  # the fresh pump armed its timer to the waiting run


@pytest.mark.asyncio
async def test_due_waiting_runs_after_boot_within_concurrency(boot_rig):
    """5 queued and 1 due waiting run with a limit of 3: never more than 3 open, in the order they became due."""
    rig = boot_rig
    await rig.runner.shutdown()
    idle = AutomationRunner(
        store=rig.store, registry=rig.runner.registry, deps=rig.deps, max_concurrent=3, clock=rig.clock,
        schedule=rig._schedule,
    )  # never started: what it queues stays in the table, as across a restart
    automation = await rig.store.create_automation(automation_values(trigger_type="manual", retry_max=2))
    waiting = await idle.enqueue(automation["id"], TriggerContext(source="manual", card_id=await rig.card(title="W")))
    await rig.store.update_run(
        waiting["id"], status="waiting_retry", attempt_count=1, next_attempt_at=rig.clock() - 30,
    )
    queued = []
    for n in range(5):
        rig.clock.advance(1)
        queued.append(await idle.enqueue(automation["id"], TriggerContext(source="manual", card_id=await rig.card(title=f"Q{n}"))))
    opened_before = len(rig.executor.specs)

    rig.fresh = AutomationRunner(
        store=rig.store, registry=rig.runner.registry, deps=rig.deps, max_concurrent=3, clock=rig.clock,
        schedule=rig._schedule,
    )
    counts = await rig.fresh.reconcile_on_boot()
    await until(lambda: len(rig.executor.specs) - opened_before >= 3)
    await asyncio.sleep(0.05)

    opened = [spec.run_id for spec in rig.executor.specs[opened_before:]]
    assert counts == {"reconciled": 0, "waiting": 1, "queued": 5}
    assert opened == [waiting["id"], queued[0]["id"], queued[1]["id"]]
    assert len(rig.fresh._queues) == 3


@pytest.mark.asyncio
async def test_interrupted_attempt_tree_killed_by_identity(boot_rig, monkeypatch):
    rig = boot_rig
    killed = []
    monkeypatch.setattr(runner_module, "kill_tree_if_same", lambda identity: killed.append(identity) or True)
    run = await running_run(rig, retry_max=2)
    attempt = (await rig.store.attempts_of(run["id"]))[-1]
    await rig.store.update_attempt(attempt["id"], process_identity={"pid": 4242, "created": 99})

    await restart(rig)

    assert [(i.pid, i.created) for i in killed] == [(4242, 99)]
    assert rig.executor.reconciled == [attempt["id"]]  # the chat of the attempt leaves the policy


@pytest.mark.asyncio
async def test_a_second_boot_changes_nothing(boot_rig):
    rig = boot_rig
    run = await running_run(rig, retry_max=2)
    await restart(rig)
    first = await rig.store.get_run(run["id"])
    await rig.fresh.shutdown()
    rig.fresh = None

    counts = await restart(rig)

    assert counts == {"reconciled": 0, "waiting": 1, "queued": 0}
    assert await rig.store.get_run(run["id"]) == first


# -- the boot line of the real app (ADR-AUT-18 b) ----------------------------------------------------------------


def test_boot_line_counts(tmp_path, monkeypatch, capsys):
    from tests.test_chat_endpoints import _boot

    async def seed():
        store = AutomationStore(db_path=str(tmp_path / "sessions.db"))
        await store.initialize()
        automation = await store.create_automation(automation_values(
            trigger_type="manual", agent_id="script", agent_kind="terminal", retry_max=2, allowed_tools=[],
        ))
        snapshot = {"agent_id": "script", "agent_kind": "terminal", "retry_max": 2, "max_duration_seconds": 60}
        base = {"automation_id": automation["id"], "automation_name": "A", "automation_snapshot": snapshot,
                "trigger_source": "manual", "project_ref": "proj"}
        await store.insert_run({**base, "id": "running-1"})
        await store.update_run("running-1", status="running", attempt_count=1)
        await store.insert_attempt("running-1", 1, "script", "terminal")
        await store.insert_run({**base, "id": "waiting-1"})
        await store.update_run("waiting-1", status="waiting_retry", attempt_count=1, next_attempt_at=4_000_000_000.0)
        await store.close()

    asyncio.run(seed())
    with _boot(tmp_path, monkeypatch):
        import app.main as main_mod

        importlib.reload(main_mod)
        with TestClient(main_mod.app) as client:
            running = client.get("/api/automations/runs/running-1").json()
    out = capsys.readouterr().out

    line = next(text for text in out.splitlines() if text.startswith("==> Automações: banco "))
    assert line == (
        f"==> Automações: banco {os.path.abspath(str(tmp_path / 'sessions.db'))}; "
        "1 reconciliadas; 2 em espera; 0 na fila"
    )
    assert running["status"] == "waiting_retry" and running["attempts"][0]["status"] == "interrupted"
