"""`AutomationRunner` (ADR-AUT-03): one entry point to start a run, a queue that is the table itself, a limit of
simultaneous runs, and a state machine over the attempts of a run.

The executors own the knowledge of their engine (a chat, later a terminal); the runner only hears their events
(`TurnEnded`, `Failed`, `RateLimited`, `Closed`) and writes the states. Logs hold ids and codes, never the command,
the card text or any output (RNF05).
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import time
import uuid
from collections import Counter
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import TYPE_CHECKING, Any, Awaitable, Callable, Literal

from ..chat import naming
from ..chat.errors import public_detail
from ..chat.runtime import MAX_SEND_CHARS
from ..process_tree import ProcessIdentity, kill_tree_if_same
from . import answer_wait
from . import catalog
from . import context as run_context
from . import retry_policy
from . import schedule_rules
from . import templating
from .capabilities import agent_kind_of, check_snapshot_for_agent
from .card_moves import CardMoves, failed_step, has_new_steps, resumed_column
from .errors import PROMOTING_WARNING_CODES, AutomationError
from .events import EventBus
from .executors.base import (
    AttemptSpec, Closed, ExecutorRegistry, Failed, PreflightError, RateLimited, StartError, TurnEnded,
)
from .models import ACTIVE_RUN_STATUSES, CHAIN_WINDOW_SECONDS, EVENT_DELAY_SECONDS, TriggerContext
from .on_finish import SUCCESS_STATUSES, FinalStepIO, OnFinishStep, configured_steps
from .store import UNREADABLE_KEY, ActivePairError, AutomationStore, DuplicateEventError

if TYPE_CHECKING:
    from .scheduler import TimeTriggers

logger = logging.getLogger(__name__)

DEFAULT_MAX_CONCURRENT = 3
TICK_SECONDS = 15.0
START_TIMEOUT_SECONDS = 120.0
CANCEL_CONFIRM_SECONDS = 15.0
CAPACITY_RETRY_SECONDS = 5.0
# How long closing an attempt (ending the chat's policy, killing the tree) may take before the run moves on: a failed
# attempt is closed before its run waits for a retry, so a close that hangs must not keep the run `running` for good.
CLOSE_TIMEOUT_SECONDS = 30.0
# The waits before reading the questions of a card again at the end of a turn (card 465): a passing failure must not cost
# the run its pause.
QUESTIONS_READ_DELAYS = (1.0, 2.0)
# A cancel that keeps missing the state it read (a settle moved the run to `waiting_retry` between the two writes) looks
# again this many times; the run is then terminal or it took one of the writes.
_CANCEL_ROUNDS = 3
_CANCEL = object()  # put in the queue of an attempt by `cancel`
# What the snapshot of a run freezes of its automation: a waiting run uses the command as it was when it fired.
_SNAPSHOT_KEYS = (
    "id", "name", "product", "command", "params", "agent_id", "agent_kind", "model", "folder_ref",
    "use_card_folder", "card_filter", "permission_mode", "allowed_tools", "max_duration_seconds", "idle_end_seconds",
    "trigger_config", "on_start", "on_finish", "retry_max",
)
# The column triggers whose card must still be in the column it entered when the run first opens (contract C10).
_STAYS_IN_COLUMN = ("entered_column", "moved")


def promote(status: str, warnings) -> str:
    """The only rule of "with warnings" (contract C20, ADR-AUT-32): a success with a warning that changes how the run
    reads (a denied tool, a slash command nobody has) is `succeeded_with_warnings`; every other state stands."""
    if status == "succeeded" and any(
        isinstance(warning, dict) and warning.get("code") in PROMOTING_WARNING_CODES for warning in warnings or ()
    ):
        return "succeeded_with_warnings"
    return status


def _warning_key(warning: dict) -> tuple:
    return (warning.get("code"), warning.get("step"), warning.get("command"))


def merge_warnings(stored, new) -> list[dict]:
    """The stored warnings plus the new ones a retry would repeat (a preflight runs on every attempt): a
    `slash_command_unknown` already there for the same step and command is not added again (contingency C98)."""
    merged = list(stored or [])
    seen = {_warning_key(w) for w in merged if isinstance(w, dict) and w.get("code") == "slash_command_unknown"}
    for warning in new:
        key = _warning_key(warning)
        if warning.get("code") == "slash_command_unknown":
            if key in seen:
                continue
            seen.add(key)
        merged.append(warning)
    return merged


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
    # "Ao finalizar" (phase D). Without them the steps are skipped with a warning, never an error (contingency C48).
    # `move_card_if_in(card_id, *, expected_status, status, ultima_atualizacao_por, cause)` is
    # `CardStore.move_if_status`; `notify_run(run, status)` answers "sent", "quiet", "suppressed" (card 95: the
    # production one, automations never push) or "unavailable".
    move_card_if_in: Callable[..., Awaitable[str]] | None = None
    notify_run: Callable[[dict, str], Awaitable[str]] | None = None
    # Phase 3: the top-level cards with a due date (`CardStore.list_due_cards`) for "N days before the due date".
    # Without it no card is watched.
    list_due_cards: Callable[[], Awaitable[list[dict]]] | None = None
    # A workspace key of a card filter. Without it, the same check as a folder.
    workspace_exists: Callable[[str], bool] | None = None
    # How many questions of a card have no answer (`CardStore.count_open_questions`), for the destination that depends
    # on them. Without it that move is skipped with a warning.
    count_open_questions: Callable[[int], Awaitable[int]] | None = None
    # The pause for answers (card 465): `CardStore.questions_state` and `CardStore.list_questions`. Only the second one
    # brings text, and only to build the message of a resume.
    questions_state: Callable[[list[int]], Awaitable[dict[int, dict]]] | None = None
    list_questions: Callable[[int], Awaitable[list[dict]]] | None = None


@dataclass(frozen=True)
class ScheduleAdmission:
    """What `enqueue_schedule` made of one occurrence of a time trigger, not yet written (the scheduler's pass writes it
    in its own transaction): `queued` or `failed` with the values of the row, or `gone` when the card of a "N days
    before the due date" occurrence was deleted before it could be prepared (it never fired: no row)."""

    status: Literal["queued", "failed", "gone"]
    values: dict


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


@dataclass
class _Settlement:
    """How far the end of one attempt got, so an unexpected error midway never rewrites what was already decided."""

    outcome: _Outcome | None = None
    handle: Any = None
    written: bool = False  # the attempt has its final state in the table
    closed: bool = False  # the handle was closed (or its close was started)
    final_step: bool = False  # the main work is written (`main_outcome`) and "Ao finalizar" started


def new_run_values(automation: dict, trigger: TriggerContext, run_id: str, project_ref: str) -> dict:
    """The columns of a new run that come from its automation and its trigger."""
    return {
        "id": run_id, "automation_id": automation["id"], "automation_name": automation["name"],
        "automation_snapshot": {key: automation.get(key) for key in _SNAPSHOT_KEYS},
        "trigger_source": trigger.source, "trigger_event_id": trigger.event_id,
        "chain_depth": trigger.chain_depth, "parent_run_id": trigger.parent_run_id,
        "card_id": trigger.card_id, "project_ref": project_ref, "trigger_detail": dict(trigger.trigger_detail or {}),
    }


def row_project_ref(automation: dict, trigger: TriggerContext, card: dict | None = None) -> str | None:
    """The `project_ref` of a row written before (or without) the folder resolution: a refused, skipped or `card_gone`
    one (contract C19.6, contingency C91). The same choice as `resolve_run_project`: with "the card's folder", the
    project of the card (the card read, else the one the event or the pass saw); otherwise, or without a card, the
    saved folder. None when there is nothing real to record (the caller writes no row then)."""
    card_project = (card or {}).get("projeto_id") or trigger.card_project
    if automation.get("use_card_folder") and card_project:
        return card_project
    return automation.get("folder_ref") or card_project or None


def _count(value: object) -> int:
    """A counter or cap read from a stored row or snapshot (`retry_max`, `attempt_count`): 0 when it is not a
    non-negative integer (a hand edit or an old bug never raises in the retry decision or the boot)."""
    if isinstance(value, bool):
        return 0
    try:
        number = int(value)
    except (TypeError, ValueError, OverflowError):
        return 0
    return number if number >= 0 else 0


class _AttemptQueue(asyncio.Queue):
    """The events of one claimed run. Holding it in `_queues` is what takes a slot, so the automation it counts
    against travels with it and is released together with it."""

    def __init__(self, automation_id: int):
        super().__init__()
        self.automation_id = automation_id


class AutomationRunner:
    def __init__(
        self, *, store: AutomationStore, registry: ExecutorRegistry, deps: RunnerDeps, events: EventBus | None = None,
        max_concurrent: int = DEFAULT_MAX_CONCURRENT, clock: Callable[[], float] = time.time,
        now_local: Callable[[], datetime] = datetime.now,
        clock_monotonic: Callable[[], float] = time.monotonic,
        schedule: Callable[[float, Callable[[], None]], Any] | None = None,
        time_triggers: "TimeTriggers | None" = None, wall_clock: Callable[[], float] = time.time,
    ):
        self.store = store
        # Phase 3: the time triggers, evaluated by the pump before each pass of the queue (ADR-AUT-20). Set by the app
        # after both exist (the scheduler admits through this runner).
        self.time_triggers = time_triggers
        self.registry = registry
        self.deps = deps
        self.events = events or EventBus()
        self.max_concurrent = max_concurrent
        self._clock = clock
        self._wall_clock = wall_clock  # the clock the card store dates an answer with
        self._now_local = now_local
        self._clock_monotonic = clock_monotonic
        # `loop.call_later` by default; a test injects its own to see the delay without waiting for it.
        self._schedule = schedule
        self._wake_timer = None
        # One `_arm_wake` at a time: two that interleave around the query could leave the timer of the older (staler)
        # read armed, and a run due sooner would then wait for the 15 s tick.
        self._arm_lock = asyncio.Lock()
        self._wake = asyncio.Event()
        self._pump_task: asyncio.Task | None = None
        self._tasks: dict[str, asyncio.Task] = {}  # run id -> its attempt task
        self._queues: dict[str, _AttemptQueue] = {}  # run id -> events of its attempt
        # Card 443: the waiting runs whose conversation was busy. Only in memory: after a restart the next look, at most
        # a minute later, marks them again.
        self._waiting_for_chat: set[str] = set()
        self._hold_until = 0.0
        self._stopping = False
        # The runs whose card still has to move because of how the boot ended them, in order. None outside the boot.
        self._owed_moves: list[str] | None = None

    # -- life cycle -----------------------------------------------------------------------------------------

    async def reconcile_on_boot(self) -> dict:
        """ADR-AUT-17: no attempt survives a restart. The live attempt of every `running` run becomes `interrupted`
        (it counts as a try), its chat leaves the policy and its process tree dies when it is still the same process.
        The run then goes, in this order (contingency C51, after which a run that succeeded and did not pause yet, or
        was about to resume, goes back to that): its main state plus `on_finish_interrupted` when the main
        work was already written (`main_outcome`, phase D; never retried, never `cancelled`); cancelled when a cancel
        was asked; back to where it was, with no try used, when its last attempt could not go on in the conversation
        (card 443); `waiting_retry` when it waits for a usage limit or its snapshot still has a retry for that failure;
        else `interrupted`. A snapshot
        of phase 1 has no `retry_max`: 0, it never retries on its own. `queued` and `waiting_retry` runs stay.

        Only states are written here: `start_after_boot` applies the moves the ended runs owe their cards and starts the
        pump, which opens the due runs within the limit of simultaneous runs.

        Returns `{reconciled, waiting, queued}` for the boot line, counted before the pump starts (a promotion right
        after the start would otherwise move a run from one number to the other)."""
        self._owed_moves = []
        reconciled = 0
        for run in await self.store.runs_with_status("running"):
            try:
                await self._reconcile_running(run)
            except Exception:  # noqa: BLE001 - one bad row never keeps the server down nor the other runs running
                logger.exception("automation run %s could not be reconciled after the restart", run["id"])
                await self._interrupt_unreconciled(run["id"])
            reconciled += 1
        return {
            "reconciled": reconciled,
            "waiting": await self.store.count_with_status("waiting_retry"),
            "queued": await self.store.count_with_status("queued"),
        }

    async def start_after_boot(self) -> None:
        """The second half of the boot, called once the trigger dispatcher listens: the event of a move made before that
        would be dropped and fire no other automation. Whatever happens to a move, the pump starts."""
        owed, self._owed_moves = self._owed_moves or [], None
        try:
            for run_id in dict.fromkeys(owed):
                await self._move_ended_card(run_id)
        finally:
            self.start()
            self.wake()

    async def _move_ended_card(self, run_id: str) -> None:
        """Move the card of a run whose final state is already written, by that state. Best effort: never raises."""
        try:
            run = await self.store.get_run(run_id)
            if run is None or run["cancel_requested_at"]:
                return
            if run["status"] in SUCCESS_STATUSES:
                new = await self._card_moves().on_success(run)
            else:
                new = await self._card_moves().on_failure(run, only_if=("failed", "interrupted"))
            if new:  # the state is final, so nothing else writes this row
                current = await self.store.get_run(run_id) or run
                await self.store.update_run(run_id, warnings=[*(current["warnings"] or []), *new])
        except Exception:  # noqa: BLE001
            logger.exception("automation run %s: moving the card of the ended run failed", run_id)

    async def _reconcile_running(self, run: dict) -> None:
        if run.get("main_outcome"):
            await self._reconcile_final_step(run)
            return
        now = self._clock()
        attempts = await self.store.attempts_of(run["id"])
        live = False
        for attempt in attempts:
            if attempt["status"] in ("starting", "running"):
                live = True
                await self._reconcile_attempt(attempt)
                await self.store.update_attempt(
                    attempt["id"], status="interrupted", error_kind="server_restart", ended_at=now
                )
        if live:
            attempts = await self.store.attempts_of(run["id"])
        last = attempts[-1] if attempts else None
        if last is not None and last["error_kind"] in retry_policy.NO_TRY_KINDS and not run["cancel_requested_at"]:
            await self._go_on_without_a_try(run, last["error_kind"])
            return
        if not run["cancel_requested_at"] and await self._reconcile_pause(run, attempts):
            return
        # The restart is the failure, unless the last attempt had already ended on its own before the run was settled
        # (a stop between the two writes): then its own code decides, so a refusal is never retried by a restart.
        if live or last is None or last["status"] == "abandoned":
            kind, api_status = "server_restart", None
        else:
            kind, api_status = last["error_kind"], last["api_error_status"]
        decision = self._decide_failure(run, run["automation_snapshot"].get("agent_kind"), attempts, kind, api_status)
        if run["cancel_requested_at"]:
            outcome, state = "cancelled", {"failure_kind": "user_cancelled", "ended_at": now}
        elif decision.waits:
            outcome, state = "waiting_retry", {"next_attempt_at": decision.next_attempt_at}
        elif decision.failure_kind == "limit_wait_expired":
            # The same end as without the restart, with its notice (CA13).
            await self._fail_run(run, _Outcome("failed", "failed", kind=decision.failure_kind))
            return
        else:
            outcome, state = "interrupted", {"failure_kind": "server_restart", "ended_at": now}
        ended = await self.store.update_run(run["id"], only_if=("running",), status=outcome, **state)
        if ended and outcome == "interrupted":
            self._owe_failure_move(run, attempts)
        logger.info("automation run %s after the restart: %s", run["id"], outcome)

    async def _reconcile_pause(self, run: dict, attempts: list[dict]) -> bool:
        """The server stopped around a pause (CA12). When the last attempt that reached the agent is the one that
        paused, the run was opening its resume and delivered nothing: it goes back to its place in the queue and gets
        its try back. When it is a newer success, the pause was still to be decided."""
        reached = [attempt for attempt in attempts if attempt["status"] != "abandoned"]
        if not reached or reached[-1]["status"] not in SUCCESS_STATUSES:
            return False
        last = reached[-1]
        if last["attempt_no"] == answer_wait.state_of(run).get("attempt_no"):
            await self.store.update_run(
                run["id"], only_if=("running",), status="queued", attempt_count=max(_count(run["attempt_count"]) - 1, 0),
            )
            logger.info("automation run %s after the restart: back to the queue to resume", run["id"])
            return True
        return await self._pause_for_answers(
            run, last, last["permission_denials"] or (), lambda: self._reconcile_attempt(last),
        ) == "paused"

    def _owe_failure_move(self, run: dict, attempts: list[dict]) -> None:
        """An `interrupted` run sends its card to `move_on_failure`, unless its work had succeeded or was cancelled."""
        succeeded = run.get("main_outcome") or (attempts and attempts[-1]["status"] in SUCCESS_STATUSES)
        if not succeeded and not run["cancel_requested_at"]:
            self._owed_moves.append(run["id"])

    async def _reconcile_final_step(self, run: dict) -> None:
        """ADR-AUT-17: the main work was over and written when the server stopped during "Ao finalizar". The run ends
        with that state and `on_finish_interrupted`; it is never retried, and a cancel asked during the step does not
        turn it into `cancelled` (this branch is checked before the cancel of contingency C51: the main work is
        done). The attempt's row is already final, but its chat or process tree may still be alive: it is closed. Its
        card still goes to the destination of a success when the run has the steps of card 465; an older one stays."""
        now = self._clock()
        attempts = await self.store.attempts_of(run["id"])
        for attempt in attempts:
            if attempt["status"] in ("starting", "running"):
                await self.store.update_attempt(
                    attempt["id"], status="interrupted", error_kind="server_restart", ended_at=now,
                )
        if attempts:
            await self._reconcile_attempt(attempts[-1])
        warnings = [*(run["warnings"] or []), {"code": "on_finish_interrupted"}]
        ended = await self.store.update_run(
            run["id"], only_if=("running",), status=run["main_outcome"], on_finish_state="interrupted",
            warnings=warnings, ended_at=now,
        )
        if ended and has_new_steps(run["automation_snapshot"]) and not run["cancel_requested_at"]:
            self._owed_moves.append(run["id"])
        logger.info("automation run %s after the restart: %s (final step interrupted)", run["id"], run["main_outcome"])

    async def _interrupt_unreconciled(self, run_id: str) -> None:
        """A run whose reconciliation raised still leaves `running` when the write is possible: `interrupted`."""
        try:
            ended = await self.store.update_run(
                run_id, only_if=("running",), status="interrupted", failure_kind="server_restart", ended_at=self._clock(),
            )
        except Exception:  # noqa: BLE001
            logger.exception("automation run %s stays running: the interrupted state could not be written", run_id)
            return
        if not ended:
            return
        try:
            self._owe_failure_move(await self._require_run(run_id), await self.store.attempts_of(run_id))
        except Exception:  # noqa: BLE001 - the card stays where it is
            logger.exception("automation run %s: could not tell whether its card has to move", run_id)

    def _decide_failure(
        self, run: dict, agent_kind: str | None, attempts: list[dict], kind: str | None, api_status: int | None,
    ) -> retry_policy.WaitDecision:
        """Contract C13 and card 443: what follows a failed attempt, read from the attempts AFTER its end was written.
        The retries allowed are the snapshot's (0 without them or when they are not a number)."""
        return retry_policy.decide_failure(
            agent_kind or "", attempts, _count(run["attempt_count"]), _count(run["automation_snapshot"].get("retry_max")),
            kind, api_status, self._clock(),
        )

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
        # The card is read before the row is built (C19.6): even a refused or skipped row records a real project.
        raw_card = await self.deps.get_card(ctx.card_id) if ctx.card_id is not None else None
        project_ref = row_project_ref(automation, ctx, raw_card)
        if project_ref is None:
            logger.warning("automation %s: the event of card %s has no project to record; no row", automation["id"], ctx.card_id)
            return None
        base = {
            **new_run_values(automation, ctx, run_id, project_ref), "dedupe_key": dedupe_key, "card_id": ctx.card_id,
        }
        try:
            card = self._alive(raw_card)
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

    async def enqueue_schedule(self, automation: dict, ctx: TriggerContext) -> ScheduleAdmission:
        """One occurrence of a time trigger, rendered and preflighted like any run (the same `_prepare`), but NOT
        written: the scheduler's pass writes it with its watermark in one transaction (contract C16). A refusal of the
        render or the preflight is a visible `failed` row (it counts as a fire); a card deleted since the pass listed it
        is `gone`. Anything unexpected raises (contingency C56): the pass then keeps that automation's watermark, so
        the occurrence is evaluated again instead of vanishing."""
        run_id = uuid.uuid4().hex
        try:
            card = await self._card(ctx.card_id)
        except AutomationError as exc:
            if exc.code == "card_not_found":
                gone_ref = row_project_ref(automation, ctx)  # never written (the pass drops a `gone`), only shown
                return ScheduleAdmission("gone", {**new_run_values(automation, ctx, run_id, gone_ref), "card_id": ctx.card_id})
            raise
        project_ref = row_project_ref(automation, ctx, card)
        if project_ref is None:  # never for a saved automation (a time trigger without a card needs its folder)
            raise AutomationError("folder_required", "this automation has no folder to run in", field="folder_ref")
        base = {**new_run_values(automation, ctx, run_id, project_ref), "card_id": ctx.card_id}
        try:
            executor = self._executor_of(automation)
            project_ref, context = await self._prepare(automation, ctx, run_id, card, executor)
        except AutomationError as exc:
            return ScheduleAdmission("failed", {
                **base, "status": "failed", "failure_kind": exc.code, "failure_detail": public_detail(exc.message) or None,
            })
        return ScheduleAdmission("queued", {**base, "status": "queued", "project_ref": project_ref, "context": context})

    def _executor_of(self, automation: dict):
        agent = self.deps.get_agent(automation["agent_id"])
        if agent is None:
            raise AutomationError("agent_unavailable", "the agent of this automation no longer exists")
        return self._executor(agent)

    async def _prepare(self, automation: dict, trigger: TriggerContext, run_id: str, card: dict | None, executor) -> tuple[str, dict]:
        """`(project_ref, context)` of a new run: the folder, the values of the variables and which of them enter as
        delimited data, then the executor's preflight. Raises the refusal (`AutomationError`)."""
        unreadable = automation.get(UNREADABLE_KEY)
        if unreadable:  # a row edited by hand (QA-E1): never run on a None in place of the stored value
            raise AutomationError(
                "automation_unreadable", "a stored value of this automation cannot be read; save it again",
                field=unreadable[0],
            )
        project_ref = self.resolve_run_project(automation, card)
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
        card_folder = card is not None and bool(automation["use_card_folder"])
        spec = self._spec(automation, run_id, "preflight", 1, project_ref, context, executor, card_folder=card_folder)
        try:
            await executor.preflight(spec)
        except PreflightError as exc:
            # CA1.8: the refusal of an untrusted folder names the project by its key, never by its path (C93).
            extra = {"project_ref": spec.project_ref} if exc.code == "codex_project_not_trusted" else {}
            raise AutomationError(exc.code, exc.detail, **extra) from None
        return project_ref, context

    async def _card(self, card_id: int | None) -> dict | None:
        if card_id is None:
            return None
        return self._alive(await self.deps.get_card(card_id))

    @staticmethod
    def _alive(card: dict | None) -> dict:
        if card is None or card.get("deleted_at") is not None:
            raise AutomationError("card_not_found", "card not found", field="card_id")
        return card

    def resolve_run_project(self, automation: dict, card: dict | None) -> str:
        """Contract C19.3 (ADR-AUT-29): the folder of a run. With a card and "the card's folder", the project of the
        card, whatever the workspace and whatever filter the automation keeps (the filter only decides what fires);
        without a card, the saved folder; with neither, the run needs a card. Frozen at admission (ADR-AUT-31)."""
        if card is not None and automation["use_card_folder"]:
            project = card.get("projeto_id")
            if not project or not self.deps.project_exists(project):
                raise AutomationError(
                    "card_folder_unavailable", "the card has no usable folder", field="card_id",
                    project_ref=project or None,
                )
            return project
        if automation["folder_ref"]:
            return automation["folder_ref"]
        raise AutomationError("card_required", "pick a card: the run opens in its folder", field="card_id")

    def _executor(self, agent):
        try:
            return self.registry.for_agent(agent)
        except PreflightError as exc:
            raise AutomationError(exc.code, exc.detail) from None

    def _spec(self, automation: dict, run_id: str, attempt_id: str, attempt_no: int, project_ref: str,
              context: dict, executor, *, card_folder: bool = False) -> AttemptSpec:
        """`card_folder`: the run has a card and opens in its folder, so a folder that cannot be used is the card's
        (`card_folder_unavailable`, with the key) rather than the automation's (`folder_unavailable`), at admission
        and at every attempt alike (C92)."""
        try:
            cwd, add_dirs = self.deps.resolve_folder(project_ref, automation["agent_id"])
        except Exception:  # noqa: BLE001 - whatever the resolver says, the folder cannot be used
            if card_folder:
                raise AutomationError(
                    "card_folder_unavailable", "the card has no usable folder", field="card_id", project_ref=project_ref,
                ) from None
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
        """A run that is not running (queued, waiting for a retry or for answers) ends `cancelled` in one write that
        also wins over the promotion of the pump (contingency C46: a cancel always wins). A running one is asked to stop: the attempt
        ends `cancelled` when its executor confirms (or after 15 s)."""
        run = await self._require_run(run_id)
        if run["status"] not in ACTIVE_RUN_STATUSES:
            raise AutomationError("run_already_finished", "the run already finished")
        for _ in range(_CANCEL_ROUNDS):
            now = self._clock()
            if await self.store.update_run(
                run_id, only_if=("queued", "waiting_retry", "waiting_answers"), status="cancelled",
                failure_kind="user_cancelled", ended_at=now, cancel_requested_at=now,
            ):
                self._waiting_for_chat.discard(run_id)
                self.events.publish("run.finished", {"run_id": run_id, "status": "cancelled"})
                self.wake()
                return await self.store.get_run(run_id)
            if await self.store.update_run(run_id, only_if=("running",), cancel_requested_at=now):
                queue = self._queues.get(run_id)
                if queue is not None:
                    queue.put_nowait(_CANCEL)
                else:
                    await self._cancel_orphan(run_id, now)
                return await self.store.get_run(run_id)
            # Neither state held: the run moved between the two writes (its attempt failed and it now waits, or it
            # ended). Look again instead of answering 202 for a cancel that changed nothing.
            run = await self.store.get_run(run_id)
            if run is None or run["status"] not in ACTIVE_RUN_STATUSES:
                return run
        return await self.store.get_run(run_id)

    async def _cancel_orphan(self, run_id: str, now: float) -> None:
        """Decision A5 of the pre-mortem: a `running` run with no attempt alive in this process (its final write failed,
        a debt of ADR-AUT-28) would wait for the next boot, and a time run without a card holds the overlap of its
        automation all that time. Nothing can confirm the cancel, so it ends `cancelled` now. Safe: `_claim` puts the
        run in `_queues` before it writes `running`, and the attempt leaves `_queues` only after its final write."""
        if await self.store.update_run(
            run_id, only_if=("running",), status="cancelled", failure_kind="user_cancelled", ended_at=now,
        ):
            logger.info("automation run %s cancelled: no attempt of it was alive", run_id)
            self.events.publish("run.finished", {"run_id": run_id, "status": "cancelled"})
            self.wake()

    async def _require_run(self, run_id: str) -> dict:
        run = await self.store.get_run(run_id)
        if run is None:
            raise AutomationError("run_not_found", "run not found")
        return run

    # -- actions on a waiting run (RF10, ADR-AUT-15) -----------------------------------------------------------

    async def retry_now(self, run_id: str) -> dict:
        """The waiting run goes back to the queue now: it keeps its count of tries and takes its turn like any queued
        run (never past the limit of simultaneous runs). `next_attempt_at` becomes now as well, or the queue would keep
        waiting for the original time."""
        await self._require_run(run_id)
        now = self._clock()
        if not await self.store.update_run(
            run_id, only_if=("waiting_retry",), status="queued", queued_at=now, next_attempt_at=now,
        ):
            raise AutomationError("run_not_waiting", "the run is not waiting for a retry")
        self._waiting_for_chat.discard(run_id)
        logger.info("automation run %s: retry now", run_id)
        self.events.publish("run.queued", {"run_id": run_id})
        self.wake()
        return await self.store.get_run(run_id)

    async def continue_now(self, run_id: str) -> dict:
        """A paused run whose questions all have an answer goes on without the 90 seconds, in the place its answers gave
        it. It races the pump for one write, so there is one resume."""
        run = await self._require_run(run_id)
        questions = None
        if run["status"] == "waiting_answers":
            questions = (await self.deps.questions_state([run["card_id"]]))[run["card_id"]]
            if questions["open"]:
                raise AutomationError("questions_pending", "the card still has a question without an answer")
        if questions is None or not questions["exists"] or not await self.store.update_run(
            run_id, only_if=("waiting_answers",),
            **answer_wait.review(run, questions, now=self._clock(), wall=self._wall_clock(), skip_settling=True),
        ):
            self.wake()
            raise AutomationError("run_not_paused", "the run is not waiting for answers")
        logger.info("automation run %s: continue now", run_id)
        self.events.publish("run.queued", {"run_id": run_id})
        self.wake()
        return await self.store.get_run(run_id)

    def waits_for_chat(self, run_id: str) -> bool:
        """Whether a `waiting_retry` run waits because somebody is working in its conversation. Meaningless in any
        other state: while the pump looks again the run is `queued` for an instant."""
        return run_id in self._waiting_for_chat

    def switch_refusal(self, snapshot: dict, agent) -> AutomationError | None:
        """Why the run of this snapshot cannot move to `agent` (decision T7, the same check as saving an automation),
        or None. No preflight here: `agent-options` lists every agent without starting anything."""
        if self.registry.get(getattr(agent, "ia", None)) is None:
            return AutomationError(
                "agent_kind_unsupported", f"agents of kind '{getattr(agent, 'ia', '')}' are not supported", field="agent_id",
            )
        try:
            check_snapshot_for_agent(snapshot, agent_kind_of(agent.ia))
        except AutomationError as exc:
            return exc
        return None

    async def switch_agent(self, run_id: str, agent_id: str) -> dict:
        """The next attempt of a waiting run uses another agent. Its frozen snapshot is checked against the target
        (nothing of it is dropped to make it fit) and the target's preflight runs on it; then the snapshot names the
        new agent (`model` only stays for a claude target), an `agent_switched` warning keeps where it came from, and
        the time of the next attempt does not change."""
        run = await self._require_run(run_id)
        if run["status"] != "waiting_retry":
            raise AutomationError("run_not_waiting", "the run is not waiting for a retry")
        agent = self.deps.get_agent(agent_id)
        if agent is None:
            raise AutomationError("agent_unavailable", "this agent is not registered", field="agent_id")
        snapshot = run["automation_snapshot"]
        if agent_id == snapshot.get("agent_id"):
            return run  # already the agent of the run: nothing to switch
        refusal = self.switch_refusal(snapshot, agent)
        if refusal is not None:
            raise refusal
        kind = agent_kind_of(agent.ia)
        switched = {
            **snapshot, "agent_id": agent_id, "agent_kind": kind,
            "model": snapshot.get("model") if kind == "claude" else None,
        }
        executor = self.registry.get(kind)
        spec = self._spec(
            {**switched, "id": run["automation_id"]}, run_id, "preflight", run["attempt_count"] + 1, run["project_ref"],
            run["context"], executor, card_folder=_opens_in_card_folder(run),
        )
        try:
            await executor.preflight(spec)
        except PreflightError as exc:
            raise AutomationError(exc.code, exc.detail, field="agent_id") from None
        warnings = [*(run["warnings"] or []), {"code": "agent_switched", "from": snapshot.get("agent_id"), "to": agent_id}]
        if not await self.store.update_run(
            run_id, only_if=("waiting_retry",), automation_snapshot=switched, warnings=warnings,
        ):
            raise AutomationError("run_not_waiting", "the run is not waiting for a retry")
        self._waiting_for_chat.discard(run_id)  # another agent opens a conversation of its own
        logger.info("automation run %s: agent switched", run_id)
        self.events.publish("run.updated", {"run_id": run_id})
        return await self.store.get_run(run_id)

    # -- the pump ---------------------------------------------------------------------------------------------

    async def _pump(self) -> None:
        while not self._stopping:
            try:
                await asyncio.wait_for(self._wake.wait(), TICK_SECONDS)
            except asyncio.TimeoutError:
                pass
            self._wake.clear()
            await self._run_time_pass()
            try:
                await self._drain()
                await self._arm_wake()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - the pump outlives any one failure
                logger.exception("automation runner: a pass of the queue failed")

    async def _run_time_pass(self) -> None:
        """The time triggers' pass, before the queue is drained, in its own `try` (contingency C64): a pass that fails
        as a whole (the database locked) never keeps the events and the retries of this wake-up from opening."""
        if self.time_triggers is None or self._stopping:
            return
        try:
            await self.time_triggers.run_pass(self._clock())
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - `run_pass` already isolates each automation; this is the last guard
            logger.exception("automation runner: the pass of the time triggers failed")

    async def _arm_wake(self) -> None:
        """Decision T6: one timer, to the next run that becomes due (the 5 s of an event; the waits of phase C) or the
        next fire of a time trigger, whichever comes first, so it opens on time instead of on the next 15 s tick. Only
        a time still ahead is armed (contingency C42): a due run that could not start waits for the end of a run, the
        requeue timer or the tick, never a timer of 0 s in a loop."""
        async with self._arm_lock:
            if self._stopping:
                return
            now = self._clock()
            candidates = [await self.store.next_wake_at(now)]
            if self.time_triggers is not None:
                candidates.append(await self.time_triggers.next_wake(now))
            due = min((value for value in candidates if value is not None), default=None)
            if self._wake_timer is not None:
                self._wake_timer.cancel()
                self._wake_timer = None
            if due is None:
                return
            schedule = self._schedule or asyncio.get_running_loop().call_later
            self._wake_timer = schedule(due - self._clock(), self.wake)

    async def _drain(self) -> None:
        if self._stopping:
            return
        # The waits that ended go back to the queue first, whatever the free slots: they then take their turn by the
        # time they became due (ADR-AUT-15).
        await self.store.promote_due_retries(self._clock())
        while not self._stopping:
            # Before each choice, even with no free slot: an answer given while a run was ending already holds its place.
            reserved = await self._review_paused()
            free_slots = self.max_concurrent - len(self._queues)
            if self._stopping or free_slots <= 0 or self._clock_monotonic() < self._hold_until:
                return
            live_runs = Counter(queue.automation_id for queue in self._queues.values())
            run = await self.store.next_queued(self._clock(), live_runs, reserved, free_slots)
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
                ended = await self.store.update_run(
                    run["id"], only_if=("queued",), status="failed", failure_kind="agent_kind_unsupported",
                    ended_at=self._clock(),
                )
                if ended and _count(run["attempt_count"]):  # refused before any attempt, the card never moved
                    await self._move_ended_card(run["id"])
                continue
            if not executor.has_capacity():
                return  # waits for a slot; no try is used up
            await self._claim(run, executor)

    async def _review_paused(self) -> Counter:
        """Look at the questions of every paused run (card 465): one with a question without an answer waits, an answered
        one settles and then goes to the queue, one whose card is gone ends. Returns how many slots each automation
        keeps for its answered runs. A run that cannot be reviewed stays as it is and never holds the others."""
        reserved: Counter = Counter()
        try:
            paused = await self.store.paused_runs()
        except Exception:  # noqa: BLE001
            logger.exception("automation runner: the paused runs could not be read")
            return reserved
        if not paused:
            return reserved
        states: dict[int, dict] = {}
        with contextlib.suppress(Exception):  # then each run asks for its own card below, where a failure is told
            states = await self.deps.questions_state([run["card_id"] for run in paused])
        for run in paused:
            left: dict | None = run
            try:
                left = await self._review_paused_run(run, states.get(run["card_id"]))
            except Exception:  # noqa: BLE001
                logger.exception("automation run %s: the questions it waits for could not be reviewed", run["id"])
            if left is not None and answer_wait.reserves_slot(left, self._clock()):
                reserved[run["automation_id"]] += 1
        return reserved

    async def _review_paused_run(self, run: dict, questions: dict | None) -> dict | None:
        """The run as this review leaves it, None when it no longer waits."""
        run_id, card_id = run["id"], run["card_id"]
        if questions is None:
            questions = (await self.deps.questions_state([card_id]))[card_id]
        if not questions["exists"]:
            if await self.store.update_run(
                run_id, only_if=("waiting_answers",), status="skipped", failure_kind="card_gone", ended_at=self._clock(),
            ):
                logger.info("automation run %s ended while it was paused: card_gone", run_id)
                self.events.publish("run.finished", {"run_id": run_id, "status": "skipped"})
            return None
        fields = answer_wait.review(run, questions, now=self._clock(), wall=self._wall_clock())
        if not fields:
            return run
        if not await self.store.update_run(run_id, only_if=("waiting_answers",), **fields):
            return None  # cancelled or continued meanwhile
        if fields.get("status") == "queued":
            logger.info("automation run %s: every question was answered, back to the queue", run_id)
            self.events.publish("run.queued", {"run_id": run_id})
            return None
        self.events.publish("run.updated", {"run_id": run_id})
        return {**run, **fields}

    async def _claim(self, run: dict, executor) -> None:
        run_id = run["id"]
        queue = _AttemptQueue(run["automation_id"])
        self._queues[run_id] = queue
        try:
            await self._open_attempt(run, executor, queue)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - a store failure must not leave a slot held by a run nobody drives
            logger.exception("automation run %s: claiming the run failed", run_id)
            self._tasks.pop(run_id, None)
            if answer_wait.was_paused(run):
                await self._retry_resume_later(run)
                return
            self._queues.pop(run_id, None)
            await self._fail_unclaimed(run_id)

    async def _open_attempt(self, run: dict, executor, queue: asyncio.Queue) -> None:
        run_id = run["id"]
        self._waiting_for_chat.discard(run_id)
        resumes, resumption, claim = answer_wait.was_paused(run), None, {}
        reason = await self._revalidate(run)
        if reason is None and resumes:
            resumption, claim = await self._prepare_resume(run)
        if reason is not None:
            await self._skip_on_open(run_id, reason)
            return
        if resumes and resumption is None:  # a question has no answer again
            if await self.store.update_run(run_id, only_if=("queued",), status="waiting_answers", **claim):
                self.events.publish("run.waiting", {"run_id": run_id, "next_attempt_at": None, "waiting_for_chat": False})
            self._release_slot(run_id)
            return
        snapshot = run["automation_snapshot"]
        attempts = await self.store.attempts_of(run_id)
        chat_key = retry_policy.resumable_chat_key(attempts, snapshot["agent_id"])
        if chat_key is not None and await self._conversation_busy(run_id, executor, chat_key):
            await self._postpone(run, attempts, only_if=("queued",))
            self._release_slot(run_id)
            return
        started = self._clock()
        if not _count(run["attempt_count"]) and self._pauses(run):
            claim = {"wait_state": {"since": self._wall_clock()}}
        # What the agent receives is recorded before it receives it: when this write fails, nothing is sent.
        if not await self.store.update_run(
            run_id, only_if=("queued",), status="running", started_at=run["started_at"] or started,
            attempt_count=run["attempt_count"] + 1, **claim,
        ):
            self._release_slot(run_id)  # cancelled while it waited
            return
        # An abandoned try keeps its number: the next one is numbered after every attempt the run has, not after the
        # ones that used up a try.
        number = max((row["attempt_no"] for row in attempts), default=0) + 1
        attempt = await self.store.insert_attempt(run_id, number, snapshot["agent_id"], snapshot["agent_kind"])
        self.events.publish("run.started", {"run_id": run_id})
        resume = (chat_key, retry_policy.last_ended_at(attempts)) if chat_key is not None else None
        self._tasks[run_id] = asyncio.ensure_future(self._run_attempt(run, attempt, executor, queue, resume, resumption))

    async def _prepare_resume(self, run: dict) -> tuple[answer_wait.Resumption | None, dict]:
        """What an attempt after a pause takes to the agent and the columns its claim writes with it. Read now, so an
        answer edited while the run waited for a slot goes as it is. No resumption when a question has no answer again
        (the columns then send the run back to wait): checked only while the answers still owe the run its place, a
        retry after that goes on and looks at the end."""
        rows = await self.deps.list_questions(run["card_id"])
        questions = answer_wait.questions_of(rows)
        if questions["open"] and run["resume_priority_at"] is not None:
            return None, answer_wait.review(run, questions, now=self._clock(), wall=self._wall_clock())
        state = answer_wait.state_of(run)
        resumption = answer_wait.resumption(state, rows)
        claim = {"wait_state": {**state, "sent": resumption.sent}}
        column = resumed_column(run, await self.deps.get_card(run["card_id"]))
        if column is not None:
            claim["card_column"] = column
        return resumption, claim

    async def _retry_resume_later(self, run: dict) -> None:
        """An error stopped a resume before anything was sent, maybe with the run already `running`: look again in a
        minute, with its try back. It keeps its place but no slot, so an error that repeats never holds the queue. When
        this write fails too the error goes up and ends the pass of the pump, which looks again on its next tick: caught
        here, a run still `queued` would be taken again at once, without end."""
        run_id = run["id"]
        status = "waiting_answers" if run["resume_priority_at"] is not None else "waiting_retry"
        try:
            await self.store.update_run(
                run_id, only_if=("queued", "running"), status=status, attempt_count=run["attempt_count"],
                wait_state=run["wait_state"], next_attempt_at=self._clock() + answer_wait.ERROR_RETRY_SECONDS,
            )
            await self._serve_late_cancel(run_id, status)
        finally:
            self._queues.pop(run_id, None)
        self.wake()

    def _pauses(self, run: dict) -> bool:
        return (
            run["card_id"] is not None and self.store.answer_pause_ready
            and answer_wait.pauses_on_questions(run["automation_snapshot"])
        )

    async def _conversation_busy(self, run_id: str, executor, chat_key: str) -> bool:
        """Contingency C6: a question that fails is a "no", because the resume looks again before it sends anything; an
        error here would leave the run at the head of the queue for good."""
        try:
            return bool(await executor.conversation_busy(chat_key))
        except Exception:  # noqa: BLE001
            logger.exception("automation run %s: could not tell whether its conversation is busy", run_id)
            return False

    def _release_slot(self, run_id: str) -> None:
        """A claimed run that never got an attempt gives its slot back (contingency C39) and the pump looks again."""
        self._queues.pop(run_id, None)
        self.wake()

    async def _revalidate(self, run: dict) -> str | None:
        """Decision T10 (contract C10), before an attempt opens: the reason to skip the run, or None. Any run of a card
        needs the card alive (`card_gone`). Before its first try, an event run of a column trigger needs the card still
        where the event left it (`card_left_column`): the 5 s wait lets a burst A->B->A settle and only the state at the
        end counts (CA09). A run that already used a try is under way and follows `_revalidate_resumed`."""
        if run["card_id"] is None:
            return None
        card = await self.deps.get_card(run["card_id"])
        if card is None or card.get("deleted_at") is not None:
            return "card_gone"
        if _count(run["attempt_count"]) > 0:
            return await self._revalidate_resumed(run, card)
        if run["trigger_source"] == "schedule":
            return await self._revalidate_due_card(run, card)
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

    async def _revalidate_resumed(self, run: dict, card: dict) -> str | None:
        """A retry: moving the card never stops a run under way (the agent itself moves it; to stop it there is cancel).
        Only a run of a column trigger or of a due date is skipped, when its card reached a done column after it fired
        (`card_done`); a run fired with the card already in a done column goes on while the card stays there, and so does
        one whose card is where the automation itself left it."""
        if card["status"] == run["card_column"]:
            return None
        if run["trigger_source"] == "card_event":
            config = run["automation_snapshot"].get("trigger_config") or {}
            event = config.get("event")
            checks_column = event in (*_STAYS_IN_COLUMN, "left_column") or (event == "created" and config.get("column"))
            if not checks_column or card["status"] == (run["trigger_detail"] or {}).get("to_column"):
                return None
        elif run["trigger_source"] != "schedule":
            return None
        return "card_done" if card["status"] in await self._done_columns() else None

    async def _done_columns(self) -> set[str]:
        return {str(column["slug"]) for column in await self.deps.list_columns() if column.get("is_done")}

    async def _revalidate_due_card(self, run: dict, card: dict) -> str | None:
        """A "N days before the due date" run, when it first opens (contract C16): the card must still be the one that fired
        it. Its due date removed or malformed, changed since the occurrence, the card in the done column or out of the
        column filter, or out of the saved folder's workspace (`card_outside_filter`, only when a folder is saved: an
        automation without one watches every project, C19.5): skipped with that reason. The rule is the frozen one of
        the run."""
        due = card.get("prazo")
        if schedule_rules.parse_due_date(due) is None:
            return "due_date_removed"
        if due != (run["trigger_detail"] or {}).get("due_date"):
            return "due_date_changed"
        snapshot = run["automation_snapshot"]
        config = snapshot.get("trigger_config") or {}
        done = await self._done_columns()
        if card["status"] in done or (config.get("columns") and card["status"] not in config["columns"]):
            return "card_left_column"
        folder = snapshot.get("folder_ref")
        project = card.get("projeto_id")
        card_filter = snapshot.get("card_filter")
        if (folder or card_filter) and (
            not project or not schedule_rules.card_in_scope(project, folder, card_filter, self.deps.same_scope)
        ):
            return "card_outside_filter"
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
            await self._move_ended_card(run_id)

    # -- one attempt ------------------------------------------------------------------------------------------

    async def _run_attempt(
        self, run: dict, attempt: dict, executor, queue: asyncio.Queue, resume: tuple[str, float] | None = None,
        resumption: answer_wait.Resumption | None = None,
    ) -> None:
        """`resume`: the conversation the attempt goes on in and the end of the last attempt that ran in it.
        `resumption`: the answers it takes to the agent, in every attempt after a pause."""
        run_id = run["id"]
        settlement = _Settlement()
        try:
            outcome, handle = await self._execute(run, attempt, executor, queue, resume, resumption)
            if outcome is not None:
                await self._settle_attempt(run, attempt, outcome, handle, settlement)
        except asyncio.CancelledError:
            raise  # the shutdown: no final state, the next boot reconciles the run
        except Exception:  # noqa: BLE001
            logger.exception("automation run %s: the attempt failed unexpectedly", run_id)
            await self._recover_settlement(run, attempt, settlement)
        finally:
            # A "retry now" may have opened the next attempt of the run while this one was still leaving: only what is
            # of this attempt goes. Two checks, because a claim takes the queue before it takes the task.
            if self._queues.get(run_id) is queue:
                del self._queues[run_id]
            if self._tasks.get(run_id) is asyncio.current_task():
                del self._tasks[run_id]
            self.wake()

    async def _execute(
        self, run: dict, attempt: dict, executor, queue: asyncio.Queue, resume: tuple[str, float] | None,
        resumption: answer_wait.Resumption | None,
    ) -> tuple[_Outcome | None, Any]:
        """Start the attempt and wait for its end: `(outcome, handle)`. No outcome when the run went back to the
        queue; no handle when the attempt never opened."""
        try:
            handle = await self._start(run, attempt, executor, queue, resume, resumption)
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
            return _Outcome("failed", _failed_status(exc.code), kind=exc.code, detail=public_detail(exc.detail)), None
        except asyncio.TimeoutError:
            return _Outcome("failed", "failed", kind="spawn_failed", detail="the attempt did not start in time"), None
        try:
            await self.store.update_attempt(attempt["id"], status="running", **_refs(handle.refs))
        except BaseException:
            await self._close_handle(run["id"], handle)  # the chat is open: do not leave it holding the slot
            raise
        if resumption is None:
            # Only now: an attempt that found no slot or was refused leaves the card where it was.
            await self._card_moves().on_start(run)
        else:  # the card stays where the pause left it, and the run had its turn
            await self._give_up_priority(run["id"])
        outcome = await self._await_outcome(handle, queue, run["automation_snapshot"]["max_duration_seconds"])
        outcome.attempt_fields = _final_fields(handle)
        return outcome, handle

    async def _give_up_priority(self, run_id: str) -> None:
        try:
            await self.store.update_run(run_id, resume_priority_at=None)
        except Exception:  # noqa: BLE001 - the agent has the answers: at worst a retry of this run goes first
            logger.exception("automation run %s: could not clear its place in the queue", run_id)

    async def _start(
        self, run: dict, attempt: dict, executor, queue: asyncio.Queue, resume: tuple[str, float] | None,
        resumption: answer_wait.Resumption | None,
    ):
        snapshot = run["automation_snapshot"]
        automation = {**snapshot, "id": run["automation_id"]}
        spec = self._spec(
            automation, run["id"], attempt["id"], attempt["attempt_no"], run["project_ref"], run["context"], executor,
            card_folder=_opens_in_card_folder(run),
        )
        spec = replace(spec, title=await self._conversation_title(run))
        if resume is not None:
            chat_key, ended_at = resume
            spec = replace(spec, resume_session_key=chat_key, resume_ended_at=ended_at)
            # Before the chat gets its policy back: a server that stops midway ends the chat by this key at the boot
            # (`reconcile`), as it does for an attempt that was already running.
            await self.store.update_attempt(attempt["id"], chat_session_key=chat_key)
        if resumption is not None:
            # After the render: an answer is never read as a template.
            message = resumption.resume_message(MAX_SEND_CHARS) if resume is not None else None
            spec = replace(spec, prompt=resumption.prompt(spec.prompt, MAX_SEND_CHARS), resume_message=message)

        async def open_attempt():
            # Contract C20: what the preflight lets through with a warning is written on the run before the attempt
            # starts, so a run that ends any way (a boot, a recovery) reads it from the row. A refusal raises from here.
            warnings = tuple(await executor.preflight(spec) or ())
            if warnings:
                current = await self.store.get_run(run["id"]) or run
                stamped = [{**warning, "step": "main"} for warning in warnings]
                merged = merge_warnings(current.get("warnings"), stamped)
                if len(merged) != len(current.get("warnings") or []):
                    await self.store.update_run(run["id"], only_if=("running",), warnings=merged)
            return await executor.start(spec, queue.put_nowait)

        try:
            # The preflight shares the start's ceiling: a slow check ends the attempt as `spawn_failed`, it never hangs.
            return await asyncio.wait_for(open_attempt(), START_TIMEOUT_SECONDS)
        except StartError as exc:
            if exc.retry_later:
                raise _RequeueRun() from None
            raise

    async def _conversation_title(self, run: dict) -> str | None:
        """The name of the chat of a run (card 413): the title of its card, else "<automation name> N". A failure
        leaves the chat unnamed and the run goes on."""
        try:
            limit = naming.CARD_TITLE_MAX
            if run["card_id"] is not None:
                title = str(run["context"]["values"].get("card.title") or "")
                return naming.clean_title(title, limit) or naming.clean_title(run["automation_name"], limit)
            number = await self.store.cardless_run_number(run["id"])
            suffix = f" {number}"
            name = naming.clean_title(run["automation_name"], limit - len(suffix))  # the number is never cut
            return f"{name}{suffix}" if number and name else None
        except Exception:  # noqa: BLE001
            logger.exception("automation run %s: could not name its conversation", run["id"])
            return None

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
            await asyncio.wait_for(handle.close(), CLOSE_TIMEOUT_SECONDS)
        except asyncio.TimeoutError:
            logger.warning("automation run %s: closing the attempt did not end in time", run_id)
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

    async def _settle_attempt(self, run: dict, attempt: dict, outcome: _Outcome, handle,
                              settlement: _Settlement | None = None) -> None:
        """The end of an attempt (ADR-AUT-15, contract C13). The attempt gets its final state first. A success of a run
        that pauses on questions waits for the answers when there is one to wait for or to deliver (card 465). One with
        an "Ao finalizar" runs its final step before the run ends (ADR-AUT-16); a success without one, or a cancel,
        ends the run as in phase 1. A failure closes the attempt (the chat leaves the policy, the tree dies)
        BEFORE the run waits, so a "retry now" never opens attempt 2 with attempt 1 still alive; then the run waits
        for a retry when the failure is retryable and a try is left, else it ends `failed` (with `retries_exhausted`
        when retries were allowed and all were used, and the notice of "Ao finalizar" when it has one). An attempt that
        could not go on in its conversation is `abandoned` and the run goes on without using a try (card 443).

        `settlement` records how far this got: an error after the attempt was written is recovered by
        `_recover_settlement`, which never rewrites the attempt nor opens a retry."""
        settlement = settlement if settlement is not None else _Settlement()
        settlement.outcome, settlement.handle = outcome, handle
        await self._write_attempt(attempt, outcome)
        settlement.written = True
        if outcome.run_status in SUCCESS_STATUSES:
            pause = await self._pause_for_answers(
                run, attempt, outcome.denials, lambda: self._close_settled(run["id"], settlement),
            )
            if pause == "paused":
                return
            if pause == "unread" or configured_steps(run["automation_snapshot"]):
                await self._run_final_step(run, outcome, settlement, questions_unread=pause == "unread")
                return
        if outcome.run_status != "failed":
            await self._end_run(run["id"], outcome)
            await self._close_settled(run["id"], settlement)
            return
        await self._close_settled(run["id"], settlement)
        current = await self.store.get_run(run["id"])
        if current is None:
            return
        if current["cancel_requested_at"]:
            # Contingency C45 and CA26: a cancel that met the failure (asked while the attempt closed, or queued
            # behind its `Failed`) wins on both branches: never a wait, never `retries_exhausted`, never a notice.
            await self._end_run(run["id"], _Outcome("cancelled", "cancelled", kind="user_cancelled"), current)
            return
        if outcome.kind in retry_policy.NO_TRY_KINDS:
            await self._go_on_without_a_try(current, outcome.kind)
            return
        attempts = await self.store.attempts_of(run["id"])
        decision = self._decide_failure(current, attempt["agent_kind"], attempts, outcome.kind, outcome.api_error_status)
        if decision.waits:
            await self._wait_for_retry(current, outcome.kind, decision.next_attempt_at)
            return
        tries = retry_policy.tries_used(_count(current["attempt_count"]), attempts)
        exhausted = [{"code": "retries_exhausted", "attempts": tries}] if decision.retries_exhausted else []
        await self._fail_run(current, replace(outcome, kind=decision.failure_kind), exhausted)

    async def _pause_for_answers(
        self, run: dict, attempt: dict, denials, close: Callable[[], Awaitable[None]],
    ) -> Literal["paused", "unread"] | None:
        """Card 465: the work of this `running` run succeeded. "paused" when it now waits for the answers of its card (or
        somebody else ended it meanwhile), "unread" when nobody could tell whether the card has questions, None when the
        run ends. The attempt is closed before the run waits, so a resume never meets it alive; the card does not move."""
        run_id = run["id"]
        if not self._pauses(run):
            return None
        current = await self.store.get_run(run_id)
        if current is None or current["status"] != "running" or current["cancel_requested_at"]:
            return None
        state = answer_wait.with_delivery(answer_wait.state_of(current))
        try:
            questions = await self._read_questions(run["card_id"])
        except Exception:  # noqa: BLE001
            logger.exception("automation run %s: could not read the questions of its card", run_id)
            return "unread"
        if not questions["exists"] or not answer_wait.should_pause(state, questions):
            return None
        await close()
        warnings = list(current["warnings"] or [])
        denied = {"code": "tools_denied", "tools": list(denials)}
        if denials and denied not in warnings:
            warnings.append(denied)
        now = self._clock()
        if not await self.store.update_run(
            run_id, only_if=("running",), status="waiting_answers", next_attempt_at=None, resume_priority_at=None,
            wait_state=answer_wait.paused(state, questions, attempt_no=attempt["attempt_no"], now=now), warnings=warnings,
        ):
            logger.warning("automation run %s was no longer running when it would pause", run_id)
            return "paused"
        logger.info("automation run %s paused: its card has questions", run_id)
        self.events.publish("run.waiting", {"run_id": run_id, "next_attempt_at": None, "waiting_for_chat": False})
        await self._serve_late_cancel(run_id, "waiting_answers")
        return "paused"

    async def _read_questions(self, card_id: int) -> dict:
        for delay in QUESTIONS_READ_DELAYS:
            try:
                return (await self.deps.questions_state([card_id]))[card_id]
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "automation runner: reading the questions of card %s failed (%s)", card_id, type(exc).__name__,
                )
            await asyncio.sleep(delay)
        return (await self.deps.questions_state([card_id]))[card_id]

    async def _fail_run(self, run: dict, outcome: _Outcome, warnings: list[dict] | tuple = (),
                        only_if: tuple[str, ...] = ("running",), **fields) -> None:
        """CA26: a failed run (its retries used up included) moves its card to `move_on_failure`, when it has one, and
        notifies; both go before the final write so the warnings and the mark land in that same write (the push itself is
        sent in the background, after it). During the boot the move waits for `start_after_boot`."""
        if self._owed_moves is None:
            warnings = [*warnings, *await self._card_moves().on_failure(run, only_if)]
        else:
            self._owed_moves.append(run["id"])
        notice = await self._on_finish().notify_only(run, outcome.run_status)
        if notice.attention_at is not None:
            fields["attention_at"] = notice.attention_at
        await self._end_run(run["id"], outcome, run, [*warnings, *notice.warnings], only_if, **fields)

    async def _go_on_without_a_try(self, run: dict, kind: str) -> None:
        """Card 443: the last attempt of this `running` run could not go on in its conversation (`kind`) and is already
        written as `abandoned`, so the run gives its try back. It opens a new conversation at once when the old one is
        lost, and looks at it again in a minute otherwise. No hold of the queue: the other runs go on."""
        attempts = await self.store.attempts_of(run["id"])
        tries = max(_count(run["attempt_count"]) - 1, 0)
        reason = retry_policy.restart_reason(attempts)
        if reason is not None:
            # The warning and the new state in one write: a stop in between would lose one of them.
            warnings = [*(run["warnings"] or []), {"code": "conversation_restarted", "reason": reason}]
            if await self.store.update_run(
                run["id"], only_if=("running",), status="queued", attempt_count=tries, warnings=warnings,
            ):
                logger.info("automation run %s goes on in a new conversation (%s)", run["id"], reason)
                self.events.publish("run.queued", {"run_id": run["id"]})
        elif kind == retry_policy.CONVERSATION_BUSY:
            await self._postpone(run, attempts, only_if=("running",), attempt_count=tries)
        else:  # the first `resume_failed`; a second one in a row restarts, so this never repeats
            due = self._clock() + retry_policy.POSTPONE_SECONDS
            await self._wait_for_retry(run, kind, due, attempt_count=tries)

    async def _postpone(self, run: dict, attempts: list[dict], *, only_if: tuple[str, ...], **fields) -> None:
        """Somebody is working in the conversation of the run: look again in a minute, until the deadline."""
        decision = retry_policy.decide_postponement(
            attempts, self._clock(), resumed_at=answer_wait.state_of(run).get("resumed_at"),
        )
        if decision.waits:
            await self._wait_for_retry(
                run, retry_policy.CONVERSATION_BUSY, decision.next_attempt_at, only_if=only_if, for_chat=True, **fields,
            )
        else:
            await self._fail_run(run, _Outcome("failed", "failed", kind=decision.failure_kind), only_if=only_if, **fields)

    def _on_finish(self) -> OnFinishStep:
        # Built on each use: the deps are read as they are now (a test swaps them on a live runner).
        return OnFinishStep(deps=self.deps, moves=self._card_moves(), clock=self._clock)

    def _card_moves(self) -> CardMoves:
        return CardMoves(deps=self.deps, store=self.store)

    async def _run_final_step(
        self, run: dict, outcome: _Outcome, settlement: _Settlement, *, questions_unread: bool = False,
    ) -> None:
        """ADR-AUT-16. (1) The main work is written: `main_outcome`, `on_finish_state='running'`, and the run stays
        `running` (its slot and its pair stay held, so its own move never fires it again); (2) the close, the move and
        the notice; (3) the final write: the main state with every warning, never a retry."""
        run_id = run["id"]
        current = await self.store.get_run(run_id) or run
        warnings = list(current.get("warnings") or [])
        if outcome.denials:
            warnings.append({"code": "tools_denied", "tools": list(outcome.denials)})
        # A slash command nobody has makes the main work "with warnings" too; the final step reads that state.
        main = promote(outcome.run_status, warnings)
        # The main turn's warnings go with `main_outcome`: a boot or a recovery during the final step closes the run
        # from the row, and the reason of "with warnings" must already be there. The final write adds only the step's.
        if not await self.store.update_run(
            run_id, only_if=("running",), main_outcome=main, on_finish_state="running", warnings=warnings,
        ):
            # Someone else ended the run (it is no longer `running`): its state stands, no step runs on it.
            logger.warning("automation run %s was no longer running when its final step would start", run_id)
            await self._close_settled(run_id, settlement)
            return
        settlement.final_step = True
        self.events.publish("run.updated", {"run_id": run_id})
        current = {**current, "main_outcome": main}
        io = FinalStepIO(
            close=lambda: self._close_settled(run_id, settlement),
            cancel_asked=lambda: self._cancel_requested(run_id),
        )
        result = await self._on_finish().run(current, main, io, questions_unread=questions_unread)
        await self._close_settled(run_id, settlement)
        fields = {"attention_at": result.attention_at} if result.attention_at is not None else {}
        final_warnings = [*warnings, *result.warnings]
        if not await self.store.update_run(
            run_id, only_if=("running",), status=main, warnings=final_warnings,
            on_finish_state=result.state, ended_at=self._clock(), **fields,
        ):
            logger.warning("automation run %s was no longer running when its final step ended", run_id)
            return
        logger.info("automation run %s finished: %s (final step %s)", run_id, main, result.state)
        self.events.publish("run.finished", {"run_id": run_id, "status": main})

    async def _cancel_requested(self, run_id: str) -> bool:
        current = await self.store.get_run(run_id)
        return bool(current and current["cancel_requested_at"])

    async def _close_settled(self, run_id: str, settlement: _Settlement) -> None:
        if settlement.handle is None or settlement.closed:
            return
        settlement.closed = True
        await self._close_handle(run_id, settlement.handle)

    async def _recover_settlement(self, run: dict, attempt: dict, settlement: _Settlement) -> None:
        """An unexpected error while an attempt ended (a store write raising, e.g. `database is locked`). The handle
        is closed in every case. With no outcome yet (the error came while the attempt ran), the attempt ends as a
        failed start, as before. With an outcome, that outcome stands: the attempt is written with it when it was not
        yet, and the run ends with it, never waiting for a retry (a success must not run again, a refusal must not
        be retried). Its card goes where that end sends it, except after a success of an automation without the steps
        of card 465, whose card stays. Only what used no try still waits: a usage limit and a conversation that could
        not go on (card 443). When even that write fails, the run stays `running` and the next boot reconciles it."""
        run_id = run["id"]
        await self._close_settled(run_id, settlement)
        try:
            if settlement.outcome is None:
                await self._settle_attempt(run, attempt, _Outcome("failed", "failed", kind="spawn_failed"), None)
                return
            outcome = settlement.outcome
            if not settlement.written:
                await self._write_attempt(attempt, outcome)
            # A final step that had started ends `failed`, never "running" on a finished run.
            final_step = {"on_finish_state": "failed"} if settlement.final_step else {}
            # Contingency C97: the state is the one the row reads as, with the warnings already on it (the main
            # work's state when the final step had started).
            current = await self.store.get_run(run_id) or run
            if outcome.run_status == "failed" and current["status"] == "running":
                if outcome.kind in retry_policy.NO_TRY_KINDS:
                    await self._go_on_without_a_try(current, outcome.kind)
                    return
                attempts = await self.store.attempts_of(run_id)
                if attempts and retry_policy.is_limit_wait(attempts[-1]):
                    decision = self._decide_failure(
                        current, attempt["agent_kind"], attempts, outcome.kind, outcome.api_error_status,
                    )
                    if decision.waits:
                        await self._wait_for_retry(current, outcome.kind, decision.next_attempt_at)
                        return
                    outcome = replace(outcome, kind=decision.failure_kind)
            pause = None
            if outcome.run_status in SUCCESS_STATUSES and not settlement.final_step:
                pause = await self._pause_for_answers(
                    run, attempt, outcome.denials, lambda: self._close_settled(run_id, settlement),
                )
                if pause == "paused":
                    return
            base = (current.get("main_outcome") or outcome.run_status) if settlement.final_step else outcome.run_status
            status = promote(base, current.get("warnings"))
            skipped = []
            if outcome.run_status == "failed":
                skipped = await self._card_moves().on_failure(current, only_if=("running",))
            elif pause == "unread":
                skipped = [failed_step("move", "step_failed")]
            elif (
                outcome.run_status in SUCCESS_STATUSES and has_new_steps(current["automation_snapshot"])
                and current["status"] == "running" and not current["cancel_requested_at"]
            ):
                skipped = await self._card_moves().on_success(current)
            warnings = {"warnings": [*(current["warnings"] or []), *skipped]} if skipped else {}
            if await self.store.update_run(
                run_id, only_if=("running",), status=status, failure_kind=outcome.kind,
                failure_detail=outcome.detail, ended_at=self._clock(), **warnings, **final_step,
            ):
                logger.info("automation run %s finished after an error: %s", run_id, status)
                self.events.publish("run.finished", {"run_id": run_id, "status": status})
        except Exception:  # noqa: BLE001
            logger.exception("automation run %s: its end could not be recorded; the next boot reconciles it", run_id)

    async def _write_attempt(self, attempt: dict, outcome: _Outcome) -> None:
        fields = dict(outcome.attempt_fields)
        if outcome.exit_code is not None or "exit_code" not in fields:
            fields["exit_code"] = outcome.exit_code
        await self.store.update_attempt(
            attempt["id"], status=outcome.attempt_status, error_kind=outcome.kind, error_detail=outcome.detail,
            api_error_status=outcome.api_error_status, resets_at=outcome.resets_at,
            permission_denials=list(outcome.denials), ended_at=self._clock(), **fields,
        )

    async def _wait_for_retry(self, run: dict, kind: str | None, due: float, *, only_if: tuple[str, ...] = ("running",),
                              for_chat: bool = False, **fields) -> None:
        """The run waits until `due` for its next attempt. Its `failure_kind` stays empty while it waits (the reason
        lives on the attempt). `for_chat`: somebody is working in its conversation."""
        run_id = run["id"]
        if for_chat:
            self._waiting_for_chat.add(run_id)  # before the write: whoever reads the wait already finds its reason
        if not await self.store.update_run(
            run_id, only_if=only_if, status="waiting_retry", next_attempt_at=due, **fields,
        ):
            self._waiting_for_chat.discard(run_id)
            return
        logger.info("automation run %s waits for its next attempt (%s)", run_id, kind)
        self.events.publish("run.waiting", {"run_id": run_id, "next_attempt_at": due, "waiting_for_chat": for_chat})
        if not await self._serve_late_cancel(run_id, "waiting_retry"):
            await self._arm_wake()

    async def _serve_late_cancel(self, run_id: str, status: str) -> bool:
        """A cancel that landed between the read of a running run and the write that left it in `status` only marked
        `cancel_requested_at`: it is served here, before the run sits waiting (contingency C45)."""
        current = await self.store.get_run(run_id)
        if current is None or not current["cancel_requested_at"]:
            return False
        if await self.store.update_run(
            run_id, only_if=(status,), status="cancelled", failure_kind="user_cancelled", ended_at=self._clock(),
        ):
            self._waiting_for_chat.discard(run_id)
            self.events.publish("run.finished", {"run_id": run_id, "status": "cancelled"})
        return True

    async def _end_run(self, run_id: str, outcome: _Outcome, current: dict | None = None,
                       extra_warnings: list[dict] | tuple = (), only_if: tuple[str, ...] = ("running",),
                       **fields) -> None:
        """The final state of the run. The warnings already on the run (an `agent_switched` of a waiting run) are
        kept; this attempt's are appended. `fields` are more columns of the same write (`attention_at`)."""
        if current is None:
            current = await self.store.get_run(run_id)
        warnings = list((current or {}).get("warnings") or [])
        if outcome.denials:
            warnings.append({"code": "tools_denied", "tools": list(outcome.denials)})
        warnings.extend(extra_warnings)
        status = promote(outcome.run_status, warnings)
        if not await self.store.update_run(
            run_id, only_if=only_if, status=status, failure_kind=outcome.kind,
            failure_detail=outcome.detail, warnings=warnings, ended_at=self._clock(), **fields,
        ):
            return  # someone else ended it (a cancel that met this write): that state stands and was already told
        logger.info("automation run %s finished: %s%s", run_id, status,
                    f" ({outcome.kind})" if outcome.kind else "")
        self.events.publish("run.finished", {"run_id": run_id, "status": status})


class _RequeueRun(Exception):
    pass


def _failed_status(kind: str) -> str:
    """The state of an attempt that failed with `kind`, from its first write: `abandoned` when it uses no try, so a
    server that stops before the run is written does not count it either (contingency C7)."""
    return "abandoned" if kind in retry_policy.NO_TRY_KINDS else "failed"


def _opens_in_card_folder(run: dict) -> bool:
    """A run of a card whose snapshot says "the card's folder": its frozen `project_ref` is the card's project."""
    return run["card_id"] is not None and bool((run["automation_snapshot"] or {}).get("use_card_folder"))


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
            "failed", _failed_status(event.kind), kind=event.kind, detail=public_detail(event.detail) or None,
            resets_at=event.resets_at,
            exit_code=event.exit_code, api_error_status=event.api_error_status,
        )
    if isinstance(event, Closed):
        return _Outcome("failed", "failed", kind="process_exited", exit_code=event.exit_code)
    return None
