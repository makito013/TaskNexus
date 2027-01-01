"""The runner (ADR-AUT-03, contract C5) with a scripted executor: the queue and its limit, the table of states, the
time limit, cancel, the boot, the shutdown and the logs. The store is real, in `tmp_path`."""
from __future__ import annotations

import asyncio
import logging
from types import SimpleNamespace

import pytest
import pytest_asyncio

from app.automation import runner as runner_module
from app.automation.errors import AutomationError
from app.automation.events import EventBus
from app.automation.executors.base import (
    Closed, ExecutorRegistry, Failed, PreflightError, RateLimited, StartError, TurnEnded, ExecutorCapabilities,
)
from app.automation.models import TriggerContext
from app.automation.runner import AutomationRunner, RunnerDeps, resolve_max_concurrent
from app.automation.store import AutomationStore

SECRET_TITLE = "Secret card title 8f3a"
SECRET_COMMAND = "do the secret thing"
CAPS = ExecutorCapabilities(
    agent_kind="claude", panel="chat", tool_allowlist=True, approve_all=True, slash_commands=False,
    template_mode="inline_data", send_followup=False, structured_rate_limit=True,
    never_waits_for_approval="guaranteed", max_duration_required=False, idle_end=False,
)


class FakeHandle:
    def __init__(self, key: str, hang_on_cancel: bool = False):
        self.refs = {"chat_session_key": key}
        self.cancelled: list[str] = []
        self.closed = 0
        self._hang = hang_on_cancel

    async def send(self, text):
        raise NotImplementedError

    async def cancel(self, reason):
        self.cancelled.append(reason)
        if self._hang:
            await asyncio.sleep(3600)

    async def close(self):
        self.closed += 1


class FakeExecutor:
    agent_kind = "claude"

    def __init__(self):
        self.capacity = True
        self.preflight_error: PreflightError | None = None
        self.start_errors: list[Exception] = []
        self.specs = []
        self.sinks = []
        self.handles: list[FakeHandle] = []
        self.preflighted = []
        self.reconciled = []
        self.shut_down = 0
        self.hang_on_cancel = False
        self.busy_keys: set[str] = set()  # the conversations somebody is working in
        self.busy_asked: list[str] = []

    def capabilities(self):
        return CAPS

    def has_capacity(self):
        return self.capacity

    async def preflight(self, spec):
        self.preflighted.append(spec)
        if self.preflight_error:
            raise self.preflight_error

    async def start(self, spec, sink):
        if self.start_errors:
            raise self.start_errors.pop(0)
        self.specs.append(spec)
        self.sinks.append(sink)
        handle = FakeHandle(spec.resume_session_key or f"chat-{len(self.handles) + 1}", self.hang_on_cancel)
        self.handles.append(handle)
        return handle

    async def conversation_busy(self, session_key):
        self.busy_asked.append(session_key)
        return session_key in self.busy_keys

    async def reconcile(self, attempt):
        self.reconciled.append(attempt["id"])

    def shutdown(self):
        self.shut_down += 1


CARDS = {n: {"id": n, "titulo": f"{SECRET_TITLE} {n}", "descricao": "d", "status": "a_fazer", "tipo": "bug",
             "prioridade": "alta", "prazo": "2026-12-31", "projeto_id": "proj", "deleted_at": None} for n in range(1, 20)}


def make_deps(**overrides) -> RunnerDeps:
    async def get_card(card_id):
        return CARDS.get(card_id)

    async def list_columns():
        return [{"slug": "a_fazer", "label": "A fazer"}]

    base = dict(
        get_card=get_card, list_columns=list_columns,
        get_agent=lambda agent_id: SimpleNamespace(id=agent_id, ia="claude") if agent_id == "claude" else None,
        resolve_folder=lambda ref, agent_id: (f"C:/work/{ref}", []),
        same_scope=lambda a, b: a.split("/")[0] == b.split("/")[0], project_exists=lambda ref: True,
    )
    base.update(overrides)
    return RunnerDeps(**base)


@pytest_asyncio.fixture
async def rig(tmp_path):
    store = AutomationStore(db_path=str(tmp_path / "a.db"))
    await store.initialize()
    executor = FakeExecutor()
    registry = ExecutorRegistry()
    registry.register(executor)
    events = EventBus()
    seen = []
    events.subscribe(lambda topic, payload: seen.append((topic, payload["run_id"])))
    runner = AutomationRunner(store=store, registry=registry, deps=make_deps(), events=events, max_concurrent=3)
    runner.start()
    automation = await store.create_automation({
        "name": "Review", "product": "board", "trigger_type": "manual", "command": f"{SECRET_COMMAND} {{{{card.title}}}}",
        "params": [], "agent_id": "claude", "agent_kind": "claude", "model": None, "folder_ref": "proj",
        "use_card_folder": True, "permission_mode": "tool_list", "allowed_tools": ["Read"],
        "approve_all_confirmed_at": None, "max_duration_seconds": 3600, "idle_end_seconds": None, "enabled": True,
        "retry_max": 0,  # phase 1 semantics: the first failure is final (the retries have their own tests)
    })
    rig = SimpleNamespace(store=store, executor=executor, runner=runner, automation=automation, events=seen, registry=registry)
    yield rig
    await runner.shutdown()
    await store.close()


async def until(predicate, timeout=5.0):
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        value = await predicate() if asyncio.iscoroutinefunction(predicate) else predicate()
        if value:
            return value
        await asyncio.sleep(0.01)
    raise AssertionError("condition not reached in time")


async def enqueue(rig, card_id, **kw):
    return await rig.runner.enqueue(rig.automation["id"], TriggerContext(card_id=card_id, **kw))


async def status_of(rig, run_id):
    return (await rig.store.get_run(run_id))["status"]


async def reaches(rig, run_id, status):
    async def check():
        return await status_of(rig, run_id) == status
    await until(check)


# -- the queue and its limit ----------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_four_runs_with_a_limit_of_three_leave_one_queued_until_one_ends(rig):
    runs = [await enqueue(rig, n) for n in (1, 2, 3, 4)]

    await until(lambda: len(rig.executor.handles) == 3)
    await asyncio.sleep(0.1)
    assert [await status_of(rig, r["id"]) for r in runs] == ["running", "running", "running", "queued"]
    rig.executor.sinks[0](TurnEnded("ok"))
    await reaches(rig, runs[0]["id"], "succeeded")
    await until(lambda: len(rig.executor.handles) == 4)
    assert await status_of(rig, runs[3]["id"]) == "running"


@pytest.mark.asyncio
async def test_the_queue_starts_runs_in_the_order_they_arrived(rig):
    rig.runner.max_concurrent = 1
    runs = [await enqueue(rig, n) for n in (1, 2, 3)]

    for position in range(3):
        await until(lambda: len(rig.executor.specs) == position + 1)
        assert rig.executor.specs[position].run_id == runs[position]["id"]
        rig.executor.sinks[position](TurnEnded("ok"))
        await reaches(rig, runs[position]["id"], "succeeded")


@pytest.mark.asyncio
async def test_without_a_free_slot_the_run_waits_and_no_try_is_used(rig):
    rig.executor.capacity = False
    run = await enqueue(rig, 1)

    await asyncio.sleep(0.2)
    row = await rig.store.get_run(run["id"])
    assert row["status"] == "queued" and row["attempt_count"] == 0 and await rig.store.attempts_of(run["id"]) == []
    rig.executor.capacity = True
    rig.runner.wake()
    await reaches(rig, run["id"], "running")


@pytest.mark.asyncio
async def test_a_capacity_error_on_start_puts_the_run_back_in_the_queue_without_using_a_try(rig, monkeypatch):
    monkeypatch.setattr(runner_module, "CAPACITY_RETRY_SECONDS", 0.05)
    rig.executor.start_errors = [StartError("capacity", "no slot", retry_later=True)]
    run = await enqueue(rig, 1)

    await until(lambda: len(rig.executor.handles) == 1)
    attempts = await rig.store.attempts_of(run["id"])
    assert [(a["attempt_no"], a["status"]) for a in attempts] == [(1, "abandoned"), (2, "running")]
    assert (await rig.store.get_run(run["id"]))["attempt_count"] == 1  # one try, the abandoned one did not count


# -- the table of states (C5) ---------------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("event,run_status,attempt_status,kind", [
    (TurnEnded("ok"), "succeeded", "succeeded", None),
    (TurnEnded("warnings", denials=("Write", "Bash")), "succeeded_with_warnings", "succeeded_with_warnings", None),
    (Failed("turn_failed", detail="subtype=error", api_error_status=500), "failed", "failed", "turn_failed"),
    (RateLimited(resets_at=1_900_000_000.0), "failed", "failed", "rate_limited"),
    (Closed(exit_code=None), "failed", "failed", "process_exited"),
])
async def test_each_event_of_the_executor_ends_the_run_in_its_state(rig, event, run_status, attempt_status, kind):
    run = await enqueue(rig, 1)
    await until(lambda: rig.executor.sinks)

    rig.executor.sinks[0](event)

    await reaches(rig, run["id"], run_status)
    row = await rig.store.get_run(run["id"])
    attempt = (await rig.store.attempts_of(run["id"]))[0]
    assert row["failure_kind"] == kind and attempt["status"] == attempt_status and attempt["error_kind"] == kind
    assert row["ended_at"] is not None and attempt["ended_at"] is not None
    await until(lambda: rig.executor.handles[0].closed == 1)  # closed after the state was written
    if isinstance(event, TurnEnded) and event.denials:
        assert row["warnings"] == [{"code": "tools_denied", "tools": ["Write", "Bash"]}]
        assert attempt["permission_denials"] == ["Write", "Bash"]
    if isinstance(event, RateLimited):
        assert attempt["resets_at"] == 1_900_000_000.0
    if isinstance(event, Failed):
        assert attempt["api_error_status"] == 500


@pytest.mark.asyncio
async def test_an_event_after_the_end_never_rewrites_the_final_state(rig):
    run = await enqueue(rig, 1)
    await until(lambda: rig.executor.sinks)
    rig.executor.sinks[0](TurnEnded("ok"))
    await reaches(rig, run["id"], "succeeded")

    rig.executor.sinks[0](Failed("turn_failed"))
    await asyncio.sleep(0.1)

    assert await status_of(rig, run["id"]) == "succeeded"


@pytest.mark.asyncio
async def test_the_time_limit_ends_the_run_failed_and_stops_the_executor(rig):
    await rig.store.update_automation(rig.automation["id"], {"max_duration_seconds": 0.3})
    run = await enqueue(rig, 1)

    await reaches(rig, run["id"], "failed")
    row = await rig.store.get_run(run["id"])
    assert row["failure_kind"] == "timeout"
    assert rig.executor.handles[0].cancelled == ["timeout"]


@pytest.mark.asyncio
async def test_a_start_that_fails_ends_the_run_with_the_code_and_keeps_the_chat_key(rig):
    rig.executor.start_errors = [StartError("spawn_failed", "the CLI did not start", session_key="chat-dead")]
    run = await enqueue(rig, 1)

    await reaches(rig, run["id"], "failed")
    attempt = (await rig.store.attempts_of(run["id"]))[0]
    assert (await rig.store.get_run(run["id"]))["failure_kind"] == "spawn_failed"
    assert attempt["chat_session_key"] == "chat-dead" and attempt["error_kind"] == "spawn_failed"


@pytest.mark.asyncio
async def test_an_unexpected_exception_of_the_executor_is_a_spawn_failure_and_the_runner_goes_on(rig):
    rig.executor.start_errors = [RuntimeError("boom")]
    first = await enqueue(rig, 1)
    second = await enqueue(rig, 2)

    await reaches(rig, first["id"], "failed")
    await until(lambda: rig.executor.sinks)
    assert (await rig.store.get_run(first["id"]))["failure_kind"] == "spawn_failed"
    assert await status_of(rig, second["id"]) == "running"


# -- cancel ---------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_cancelling_a_queued_run_opens_nothing(rig):
    rig.executor.capacity = False
    run = await enqueue(rig, 1)

    cancelled = await rig.runner.cancel(run["id"])

    assert cancelled["status"] == "cancelled" and cancelled["failure_kind"] == "user_cancelled"
    rig.executor.capacity = True
    rig.runner.wake()
    await asyncio.sleep(0.1)
    assert rig.executor.handles == [] and await rig.store.attempts_of(run["id"]) == []


@pytest.mark.asyncio
async def test_cancelling_a_running_run_stops_the_executor_and_ends_cancelled(rig):
    run = await enqueue(rig, 1)
    await until(lambda: rig.executor.handles)

    await rig.runner.cancel(run["id"])

    await reaches(rig, run["id"], "cancelled")
    assert rig.executor.handles[0].cancelled == ["user"]
    assert (await rig.store.attempts_of(run["id"]))[0]["status"] == "cancelled"
    with pytest.raises(AutomationError) as again:
        await rig.runner.cancel(run["id"])
    assert again.value.code == "run_already_finished"


@pytest.mark.asyncio
async def test_a_cancel_sent_while_the_executor_is_starting_is_served_as_soon_as_the_start_returns(rig):
    release = asyncio.Event()
    original = rig.executor.start

    async def slow_start(spec, sink):
        await release.wait()
        return await original(spec, sink)

    rig.executor.start = slow_start
    run = await enqueue(rig, 1)
    await until(lambda: rig.runner._tasks.get(run["id"]))
    await rig.runner.cancel(run["id"])
    assert (await rig.store.get_run(run["id"]))["status"] == "running"  # nothing to stop yet

    release.set()

    await reaches(rig, run["id"], "cancelled")
    assert rig.executor.handles[0].cancelled == ["user"]


@pytest.mark.asyncio
async def test_a_cancel_sent_while_the_start_ends_in_retry_later_ends_cancelled_and_opens_nothing(rig):
    release = asyncio.Event()

    async def slow_start(spec, sink):
        await release.wait()
        raise StartError("capacity", "no slot", retry_later=True)

    rig.executor.start = slow_start
    run = await enqueue(rig, 1)
    await until(lambda: rig.runner._tasks.get(run["id"]))
    await rig.runner.cancel(run["id"])

    release.set()

    await reaches(rig, run["id"], "cancelled")
    await asyncio.sleep(0.1)  # a requeue would show up as a second attempt
    final = await rig.store.get_run(run["id"])
    attempts = await rig.store.attempts_of(run["id"])
    assert final["status"] == "cancelled" and final["failure_kind"] == "user_cancelled"
    assert len(attempts) == 1 and attempts[0]["status"] == "cancelled"
    assert rig.executor.handles == []


@pytest.mark.asyncio
async def test_a_queued_run_that_carries_a_cancel_request_is_never_opened(rig):
    rig.executor.capacity = False
    run = await enqueue(rig, 1)
    await rig.store.update_run(run["id"], only_if=("queued",), cancel_requested_at=1.0)
    rig.executor.capacity = True
    rig.runner.wake()

    await reaches(rig, run["id"], "cancelled")
    assert rig.executor.handles == [] and await rig.store.attempts_of(run["id"]) == []


@pytest.mark.asyncio
async def test_a_failed_bookkeeping_after_the_start_closes_the_handle_and_fails_the_run(rig, monkeypatch):
    original = rig.store.update_attempt

    async def broken(attempt_id, **fields):
        if fields.get("status") == "running":
            raise RuntimeError("store down")
        return await original(attempt_id, **fields)

    monkeypatch.setattr(rig.store, "update_attempt", broken)
    run = await enqueue(rig, 1)

    await reaches(rig, run["id"], "failed")
    assert (await rig.store.get_run(run["id"]))["failure_kind"] == "spawn_failed"
    assert rig.executor.handles[0].closed == 1


@pytest.mark.asyncio
async def test_a_cancel_the_executor_never_confirms_still_ends_cancelled(rig, monkeypatch):
    monkeypatch.setattr(runner_module, "CANCEL_CONFIRM_SECONDS", 0.2)
    rig.executor.hang_on_cancel = True
    run = await enqueue(rig, 1)
    await until(lambda: rig.executor.handles)

    await rig.runner.cancel(run["id"])

    await reaches(rig, run["id"], "cancelled")


@pytest.mark.asyncio
async def test_cancelling_an_unknown_run_is_not_found(rig):
    with pytest.raises(AutomationError) as caught:
        await rig.runner.cancel("nope")
    assert caught.value.code == "run_not_found"


# -- enqueue ---------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_two_concurrent_runs_of_one_pair_give_one_run_and_a_409_naming_the_active_one(rig):
    outcomes = await asyncio.gather(enqueue(rig, 5), enqueue(rig, 5), return_exceptions=True)

    runs = [o for o in outcomes if isinstance(o, dict)]
    errors = [o for o in outcomes if isinstance(o, AutomationError)]
    assert len(runs) == 1 and len(errors) == 1
    assert errors[0].code == "run_already_active" and errors[0].extra["run_id"] == runs[0]["id"]
    await enqueue(rig, 6)  # another card runs in parallel


@pytest.mark.asyncio
async def test_a_refused_run_leaves_no_row_and_opens_nothing(rig):
    rig.executor.preflight_error = PreflightError("command_not_found", "no such command")
    with pytest.raises(AutomationError) as preflight:
        await enqueue(rig, 1)
    rig.executor.preflight_error = None
    with pytest.raises(AutomationError) as no_card:
        await enqueue(rig, 999)
    with pytest.raises(AutomationError) as required:
        await rig.runner.enqueue(rig.automation["id"], TriggerContext())
    await rig.store.update_automation(rig.automation["id"], {"enabled": False})
    with pytest.raises(AutomationError) as disabled:
        await enqueue(rig, 1)

    assert [e.value.code for e in (preflight, no_card, required, disabled)] == [
        "command_not_found", "card_not_found", "card_required", "automation_disabled"]
    assert await rig.store.list_runs() == [] and rig.executor.handles == []


@pytest.mark.asyncio
async def test_the_run_uses_the_folder_of_the_card_in_any_workspace(rig):
    # Contract C19.3 (ADR-AUT-29): the card's folder is the card's project, even in another workspace (it was
    # `card_out_of_scope` up to phase 3); the saved folder no longer limits where the run opens.
    CARDS[11] = {**CARDS[1], "id": 11, "projeto_id": "proj/.p2"}
    CARDS[12] = {**CARDS[1], "id": 12, "projeto_id": "other-client/proj"}
    CARDS[13] = {**CARDS[1], "id": 13, "projeto_id": "other-client/proj"}
    try:
        same = await enqueue(rig, 11)
        foreign = await enqueue(rig, 12)
        await rig.store.update_automation(rig.automation["id"], {"use_card_folder": False})
        fixed = await enqueue(rig, 13)
    finally:
        del CARDS[11], CARDS[12], CARDS[13]

    assert same["project_ref"] == "proj/.p2" and foreign["project_ref"] == "other-client/proj"
    assert fixed["project_ref"] == "proj"  # without use_card_folder the card does not choose the folder


@pytest.mark.asyncio
async def test_an_unavailable_folder_is_refused_before_a_row_exists(rig):
    def broken(ref, agent_id):
        raise RuntimeError("gone")

    rig.runner.deps.resolve_folder = broken
    with pytest.raises(AutomationError) as caught:
        await enqueue(rig, 1)
    # With a card and "the card's folder" the folder that fails is the card's (C92), named by its key.
    assert caught.value.code == "card_folder_unavailable" and caught.value.extra.get("project_ref") == "proj"
    await rig.store.update_automation(rig.automation["id"], {"use_card_folder": False})
    with pytest.raises(AutomationError) as fixed:
        await enqueue(rig, 1)
    assert fixed.value.code == "folder_unavailable" and await rig.store.list_runs() == []


@pytest.mark.asyncio
async def test_the_executor_gets_the_rendered_prompt_the_policy_and_the_limits(rig):
    await rig.store.update_automation(rig.automation["id"], {"permission_mode": "approve_all", "allowed_tools": ["Agent"],
                                                            "model": "haiku", "max_duration_seconds": 900})
    run = await enqueue(rig, 3)
    await until(lambda: rig.executor.specs)

    spec = rig.executor.specs[0]
    assert spec.run_id == run["id"] and spec.attempt_no == 1 and spec.project_ref == "proj" and spec.cwd == "C:/work/proj"
    assert spec.prompt.startswith(SECRET_COMMAND + " <card_data_") and f"{SECRET_TITLE} 3" in spec.prompt
    assert spec.policy == {"mode": "approve_all", "allowed_tools": ["Agent"]}
    assert spec.model == "haiku" and spec.max_duration_seconds == 900 and spec.script is None
    snapshot = (await rig.store.get_run(run["id"]))["automation_snapshot"]
    assert snapshot["command"].startswith(SECRET_COMMAND)  # the run keeps what the automation was when it started
    await rig.store.update_automation(rig.automation["id"], {"command": "changed"})
    assert (await rig.store.get_run(run["id"]))["automation_snapshot"]["command"].startswith(SECRET_COMMAND)


@pytest.mark.asyncio
async def test_the_lifecycle_is_published_on_the_bus(rig):
    run = await enqueue(rig, 1)
    await until(lambda: rig.executor.sinks)
    rig.executor.sinks[0](TurnEnded("ok"))
    await reaches(rig, run["id"], "succeeded")

    assert [topic for topic, _ in rig.events] == ["run.queued", "run.started", "run.finished"]


# -- boot and shutdown -----------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_boot_marks_a_running_run_interrupted_cleans_its_chat_and_keeps_the_queue(rig, monkeypatch):
    killed = []
    monkeypatch.setattr(runner_module, "kill_tree_if_same", lambda identity: killed.append(identity) or True)
    await rig.runner.shutdown()
    running = await rig.store.insert_run({
        "id": "r-running", "automation_id": rig.automation["id"], "automation_name": "Review",
        "automation_snapshot": {"agent_kind": "claude", "agent_id": "claude", "max_duration_seconds": 60,
                                "command": "x", "params": [], "permission_mode": "tool_list", "allowed_tools": [],
                                "model": None, "idle_end_seconds": None, "use_card_folder": False},
        "trigger_source": "manual", "card_id": 1, "project_ref": "proj", "context": {"values": {}, "param_types": {}},
    })
    queued = await rig.store.insert_run({
        "id": "r-queued", "automation_id": rig.automation["id"], "automation_name": "Review",
        "automation_snapshot": running["automation_snapshot"], "trigger_source": "manual", "card_id": 2,
        "project_ref": "proj", "context": {"values": {}, "param_types": {}},
    })
    await rig.store.update_run("r-running", status="running")
    attempt = await rig.store.insert_attempt("r-running", 1, "claude", "claude")
    await rig.store.update_attempt(attempt["id"], status="running", chat_session_key="chat-old",
                                   process_identity={"pid": 4242, "created": 99})
    fresh = AutomationRunner(store=rig.store, registry=rig.registry, deps=make_deps(), max_concurrent=0)

    result = await fresh.reconcile_on_boot()

    # Phase 2 (ADR-AUT-17): the boot reports what it reconciled and what it left for the pump; a snapshot without
    # `retry_max` (phase 1) still ends interrupted.
    assert result == {"reconciled": 1, "waiting": 0, "queued": 1}
    row = await rig.store.get_run("r-running")
    assert row["status"] == "interrupted" and row["failure_kind"] == "server_restart" and row["ended_at"]
    old = (await rig.store.attempts_of("r-running"))[0]
    assert old["status"] == "interrupted" and old["error_kind"] == "server_restart"
    assert rig.executor.reconciled == [attempt["id"]]
    assert [(i.pid, i.created) for i in killed] == [(4242, 99)]
    assert await status_of(rig, queued["id"]) == "queued"  # the queue survives and is not started again by the boot
    assert rig.executor.handles == []
    await fresh.shutdown()


@pytest.mark.asyncio
async def test_a_run_that_was_interrupted_is_never_started_again(rig):
    run = await enqueue(rig, 1)
    await until(lambda: rig.executor.handles)
    await rig.runner.shutdown()

    fresh = AutomationRunner(store=rig.store, registry=rig.registry, deps=make_deps(), max_concurrent=3)
    await fresh.reconcile_on_boot()
    await asyncio.sleep(0.2)

    assert await status_of(rig, run["id"]) == "interrupted" and len(rig.executor.handles) == 1
    await fresh.shutdown()


@pytest.mark.asyncio
async def test_shutdown_writes_no_final_state_does_not_close_the_chats_and_silences_the_executors(rig):
    run = await enqueue(rig, 1)
    await until(lambda: rig.executor.handles)

    await rig.runner.shutdown()
    rig.executor.sinks[0](Closed(None))  # what the closing of the processes would say
    await asyncio.sleep(0.1)

    row = await rig.store.get_run(run["id"])
    assert row["status"] == "running" and row["ended_at"] is None  # the next boot marks it interrupted
    assert rig.executor.handles[0].closed == 0 and rig.executor.shut_down >= 1


# -- logs -----------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_log_holds_ids_and_codes_never_the_command_or_the_card_text(rig, caplog):
    caplog.set_level(logging.DEBUG)
    run = await enqueue(rig, 1)
    await until(lambda: rig.executor.sinks)
    rig.executor.sinks[0](Failed("turn_failed", detail="subtype=error"))
    await reaches(rig, run["id"], "failed")
    await until(lambda: rig.executor.handles[0].closed)

    text = "\n".join(r.getMessage() for r in caplog.records if r.name.startswith("app."))
    assert run["id"] in text and "turn_failed" in text
    assert SECRET_TITLE not in text and SECRET_COMMAND not in text


# -- the limit of simultaneous runs ----------------------------------------------------------------------------


@pytest.mark.parametrize("raw,chat_max,expected,warns", [
    (None, 10, 3, False), ("", 10, 3, False), ("5", 10, 5, False), ("7", 10, 7, False),
    ("8", 10, 3, True), ("0", 10, 3, True), ("-2", 10, 3, True), ("abc", 10, 3, True),
    (None, 1, 1, False), ("3", 1, 1, True), (None, 3, 1, False), (None, 4, 1, False), (None, 6, 3, False),
])
def test_the_limit_is_kept_in_its_range_and_never_raises(raw, chat_max, expected, warns):
    value, warning = resolve_max_concurrent(raw, chat_max)

    assert value == expected and (warning is not None) == warns


# -- card 413: the name of the conversation of a run -----------------------------------------------------------


async def run_to_its_end(rig, **trigger):
    await rig.store.update_automation(rig.automation["id"], {"command": "check the build"})  # runs with or without a card
    count = len(rig.executor.specs)
    run = await rig.runner.enqueue(rig.automation["id"], TriggerContext(source="manual", **trigger))
    await until(lambda: len(rig.executor.specs) == count + 1)
    rig.executor.sinks[-1](TurnEnded(outcome="ok"))

    async def ended():
        return (await rig.store.get_run(run["id"]))["status"] == "succeeded"

    await until(ended)
    return rig.executor.specs[-1]


@pytest.mark.asyncio
async def test_a_run_of_a_card_is_named_after_it_and_takes_no_number(rig):
    assert (await run_to_its_end(rig)).title == "Review 1"
    assert (await run_to_its_end(rig, card_id=3)).title == f"{SECRET_TITLE} 3"
    assert (await run_to_its_end(rig)).title == "Review 2"


@pytest.mark.asyncio
async def test_a_first_attempt_sent_back_for_capacity_keeps_its_number(rig, monkeypatch):
    monkeypatch.setattr(runner_module, "CAPACITY_RETRY_SECONDS", 0.05)
    titles = []
    start = rig.executor.start

    async def record(spec, sink):
        titles.append(spec.title)
        return await start(spec, sink)

    monkeypatch.setattr(rig.executor, "start", record)
    rig.executor.start_errors = [StartError("capacity", "no slot", retry_later=True)]

    await run_to_its_end(rig)

    assert titles == ["Review 1", "Review 1"]


@pytest.mark.asyncio
async def test_a_name_that_cannot_be_computed_does_not_stop_the_run(rig, monkeypatch):
    async def fail(run_id):
        raise RuntimeError("locked")

    monkeypatch.setattr(rig.store, "cardless_run_number", fail)

    assert (await run_to_its_end(rig)).title is None


@pytest.mark.asyncio
async def test_a_card_without_a_title_gives_the_name_of_the_automation(rig, monkeypatch):
    monkeypatch.setitem(CARDS, 3, {**CARDS[3], "titulo": "  "})

    assert (await run_to_its_end(rig, card_id=3)).title == "Review"


@pytest.mark.asyncio
async def test_a_long_automation_name_is_cut_and_keeps_the_number(rig):
    await rig.store.update_automation(rig.automation["id"], {"name": "word " * 60})
    rig.automation = await rig.store.get_automation(rig.automation["id"])

    title = (await run_to_its_end(rig)).title

    assert title.endswith("… 1") and len(title) <= 120
