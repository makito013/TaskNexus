"""`TriggerDispatcher` (contract C9, ADR-AUT-14): the one listener of the card funnel for the automations.

`CardStore` calls `on_card_change` right after a write, outside its lock; the call only puts the event in a bounded
queue. One task, `automation-triggers`, takes the events in order, matches them against the automations of the
`card_event` trigger and admits each match in the order of the table of C9:

1. a subcard, an automation that is off or deleted, or a card of another workspace: ignored, no row;
2. an event caused by a run of the same automation on the same card: ignored, counted in the log (CA11);
3. the pair already has an active run: discarded, `dedup_discarded_count += 1`;
4. too deep a chain: `skipped` `chain_depth_exceeded` (grouped);
5. the pair fired 3 times in the last hour: `skipped` `chain_rate_limited` (grouped);
6. the automation fired 20 times in the last hour, whatever the card: `skipped` `automation_rate_limited` (grouped);
7. the automation already has 20 runs waiting: `skipped` `queue_full` (grouped);
8. / 9. `runner.enqueue_event`: a visible `failed` row, or a `queued` run due 5 s later.

Only this task inserts event rows, so counting then inserting never races another event; the race with "Run now"
is settled by the unique index of the pair. Logs hold ids, kinds and counts, never text of a card (RNF04).
"""
from __future__ import annotations

import asyncio
import logging
import time
import uuid
from datetime import datetime
from typing import Callable

from ..card_events import CardChange
from .models import (
    AUTOMATION_MAX_FIRES_PER_HOUR, CHAIN_MAX_DEPTH, CHAIN_MAX_FIRES_PER_HOUR, CHAIN_WINDOW_SECONDS, EVENT_QUEUE_MAX,
    TriggerContext,
)
from .runner import AutomationRunner, RunnerDeps, event_dedupe_key, new_run_values, row_project_ref
from .schedule_rules import card_in_scope
from .store import AutomationStore

logger = logging.getLogger(__name__)

DEFAULT_INBOX_MAX = 1000


def matches(config: dict, change: CardChange) -> bool:
    """Whether a card change is the event an automation waits for. A card created right in column X is a `created`
    (with `column = X`), never an `entered_column X`: `card.previous_column` always has a value on a move trigger."""
    event = config.get("event")
    column = config.get("column")
    if event == "created":
        return change.kind == "created" and (not column or change.to_column == column)
    if change.kind == "moved":
        if event == "moved":
            return True
        if event == "entered_column":
            return change.to_column == column
        if event == "left_column":
            return change.from_column == column
        return False
    return event == "field_changed" and change.kind == "field_changed" and config.get("field") in change.changed_fields


class TriggerDispatcher:
    def __init__(
        self, *, store: AutomationStore, runner: AutomationRunner, deps: RunnerDeps,
        clock: Callable[[], float] = time.time, now_local: Callable[[], datetime] = datetime.now,
        inbox_max: int = DEFAULT_INBOX_MAX,
    ):
        self.store = store
        self.runner = runner
        self.deps = deps
        self._clock = clock
        self._now_local = now_local
        self._inbox_max = inbox_max
        # Created by `start()`, inside the running loop (contingency C43): the app module is reloaded by the tests,
        # and a queue bound to another loop would raise.
        self._inbox: asyncio.Queue | None = None
        self._task: asyncio.Task | None = None
        self.dropped = 0  # events lost to a full inbox, or that arrived while the dispatcher was not running
        self.own_events = 0  # events a run caused on its own card and automation (rule 2)

    # -- life cycle -----------------------------------------------------------------------------------------

    def start(self) -> None:
        if self._task is None:
            self._inbox = asyncio.Queue(maxsize=self._inbox_max)
            self._task = asyncio.get_running_loop().create_task(self._consume(), name="automation-triggers")

    async def shutdown(self) -> None:
        """Stop taking events. The ones still in the inbox are lost: a card change made while the server is going
        down never fires later (there is no backlog of events, a declared limit)."""
        task, self._task, self._inbox = self._task, None, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def drain_for_tests(self) -> None:
        """Wait until every event received so far was handled (tests; no sleep)."""
        if self._inbox is not None:
            await self._inbox.join()

    # -- the listener (synchronous, never blocking, never raising) --------------------------------------------

    def on_card_change(self, change: CardChange) -> None:
        inbox = self._inbox
        if inbox is None:
            self._drop()
            return
        try:
            inbox.put_nowait(change)
        except asyncio.QueueFull:
            self._drop()

    def _drop(self) -> None:
        self.dropped += 1
        logger.warning("automation triggers: a card event was dropped (%d so far)", self.dropped)

    # -- the task ---------------------------------------------------------------------------------------------

    async def _consume(self) -> None:
        inbox = self._inbox
        while True:
            change = await inbox.get()
            try:
                await self._handle(change)
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - contingency C44: one event never kills the task
                logger.exception("automation triggers: handling a %s event of card %s failed", change.kind, change.card_id)
            finally:
                inbox.task_done()

    async def _handle(self, change: CardChange) -> None:
        if change.parent_id is not None or change.kind == "deleted":
            return  # a subcard never fires; `deleted` is informative, no trigger uses it
        row = change.after or change.before
        project = row.get("projeto_id") if row else None
        if not project:
            return
        for automation in await self.store.event_automations():
            if not matches(automation["trigger_config"] or {}, change):
                continue
            if not card_in_scope(project, automation["folder_ref"], automation.get("card_filter"), self.deps.same_scope):
                # rule 1: a card outside the filter, silently (no row, no error). An automation "in the card's folder"
                # without a filter or a saved folder fires for the cards of every project (C19.5).
                continue
            # One automation that fails to admit (a store error, say) never keeps the others matched by the same
            # event from firing. Logged with ids only (RNF04).
            try:
                await self._admit(automation, change)
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001
                logger.exception("automation %s: admitting a %s event of card %s failed",
                                 automation["id"], change.kind, change.card_id)

    async def _admit(self, automation: dict, change: CardChange) -> None:
        automation_id, card_id = automation["id"], change.card_id
        # Contingency C41: an event delivered twice is one run and never counts as a discarded duplicate.
        if await self.store.has_dedupe_key(event_dedupe_key(change.event_id, automation_id)):
            return
        parent = await self.store.get_run(change.cause_run_id) if change.cause_run_id else None
        if parent is not None and parent["automation_id"] == automation_id and parent["card_id"] == card_id:
            self.own_events += 1  # rule 2: never fired by its own event (CA11, CA27)
            logger.info("automation %s: an event of its own run %s on card %s was ignored (%d so far)",
                        automation_id, parent["id"], card_id, self.own_events)
            return
        if await self.store.active_run_of_pair(automation_id, card_id) is not None:
            await self.store.bump_dedup_discarded(automation_id)  # rule 3
            return
        depth = parent["chain_depth"] + 1 if parent is not None else 0
        context = self._context(automation, change, parent, depth)
        now = self._clock()
        if depth >= CHAIN_MAX_DEPTH:
            reason = "chain_depth_exceeded"
        elif await self.store.count_event_fires(automation_id, card_id, now - CHAIN_WINDOW_SECONDS) >= CHAIN_MAX_FIRES_PER_HOUR:
            reason = "chain_rate_limited"
        elif await self.store.count_automation_event_fires(automation_id, now - CHAIN_WINDOW_SECONDS) >= AUTOMATION_MAX_FIRES_PER_HOUR:
            reason = "automation_rate_limited"  # REST changes carry no chain depth, so a loop needs this cap
        elif await self.store.count_backlog(automation_id) >= EVENT_QUEUE_MAX:
            reason = "queue_full"
        else:
            await self.runner.enqueue_event(automation, context)
            return
        await self._skip(automation, context, reason, now)

    def _context(self, automation: dict, change: CardChange, parent: dict | None, depth: int) -> TriggerContext:
        config = automation["trigger_config"] or {}
        detail = {
            "event": config.get("event"), "from_column": change.from_column, "to_column": change.to_column,
            "field": config.get("field") if config.get("event") == "field_changed" else None,
            "cause_run_id": change.cause_run_id,
        }
        row = change.after or change.before or {}
        return TriggerContext(
            source="card_event", card_id=change.card_id, event_id=change.event_id,
            parent_run_id=parent["id"] if parent is not None else None, chain_depth=depth,
            now_local=self._now_local(), trigger_detail=detail, card_project=row.get("projeto_id") or None,
        )

    async def _skip(self, automation: dict, context: TriggerContext, reason: str, now: float) -> None:
        """A run the limits refused: one visible `skipped` row per (automation, card, reason) and hour, its repeats
        counted in `repeat_count`. It never counts as a fire."""
        project_ref = row_project_ref(automation, context)
        if project_ref is None:  # `_handle` only admits a card with a project: never expected
            logger.warning("automation %s: the skipped event of card %s has no project to record; no row",
                           automation["id"], context.card_id)
            return
        values = {
            **new_run_values(automation, context, uuid.uuid4().hex, project_ref),
            "dedupe_key": event_dedupe_key(context.event_id, automation["id"]), "failure_kind": reason,
        }
        run = await self.store.insert_skipped(values, group_window_start=now - CHAIN_WINDOW_SECONDS)
        logger.info("automation %s: the event of card %s was skipped: %s (run %s, %d repeats)",
                    automation["id"], context.card_id, reason, run["id"], run["repeat_count"])
        self.runner.events.publish("run.finished", {"run_id": run["id"], "status": "skipped"})
