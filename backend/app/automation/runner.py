"""`AutomationRunner` (ADR-AUT-03): one entry point to start a run, a queue that is the table itself, a limit of
simultaneous runs, and a state machine over the attempts of a run.

The executors own the knowledge of their engine (a chat, later a terminal); the runner only hears their events
(`TurnEnded`, `Failed`, `RateLimited`, `Closed`) and writes the states. Logs hold ids and codes, never the command,
the card text or any output (RNF05).
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Awaitable, Callable

from ..chat.errors import public_detail
from ..process_tree import ProcessIdentity, kill_tree_if_same
from . import catalog
from . import context as run_context
from . import templating
from .errors import AutomationError
from .events import EventBus
from .executors.base import (
    AttemptSpec, Closed, ExecutorRegistry, Failed, PreflightError, RateLimited, StartError, TurnEnded,
)
from .models import ACTIVE_RUN_STATUSES, CHAIN_WINDOW_SECONDS, EVENT_DELAY_SECONDS, TriggerContext
from .store import ActivePairError, AutomationStore, DuplicateEventError

logger = logging.getLogger(__name__)

DEFAULT_MAX_CONCURRENT = 3
TICK_SECONDS = 15.0
START_TIMEOUT_SECONDS = 120.0
CANCEL_CONFIRM_SECONDS = 15.0
CAPACITY_RETRY_SECONDS = 5.0
_CANCEL = object()  # put in the queue of an attempt by `cancel`
# What the snapshot of a run freezes of its automation: a waiting run uses the command as it was when it fired.
_SNAPSHOT_KEYS = (
    "id", "name", "product", "command", "params", "agent_id", "agent_kind", "model", "folder_ref",
    "use_card_folder", "permission_mode", "allowed_tools", "max_duration_seconds", "idle_end_seconds",
    "trigger_config", "on_finish", "retry_max",
)
# The column triggers whose card must still be in the column it entered when the run opens (contract C10).
_STAYS_IN_COLUMN = ("entered_column", "moved")


def event_dedupe_key(event_id: str, automation_id: int) -> str:
    """One run per (card event, automation): an event matches many automations, so the event id alone is not unique."""
    return f"{event_id}:{automation_id}"


def resolve_max_concurrent(raw: str | None, chat_max_processes: int) -> tuple[int, str | None]:
    """`AUTOMATION_MAX_CONCURRENT` within `1..max(1, CHAT_MAX_PROCESSES - 3)` (contingency C12): a value outside the
    range, or not a number, falls back to the default limited to the range, with a message for the boot log. Never
    raises: a wrong environment variable must not keep the app from starting."""
    highest = max(1, chat_max_processes - 3)
    default = min(DEFAULT_MAX_CONCURRENT, highest)
    if raw is None or not str(raw).strip():
        return default, None
    try:
        value = int(str(raw).strip())
    except ValueError:
        return default, f"AUTOMATION_MAX_CONCURRENT is not a number; using {default}"
    if not 1 <= value <= highest:
        return default, f"AUTOMATION_MAX_CONCURRENT must be between 1 and {highest}; using {default}"
    return value, None


@dataclass
class RunnerDeps:
    """What the runner needs from the app, by the constructor (the package never imports `main`)."""

    get_card: Callable[[int], Awaitable[dict | None]]
    list_columns: Callable[[], Awaitable[list[dict]]]
    get_agent: Callable[[str], Any]  # the agent of the registry, or None
    resolve_folder: Callable[[str, str], tuple[str, list[str]]]  # (cwd, add_dirs); raises when unavailable
    same_scope: Callable[[str, str], bool]
    project_exists: Callable[[str], bool]


@dataclass
class _Outcome:
    """How an attempt ended, ready to be written."""

    run_status: str
    attempt_status: str
    kind: str | None = None
    detail: str | None = None
    denials: tuple[str, ...] = ()
    resets_at: float | None = None
    api_error_status: int | None = None
    exit_code: int | None = None
    attempt_fields: dict = field(default_factory=dict)  # what the handle reports at the end (PTY: tail, echo proof)


def new_run_values(automation: dict, trigger: TriggerContext, run_id: str, project_ref: str) -> dict:
    """The columns of a new run that come from its automation and its trigger."""
    return {
        "id": run_id, "automation_id": automation["id"], "automation_name": automation["name"],
        "automation_snapshot": {key: automation.get(key) for key in _SNAPSHOT_KEYS},
        "trigger_source": trigger.source, "trigger_event_id": trigger.event_id,
        "chain_depth": trigger.chain_depth, "parent_run_id": trigger.parent_run_id,
        "card_id": trigger.card_id, "project_ref": project_ref, "trigger_detail": dict(trigger.trigger_detail or {}),
    }


class AutomationRunner:
    def __init__(
        self, *, store: AutomationStore, registry: ExecutorRegistry, deps: RunnerDeps, events: EventBus | None = None,
        max_concurrent: int = DEFAULT_MAX_CONCURRENT, clock: Callable[[], float] = time.time,
        now_local: Callable[[], datetime] = datetime.now,
        clock_monotonic: Callable[[], float] = time.monotonic,
        schedule: Callable[[float, Callable[[], None]], Any] | None = None,
    ):
        self.store = store
        self.registry = registry
        self.deps = deps
        self.events = events or EventBus()
        self.max_concurrent = max_concurrent
        self._clock = clock
        self._now_local = now_local
        self._clock_monotonic = clock_monotonic
        # `loop.call_later` by default; a test injects its own to see the delay without waiting for it.
        self._schedule = schedule
        self._wake_timer = None
        self._wake = asyncio.Event()
        self._pump_task: asyncio.Task | None = None
        self._tasks: dict[str, asyncio.Task] = {}  # run id -> its attempt task
        self._queues: dict[str, asyncio.Queue] = {}  # run id -> events of its attempt
        self._hold_until = 0.0
        self._stopping = False

    # -- life cycle -----------------------------------------------------------------------------------------

    async def reconcile_on_boot(self) -> dict:
        """No attempt survives a restart: every `running` run becomes `interrupted` (it is never started again), the
        chat of its attempt leaves the policy, and a terminal process of a previous boot dies when it is still the same
        process. `queued` runs stay and run. Then the pump starts."""
        interrupted = 0
        for run in await self.store.runs_with_status("running"):
            for attempt in await self.store.attempts_of(run["id"]):
                if attempt["status"] in ("starting", "running"):
                    await self._reconcile_attempt(attempt)
                    await self.store.update_attempt(
                        attempt["id"], status="interrupted", error_kind="server_restart", ended_at=self._clock()
                    )
            await self.store.update_run(
                run["id"], only_if=("running",), status="interrupted", failure_kind="server_restart",
                ended_at=self._clock(),
            )
            interrupted += 1
        self.start()
        return {"interrupted": interrupted}

    async def _reconcile_attempt(self, attempt: dict) -> None:
        identity = attempt.get("process_identity")
        try:
            if isinstance(identity, dict) and "pid" in identity and "created" in identity:
                await asyncio.to_thread(kill_tree_if_same, ProcessIdentity(int(identity["pid"]), int(identity["created"])))
            executor = self.registry.get(attempt["agent_kind"])
            if executor is not None:
                await executor.reconcile(attempt)
        except Exception:  # noqa: BLE001 - one attempt that cannot be cleaned never keeps the boot from finishing
            logger.exception("automation attempt %s: cleaning up after a restart failed", attempt["id"])

    def start(self) -> None:
        if self._pump_task is None:
            self._pump_task = asyncio.ensure_future(self._pump())

    async def shutdown(self) -> None:
        """Stop the pump and every attempt WITHOUT writing a final state: the runs stay `running` and the next boot
        marks them `interrupted`. The executors stop listening first, so the processes that close next report
        nothing."""
        self._stopping = True
        if self._wake_timer is not None:
            self._wake_timer.cancel()
            self._wake_timer = None
        self.registry.shutdown()
        tasks = [task for task in [self._pump_task, *self._tasks.values()] if task is not None]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self._pump_task = None
        self._tasks.clear()
        self._queues.clear()

    def wake(self) -> None:
        self._wake.set()

    # -- enqueue ----------------------------------------------------------------------------------------------

    async def enqueue(self, automation_id: int, trigger: TriggerContext) -> dict:
        """The one entry point of a run. Everything that can be refused is refused before a row exists: the run is
        rendered and preflighted here, and the unique index of the pair turns a second click into a 409."""
        automation = await self.store.get_automation(automation_id)
        if automation is None:
            raise AutomationError("automation_not_found", "automation not found")
        # The switch of an event automation turns its trigger off, not "Run now" (decision T3); a manual one that is
        # off cannot run at all, as in phase 1.
        if not automation["enabled"] and automation["trigger_type"] == "manual":
            raise AutomationError("automation_disabled", "the automation is turned off")
        executor = self._executor_of(automation)
        run_id = uuid.uuid4().hex
        card = await self._card(trigger.card_id)
        project_ref, context = await self._prepare(automation, trigger, run_id, card, executor)
        try:
            run = await self.store.insert_run({
                **new_run_values(automation, trigger, run_id, project_ref), "context": context,
                "card_id": card["id"] if card else None,
            })
        except ActivePairError:
            active = await self.store.active_run_of_pair(automation_id, card["id"]) if card else None
            raise AutomationError(
                "run_already_active", "this automation is already running for this card", field="card_id",
                run_id=active["id"] if active else None,
            ) from None
        logger.info("automation run %s queued (automation %s, card %s)", run_id, automation_id, run["card_id"])
        self.events.publish("run.queued", {"run_id": run_id, "automation_id": automation_id})
        self.wake()
        return run

    async def enqueue_event(self, automation: dict, ctx: TriggerContext) -> dict | None:
        """The entry point of an event run (rules 7 and 8 of contract C9). Never raises: the dispatcher is one task
        for every event, and nobody is there to receive an error. What it returns:

        * the `queued` run, due `EVENT_DELAY_SECONDS` from now (the card is checked again when it opens);
        * a visible `failed` row when the render or the preflight refuses it (a broken automation must not fail
          forever unseen), or a `skipped` `card_gone` one when the card vanished before the event was handled;
        * None when the event was already handled (same `dedupe_key`), the pair has an active run (counted in
          `dedup_discarded_count`), or something unexpected failed (logged with ids only)."""
        try:
            return await self._enqueue_event(automation, ctx)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - one bad event never stops the dispatcher
            logger.exception("automation %s: queuing the run of an event failed (card %s)", automation.get("id"), ctx.card_id)
            return None

    async def _enqueue_event(self, automation: dict, ctx: TriggerContext) -> dict | None:
        dedupe_key = event_dedupe_key(ctx.event_id, automation["id"])
        if await self.store.has_dedupe_key(dedupe_key):  # contingency C41: the same event twice is one run
            return None
        run_id = uuid.uuid4().hex
        base = {
            **new_run_values(automation, ctx, run_id, automation["folder_ref"]), "dedupe_key": dedupe_key,
            "card_id": ctx.card_id,
        }
        try:
            card = await self._card(ctx.card_id)
        except AutomationError:  # contingency C40: deleted between the event and now; never counts as a fire
            return await self.store.insert_skipped(
                {**base, "failure_kind": "card_gone"}, group_window_start=self._clock() - CHAIN_WINDOW_SECONDS,
            )
        try:
            executor = self._executor_of(automation)
            project_ref, context = await self._prepare(automation, ctx, run_id, card, executor)
        except AutomationError as exc:
            return await self._insert_refused_event(automation, base, exc)
        try:
            run = await self.store.insert_run({
                **base, "project_ref": project_ref, "context": context,
                "next_attempt_at": self._clock() + EVENT_DELAY_SECONDS,
            })
        except ActivePairError:  # the pair got an active run since the dispatcher looked ("Run now" raced it)
            await self.store.bump_dedup_discarded(automation["id"])
            return None
        except DuplicateEventError:
            return None
        await self.store.bump_fired(automation["id"], self._clock())
        logger.info("automation run %s queued by an event (automation %s, card %s)", run_id, automation["id"], ctx.card_id)
        self.events.publish("run.queued", {"run_id": run_id, "automation_id": automation["id"]})
        await self._arm_wake()
        return run

    async def _insert_refused_event(self, automation: dict, base: dict, exc: AutomationError) -> dict | None:
        """Rule 7 of C9: a fired run that cannot run is a `failed` row with its code (not retryable), and it counts as
        a fire. No push: it never reached an attempt (ADR-AUT-17)."""
        try:
            run = await self.store.insert_run({
                **base, "status": "failed", "failure_kind": exc.code, "failure_detail": public_detail(exc.message) or None,
            })
        except DuplicateEventError:
            return None
        await self.store.bump_fired(automation["id"], self._clock())
        logger.info("automation run %s of an event refused: %s (automation %s)", run["id"], exc.code, automation["id"])
        self.events.publish("run.finished", {"run_id": run["id"], "status": "failed"})
        return run

    def _executor_of(self, automation: dict):
        agent = self.deps.get_agent(automation["agent_id"])
        if agent is None:
            raise AutomationError("agent_unavailable", "the agent of this automation no longer exists")
        return self._executor(agent)

    async def _prepare(self, automation: dict, trigger: TriggerContext, run_id: str, card: dict | None, executor) -> tuple[str, dict]:
        """`(project_ref, context)` of a new run: the folder, the values of the variables and which of them enter as
        delimited data, then the executor's preflight. Raises the refusal (`AutomationError`)."""
        project_ref = self._project_ref(automation, card)
        columns = await self.deps.list_columns()
        detail = trigger.trigger_detail or {}
        previous_column = detail.get("from_column") if detail.get("event") in catalog.MOVE_EVENTS else None
        values, param_types = run_context.build_values(
            command=automation["command"], params_spec=automation["params"], params_input=trigger.params, card=card,
            columns=columns, run_id=run_id, now=trigger.now_local or self._now_local(),
            project_exists=self.deps.project_exists, previous_column=previous_column,
        )
        context = {
            "values": values, "param_types": param_types,
            "delimited": run_context.delimited_names(values, columns, self.deps.project_exists),
        }
        spec = self._spec(automation, run_id, "preflight", 1, project_ref, context, executor)
        try:
            await executor.preflight(spec)
        except PreflightError as exc:
            raise AutomationError(exc.code, exc.detail) from None
        return project_ref, context

    async def _card(self, card_id: int | None) -> dict | None:
        if card_id is None:
            return None
        card = await self.deps.get_card(card_id)
        if card is None or card.get("deleted_at") is not None:
            raise AutomationError("card_not_found", "card not found", field="card_id")
        return card

    def _project_ref(self, automation: dict, card: dict | None) -> str:
        """The folder a run uses: the one of the automation, or (with `use_card_folder`) the one of the card when
        it belongs to the same workspace (ADR-AUT-07, contingency C13)."""
        base = automation["folder_ref"]
        if card is None or not automation["use_card_folder"]:
            return base
        if not self.deps.same_scope(card["projeto_id"], base):
            raise AutomationError("card_out_of_scope", "the card belongs to another project", field="card_id")
        return card["projeto_id"]

    def _executor(self, agent):
        try:
            return self.registry.for_agent(agent)
        except PreflightError as exc:
            raise AutomationError(exc.code, exc.detail) from None

    def _spec(self, automation: dict, run_id: str, attempt_id: str, attempt_no: int, project_ref: str,
              context: dict, executor) -> AttemptSpec:
        try:
            cwd, add_dirs = self.deps.resolve_folder(project_ref, automation["agent_id"])
        except Exception:  # noqa: BLE001 - whatever the resolver says, the folder cannot be used
            raise AutomationError("folder_unavailable", "the folder of this run is unavailable") from None
        prompt = script = None
        extra_env: dict[str, str] = {}
        values = context["values"]
        if executor.capabilities().template_mode == "env":
            script, extra_env = templating.render_terminal(automation["command"], values)
        else:
            prompt = templating.render_inline(
                automation["command"], values, context["param_types"], delimited=context.get("delimited", ()),
            ).text
        policy = None
        if executor.capabilities().tool_allowlist:
            policy = {"mode": automation["permission_mode"], "allowed_tools": list(automation["allowed_tools"])}
        return AttemptSpec(
            attempt_id=attempt_id, run_id=run_id, attempt_no=attempt_no, agent_id=automation["agent_id"],
            project_ref=project_ref, cwd=cwd, add_dirs=tuple(add_dirs), prompt=prompt, script=script,
            extra_env=extra_env, policy=policy, model=automation["model"],
            max_duration_seconds=automation["max_duration_seconds"], idle_end_seconds=automation["idle_end_seconds"],
        )

    # -- cancel -----------------------------------------------------------------------------------------------

    async def cancel(self, run_id: str) -> dict:
        run = await self.store.get_run(run_id)
        if run is None:
            raise AutomationError("run_not_found", "run not found")
        if run["status"] not in ACTIVE_RUN_STATUSES:
            raise AutomationError("run_already_finished", "the run already finished")
        now = self._clock()
        if run["status"] == "queued" and await self.store.update_run(
            run_id, only_if=("queued",), status="cancelled", failure_kind="user_cancelled", ended_at=now,
            cancel_requested_at=now,
        ):
            self.events.publish("run.finished", {"run_id": run_id, "status": "cancelled"})
            self.wake()
            return await self.store.get_run(run_id)
        await self.store.update_run(run_id, only_if=("running",), cancel_requested_at=now)
        queue = self._queues.get(run_id)
        if queue is not None:
            queue.put_nowait(_CANCEL)
        return await self.store.get_run(run_id)

    # -- the pump ---------------------------------------------------------------------------------------------

    async def _pump(self) -> None:
        while not self._stopping:
            try:
                await asyncio.wait_for(self._wake.wait(), TICK_SECONDS)
            except asyncio.TimeoutError:
                pass
            self._wake.clear()
            try:
                await self._drain()
                await self._arm_wake()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - the pump outlives any one failure
                logger.exception("automation runner: a pass of the queue failed")

    async def _arm_wake(self) -> None:
        """Decision T6: one timer, to the next run that becomes due (the 5 s of an event; the waits of phase C), so
        it opens on time instead of on the next 15 s tick. Only a time still ahead is armed (contingency C42): a due run
        that could not start waits for the end of a run, the requeue timer or the tick, never a timer of 0 s in a loop."""
        if self._stopping:
            return
        due = await self.store.next_wake_at(self._clock())
        if self._wake_timer is not None:
            self._wake_timer.cancel()
            self._wake_timer = None
        if due is None:
            return
        schedule = self._schedule or asyncio.get_running_loop().call_later
        self._wake_timer = schedule(due - self._clock(), self.wake)

    async def _drain(self) -> None:
        while not self._stopping and len(self._queues) < self.max_concurrent:
            if self._clock_monotonic() < self._hold_until:
                return
            run = await self.store.next_queued(self._clock())
            if run is None:
                return
            if run["cancel_requested_at"]:  # a cancel that raced a requeue: never open it again
                if await self.store.update_run(
                    run["id"], only_if=("queued",), status="cancelled", failure_kind="user_cancelled",
                    ended_at=self._clock(),
                ):
                    self.events.publish("run.finished", {"run_id": run["id"], "status": "cancelled"})
                continue
            executor = self.registry.get(run["automation_snapshot"]["agent_kind"])
            if executor is None:  # the kind of agent lost its executor since the run was queued
                await self.store.update_run(
                    run["id"], only_if=("queued",), status="failed", failure_kind="agent_kind_unsupported",
                    ended_at=self._clock(),
                )
                continue
            if not executor.has_capacity():
                return  # waits for a slot; no try is used up
            await self._claim(run, executor)

    async def _claim(self, run: dict, executor) -> None:
        run_id = run["id"]
        queue: asyncio.Queue = asyncio.Queue()
        self._queues[run_id] = queue
        try:
            await self._open_attempt(run, executor, queue)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - a store failure must not leave a slot held by a run nobody drives
            logger.exception("automation run %s: claiming the run failed", run_id)
            self._queues.pop(run_id, None)
            self._tasks.pop(run_id, None)
            await self._fail_unclaimed(run_id)

    async def _open_attempt(self, run: dict, executor, queue: asyncio.Queue) -> None:
        run_id = run["id"]
        reason = await self._revalidate(run)
        if reason is not None:
            await self._skip_on_open(run_id, reason)
            return
        started = self._clock()
        if not await self.store.update_run(
            run_id, only_if=("queued",), status="running", started_at=run["started_at"] or started,
            attempt_count=run["attempt_count"] + 1,
        ):
            self._release_slot(run_id)  # cancelled while it waited
            return
        snapshot = run["automation_snapshot"]
        # An abandoned try keeps its number: the next one is numbered after every attempt the run has, not after the
        # ones that used up a try.
        number = max((row["attempt_no"] for row in await self.store.attempts_of(run_id)), default=0) + 1
        attempt = await self.store.insert_attempt(run_id, number, snapshot["agent_id"], snapshot["agent_kind"])
        self.events.publish("run.started", {"run_id": run_id})
        self._tasks[run_id] = asyncio.ensure_future(self._run_attempt(run, attempt, executor, queue))

    def _release_slot(self, run_id: str) -> None:
        """A claimed run that never got an attempt gives its slot back (contingency C39) and the pump looks again."""
        self._queues.pop(run_id, None)
        self.wake()

    async def _revalidate(self, run: dict) -> str | None:
        """Decision T10 (contract C10), before every attempt opens: the reason to skip it, or None. Any run of a card
        needs the card alive (`card_gone`); an event run of a column trigger needs the card still where the event left
        it (`card_left_column`): the 5 s wait lets a burst A->B->A settle and only the state at the end counts (CA09)."""
        if run["card_id"] is None:
            return None
        card = await self.deps.get_card(run["card_id"])
        if card is None or card.get("deleted_at") is not None:
            return "card_gone"
        if run["trigger_source"] != "card_event":
            return None
        config = run["automation_snapshot"].get("trigger_config") or {}
        event = config.get("event")
        detail = run["trigger_detail"] or {}
        if event in _STAYS_IN_COLUMN or (event == "created" and config.get("column")):
            if card["status"] != detail.get("to_column"):
                return "card_left_column"
        elif event == "left_column" and card["status"] == config.get("column"):
            return "card_left_column"
        return None

    async def _skip_on_open(self, run_id: str, reason: str) -> None:
        if await self.store.update_run(
            run_id, only_if=("queued",), status="skipped", failure_kind=reason, ended_at=self._clock(),
        ):
            logger.info("automation run %s skipped when it opened: %s", run_id, reason)
            self.events.publish("run.finished", {"run_id": run_id, "status": "skipped"})
        self._release_slot(run_id)

    async def _fail_unclaimed(self, run_id: str) -> None:
        """The run was marked `running` but no attempt took it: it ends `failed`, best effort (the store may be the
        very thing that is failing; the next boot then marks it `interrupted`)."""
        try:
            changed = await self.store.update_run(
                run_id, only_if=("running",), status="failed", failure_kind="spawn_failed",
                failure_detail="the run could not be started", ended_at=self._clock(),
            )
        except Exception:  # noqa: BLE001
            logger.exception("automation run %s: could not record the failed claim", run_id)
            return
        if changed:
            self.events.publish("run.finished", {"run_id": run_id, "status": "failed"})

    # -- one attempt ------------------------------------------------------------------------------------------

    async def _run_attempt(self, run: dict, attempt: dict, executor, queue: asyncio.Queue) -> None:
        run_id = run["id"]
        try:
            outcome, handle = await self._execute(run, attempt, executor, queue)
            if outcome is not None:
                await self._finish(run, attempt, outcome)
            if handle is not None:
                await self._close_handle(run_id, handle)
        except asyncio.CancelledError:
            raise  # the shutdown: no final state, the next boot says `interrupted`
        except Exception:  # noqa: BLE001
            logger.exception("automation run %s: the attempt failed unexpectedly", run_id)
            await self._finish(run, attempt, _Outcome("failed", "failed", kind="spawn_failed"))
        finally:
            self._queues.pop(run_id, None)
            self._tasks.pop(run_id, None)
            self.wake()

    async def _execute(self, run: dict, attempt: dict, executor, queue: asyncio.Queue) -> tuple[_Outcome | None, Any]:
        """Start the attempt and wait for its end: `(outcome, handle)`. No outcome when the run went back to the
        queue; no handle when the attempt never opened."""
        try:
            handle = await self._start(run, attempt, executor, queue)
        except _RequeueRun:
            if await self._cancel_was_asked(run["id"], queue):
                # The user cancelled while the start was running: the run ends cancelled, it is not queued again.
                return _Outcome("cancelled", "cancelled", kind="user_cancelled"), None
            await self._requeue(run, attempt)
            return None, None
        except AutomationError as exc:
            return _Outcome("failed", "failed", kind=exc.code, detail=public_detail(exc.message)), None
        except PreflightError as exc:
            return _Outcome("failed", "failed", kind=exc.code, detail=public_detail(exc.detail)), None
        except StartError as exc:
            if exc.session_key:
                await self.store.update_attempt(attempt["id"], chat_session_key=exc.session_key)
            return _Outcome("failed", "failed", kind=exc.code, detail=public_detail(exc.detail)), None
        except asyncio.TimeoutError:
            return _Outcome("failed", "failed", kind="spawn_failed", detail="the attempt did not start in time"), None
        try:
            await self.store.update_attempt(attempt["id"], status="running", **_refs(handle.refs))
        except BaseException:
            await self._close_handle(run["id"], handle)  # the chat is open: do not leave it holding the slot
            raise
        outcome = await self._await_outcome(handle, queue, run["automation_snapshot"]["max_duration_seconds"])
        outcome.attempt_fields = _final_fields(handle)
        return outcome, handle

    async def _start(self, run: dict, attempt: dict, executor, queue: asyncio.Queue):
        snapshot = run["automation_snapshot"]
        automation = {**snapshot, "id": run["automation_id"]}
        spec = self._spec(
            automation, run["id"], attempt["id"], attempt["attempt_no"], run["project_ref"], run["context"], executor,
        )
        try:
            return await asyncio.wait_for(executor.start(spec, queue.put_nowait), START_TIMEOUT_SECONDS)
        except StartError as exc:
            if exc.retry_later:
                raise _RequeueRun() from None
            raise

    async def _cancel_was_asked(self, run_id: str, queue: asyncio.Queue) -> bool:
        while not queue.empty():
            if queue.get_nowait() is _CANCEL:
                return True
        current = await self.store.get_run(run_id)
        return bool(current and current["cancel_requested_at"])

    async def _await_outcome(self, handle, queue: asyncio.Queue, max_duration: int) -> _Outcome:
        loop = asyncio.get_running_loop()
        deadline = loop.time() + max_duration
        while True:
            try:
                event = await asyncio.wait_for(queue.get(), max(0.0, deadline - loop.time()))
            except asyncio.TimeoutError:
                await self._cancel_handle(handle, "timeout")
                return _Outcome("failed", "failed", kind="timeout")
            if event is _CANCEL:
                await self._cancel_handle(handle, "user")
                return _Outcome("cancelled", "cancelled", kind="user_cancelled")
            outcome = _outcome_of(event)
            if outcome is not None:
                return outcome

    async def _cancel_handle(self, handle, reason: str) -> None:
        """Stop the attempt; the state is written even when the executor never confirms (15 s)."""
        try:
            await asyncio.wait_for(handle.cancel(reason), CANCEL_CONFIRM_SECONDS)
        except Exception:  # noqa: BLE001
            logger.warning("automation attempt: the executor did not confirm the cancel (%s)", reason)

    async def _close_handle(self, run_id: str, handle) -> None:
        if self._stopping:
            return
        try:
            await handle.close()
        except Exception:  # noqa: BLE001
            logger.exception("automation run %s: closing the attempt failed", run_id)

    async def _requeue(self, run: dict, attempt: dict) -> None:
        """No slot for the chat after all: the attempt is `abandoned` and the run waits again, no try used up."""
        await self.store.update_attempt(attempt["id"], status="abandoned", ended_at=self._clock())
        await self.store.update_run(
            run["id"], only_if=("running",), status="queued", attempt_count=run["attempt_count"],
        )
        self._hold_until = self._clock_monotonic() + CAPACITY_RETRY_SECONDS
        # A little after the hold ends: a timer may fire a hair before the monotonic clock reaches it, and the pump
        # would then see the hold still on and sleep until the next tick.
        asyncio.get_running_loop().call_later(CAPACITY_RETRY_SECONDS + 0.05, self.wake)

    async def _finish(self, run: dict, attempt: dict, outcome: _Outcome) -> None:
        now = self._clock()
        fields = dict(outcome.attempt_fields)
        if outcome.exit_code is not None or "exit_code" not in fields:
            fields["exit_code"] = outcome.exit_code
        await self.store.update_attempt(
            attempt["id"], status=outcome.attempt_status, error_kind=outcome.kind, error_detail=outcome.detail,
            api_error_status=outcome.api_error_status, resets_at=outcome.resets_at,
            permission_denials=list(outcome.denials), ended_at=now, **fields,
        )
        warnings = [{"code": "tools_denied", "tools": list(outcome.denials)}] if outcome.denials else []
        await self.store.update_run(
            run["id"], only_if=("running",), status=outcome.run_status, failure_kind=outcome.kind,
            failure_detail=outcome.detail, warnings=warnings, ended_at=now,
        )
        logger.info("automation run %s finished: %s%s", run["id"], outcome.run_status,
                    f" ({outcome.kind})" if outcome.kind else "")
        self.events.publish("run.finished", {"run_id": run["id"], "status": outcome.run_status})


class _RequeueRun(Exception):
    pass


def _refs(refs: dict) -> dict:
    allowed = {"chat_session_key", "pty_key", "process_pid", "process_identity", "prompt_sha256"}
    return {name: value for name, value in refs.items() if name in allowed}


_FINAL_FIELDS = {"output_tail", "exit_code", "prompt_echo_ok", "codex_thread_id"}


def _final_fields(handle) -> dict:
    """The columns a handle fills at the end of its attempt (`final_fields()`, PTY only). Never raises: a handle
    that cannot report them must not cost the run its final state."""
    report = getattr(handle, "final_fields", None)
    if report is None:
        return {}
    try:
        values = report()
    except Exception:  # noqa: BLE001
        logger.warning("automation attempt: reading the final fields failed", exc_info=True)
        return {}
    return {name: value for name, value in values.items() if name in _FINAL_FIELDS}


def _outcome_of(event) -> _Outcome | None:
    """The final state an executor event stands for (the table of states of contract C5)."""
    if isinstance(event, TurnEnded):
        if event.outcome == "warnings" or event.denials:
            return _Outcome("succeeded_with_warnings", "succeeded_with_warnings", denials=tuple(event.denials))
        return _Outcome("succeeded", "succeeded")
    if isinstance(event, RateLimited):
        return _Outcome("failed", "failed", kind="rate_limited", resets_at=event.resets_at, detail=public_detail(event.detail) or None)
    if isinstance(event, Failed):
        return _Outcome(
            "failed", "failed", kind=event.kind, detail=public_detail(event.detail) or None, resets_at=event.resets_at,
            exit_code=event.exit_code, api_error_status=event.api_error_status,
        )
    if isinstance(event, Closed):
        return _Outcome("failed", "failed", kind="process_exited", exit_code=event.exit_code)
    return None
