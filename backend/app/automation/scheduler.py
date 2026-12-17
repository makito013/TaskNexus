"""`TimeTriggers` (contract C16, ADR-AUT-20/21/24/25): the time triggers of the automations, evaluated by the runner's
pump before each pass of the queue. No task of its own, no database of its own: the store it is handed, the clock of
the app, and the runner's admission (`enqueue_schedule`) for the render and the preflight.

Each pass looks at every time automation that is on and evaluates the window `(watermark, now]`:

- a rule without a card (`once`, `interval`, `daily`, `weekly`) fires at most once per pass, for the latest occurrence
  of the window; the ones it swallowed are counted (`missed_count`);
- "N days before the due date" (`before_due`) fires once per card whose occurrence falls in the window; the ones the
  queue cannot take wait as pending occurrences (up to 24 h), the oldest first.

What a pass decides for one automation is written in one transaction (`apply_schedule_pass`), the watermark included:
a crash rolls all of it back and the logical key of each occurrence keeps a second pass from firing it twice. An
automation whose evaluation fails keeps its watermark (the next pass tries again) and never stops the others. Logs
carry ids, codes, instants and counts only, never text of a card (RNF04)."""
from __future__ import annotations

import asyncio
import logging
import math
import uuid
from dataclasses import dataclass, field
from typing import Awaitable, Callable

from ..card_events import CardChange
from . import schedule_rules
from .clock import AutomationClock, ZoneState
from .events import EventBus
from .models import (
    CHAIN_WINDOW_SECONDS, EVENT_QUEUE_MAX, SCHEDULE_MISSED_WINDOW_SECONDS, SCHEDULE_PASS_GAP_SECONDS,
    SCHEDULE_PENDING_MAX, WALL_KINDS, ScheduleConfig, TriggerContext,
)
from .runner import RunnerDeps, ScheduleAdmission, new_run_values, row_project_ref
from .store import UNREADABLE_KEY, AutomationStore

logger = logging.getLogger(__name__)

ADMIT = "admit"
DISCARD = "discard"
PENDING = "pending"
# The card changes that can move a fire of "N days before the due date": a card that appears or goes, changes column,
# due date or project (contingency C68). A column change is the kind `moved`, never `status` in `changed_fields`.
_DUE_FIELDS = frozenset({"prazo", "projeto_id"})
# How many already-fired occurrences `next_fire_at` steps over (contingency C60): the same local date after a change of
# zone is the only case, so a couple is plenty.
_NEXT_FIRE_SKIPS = 3


def wakes_scheduler(change: CardChange) -> bool:
    """Whether a card change may move a `before_due` fire, so the runner is woken to recompute it (ADR-AUT-21): a
    top-level card created, deleted or moved, or whose due date or project changed. Pure and synchronous."""
    if change.parent_id is not None:
        return False
    if change.kind in ("created", "deleted", "moved"):
        return True
    return change.kind == "field_changed" and bool(_DUE_FIELDS & set(change.changed_fields))


def is_missed(occurrence_at: float, now: float, *, first_pass_at: float | None, last_pass_end: float | None) -> bool:
    """An occurrence is missed (contract C16) when it came due before the first pass of this process (the server was
    down), or inside a gap between passes longer than `SCHEDULE_PASS_GAP_SECONDS` (a suspend, a clock jump). The gap
    counts from the END of the previous pass, so a slow pass never makes one; a fire a few seconds late is on time."""
    if first_pass_at is not None and occurrence_at <= first_pass_at:
        return True
    return (
        last_pass_end is not None and now - last_pass_end > SCHEDULE_PASS_GAP_SECONDS and occurrence_at > last_pass_end
    )


def classify(
    *, occurrence_at: float, now: float, missed: bool, skip_missed: bool, has_card: bool, overlap: bool,
    pair_active: bool, backlog: int, pending_count: int,
) -> str:
    """What happens to an occurrence that came due, decided once, in the pass it enters the window (contract C16):
    a failure kind for a `skipped` row, `discard` (the pair has an active run: no row), `pending` (no room in the
    queue: it waits) or `admit` (rendered and preflighted next; the preflight may still make it `failed`)."""
    if now - occurrence_at > SCHEDULE_MISSED_WINDOW_SECONDS:
        return "schedule_missed"
    if missed and skip_missed:
        return "schedule_skipped_missed"
    if not has_card and overlap:
        return "previous_run_active"
    if has_card and pair_active:
        return DISCARD
    if backlog >= EVENT_QUEUE_MAX:
        if has_card and pending_count < SCHEDULE_PENDING_MAX:
            return PENDING
        return "queue_full"
    return ADMIT


@dataclass
class _Decisions:
    """What the pass decided for one automation, to be written in one transaction."""

    runs: list[dict] = field(default_factory=list)
    skipped: list[dict] = field(default_factory=list)
    pending_upserts: list[dict] = field(default_factory=list)
    pending_deletes: list[int] = field(default_factory=list)
    discarded: int = 0

    def empty(self) -> bool:
        return not (self.runs or self.skipped or self.pending_upserts or self.pending_deletes or self.discarded)


class TimeTriggers:
    def __init__(
        self, *, store: AutomationStore, runner_enqueue: Callable[[dict, TriggerContext], Awaitable[ScheduleAdmission]],
        deps: RunnerDeps, clock: AutomationClock, events: EventBus | None = None,
    ):
        self.store = store
        self._enqueue = runner_enqueue
        self.deps = deps
        self._clock = clock
        self.events = events or EventBus()
        # The memory of the passes of this process, never stored (contract C16): what tells "missed" from "on time".
        self.first_pass_at: float | None = None
        self.last_pass_end: float | None = None
        # QA-C1 (RF08/CA27): `automation id -> keys` of the "N days before the due date" occurrences that were still
        # ahead when this process last evaluated that automation, i.e. the ones that were armed. Only an armed
        # occurrence may fire: a due date moved (or a card created) so that its fire is already behind never was.
        # An automation this process has not evaluated yet (the first pass after a boot) trusts its watermark: the
        # cards could not change while the server was down, so what lies after the watermark was armed before it.
        # The memory is tied to the `updated_at` it was computed under: an edit, turning it off and on, a restart on a
        # new zone or a delete starts it over (carry-over 1 of the phase C review), and the watermark is the memory
        # again for the first window after it.
        self._armed_due: dict[int, tuple[float, set[str]]] = {}
        # `automation id -> updated_at` of a stored `trigger_config` that is not a schedule, reported once per save.
        self._reported_invalid: dict[int, float] = {}
        self._lock = asyncio.Lock()  # one pass at a time (contingency C64)

    async def next_wake(self, now: float) -> float | None:
        """The earliest `next_fire_at` still ahead among the time automations that are on (only the future one, C42)."""
        return await self.store.next_schedule_wake(now)

    async def run_pass(self, now: float) -> None:
        """One pass at `now`. Never raises (but a cancellation): one automation that fails is logged with its id and
        keeps its watermark; the others go on. A pass that fails as a whole is not a pass for the memory of the passes
        (carry-over 2 of the phase C review): the gap of the next good one counts from the last good one, so a fire
        that came due while every pass failed is missed, as in a suspend."""
        async with self._lock:
            first = self.first_pass_at is None
            if first:
                self.first_pass_at = now
            done = False
            try:
                await self._pass(now)
                done = True
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - the listing itself failed; the next wake-up tries again
                logger.exception("automation scheduler: the pass failed")
            finally:
                if done:
                    self.last_pass_end = self._clock.now()
                elif first:
                    self.first_pass_at = None

    async def _pass(self, now: float) -> None:
        zone_state = self._clock.refresh()
        automations = await self.store.schedule_automations()
        self._forget_stale(automations)
        if not automations:
            return
        columns = await self.deps.list_columns()
        slugs = {str(column["slug"]) for column in columns}
        done = next((str(column["slug"]) for column in columns if column.get("is_done")), None)
        due_cards = await self._due_cards(automations)
        touches: list[tuple[int, float, float | None]] = []
        for automation in automations:
            try:
                touch = await self._evaluate(automation, now, zone_state, slugs, done, due_cards)
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - T7: one automation never stops the pass; its watermark stays
                logger.exception("automation %s: its time trigger could not be evaluated", automation["id"])
                continue
            if touch is not None:
                touches.append(touch)
        await self.store.touch_schedule_watermarks(touches, now)

    def _forget_stale(self, automations: list[dict]) -> None:
        """Drop the armed memory of an automation that is gone (off, deleted, no longer a time trigger) or was saved
        since it was computed (an edit, turned off and on): its watermark is the memory again."""
        current = {automation["id"]: automation["updated_at"] for automation in automations}
        for aid in [aid for aid, (updated_at, _keys) in self._armed_due.items() if current.get(aid) != updated_at]:
            del self._armed_due[aid]
        for aid in [aid for aid, updated_at in self._reported_invalid.items() if current.get(aid) != updated_at]:
            del self._reported_invalid[aid]

    def _config(self, automation: dict) -> ScheduleConfig | None:
        """The schedule of a time automation, or None when the stored `trigger_config` is not one (a row edited by
        hand, unreadable JSON): that automation is left alone and reported once per save as `trigger_config_invalid`,
        and the pass goes on with the others (carry-over 3 of the phase C review)."""
        raw = automation["trigger_config"]
        unreadable = automation.get(UNREADABLE_KEY)
        try:
            if isinstance(raw, dict) and not unreadable:
                return ScheduleConfig.model_validate(raw)
        except ValueError:  # pydantic's ValidationError is a ValueError
            pass
        aid = automation["id"]
        if self._reported_invalid.get(aid) != automation["updated_at"]:
            self._reported_invalid[aid] = automation["updated_at"]
            if unreadable and unreadable != ("trigger_config",):
                logger.warning(
                    "automation %s: its stored %s cannot be read (automation_unreadable); it does not fire until it "
                    "is saved again", aid, ", ".join(unreadable),
                )
            else:
                logger.warning(
                    "automation %s: its stored trigger_config is not a schedule (trigger_config_invalid); it does not "
                    "fire until it is saved again", aid,
                )
        return None

    async def _due_cards(self, automations: list[dict]) -> list[dict] | None:
        """The top-level cards with a due date, read once per pass and only when a `before_due` is on. None when the
        listing failed: the `before_due` automations then wait for the next pass, the others go on (T7)."""
        if not any(
            isinstance(automation["trigger_config"], dict) and automation["trigger_config"].get("kind") == "before_due"
            for automation in automations
        ):
            return []
        if self.deps.list_due_cards is None:
            return []
        try:
            return await self.deps.list_due_cards()
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            logger.exception("automation scheduler: the cards with a due date could not be listed")
            return None

    # -- one automation ---------------------------------------------------------------------------------------

    async def _evaluate(
        self, automation: dict, now: float, zone_state: ZoneState, slugs: set[str], done: str | None,
        due_cards: list[dict] | None,
    ) -> tuple[int, float, float | None] | None:
        """Evaluate one automation. Returns `(id, updated_at, next_fire_at)` when nothing but its watermark changes
        (written in one batch for the whole pass), None when it wrote its own transaction or must not be touched."""
        config = self._config(automation)
        if config is None:
            return None
        wall = config.kind in WALL_KINDS
        zone = zone_state.zone if zone_state.status == "ok" else None
        if wall and zone is None:
            return None  # the zone is a problem: nothing moves, so its recovery never looks like a change of zone
        if config.kind == "before_due":
            if due_cards is None or any(slug not in slugs for slug in config.columns or ()):
                return None  # decision A2: a filter column that is gone stops it, like a zone problem
        zone_name = zone_state.name if wall else None  # an `interval` has no zone (contingency C59)
        checked = automation["schedule_checked_at"]
        if checked is None or (wall and automation["schedule_zone"] != zone_state.name):
            await self._restart(automation, config, now, zone, zone_name, due_cards, done)
            return None
        if config.kind == "before_due":
            decisions, next_fire_at = await self._evaluate_due(automation, config, now, checked, zone, due_cards, done)
        else:
            decisions, next_fire_at = await self._evaluate_rule(automation, config, now, checked, zone)
        if decisions.empty():
            return automation["id"], automation["updated_at"], next_fire_at
        await self._apply(automation, decisions, now, next_fire_at, zone_name)
        return None

    async def _restart(
        self, automation: dict, config: ScheduleConfig, now: float, zone, zone_name: str | None,
        due_cards: list[dict], done: str | None,
    ) -> None:
        """The zone of a wall-clock rule changed (or the watermark was never set): the schedule starts over at `now`
        on the new zone, without a missed occurrence (ADR-AUT-22, CA13). The key of a wall occurrence is its local date
        and time, so the day already fired under the old zone is not fired again."""
        after = max(now, automation["schedule_checked_at"] or now)
        anchor = self._anchor(automation, config, after)
        next_fire_at = await self._next_fire(automation, config, after, zone, anchor, due_cards, done)
        self._armed_due.pop(automation["id"], None)  # armed under the old zone: the new watermark is the memory now
        await self._apply(automation, _Decisions(), now, next_fire_at, zone_name)
        logger.info(
            "automation %s: schedule restarted on zone %s (was %s); next fire %s",
            automation["id"], zone_name, automation["schedule_zone"], next_fire_at,
        )

    @staticmethod
    def _anchor(automation: dict, config: ScheduleConfig, after: float) -> float | None:
        """The chain of an `interval`: its stored `next_fire_at`; a missing or broken one starts again one interval
        after `after`."""
        if config.kind != "interval":
            return None
        anchor = automation["next_fire_at"]
        if not isinstance(anchor, (int, float)) or not math.isfinite(anchor):
            return after + config.every_minutes * 60.0
        return anchor

    async def _evaluate_rule(
        self, automation: dict, config: ScheduleConfig, now: float, checked: float, zone,
    ) -> tuple[_Decisions, float | None]:
        """A rule without a card: of every occurrence in `(checked, now]`, only the latest is a candidate; the others are
        counted as swallowed (`missed_count`)."""
        decisions = _Decisions()
        after = max(now, checked)
        anchor = self._anchor(automation, config, after)
        found, total = schedule_rules.occurrences_in(
            config, automation_id=automation["id"], start=checked, end=now, zone=zone, interval_next=anchor, limit=1,
        )
        if total:
            latest = found[-1]
            if not await self.store.existing_dedupe_keys([latest.key]):
                await self._decide(
                    decisions, automation, config, latest, now, card_id=None, due_date=None, missed_count=total - 1,
                    pair_active=False, backlog=await self.store.count_backlog(automation["id"]), pending_count=0,
                    overlap=await self.store.has_active_schedule_run(automation["id"]),
                )
        next_fire_at = await self._next_fire(automation, config, after, zone, anchor, None, None)
        return decisions, next_fire_at

    async def _evaluate_due(
        self, automation: dict, config: ScheduleConfig, now: float, checked: float, zone, due_cards: list[dict],
        done: str | None,
    ) -> tuple[_Decisions, float | None]:
        """"N days before the due date": the pending occurrences first (the oldest due first), then one occurrence per
        watched card whose fire falls in `(checked, now]`."""
        decisions = _Decisions()
        aid = automation["id"]
        occurrences = self._due_occurrences(automation, config, zone, due_cards, done)
        pending_rows = await self.store.pending_of(aid)
        in_window = sorted(
            (occurrence.at, card_id) for card_id, (_card, occurrence) in occurrences.items()
            if checked < occurrence.at <= now
        )
        # Contingency C57: one query for every key this pass may touch, before anything is rendered or preflighted.
        existing = await self.store.existing_dedupe_keys(
            [row["occurrence_key"] for row in pending_rows] + [occurrence.key for _card, occurrence in occurrences.values()]
        )
        active = await self.store.active_card_ids(aid)
        state = {
            "backlog": await self.store.count_backlog(aid), "pending_count": len(pending_rows), "active": active,
            "handled": set(),  # the keys this pass already settled (a pending occurrence admitted now)
        }
        still_pending: set[int] = set()
        for row in pending_rows:
            if await self._settle_pending(decisions, automation, config, row, occurrences, existing, state, now):
                still_pending.add(row["card_id"])
        # None: first evaluation in this process or since the automation was saved, the watermark is the only memory.
        armed = self._armed_due[aid][1] if aid in self._armed_due else None
        eligible: set[str] = set()  # stay armed for the next pass: a pass that fails to write them tries again (C56)
        for _at, card_id in in_window:
            card, occurrence = occurrences[card_id]
            if armed is not None and occurrence.key not in armed:
                continue  # QA-C1: its fire was already behind when it appeared; it never was armed (RF08, CA27)
            eligible.add(occurrence.key)
            if occurrence.key in existing or occurrence.key in state["handled"] or card_id in still_pending:
                continue
            await self._decide(
                decisions, automation, config, occurrence, now, card_id=card_id, due_date=card["prazo"],
                card_project=card.get("projeto_id") or None, missed_count=0, pair_active=card_id in state["active"], backlog=state["backlog"],
                pending_count=state["pending_count"], overlap=False, state=state,
            )
        future = [
            occurrence for _card, occurrence in occurrences.values()
            if occurrence.at > max(now, checked) and occurrence.key not in existing
        ]
        self._armed_due[aid] = (
            automation["updated_at"], {occurrence.key for occurrence in future} | (eligible - existing),
        )
        return decisions, min(occurrence.at for occurrence in future) if future else None

    def _due_occurrences(
        self, automation: dict, config: ScheduleConfig, zone, due_cards: list[dict], done: str | None,
    ) -> dict[int, tuple[dict, schedule_rules.Occurrence]]:
        """`card id -> (card, occurrence)` of every card the rule watches now (the same rule as the preview)."""
        candidates = schedule_rules.before_due_candidates(
            due_cards, config, automation["folder_ref"], self.deps.same_scope, done, automation.get("card_filter"),
        )
        found = {}
        for card in candidates.cards:
            occurrence = schedule_rules.due_occurrence(config, automation_id=automation["id"], card=card, zone=zone)
            if occurrence is not None:
                found[card["id"]] = (card, occurrence)
        return found

    async def _settle_pending(
        self, decisions: _Decisions, automation: dict, config: ScheduleConfig, row: dict,
        occurrences: dict, existing: set[str], state: dict, now: float,
    ) -> bool:
        """One pending occurrence (ADR-AUT-25, contingency C58). Gone without a row when its key already fired, when
        the card is no longer watched or its due date moved (another occurrence then); expired after 24 h as a visible
        `schedule_missed` marked `pending`; discarded when the pair is active; admitted when the queue has room. A
        pending occurrence is never reclassified as missed. True when it keeps waiting."""
        card_id = row["card_id"]
        state["handled"].add(row["occurrence_key"])
        current = occurrences.get(card_id)
        if row["occurrence_key"] in existing or current is None or current[1].key != row["occurrence_key"]:
            decisions.pending_deletes.append(card_id)
            state["pending_count"] -= 1
            return False
        card, occurrence = current
        late = now - row["due_at"]
        if late > SCHEDULE_MISSED_WINDOW_SECONDS or card_id in state["active"] or state["backlog"] < EVENT_QUEUE_MAX:
            decisions.pending_deletes.append(card_id)
            state["pending_count"] -= 1
        else:
            return True  # still no room
        detail = self._detail(config, occurrence, now, missed_count=0, missed=False, due_date=card["prazo"], pending=True)
        ctx = TriggerContext(
            source="schedule", card_id=card_id, now_local=occurrence.local, trigger_detail=detail,
            card_project=card.get("projeto_id") or None,
        )
        if late > SCHEDULE_MISSED_WINDOW_SECONDS:
            decisions.skipped.append(self._skipped(automation, ctx, row["occurrence_key"], "schedule_missed"))
        elif card_id in state["active"]:
            decisions.discarded += 1
        else:
            await self._admit(decisions, automation, ctx, row["occurrence_key"], state)
        return False

    async def _decide(
        self, decisions: _Decisions, automation: dict, config: ScheduleConfig, occurrence, now: float, *,
        card_id: int | None, due_date: str | None, missed_count: int, pair_active: bool, backlog: int,
        pending_count: int, overlap: bool, state: dict | None = None, card_project: str | None = None,
    ) -> None:
        """Classify an occurrence that entered the window, and record what it becomes."""
        missed = is_missed(occurrence.at, now, first_pass_at=self.first_pass_at, last_pass_end=self.last_pass_end)
        verdict = classify(
            occurrence_at=occurrence.at, now=now, missed=missed, skip_missed=config.skip_missed,
            has_card=card_id is not None, overlap=overlap, pair_active=pair_active, backlog=backlog,
            pending_count=pending_count,
        )
        detail = self._detail(
            config, occurrence, now, missed_count=missed_count, missed=missed, due_date=due_date, pending=False,
        )
        ctx = TriggerContext(
            source="schedule", card_id=card_id, now_local=occurrence.local, trigger_detail=detail, card_project=card_project,
        )
        if verdict == ADMIT:
            await self._admit(decisions, automation, ctx, occurrence.key, state)
        elif verdict == DISCARD:
            decisions.discarded += 1
        elif verdict == PENDING:
            decisions.pending_upserts.append({
                "card_id": card_id, "occurrence_key": occurrence.key, "due_at": occurrence.at, "due_date": due_date,
            })
            state["pending_count"] += 1
        else:
            decisions.skipped.append(self._skipped(automation, ctx, occurrence.key, verdict))

    async def _admit(self, decisions: _Decisions, automation: dict, ctx: TriggerContext, key: str, state: dict | None):
        """Render and preflight through the runner (outside any transaction). A run admitted for a card takes a place
        in the queue and holds its pair for the rest of this pass."""
        admission = await self._enqueue(automation, ctx)
        if admission.status == "gone":
            return  # the card was deleted since the listing: it never fired
        decisions.runs.append({**admission.values, "dedupe_key": key})
        if admission.status == "queued" and state is not None:
            state["backlog"] += 1
            if ctx.card_id is not None:
                state["active"].add(ctx.card_id)

    @staticmethod
    def _detail(config: ScheduleConfig, occurrence, now: float, *, missed_count: int, missed: bool,
                due_date: str | None, pending: bool) -> dict:
        """`trigger_detail` of a time run (contracts C16/C17, plus `missed`, contingency C63). Never text of a card."""
        return {
            "kind": config.kind, "occurrence_at": occurrence.at, "occurrence_key": occurrence.key,
            "missed_count": missed_count, "late_seconds": round(max(0.0, now - occurrence.at), 3), "missed": missed,
            "due_date": due_date, "pending": pending,
        }

    @staticmethod
    def _skipped(automation: dict, ctx: TriggerContext, key: str, reason: str) -> dict:
        """A skipped occurrence. Its `project_ref` is the card's for a `before_due` without a saved folder (C90): the
        folder alone would be None there, and the pass would fail on it in every tick."""
        return {
            **new_run_values(automation, ctx, uuid.uuid4().hex, row_project_ref(automation, ctx)),
            "dedupe_key": key, "failure_kind": reason,
        }

    async def _next_fire(
        self, automation: dict, config: ScheduleConfig, after: float, zone, anchor: float | None,
        due_cards: list[dict] | None, done: str | None,
    ) -> float | None:
        """The next fire after `after` (contingency C60: a wall occurrence whose key already fired is stepped over, so the
        screen never shows a fire the key would bar). `before_due`: the earliest future fire among the watched cards."""
        if config.kind == "before_due":
            occurrences = self._due_occurrences(automation, config, zone, due_cards or [], done)
            future = [occurrence for _card, occurrence in occurrences.values() if occurrence.at > after]
            existing = await self.store.existing_dedupe_keys([occurrence.key for occurrence in future])
            times = [occurrence.at for occurrence in future if occurrence.key not in existing]
            return min(times) if times else None
        occurrence = None
        for _ in range(_NEXT_FIRE_SKIPS):
            occurrence = schedule_rules.next_occurrence(
                config, automation_id=automation["id"], after=after, zone=zone, interval_next=anchor,
            )
            if occurrence is None or config.kind == "interval":
                break
            if not await self.store.existing_dedupe_keys([occurrence.key]):
                break
            after = occurrence.at
        return occurrence.at if occurrence is not None else None

    async def _apply(
        self, automation: dict, decisions: _Decisions, now: float, next_fire_at: float | None, zone_name: str | None,
    ) -> None:
        result = await self.store.apply_schedule_pass(
            automation["id"], expected_updated_at=automation["updated_at"], runs=decisions.runs,
            skipped=decisions.skipped, pending_upserts=decisions.pending_upserts,
            pending_deletes=decisions.pending_deletes, checked_at=now, next_fire_at=next_fire_at, zone=zone_name,
            discarded=decisions.discarded, group_window_start=now - CHAIN_WINDOW_SECONDS,
        )
        if result.stale:
            logger.info("automation %s: edited during the pass; the next pass evaluates it again", automation["id"])
            return
        for run in result.inserted:
            if run["status"] == "queued":
                self.events.publish("run.queued", {"run_id": run["id"], "automation_id": automation["id"]})
            else:
                self.events.publish("run.finished", {"run_id": run["id"], "status": run["status"]})
        for row in result.skipped:
            if not row["repeat"]:
                self.events.publish("run.finished", {"run_id": row["id"], "status": "skipped"})
        # A refusal counted on an open row (contract C25) publishes nothing: that row already finished once.
        if result.inserted or result.repeated or result.skipped or result.discarded or decisions.pending_upserts:
            logger.info(
                "automation %s: time pass at %.3f: %d run(s), %d repeated (%s), %d skipped (%s), %d discarded, "
                "%d pending added",
                automation["id"], now, len(result.inserted), len(result.repeated),
                ",".join(sorted({row["failure_kind"] for row in result.repeated})) or "-", len(result.skipped),
                ",".join(sorted({row["failure_kind"] for row in result.skipped})) or "-", result.discarded,
                len(decisions.pending_upserts),
            )
