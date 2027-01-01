"""`AutomationService`: what `api.py` calls. The decisions of the API live here: what an automation may be
(validated against the capabilities of its agent), what a run needs, what the editor and the monitor read."""
from __future__ import annotations

import contextlib
import logging
import math
import re
import sqlite3
import time
import unicodedata
from datetime import datetime
from typing import Any, Awaitable, Callable

from pydantic import ValidationError

from ..card_events import TRIGGER_FIELDS
from ..chat import commands as chat_commands
from . import capabilities as caps_module
from . import catalog, context as run_context, dashboard_grid, retry_policy, schedule_rules, templating
from .clock import AutomationClock, ZoneState
from .errors import PROMOTING_WARNING_CODES, REASON_CODES, WARNING_CODES, AutomationError
from .models import (
    ACTIVE_RUN_STATUSES, CHAIN_MAX_DEPTH, CHAIN_MAX_FIRES_PER_HOUR, EVENT_DELAY_SECONDS, EVENT_QUEUE_MAX,
    MAX_LAYOUT_NAME_CHARS, MAX_LAYOUT_PANELS, MAX_LAYOUTS_PER_SCOPE, MAX_OVERFLOW_PANELS, MAX_ON_FINISH_CUSTOM_CHARS, MAX_PARAM_VALUE_CHARS,
    MAX_TERMINAL_PANELS, RETRY_MAX_LIMITS, RUN_VIEWS, SCHEDULE_DAYS_BEFORE, SCHEDULE_DEFAULT_AT,
    SCHEDULE_INTERVAL_MINUTES, SCHEDULE_KINDS, SCHEDULE_MISSED_WINDOW_SECONDS, SCHEDULE_PASS_GAP_SECONDS,
    SCHEDULE_PENDING_MAX, SCHEDULE_PREVIEW_COUNT, SQLITE_INT_MAX, SQLITE_INT_MIN, TRIGGER_EVENTS, WALL_KINDS, AutoInput, AutomationInput,
    DashboardGridCreateInput, DashboardGridPatchInput, DashboardGridPinInput, EnabledInput, GridCreateInput,
    GridMoveInput, GridPinInput, GridRenameInput, GridSwapInput, GridUnpinInput, LayoutInput, PanelInput, PreviewRequest, RunRequest, SavedGridsInput, DiscardGridsInput,
    ScheduleConfig, SchedulePreviewRequest, SwitchAgentInput, TimezoneInput, TriageInput, TriggerConfig, TriggerContext,
    parse,
)
from .runner import AutomationRunner, RunnerDeps
from .store import (
    UNREADABLE_KEY, AutomationStore, LastLayout, LayoutConflict, LayoutNotFound, LayoutPanelLimit, LayoutPanelRefused,
    TooManyLayouts, check_panel_caps, default_layout_scope, panel_key,
)

logger = logging.getLogger(__name__)

MAX_CARD_OPTIONS = 50
DEFAULT_CARD_OPTIONS = 20
MAX_RUNS_PAGE = 200
ATTENTION_COUNT_CAP = 200  # the counter of "Pedem atenção" says "200+" above it (card 414)
MONITOR_WINDOW_SECONDS = 48 * 3600
MAX_TERMINAL_COMMAND_CHARS = 8_000
# A layout of a project is `project:<workspace key>`, with every key the app can make (the rule of `isSafeWorkspaceKey`
# in the frontend's modules.js): 1..512 characters, no separator, `?`, `#` or control character, never `.` or `..`.
_PROJECT_LAYOUT = re.compile(r"^project:(?!\.{1,2}$)[^/\\?#\x00-\x1f\x7f]{1,512}$")
# A grid the user created (contract C24.1): the id is opaque, the scope is in the columns of the row.
_CREATED_LAYOUT = re.compile(r"^g_[0-9a-f]{32}$")
# The revision a DELETE saw: 0 too, the one of a row a phase 3 server wrote (bug 1 of the F4.4 QA). The store compares it
# with the stored one and still refuses the virtual grid (`last_layout`), which also answers with revision 0.
_REVISION = re.compile(r"^(?:0|[1-9][0-9]{0,18})$")
MAX_PANEL_REF_CHARS = 200
_PANEL_REF_KEYS = frozenset({"run_id", "attempt_id", "chat_session_key"})
# What a grid name never holds (C24.6): control characters and line separators by category (`Cs`: SQLite cannot store a
# lone surrogate), and the invisible or direction characters below. U+200D stays: composed emoji need it.
_NAME_REFUSED_CATEGORIES = frozenset({"Cc", "Cs", "Zl", "Zp"})
_NAME_REFUSED_CHARS = frozenset(
    chr(code) for code in (0x061C, 0x200B, 0x200E, 0x200F, *range(0x202A, 0x202F), *range(0x2066, 0x206A), 0xFEFF)
)
# What each trigger event asks of `trigger_config` (contract C12): `needs` the editor fills, `required` or optional.
_TRIGGER_NEEDS = {
    "created": ("column", False),
    "moved": (None, False),
    "entered_column": ("column", True),
    "left_column": ("column", True),
    "field_changed": ("field", True),
}
# The final custom step has room for what each kind can take: the codex step is typed into its terminal, cut at
# 4 000 characters (contingency C37); a terminal has no second step at all.
ON_FINISH_CUSTOM_MAX_CHARS = {"claude": MAX_ON_FINISH_CUSTOM_CHARS, "codex": 4_000}
# The characters the codex terminal loses when a step is typed into it (measured by the phase 0 spike): a warning in
# the editor, never a refusal.
CODEX_LOSSY_CHARS_HINT = {
    "range": "outside U+0000-U+00FF",
    "examples": ["—", "–", "“", "”", "‘", "’", "…", "•", "€", "✓", "→"],
}
# The triggers that fire with nobody there to type a parameter: each stored value they use must exist (RF04, RF15),
# with the text of the refusal.
_UNATTENDED_TRIGGERS = {
    "card_event": "An event automation needs a stored value for every parameter it uses.",
    "schedule": "A time automation needs a stored value for every parameter it uses.",
}
# Phase 3. A time automation that is on but whose `next_fire_at` is this far behind the clock is shown as a problem
# (`schedule_overdue`, decision A4 of the pre-mortem): the 15 s tick never leaves a healthy one so late, so a pass
# that keeps failing or a pump that stopped becomes visible without any state in memory.
SCHEDULE_OVERDUE_SECONDS = SCHEDULE_PASS_GAP_SECONDS
SCHEDULE_PREVIEW_SAMPLE = 10  # cards listed by the preview of "N days before the due date"
SCHEDULE_PREVIEW_TITLE_CHARS = 60  # a card title is cut on the server: the preview never carries more of a card
# What makes a time automation fire at other moments: a PUT that changes one of them re-arms its schedule.
_SCHEDULE_DEFINITION = ("trigger_type", "trigger_config", "folder_ref", "card_filter")


def _schedule_limits() -> dict:
    low, high = SCHEDULE_INTERVAL_MINUTES
    days_low, days_high = SCHEDULE_DAYS_BEFORE
    return {
        "interval_minutes": {"min": low, "max": high}, "days_before": {"min": days_low, "max": days_high},
        "preview_count": SCHEDULE_PREVIEW_COUNT, "pending_max": SCHEDULE_PENDING_MAX,
        "missed_window_seconds": SCHEDULE_MISSED_WINDOW_SECONDS, "default_at": SCHEDULE_DEFAULT_AT,
    }


def _zone_out(state: ZoneState) -> dict:
    """The public face of the zone state: never the `tzinfo` object."""
    return {
        "name": state.name, "source": state.source, "detected_windows_id": state.detected_windows_id,
        "status": state.status, "offset_mismatch": state.offset_mismatch,
    }


class AutomationService:
    def __init__(
        self, *, store: AutomationStore, runner: AutomationRunner, deps: RunnerDeps,
        list_agents: Callable[[], list], model_enabled: Callable[[str], Awaitable[bool]],
        commands_for: Callable[[str, str], Awaitable[list[dict]]], search_cards: Callable[[str, int], Awaitable[list[dict]]],
        list_chat_sessions: Callable[[], Awaitable[list[dict]]], scope_of: Callable[[str], str],
        list_pty_processes: Callable[[], Awaitable[list[dict]]] | None = None,
        list_models: Callable[[], Awaitable[list[dict]]] | None = None,
        now_local: Callable[[], datetime] = datetime.now, clock: Callable[[], float] = time.time,
        zone_clock: AutomationClock | None = None,
        list_hidden_chat_sessions: Callable[[], Awaitable[list[dict]]] | None = None,
        list_known_terminals: Callable[[], Awaitable[list[dict]]] | None = None,
    ):
        self.store = store
        # The zone of the time triggers (schedule info, the local time of a fire, the timezone setting). The app hands
        # the one `AutomationClock` whose `now`/`local_now` are `clock`/`now_local` (ADR-AUT-27).
        self._zone_clock = zone_clock if zone_clock is not None else AutomationClock(wall=clock)
        self.runner = runner
        self.deps = deps
        self._list_agents = list_agents
        self._model_enabled = model_enabled
        self._commands_for = commands_for
        self._search_cards = search_cards
        self._list_chat_sessions = list_chat_sessions
        self._scope_of = scope_of
        self._list_pty_processes = list_pty_processes
        # What only the Dashboard reads: the chats the lists leave out, and every stored conversation in the shape of
        # `list_pty_processes`, alive or not.
        self._list_hidden_chat_sessions = list_hidden_chat_sessions
        self._list_known_terminals = list_known_terminals
        self._list_models = list_models
        self._now_local = now_local
        self._clock = clock

    # -- capabilities -----------------------------------------------------------------------------------------

    async def _enabled_models(self) -> list[dict] | None:
        """The enabled models of the chat catalog, in its order (ADR-AUT-33): `[{value, display_name}]`. None when
        there is no catalog or the read failed: the editor then keeps the saved value and nothing is flagged."""
        if self._list_models is None:
            return None
        try:
            items = await self._list_models()
        except Exception as exc:  # noqa: BLE001 - a catalog failure must not take the editor or the list down
            logger.warning("automation: the model catalog could not be read (%s)", type(exc).__name__)
            return None
        return [
            {"value": item["value"], "display_name": item.get("display_name") or item["value"]}
            for item in items if item.get("enabled", True)
        ]

    async def capabilities(self) -> dict:
        models = await self._enabled_models()
        agents = []
        for agent in self._list_agents():
            # `kind` is the kind of automation (C23.1: `antigravity`/`agy` are `gemini`); `ia` is what the registry says.
            kind = caps_module.agent_kind_of(agent.ia)
            entry = {"id": agent.id, "name": agent.nome, "kind": kind, "ia": agent.ia, "available": True}
            executor = self.runner.registry.get(kind)
            if executor is None:
                reason = "cursor_not_verified" if kind in caps_module.CURSOR_KINDS else "agent_kind_unsupported"
            else:
                reason = _unavailable_reason(executor, agent)
            if reason:
                entry.update(available=False, reason=reason)
            agents.append(entry)
        low, high, default = RETRY_MAX_LIMITS
        return {
            "agents": agents,
            "capabilities": {kind: caps_module.serialize(kind) for kind in caps_module.CAPABILITIES},
            "variables": catalog.variables(),
            "tools": catalog.tools(),
            "reason_codes": list(REASON_CODES),
            "triggers": [
                {"event": "manual", "needs": None, "required": False, "variables": list(catalog.VARIABLES_BY_TRIGGER["manual"])},
                *(
                    {"event": event, "needs": needs, "required": required,
                     "variables": list(catalog.VARIABLES_BY_TRIGGER[event])}
                    for event, (needs, required) in _TRIGGER_NEEDS.items()
                ),
                # Phase 3: the time triggers. `before_due` is the `schedule` kind that fires for a card.
                *(
                    {"event": event, "needs": None, "required": False,
                     "variables": list(catalog.VARIABLES_BY_TRIGGER[event])}
                    for event in ("schedule", "before_due")
                ),
            ],
            "schedule_kinds": list(SCHEDULE_KINDS),
            "trigger_fields": list(TRIGGER_FIELDS),
            "codex_lossy_chars_hint": CODEX_LOSSY_CHARS_HINT,
            "limits": {
                "retry_max": {"min": low, "max": high, "default": default},
                "max_concurrent_runs": {"min": 1, "max": self.runner.max_concurrent},
                "chain": {
                    "max_depth": CHAIN_MAX_DEPTH, "max_fires_per_hour": CHAIN_MAX_FIRES_PER_HOUR,
                    "queue_max": EVENT_QUEUE_MAX, "event_delay_seconds": int(EVENT_DELAY_SECONDS),
                },
                "on_finish_custom_max_chars": dict(ON_FINISH_CUSTOM_MAX_CHARS),
                "param_value_max_chars": MAX_PARAM_VALUE_CHARS,
                "schedule": _schedule_limits(),
            },
            "warning_codes": list(WARNING_CODES),
            "models": models,
        }

    # -- automations ------------------------------------------------------------------------------------------

    async def list_automations(self) -> list[dict]:
        rows = await self.store.list_automations()
        return await self._automations_out(rows)

    async def get_automation(self, automation_id: str) -> dict:
        row = await self._require(automation_id)
        return (await self._automations_out([row]))[0]

    async def create_automation(self, raw: object) -> dict:
        values = await self._validated(parse(AutomationInput, raw), None)
        row = await self.store.create_automation(values, await self._schedule_write(values, None))
        return (await self._automations_out([row]))[0]

    async def update_automation(self, automation_id: str, raw: object) -> dict:
        previous = await self._require(automation_id)
        values = await self._validated(parse(AutomationInput, raw), previous)
        row = await self.store.update_automation(previous["id"], values, await self._schedule_write(values, previous))
        self.runner.wake()  # a raised limit opens the queued runs now, not on the next tick
        return (await self._automations_out([row]))[0]

    async def set_enabled(self, automation_id: str, raw: object) -> dict:
        previous = await self._require(automation_id)
        body = parse(EnabledInput, raw)
        schedule_state = await self._schedule_write({**previous, "enabled": body.enabled}, previous)
        row = await self.store.update_automation(previous["id"], {"enabled": body.enabled}, schedule_state)
        return (await self._automations_out([row]))[0]

    async def _automations_out(self, rows: list[dict]) -> list[dict]:
        active = await self.store.active_run_counts()
        waiting = await self.store.run_counts("waiting_retry")
        last = await self.store.last_runs()
        pending = await self.store.count_pending()
        slugs = {str(column["slug"]) for column in await self.deps.list_columns()}
        enabled = await self._enabled_models()  # read once per call, not once per row
        models = None if enabled is None else {item["value"] for item in enabled}
        return [
            self._automation_out(
                row, active.get(row["id"], 0), last.get(row["id"]), waiting.get(row["id"], 0), slugs,
                pending.get(row["id"], 0), models,
            )
            for row in rows
        ]

    # -- the schedule of a time automation (phase 3) -----------------------------------------------------------

    async def _schedule_write(self, values: dict, previous: dict | None) -> dict | None:
        """The schedule columns a save writes in the same transaction as the automation (decision T3), or None when
        there is no schedule to touch.

        - Off: no next fire and no pending occurrence; the watermark stays.
        - Turned on, or its definition changed (kind, times, columns, folder): re-armed. The watermark becomes `now`,
          so nothing due while it was off or under the old rule fires late (CA02, CA21), and the pending occurrences
          of the old rule go (C70).
        - Saved on without a change of definition (a rename): the watermark stays, so an occurrence that falls during
          the edit is still caught by the next pass (decision A1); `next_fire_at` of a wall-clock kind is recomputed,
          the anchor of an `interval` is kept (moving it would lose that occurrence and shift the chain), and so is
          `schedule_zone`.

        A `once` re-armed in the past is refused (`schedule_in_past`), only when the zone works (T11). `schedule_zone`
        is the zone of a wall-clock kind, never of an `interval` (C59)."""
        if values["trigger_type"] != "schedule":
            if previous is not None and previous["trigger_type"] == "schedule":
                return {"next_fire_at": None, "schedule_zone": None, "drop_pending": True}
            return None
        config = schedule_rules.parse_config(values["trigger_config"])
        zone_state = self._zone_clock.zone()
        zone = zone_state.zone if zone_state.status == "ok" else None
        wall = config.kind in WALL_KINDS
        state: dict = {"schedule_zone": zone_state.name if wall and zone is not None else None}
        if not values["enabled"]:
            return {**state, "next_fire_at": None, "drop_pending": True}
        now = self._clock()
        rearmed = previous is None or not previous["enabled"] or any(
            previous[name] != values[name] for name in _SCHEDULE_DEFINITION
        )
        if rearmed:
            state.update(schedule_checked_at=now, drop_pending=True)
            after = now
        else:
            after = max(now, previous["schedule_checked_at"] or now)
            # The zone the stored schedule was computed with stays (carry-over of the phase B review): it is how the
            # scheduler's pass sees a change of zone, and a rename must not hide one that happened since.
            del state["schedule_zone"]
        automation_id = previous["id"] if previous is not None else 0  # only the instant is used, never the key
        if config.kind == "interval":
            if rearmed:
                state["next_fire_at"] = now + config.every_minutes * 60.0
            return state
        if config.kind == "before_due":
            state["next_fire_at"] = await self._next_due_fire(
                config, values["folder_ref"], zone, after, automation_id, values.get("card_filter"),
            )
            return state
        if zone is None:
            state["next_fire_at"] = None  # shown as a problem (`timezone_unavailable`)
            return state
        if rearmed and config.kind == "once":
            at, _dst = schedule_rules.wall_instant(schedule_rules.parse_due_date(config.date), config.at, zone)
            if at <= now:
                raise AutomationError("schedule_in_past", "This instant has already passed.", field="trigger_config.date")
        occurrence = schedule_rules.next_occurrence(
            config, automation_id=automation_id, after=after, zone=zone, interval_next=None,
        )
        state["next_fire_at"] = occurrence.at if occurrence else None
        return state

    async def _next_due_fire(
        self, config: ScheduleConfig, folder_ref: str | None, zone, after: float, automation_id: int,
        card_filter: dict | None = None,
    ) -> float | None:
        """The earliest fire after `after` among the cards a `before_due` automation watches now."""
        if zone is None:
            return None
        found, _invalid = await self._due_occurrences(config, folder_ref, zone, automation_id, card_filter)
        future = [occurrence.at for _card, occurrence in found if occurrence.at > after]
        return min(future) if future else None

    async def _due_occurrences(
        self, config: ScheduleConfig, folder_ref: str | None, zone, automation_id: int,
        card_filter: dict | None = None,
    ) -> tuple[list[tuple[dict, Any]], schedule_rules.DueCandidates]:
        """`(card, occurrence)` of each watched card (by the rule the scheduler uses), and the candidates themselves
        (how many are watched, how many have a due date that cannot fire)."""
        cards = await self.deps.list_due_cards() if self.deps.list_due_cards is not None else []
        columns = await self.deps.list_columns()
        done = next((str(column["slug"]) for column in columns if column.get("is_done")), None)
        candidates = schedule_rules.before_due_candidates(
            cards, config, folder_ref, self.deps.same_scope, done, card_filter,
        )
        found = []
        for card in candidates.cards:
            occurrence = schedule_rules.due_occurrence(config, automation_id=automation_id, card=card, zone=zone)
            if occurrence is not None:
                found.append((card, occurrence))
        return found, candidates

    def _local_iso(self, at: float | None) -> str | None:
        """`at` in the zone in use, as ISO 8601 with its offset (naive without a zone)."""
        if at is None or not math.isfinite(at):
            return None
        try:
            return self._zone_clock.local(at).isoformat()
        except (OverflowError, OSError, ValueError):
            return None

    def _schedule_out(self, row: dict, slugs: set[str], pending_count: int) -> tuple[dict | None, list[dict]]:
        """`(schedule, problems)` of a time automation (contract C17); `(None, [])` for any other. The state is derived
        on every read, never stored: `paused` (off), `problem` (a wall-clock kind without a zone, a filter column that
        is gone, or a next fire overdue by more than `SCHEDULE_OVERDUE_SECONDS`), `done` (a `once` already handled),
        `armed` otherwise."""
        if row["trigger_type"] != "schedule":
            return None, []
        raw = row["trigger_config"]
        try:
            valid = isinstance(raw, dict) and ScheduleConfig.model_validate(raw) is not None
        except ValidationError:
            valid = False
        config = raw if valid else {}
        kind = config.get("kind")
        # A row edited by hand that is not a schedule: the scheduler leaves it alone, the screen says why (carry-over
        # 3 of the phase C review).
        problems = [] if valid else [{"code": "trigger_config_invalid", "field": "trigger_config"}]
        if kind in WALL_KINDS and self._zone_clock.zone().status != "ok":
            problems.append({"code": "timezone_unavailable", "field": "trigger_config"})
        if any(slug not in slugs for slug in config.get("columns") or ()):
            problems.append({"code": "column_not_found", "field": "trigger_config.columns"})
        next_fire_at = row["next_fire_at"]
        if not row["enabled"]:
            state = "paused"
        elif problems or row.get(UNREADABLE_KEY):  # an unreadable column stops it too (QA-E1, listed by `_problems`)
            state = "problem"
        elif kind == "once" and next_fire_at is None:
            state = "done"
        elif next_fire_at is not None and next_fire_at < self._clock() - SCHEDULE_OVERDUE_SECONDS:
            state = "problem"
            problems.append({"code": "schedule_overdue", "field": "trigger_config"})
        else:
            state = "armed"
        schedule = {
            "kind": kind, "state": state, "next_fire_at": next_fire_at, "next_fire_local": self._local_iso(next_fire_at),
            "zone": row["schedule_zone"], "checked_at": row["schedule_checked_at"], "pending_count": pending_count,
            "skip_missed": bool(config.get("skip_missed", False)),
        }
        return schedule, problems

    async def delete_automation(self, automation_id: str) -> None:
        row = await self._require(automation_id)
        if (await self.store.active_run_counts()).get(row["id"], 0):
            raise AutomationError("automation_has_active_run", "the automation has a run in progress")
        await self.store.delete_automation(row["id"])

    async def _require(self, automation_id: str) -> dict:
        try:
            number = int(automation_id)
        except (TypeError, ValueError):
            number = None
        if number is not None and not SQLITE_INT_MIN <= number <= SQLITE_INT_MAX:
            number = None  # no row can have it, and SQLite would raise instead of answering
        row = await self.store.get_automation(number) if number is not None else None
        if row is None:
            raise AutomationError("automation_not_found", "automation not found")
        return row

    async def _validated(self, data: AutomationInput, previous: dict | None) -> dict:
        """The columns to store, or the refusal that names the field at fault."""
        agent = self.deps.get_agent(data.agent_id)
        if agent is None:
            raise AutomationError("agent_unavailable", "this agent is not registered", field="agent_id")
        kind = caps_module.agent_kind_of(agent.ia)
        if self.runner.registry.get(kind) is None:
            raise AutomationError("agent_kind_unsupported", f"agents of kind '{agent.ia}' are not supported", field="agent_id")
        caps = caps_module.CAPABILITIES[kind]
        tools = catalog.validate_allowed_tools(data.allowed_tools)
        on_finish, trigger_config, retry_max = self._kept_phase2_fields(data, previous)
        # Contract C23.3: an agent that always runs with full permission (the agy) takes only "approve all", with the
        # same one-time confirmation the claude one has.
        if caps.approve_all_required and not (data.permission_mode == "approve_all" and data.approve_all_confirmed):
            raise AutomationError(
                "approve_all_not_confirmed", "this agent runs with full permission: confirm 'approve all'",
                field="approve_all_confirmed",
            )
        caps_module.check_snapshot_for_agent({
            "agent_kind": kind, "allowed_tools": tools, "permission_mode": data.permission_mode,
            "command": data.command, "on_finish": on_finish,
        }, kind)
        confirmed_at = None
        if data.permission_mode == "approve_all":
            if not data.approve_all_confirmed:
                raise AutomationError("approve_all_not_confirmed", "'approve all' needs the explicit confirmation", field="approve_all_confirmed")
            kept = previous and previous["permission_mode"] == "approve_all" and previous["approve_all_confirmed_at"]
            confirmed_at = previous["approve_all_confirmed_at"] if kept else self._clock()
        model = data.model or None
        if model:
            if kind != "claude":
                raise AutomationError("capability_unsupported", "only claude agents take a model", field="model")
            if not await self._model_enabled(model):
                raise AutomationError("model_not_allowed", "this model is not in the catalog", field="model")
        max_duration = self._in_range(data.max_duration_seconds, caps_module.MAX_DURATION_LIMITS[kind], "max_duration_seconds", "max_duration_out_of_range")
        idle_end = None
        if data.idle_end_seconds is not None and not caps.idle_end:
            raise AutomationError("capability_unsupported", "this agent has no inactivity limit", field="idle_end_seconds")
        if caps.idle_end:
            idle_end = self._in_range(data.idle_end_seconds, caps_module.IDLE_END_LIMITS[kind], "idle_end_seconds", "idle_end_out_of_range")
        columns = await self.deps.list_columns()
        slugs = {str(column["slug"]) for column in columns}
        stored_trigger = self._trigger_config(data.trigger_type, trigger_config, columns)
        # Contract C19.2: the folder is required unless the run opens in the card's folder and the trigger has a card.
        # A folder sent with "the card's folder" is kept (the legacy filter of an event, the fallback of "Run now").
        needs_folder = not (data.use_card_folder and catalog.trigger_has_card(data.trigger_type, stored_trigger))
        card_filter = self._card_filter(data, previous, filterable=not needs_folder and data.trigger_type != "manual")
        # The filter replaces the filter a saved folder used to be.
        folder_ref = None if card_filter else data.folder_ref
        if data.folder_ref is None:
            if needs_folder:
                raise AutomationError("folder_required", "pick the project this automation runs in", field="folder_ref")
        elif not self.deps.project_exists(data.folder_ref):
            raise AutomationError("folder_not_found", "this folder is not registered", field="folder_ref")
        params = self._params(data, columns)
        if len({spec["name"] for spec in params}) != len(params):
            raise AutomationError("validation_error", "two parameters have the same name", field="params")
        self._check_project_params(params)
        # Contract C19.7: a slash command is checked in the saved folder when the run opens there, else (the card's
        # folder, a legacy filter included) only against the global commands; the run checks it again in its folder.
        command_folder = folder_ref if needs_folder else ""
        await self._check_command(data, kind, caps, {spec["name"] for spec in params}, command_folder)
        self._check_trigger_variables(data, caps, params, stored_trigger)
        await self._check_on_finish(data, kind, caps, on_finish, slugs, stored_trigger, command_folder)
        low, high, _default = RETRY_MAX_LIMITS
        if not low <= retry_max <= high:
            raise AutomationError("retry_max_out_of_range", f"retry_max must be between {low} and {high}", field="retry_max")
        return {
            "name": data.name, "product": data.product, "trigger_type": data.trigger_type, "command": data.command,
            "params": params, "agent_id": data.agent_id, "agent_kind": kind, "model": model,
            "folder_ref": folder_ref, "use_card_folder": data.use_card_folder, "card_filter": card_filter,
            "permission_mode": data.permission_mode, "allowed_tools": tools, "approve_all_confirmed_at": confirmed_at,
            "max_duration_seconds": max_duration, "idle_end_seconds": idle_end, "enabled": data.enabled,
            "trigger_config": stored_trigger, "on_finish": on_finish, "retry_max": retry_max,
            "max_concurrent_runs": self._max_concurrent_runs(data, previous),
        }

    def _max_concurrent_runs(self, data: AutomationInput, previous: dict | None) -> int | None:
        """The limit to store. A PUT that does not send the field keeps the stored one, even above a global limit
        lowered since it was saved (the global one wins when the runs open)."""
        if previous is not None and "max_concurrent_runs" not in data.model_fields_set:
            return previous["max_concurrent_runs"]
        value, ceiling = data.max_concurrent_runs, self.runner.max_concurrent
        if value is not None and not 1 <= value <= ceiling:
            raise AutomationError(
                "max_concurrent_runs_out_of_range", f"max_concurrent_runs must be between 1 and {ceiling}",
                field="max_concurrent_runs",
            )
        return value

    def _card_filter(self, data: AutomationInput, previous: dict | None, *, filterable: bool) -> dict | None:
        """The filter to store: None where it does not apply. A PUT that does not send the field keeps the stored one."""
        if not filterable:
            return None
        if previous is not None and "card_filter" not in data.model_fields_set:
            return previous.get("card_filter") or None
        if data.card_filter is None:
            return None
        kind, keys = data.card_filter.kind, list(dict.fromkeys(data.card_filter.keys))
        if not keys:
            raise AutomationError("validation_error", "pick at least one", field="card_filter")
        exists = self.deps.workspace_exists if kind == "workspaces" else None
        if not all((exists or self.deps.project_exists)(key) for key in keys):
            raise AutomationError("folder_not_found", "this folder is not registered", field="card_filter")
        return {"kind": kind, "keys": keys}

    @staticmethod
    def _kept_phase2_fields(data: AutomationInput, previous: dict | None) -> tuple[dict, Any, int]:
        """`(on_finish, trigger_config, retry_max)` to validate. On a PUT a field left out of the body keeps what is
        stored (contingency C38): an editor of phase 1 that does not know `retry_max` never re-arms 6 retries on an
        automation the migration set to 0. On a POST the defaults apply.

        The stored `trigger_config` belongs to the stored `trigger_type` (decision T8): a PUT that switches to
        `card_event` or `schedule` without sending its config is refused; to `manual` it needs none (C73)."""
        sent = data.model_fields_set
        if previous is not None and "on_finish" not in sent:
            on_finish = dict(previous["on_finish"] or {})
        else:
            on_finish = data.on_finish.model_dump(exclude_defaults=True)
        if previous is not None and "trigger_config" not in sent:
            if data.trigger_type == previous["trigger_type"]:
                trigger_config = previous["trigger_config"] or None
            elif data.trigger_type == "manual":
                trigger_config = None
            else:
                raise AutomationError(
                    "trigger_config_invalid", "a new trigger type needs its trigger_config", field="trigger_config",
                )
        else:
            trigger_config = data.trigger_config
        retry_max = previous["retry_max"] if previous is not None and "retry_max" not in sent else data.retry_max
        return on_finish, trigger_config, retry_max

    @classmethod
    def _trigger_config(cls, trigger_type: str, raw: Any, columns: list[dict]) -> dict:
        """The `trigger_config` to store, parsed by its `trigger_type` (decision T8): `{}` for a manual automation (a
        config sent with it is ignored), only the keys its event uses for a `card_event` one, the normalized schedule
        for a `schedule` one."""
        if trigger_type == "manual":
            return {}
        if trigger_type == "schedule":
            return cls._schedule_trigger(raw, columns)
        if raw is None:
            raise AutomationError("trigger_config_invalid", "an event automation needs its trigger", field="trigger_config")
        config = _event_trigger(raw)
        slugs = {str(column["slug"]) for column in columns}
        if config.event not in _TRIGGER_NEEDS:
            raise AutomationError("trigger_config_invalid", f"unknown trigger event: {config.event[:40]}", field="trigger_config.event")
        needs, required = _TRIGGER_NEEDS[config.event]
        stored = {"event": config.event}
        if needs == "column":
            if config.column:
                if config.column not in slugs:
                    raise AutomationError("column_not_found", f"column not found: {config.column[:80]}", field="trigger_config.column")
                stored["column"] = config.column
            elif required:
                raise AutomationError("trigger_config_invalid", "this trigger needs a column", field="trigger_config.column")
        if needs == "field":
            if config.field not in TRIGGER_FIELDS:
                raise AutomationError("field_not_allowed", "this field cannot fire an automation", field="trigger_config.field")
            stored["field"] = config.field
        return stored

    @staticmethod
    def _schedule_trigger(raw: Any, columns: list[dict]) -> dict:
        """A time trigger as stored: the checked `ScheduleConfig` without its empty keys. The column filter of
        `before_due` names existing columns and never the done one (its cards are never watched); an empty filter is
        no filter (C70), so `[]` and no `columns` are the same schedule."""
        if raw is None:
            raise AutomationError("trigger_config_invalid", "a time automation needs its schedule", field="trigger_config")
        config = schedule_rules.parse_config(raw)
        stored = config.model_dump(exclude_none=True)
        if not config.columns:
            stored.pop("columns", None)
            return stored
        by_slug = {str(column["slug"]): column for column in columns}
        for slug in config.columns:
            column = by_slug.get(slug)
            if column is None:
                raise AutomationError("column_not_found", f"column not found: {slug[:80]}", field="trigger_config.columns")
            if column.get("is_done"):
                raise AutomationError(
                    "schedule_invalid", "the done column cannot be watched: its cards never fire",
                    field="trigger_config.columns",
                )
        return stored

    @staticmethod
    def _params(data: AutomationInput, columns: list[dict]) -> list[dict]:
        """The parameters to store. A stored value is checked like a typed one (a column must exist and is kept as
        its slug, a project must be registered), so an event run never fails on it."""
        params = []
        for spec in data.params:
            stored = spec.model_dump()
            value = (spec.value or "").strip()
            if not value:
                stored["value"] = None
            elif spec.type == "column":
                slug = run_context.resolve_column(value, columns)
                if slug is None:
                    raise AutomationError("column_not_found", f"column not found: {value[:80]}", field=f"params.{spec.name}")
                stored["value"] = slug
            else:
                stored["value"] = value
            params.append(stored)
        return params

    def _check_project_params(self, params: list[dict]) -> None:
        for spec in params:
            if spec["type"] == "project" and spec["value"] and not self.deps.project_exists(spec["value"]):
                raise AutomationError("project_not_found", f"project not found: {spec['value'][:80]}", field=f"params.{spec['name']}")

    def _check_trigger_variables(self, data: AutomationInput, caps, params: list[dict], trigger: dict) -> None:
        """RF04: a command never uses a variable its trigger leaves empty, and an event automation has a stored value
        for every parameter it uses (nobody is there to type it). A terminal reads its values from `$env:TN_*`, which
        the server cannot see in the script: there every declared parameter counts as used. A time automation fires
        with nobody there too (decision T9): it has no card, except "N days before the due date"."""
        offered = set(catalog.VARIABLES_BY_TRIGGER[_variables_key(data.trigger_type, trigger)])
        used = templating.variables_used(data.command)
        for name in used:
            if name in catalog.FIXED_VARIABLES and name not in offered:
                # The texts of contract C12, word for word.
                detail = (
                    "card.previous_column is only set by move triggers." if name == catalog.PREVIOUS_COLUMN
                    else f"{name} has no value for this trigger."
                )
                raise AutomationError("variable_not_available_for_trigger", detail, field="command")
        if data.trigger_type not in _UNATTENDED_TRIGGERS:
            return
        used_params = {name[len(catalog.PARAM_PREFIX):] for name in used if name.startswith(catalog.PARAM_PREFIX)}
        for spec in params:
            if (caps.template_mode == "env" or spec["name"] in used_params) and not spec["value"]:
                raise AutomationError(
                    "param_value_required", _UNATTENDED_TRIGGERS[data.trigger_type], field=f"params.{spec['name']}",
                )

    async def _check_on_finish(
        self, data: AutomationInput, kind: str, caps, on_finish: dict, slugs: set[str], trigger: dict, command_folder: str,
    ) -> None:
        """`on_finish` (stored now, run in phase D): the destination column exists, the custom step fits the agent
        (contingency C37) and a slash command in it is checked like the main command's (lot 3.5: its name can never be a
        variable either, CA2.7). "Move the card" needs a card: a time trigger has one only in `before_due` (decision T10)."""
        column = on_finish.get("move_to_column")
        if column is not None and data.trigger_type == "schedule" and trigger.get("kind") != "before_due":
            raise AutomationError("on_finish_requires_card", "This trigger has no card to move.", field="on_finish.move_to_column")
        if column is not None and column not in slugs:
            raise AutomationError("column_not_found", f"column not found: {column[:80]}", field="on_finish.move_to_column")
        custom = on_finish.get("custom")
        if not custom:
            return
        limit = ON_FINISH_CUSTOM_MAX_CHARS[kind]  # a terminal never gets here (check_snapshot_for_agent)
        if len(custom) > limit:
            raise AutomationError("validation_error", f"the final step is at most {limit} characters for this agent", field="on_finish.custom")
        if caps.template_mode != "env" and catalog.has_variable_in_command_name(custom):
            raise AutomationError(
                "variable_not_allowed_in_command_name", "the command name cannot be a variable", field="on_finish.custom",
            )
        if caps.slash_commands and custom.lstrip().startswith("/"):
            await self._check_slash_command(custom, data.agent_id, command_folder, "on_finish.custom")

    @staticmethod
    def _in_range(value: int | None, limits: tuple[int, int, int], field: str, code: str) -> int:
        low, high, default = limits
        if value is None:
            return default
        if not low <= value <= high:
            raise AutomationError(code, f"{field} must be between {low} and {high} seconds", field=field)
        return value

    async def _check_slash_command(self, text: str, agent_id: str, folder: str, field: str) -> None:
        """Contract C19.7 at save: only a command the app does not run is refused (`command_not_dispatchable`); an
        unknown name is saved (the editor warns, the run checks it again in its own folder and warns too)."""
        try:
            available = await self._commands_for(folder, agent_id)
        except Exception:  # noqa: BLE001 - a folder that cannot be read is reported when the run starts
            return
        catalog.check_slash_command(text, available, field=field)

    async def _check_command(self, data: AutomationInput, kind: str, caps, declared: set[str], command_folder: str) -> None:
        command = data.command
        if caps.template_mode == "env":
            if len(command) > MAX_TERMINAL_COMMAND_CHARS:
                raise AutomationError("validation_error", f"a terminal script is at most {MAX_TERMINAL_COMMAND_CHARS} characters", field="command")
            if "{{" in command:
                raise AutomationError("variable_not_allowed_for_terminal", "variables {{...}} do not work in a terminal: use $env:TN_...", field="command")
            return
        if templating.has_unknown_syntax(command):
            raise AutomationError("variable_unknown", "a {{ in the command is not a valid variable", field="command")
        for name in templating.variables_used(command):
            if not templating.is_known(name, declared):
                raise AutomationError("variable_unknown", f"unknown variable: {name[:60]}", field="command")
        if catalog.has_variable_in_command_name(command):
            raise AutomationError("variable_not_allowed_in_command_name", "the command name cannot be a variable", field="command")
        if caps.slash_commands and command.startswith("/"):
            await self._check_slash_command(command, data.agent_id, command_folder, "command")

    @staticmethod
    def _problems(row: dict, slugs: set[str], models: set[str] | None = None) -> list[dict]:
        """What no longer fits the board since the automation was saved (a column deleted): shown by the editor and
        the list, never an HTTP error. A trigger whose column is gone simply stops matching."""
        problems = [
            # A column edited by hand that cannot be read (QA-E1): runs of it are refused until it is saved again. A
            # time trigger that cannot be read is told by `_schedule_out` (`trigger_config_invalid`).
            {"code": "automation_unreadable", "field": name}
            for name in row.get(UNREADABLE_KEY, ())
            if not (name == "trigger_config" and row["trigger_type"] == "schedule")
        ]
        trigger = row["trigger_config"] if isinstance(row["trigger_config"], dict) else {}  # a hand-edited row
        trigger_column = trigger.get("column")
        if row["trigger_type"] == "card_event" and trigger_column and trigger_column not in slugs:
            problems.append({"code": "column_not_found", "field": "trigger_config.column"})
        move_to = (row["on_finish"] or {}).get("move_to_column")
        if move_to and move_to not in slugs:
            problems.append({"code": "column_not_found", "field": "on_finish.move_to_column"})
        # A saved model that left the catalog or was disabled (CA3.3). Unknown catalog (None): nothing is flagged.
        if models is not None and row.get("model") and row["model"] not in models:
            problems.append({"code": "model_not_allowed", "field": "model"})
        return problems

    def _automation_out(
        self, row: dict, active_runs: int, last_run: dict | None, waiting_runs: int, slugs: set[str],
        pending_count: int, models: set[str] | None = None,
    ) -> dict:
        schedule, schedule_problems = self._schedule_out(row, slugs, pending_count)
        return {
            "id": row["id"], "name": row["name"], "product": row["product"], "trigger_type": row["trigger_type"],
            "command": row["command"], "params": row["params"] or [], "agent_id": row["agent_id"],
            "agent_kind": row["agent_kind"], "folder_ref": row["folder_ref"], "use_card_folder": row["use_card_folder"],
            "card_filter": row.get("card_filter") or None,
            # An automation saved before the filters: its saved folder filtered by the whole workspace of that folder.
            "folder_filter_workspace": self._scope_of(row["folder_ref"]) if (
                row["folder_ref"] and row["use_card_folder"] and row["trigger_type"] != "manual"
                and catalog.trigger_has_card(row["trigger_type"], row["trigger_config"] or {})
            ) else None,
            "permission_mode": row["permission_mode"], "allowed_tools": row["allowed_tools"] or [],
            "approve_all_confirmed": row["approve_all_confirmed_at"] is not None,
            "approve_all_confirmed_at": row["approve_all_confirmed_at"], "model": row["model"],
            "max_duration_seconds": row["max_duration_seconds"], "idle_end_seconds": row["idle_end_seconds"],
            "enabled": row["enabled"], "active_runs": active_runs, "waiting_runs": waiting_runs,
            "trigger_config": row["trigger_config"] or {}, "on_finish": row["on_finish"] or {},
            "retry_max": row["retry_max"], "max_concurrent_runs": row["max_concurrent_runs"],
            "fire_count": row["fire_count"], "last_fired_at": row["last_fired_at"],
            "dedup_discarded_count": row["dedup_discarded_count"],
            "problems": self._problems(row, slugs, models) + schedule_problems,
            "last_run": {
                "id": last_run["id"], "status": last_run["status"], "started_at": last_run["started_at"],
                "ended_at": last_run["ended_at"], "failure_kind": last_run["failure_kind"],
                "attempt_count": last_run["attempt_count"],
                # Phase 3 (contract C17): what fired it, and the occurrence of a time trigger.
                "trigger_source": last_run["trigger_source"], "trigger_detail": last_run["trigger_detail"] or {},
            } if last_run else None,
            "schedule": schedule,
            "created_at": row["created_at"], "updated_at": row["updated_at"],
        }

    # -- runs -------------------------------------------------------------------------------------------------

    async def run_now(self, automation_id: str, raw: object) -> dict:
        automation = await self._require(automation_id)
        body = parse(RunRequest, raw if raw is not None else {})
        run = await self.runner.enqueue(
            automation["id"], TriggerContext(source="manual", card_id=body.card_id, params=body.params),
        )
        return self._run_out(run, [])

    async def list_runs(
        self, status: str | None, automation_id: str | None, limit: str | None, before: str | None,
        *, view: str | None = None, before_id: str | None = None, summary: str | None = None,
    ) -> dict:
        """One page of the runs, newest first. `next_before` and `next_before_id` go back together as `before` and
        `before_id`; both are None on the last page. The views of finished runs carry `sort_at`, the key of that cursor
        (card 414)."""
        if view and view not in RUN_VIEWS:
            raise AutomationError("validation_error", f"view must be one of {', '.join(RUN_VIEWS)}", field="view")
        if view and status:
            raise AutomationError("validation_error", "status cannot be used together with view", field="status")
        number = self._number(limit, "limit", default=50, low=1, high=MAX_RUNS_PAGE)
        cutoff = self._number(before, "before", default=None, floor=True) if before else None
        if before_id and cutoff is None:
            raise AutomationError("validation_error", "before_id needs before", field="before_id")
        owner = int(await self._owner_id(automation_id)) if automation_id else None
        # One row more than the page tells whether there is a next one.
        found = await self.store.list_runs(
            status or None, owner, number + 1, cutoff, view=view or None, before_id=before_id or None,
        )
        rows = found[:number]
        attempts = await self.store.attempts_of_runs([row["id"] for row in rows])
        runs = []
        for row in rows:
            run = self._run_out(row, attempts[row["id"]])
            if "sort_at" in row:
                run["sort_at"] = row["sort_at"]
            runs.append(run)
        last = rows[-1] if len(found) > number else None
        page = {
            "runs": runs, "next_before": last.get("sort_at", last["created_at"]) if last else None,
            "next_before_id": last["id"] if last else None,
        }
        if summary in ("1", "true"):
            page["summary"] = await self._runs_summary()
        return page

    async def _runs_summary(self) -> dict:
        """The counters of the tabs, of every automation whatever the filter of the page."""
        waiting = await self.store.count_attention(ATTENTION_COUNT_CAP)
        return {
            "attention": min(waiting, ATTENTION_COUNT_CAP), "attention_capped": waiting > ATTENTION_COUNT_CAP,
            "active": await self.store.count_with_status(*ACTIVE_RUN_STATUSES),
        }

    async def _owner_id(self, automation_id: str) -> int:
        try:
            number = int(automation_id)
        except ValueError:
            number = None
        if number is None or not SQLITE_INT_MIN <= number <= SQLITE_INT_MAX:
            raise AutomationError("validation_error", "automation_id must be a number", field="automation_id")
        return number

    @staticmethod
    def _number(raw: str | None, field: str, default, low: float = 0, high: float | None = None, floor: bool = False):
        if raw is None or raw == "":
            return default
        try:
            value = float(raw) if floor else int(raw)
        except ValueError:
            raise AutomationError("validation_error", f"{field} must be a number", field=field) from None
        if floor and not math.isfinite(value):  # float() reads "nan" and "inf"
            raise AutomationError("validation_error", f"{field} must be a finite number", field=field)
        if not floor and (value < low or (high is not None and value > high)):
            raise AutomationError("validation_error", f"{field} must be between {low} and {high}", field=field)
        return value

    async def get_run(self, run_id: str) -> dict:
        run = await self.store.get_run(run_id)
        if run is None:
            raise AutomationError("run_not_found", "run not found")
        return self._run_out(run, await self.store.attempts_of(run_id))

    async def cancel_run(self, run_id: str) -> dict:
        run = await self.runner.cancel(run_id)
        return {"status": run["status"]}

    async def retry_now(self, run_id: str) -> dict:
        run = await self.runner.retry_now(run_id)
        return self._run_out(run, await self.store.attempts_of(run["id"]))

    async def switch_agent(self, run_id: str, raw: object) -> dict:
        body = parse(SwitchAgentInput, raw)
        run = await self.runner.switch_agent(run_id, body.agent_id)
        return self._run_out(run, await self.store.attempts_of(run["id"]))

    async def ack_run(self, run_id: str) -> None:
        """"Marcar como vista": the mark of attention of the notice of "Ao finalizar" goes (CA28). Idempotent."""
        if await self.store.get_run(run_id) is None:
            raise AutomationError("run_not_found", "run not found")
        await self.store.update_run(run_id, attention_at=None)

    async def triage_run(self, run_id: str, raw: object) -> dict:
        """The user files a finished run as done or as an error (card 414). The same outcome again changes nothing."""
        outcome = parse(TriageInput, raw).outcome
        run = await self.store.set_triage(run_id, outcome)
        if run is None:
            raise AutomationError("run_not_found", "run not found")
        if run["triage"] != outcome:  # refused by the store: the run is active or skipped
            if run["status"] == "skipped":
                raise AutomationError("run_not_triageable", "a skipped run has nothing to triage")
            raise AutomationError("run_not_finished", "the run has not finished yet")
        return self._run_out(run, await self.store.attempts_of(run_id))

    async def untriage_run(self, run_id: str) -> dict:
        """Undo the triage: the run goes back to the tab its status and its notice give. Idempotent."""
        run = await self.store.clear_triage(run_id)
        if run is None:
            raise AutomationError("run_not_found", "run not found")
        return self._run_out(run, await self.store.attempts_of(run_id))

    async def agent_options(self, run_id: str) -> dict:
        """Every registered agent and whether the waiting run could move to it (decision T8): the same check as the
        switch, without the preflight, so the screen disables an option with the server's reason."""
        run = await self.store.get_run(run_id)
        if run is None:
            raise AutomationError("run_not_found", "run not found")
        snapshot = run["automation_snapshot"]
        options = []
        for agent in self._list_agents():
            current = agent.id == snapshot.get("agent_id")
            refusal = None if current else self.runner.switch_refusal(snapshot, agent)
            options.append({
                "id": agent.id, "name": agent.nome, "kind": caps_module.agent_kind_of(agent.ia), "current": current,
                "compatible": refusal is None,
                "reason": refusal.code if refusal else None, "field": refusal.field if refusal else None,
            })
        return {"agents": options}

    def _run_progress(self, run: dict, attempts: list[dict]) -> dict:
        """The phase 2 fields a run shows in the list of runs and in the monitor alike (contract C12). A snapshot
        of phase 1 has no `retry_max`: it never retries (ADR-AUT-17)."""
        return {
            "attempt_count": run["attempt_count"], "retry_max": run["automation_snapshot"].get("retry_max", 0),
            "next_attempt_at": run["next_attempt_at"], "chain_depth": run["chain_depth"],
            "parent_run_id": run["parent_run_id"], "warnings": run["warnings"], "attention_at": run["attention_at"],
            "main_outcome": run["main_outcome"], "on_finish_state": run["on_finish_state"],
            # Card 414: the user's decision; `triaged_at` is None when the migration filed the run.
            "triage": run["triage"], "triaged_at": run["triaged_at"],
            # Card 443: decided here so that no screen repeats the rules of `retry_policy`.
            **self._resume_progress(run, attempts),
        }

    def _resume_progress(self, run: dict, attempts: list[dict]) -> dict:
        waiting = run["status"] == "waiting_retry"
        agent_id = run["automation_snapshot"].get("agent_id")
        return {
            "tries_used": retry_policy.tries_used(run["attempt_count"], attempts),
            "limit_waits": retry_policy.limit_waits(attempts),
            # A run switched to another engine while it waited no longer speaks of the claude limit.
            "limit_wait": (waiting and run["automation_snapshot"].get("agent_kind") == "claude"
                           and retry_policy.waits_for_limit(attempts)),
            # The mark of the runner only means something while the run waits.
            "waiting_for_chat": waiting and self.runner.waits_for_chat(run["id"]),
            "chat_session_key": _last_chat_key(attempts),
            "resumes_chat": retry_policy.resumable_chat_key(attempts, agent_id) is not None,
        }

    def _run_out(self, run: dict, attempts: list[dict]) -> dict:
        snapshot = run["automation_snapshot"]
        title = run["context"].get("values", {}).get("card.title")
        return {
            "id": run["id"], "automation_id": run["automation_id"], "automation_name": run["automation_name"],
            "status": run["status"], "trigger_source": run["trigger_source"], "card_id": run["card_id"],
            "card": {"id": run["card_id"], "title": title[:200] if title else None} if run["card_id"] is not None else None,
            "project_ref": run["project_ref"], "agent_kind": snapshot.get("agent_kind"),
            "permission_mode": snapshot.get("permission_mode"),
            "failure_kind": run["failure_kind"], "failure_detail": run["failure_detail"],
            "queued_at": run["queued_at"], "started_at": run["started_at"], "ended_at": run["ended_at"],
            "cancel_requested_at": run["cancel_requested_at"],
            # Phase 2 (contract C12).
            **self._run_progress(run, attempts),
            "repeat_count": run["repeat_count"], "trigger_detail": run["trigger_detail"] or {},
            # Phase 3: the rule of a time run as it was when it fired (the snapshot), so the row can say "Todo dia às
            # 09:00" even after the automation changed. Only kinds, times, days and column slugs: no text of a card.
            "trigger_config": snapshot.get("trigger_config") if run["trigger_source"] == "schedule" else None,
            "attempts": [self._attempt_out(attempt) for attempt in attempts],
        }

    async def card_runs(self, card_id: int, limit: int) -> dict:
        """The automation runs of one card, newest first (card 415): the "Runs" section of the card and `ver_card`. The
        history outlives the chats of the runs, which the retention erases."""
        rows = await self.store.list_card_runs(card_id, limit)
        attempts = await self.store.attempts_of_runs([row["id"] for row in rows])
        runs = [self._card_run_out(row, attempts[row["id"]]) for row in rows]
        return {"runs": runs, "total": await self.store.count_card_runs(card_id)}

    async def last_runs_of_cards(self, card_ids: list[int]) -> dict[int, dict]:
        """The `last_run` of each card of the board that has one (card 424): the choice is the store's, the text of the
        run (failures, warnings, conversation) stays out."""
        runs = await self.store.last_runs_by_card(card_ids)
        return {card_id: {k: v for k, v in run.items() if k != "card_id"} for card_id, run in runs.items()}

    @staticmethod
    def _card_run_out(run: dict, attempts: list[dict]) -> dict:
        """Compact and without the text of a conversation: the warnings go as their codes only."""
        return {
            "id": run["id"], "automation_id": run["automation_id"], "automation_name": run["automation_name"],
            "trigger_source": run["trigger_source"], "status": run["status"], "main_outcome": run["main_outcome"],
            "on_finish_state": run["on_finish_state"], "failure_kind": run["failure_kind"],
            "failure_detail": run["failure_detail"],
            "warnings": [w["code"] for w in run["warnings"] or [] if isinstance(w, dict) and w.get("code")],
            "attempt_count": run["attempt_count"],
            "tries_used": retry_policy.tries_used(run["attempt_count"], attempts),
            "queued_at": run["queued_at"], "started_at": run["started_at"],
            "ended_at": run["ended_at"], "repeat_count": run["repeat_count"],
        }

    @staticmethod
    def _attempt_out(attempt: dict) -> dict:
        return {
            "id": attempt["id"], "attempt_no": attempt["attempt_no"], "agent_id": attempt["agent_id"],
            "agent_kind": attempt["agent_kind"],
            "status": attempt["status"], "chat_session_key": attempt["chat_session_key"], "pty_key": attempt["pty_key"],
            "prompt_echo_ok": attempt["prompt_echo_ok"],
            "exit_code": attempt["exit_code"], "error_kind": attempt["error_kind"],
            "error_detail": attempt["error_detail"], "api_error_status": attempt["api_error_status"],
            "resets_at": attempt["resets_at"], "permission_denials": attempt["permission_denials"],
            "started_at": attempt["started_at"], "ended_at": attempt["ended_at"],
        }

    # -- the editor's helpers ---------------------------------------------------------------------------------

    async def card_options(self, q: str | None, limit: str | None) -> list[dict]:
        number = self._number(limit, "limit", default=DEFAULT_CARD_OPTIONS, low=1, high=MAX_CARD_OPTIONS)
        rows = await self._search_cards((q or "").strip(), number)
        return [
            {"id": row["id"], "title": row["titulo"], "column": row["status"], "project_ref": row["projeto_id"]}
            for row in rows
        ]

    async def commands(self, folder_ref: str | None, agent_id: str | None) -> list[dict]:
        """Contract C19.8: the commands of the "/" menu. Without `folder_ref`, only the global ones (the user's, as the
        agent's `CLAUDE_CONFIG_DIR` sees them, the plugins' and the registry's). Every item carries its `handling`: the
        `ui` ones and the terminal-only names come too (`terminal_only`), so the editor tells a command the app does not
        run from an unknown name. `description` and `source` are text of a third party: shown as text."""
        folder = folder_ref or ""
        if folder and not self.deps.project_exists(folder):
            raise AutomationError("folder_not_found", "this folder is not registered", field="folder_ref")
        try:
            available = await self._commands_for(folder, agent_id or "")
        except Exception:  # noqa: BLE001
            raise AutomationError("folder_unavailable", "the folder cannot be read", field="folder_ref") from None
        items = [
            {
                "name": item["name"], "description": item.get("description", ""),
                "argument_hint": item.get("argument_hint", ""), "source": item.get("source", "session"),
                "handling": item["handling"],
            }
            for item in available
        ]
        listed = {item["name"].lower() for item in items}
        items += [
            {"name": name, "description": "", "argument_hint": "", "source": "builtin", "handling": "terminal_only"}
            for name in sorted(chat_commands.TERMINAL_ONLY) if name not in listed
        ]
        return items

    async def preview(self, raw: object) -> dict:
        """What the agent would receive, with the card picked (or example values). Never creates a run and never
        logs the text."""
        body = parse(PreviewRequest, raw)
        agent = self.deps.get_agent(body.agent_id)
        if agent is None:
            raise AutomationError("agent_unavailable", "this agent is not registered", field="agent_id")
        executor = self.runner.registry.get(agent.ia)
        if executor is None:
            raise AutomationError("agent_kind_unsupported", f"agents of kind '{agent.ia}' are not supported", field="agent_id")
        card = run_context.EXAMPLE_CARD
        if body.card_id is not None:
            card = await self.deps.get_card(body.card_id)
            if card is None or card.get("deleted_at") is not None:
                raise AutomationError("card_not_found", "card not found", field="card_id")
        used = templating.variables_used(body.command)
        declared = {name[len(catalog.PARAM_PREFIX):] for name in used if name.startswith(catalog.PARAM_PREFIX)} | set(body.params)
        values = run_context.card_values(card)
        values.update({"trigger.date": self._now_local().date().isoformat(), "run.id": "example-run-id"})
        # A real card renders like its run would (A-r1); the example card is fixed text, never a project of the user.
        delimited = run_context.delimited_names(values, [], self.deps.project_exists) if body.card_id is not None else []
        param_types = {name: "text" for name in declared}
        for name, value in body.params.items():
            values[f"{catalog.PARAM_PREFIX}{name}"] = value
        problems = []
        for name in used:
            if not templating.is_known(name, declared):
                problems.append({"code": "variable_unknown", "field": name})
            elif not values.get(name):
                field = f"params.{name[len(catalog.PARAM_PREFIX):]}" if name.startswith(catalog.PARAM_PREFIX) else name
                problems.append({"code": "variable_missing", "field": field})
        mode = executor.capabilities().template_mode
        if problems:
            return {"mode": mode, "text": None, "env": None, "problems": problems}
        try:
            if mode == "env":
                _script, env = templating.render_terminal(body.command, values)
                return {"mode": mode, "text": None, "env": env, "problems": []}
            text = templating.render_inline(body.command, values, param_types, delimited=delimited).text
            return {"mode": mode, "text": text, "env": None, "problems": []}
        except AutomationError as exc:
            return {"mode": mode, "text": None, "env": None, "problems": [{"code": exc.code, "field": exc.field}]}

    # -- time triggers: zone and preview (phase 3, contract C17) ----------------------------------------------------

    async def schedule_info(self) -> dict:
        """The server's clock and zone, for the editor and the screens that count time (T17)."""
        return {
            "server_now": self._clock(), "timezone": _zone_out(self._zone_clock.refresh()), "limits": _schedule_limits(),
        }

    async def set_timezone(self, raw: object) -> dict:
        """Set the zone of the time triggers (`name: null` = the detected one), in this order (C69): check it without
        applying it, store it, apply it, wake the runner. A failure to store leaves the clock as it was, so a restart
        never comes back on another zone. The scheduler's pass recomputes every schedule on the new zone."""
        try:
            body = TimezoneInput.model_validate(raw)
        except ValidationError:
            raise AutomationError("timezone_invalid", "This time zone name is not known.", field="name") from None
        if body.name is not None:
            self._zone_clock.validate_name(body.name)
        await self.store.put_setting("timezone", body.name)
        state = self._zone_clock.configure(body.name, strict=False)
        self.runner.wake()
        logger.info("automations: time zone set to %s (%s)", state.name, state.status)
        return {"timezone": _zone_out(state), "server_now": self._clock()}

    async def schedule_preview(self, raw: object) -> dict:
        """The next fires of a schedule being edited, by the same rules as the scheduler: the next
        `SCHEDULE_PREVIEW_COUNT`, with their daylight saving time mark; for `before_due`, the cards watched now in the
        workspace of `folder_ref` (a title cut to 60 characters, never a card of another workspace). Writes nothing."""
        body = parse(SchedulePreviewRequest, raw)
        config = ScheduleConfig.model_validate(self._schedule_trigger(body.trigger_config, await self.deps.list_columns()))
        if body.folder_ref is not None and not self.deps.project_exists(body.folder_ref):
            raise AutomationError("folder_not_found", "this folder is not registered", field="folder_ref")
        now = self._clock()
        zone_state = self._zone_clock.refresh()
        zone = zone_state.zone if zone_state.status == "ok" else None
        problems = []
        if config.kind in WALL_KINDS and zone is None:
            problems.append({"code": "timezone_unavailable", "field": "trigger_config"})
        automation_id = body.automation_id or 0
        cards = None
        if config.kind == "before_due":
            upcoming, cards = await self._preview_due_cards(
                config, body.folder_ref, zone, now, automation_id, use_card_folder=body.use_card_folder,
                card_filter=body.card_filter.model_dump() if body.card_filter and body.use_card_folder else None,
            )
        else:
            upcoming = self._preview_next(config, zone, now, automation_id)
        return {
            "timezone": _zone_out(zone_state), "server_now": now,
            "next": [self._preview_item(occurrence) for occurrence in upcoming[:SCHEDULE_PREVIEW_COUNT]],
            "cards": cards, "problems": problems,
        }

    @staticmethod
    def _preview_next(config: ScheduleConfig, zone, now: float, automation_id: int) -> list:
        """The next occurrences of a rule without a card, as if it were turned on now (an `interval` starts its chain
        one interval from now)."""
        anchor = now + config.every_minutes * 60.0 if config.kind == "interval" else None
        upcoming, after = [], now
        while len(upcoming) < SCHEDULE_PREVIEW_COUNT:
            occurrence = schedule_rules.next_occurrence(
                config, automation_id=automation_id, after=after, zone=zone, interval_next=anchor,
            )
            if occurrence is None:
                break
            upcoming.append(occurrence)
            after = occurrence.at
        return upcoming

    async def _preview_due_cards(
        self, config: ScheduleConfig, folder_ref: str | None, zone, now: float, automation_id: int, *,
        use_card_folder: bool = False, card_filter: dict | None = None,
    ) -> tuple[list, dict | None]:
        """`(next fires, cards)` of a `before_due` rule (C19.5): a folder filters by its workspace; no folder with "the
        card's folder" watches every project; no folder with a fixed project not chosen yet: no card. Each card of the
        sample says its project (the key, never a path)."""
        if folder_ref is None and not use_card_folder:
            return [], None
        found, candidates = await self._due_occurrences(config, folder_ref, zone, automation_id, card_filter)
        upcoming = sorted((occurrence for _card, occurrence in found if occurrence.at > now), key=lambda o: o.at)
        # The cards about to fire first, then the ones whose fire already passed (the most recent first).
        ordered = sorted(found, key=lambda item: (item[1].at <= now, abs(item[1].at - now)))
        sample = [
            {"id": card["id"], "title": (card.get("titulo") or "")[:SCHEDULE_PREVIEW_TITLE_CHARS],
             "fire_at": occurrence.at, "local": occurrence.local.isoformat(), "project_ref": card.get("projeto_id")}
            for card, occurrence in ordered[:SCHEDULE_PREVIEW_SAMPLE]
        ]
        cards = {"count": len(candidates.cards), "invalid_due_dates": candidates.invalid_due_dates, "sample": sample}
        return upcoming, cards

    @staticmethod
    def _preview_item(occurrence) -> dict:
        return {"at": occurrence.at, "local": occurrence.local.isoformat(), "dst": occurrence.dst}

    # -- monitor ----------------------------------------------------------------------------------------------

    async def activity(self, source: str | None, workspace_key: str | None, *, include_all: bool = False) -> dict:
        if source == "automations":
            # Phase 3 (contract C17, decision A of the Designer): the block of the time automations of the monitor.
            return {"rows": await self._automation_rows(), "schedules": await self._schedule_rows(), "generated_at": self._clock()}
        if source == "project":
            if not workspace_key:
                raise AutomationError("source_invalid", "workspace_key is required for source=project", field="workspace_key")
            return {"rows": await self._project_rows(workspace_key, include_all), "generated_at": self._clock()}
        if source == "dashboard":
            return await self._dashboard_activity(include_all)
        raise AutomationError("source_invalid", "source is 'automations', 'project' or 'dashboard'", field="source")

    async def _dashboard_activity(self, include_all: bool) -> dict:
        """What each chat grid of the Dashboard shows and what waits for a seat, with the rows they name. Reading never
        writes a grid: its revision only moves with an edit of the user. `include_all` (the dialogs of a grid) adds
        every open run, chat and terminal, named in `open_keys`, and what was taken out of a grid and still exists."""
        now = self._clock()
        layouts = [row for row in await self.store.list_layouts("dashboard", None) if row["kind"] == "chat_grid"]
        if not layouts and not include_all:
            return {"rows": [], "grids": [], "generated_at": now}
        items, rows = await self._conversations(layouts)
        grids, shown = [], {}  # `shown` keeps the order of the grids and drops the repeated keys
        for layout in layouts:
            runs = await self._grid_runs(layout)
            panel_keys, overflow_keys = dashboard_grid.compute_grid(layout, {**items, **runs}, now)
            grids.append({"id": layout["id"], "panel_keys": panel_keys, "overflow_keys": overflow_keys})
            shown.update(dict.fromkeys((*panel_keys, *overflow_keys)))
        everything = {}
        if include_all:
            active = [run["id"] for run in await self.store.runs_with_status(*ACTIVE_RUN_STATUSES)]
            # The chat of an active run is listed as that run.
            everything["open_keys"] = [*active, *(
                key for key, item in items.items() if item.is_open and rows[key]["refs"].get("run_id") not in active
            )]
            shown.update(dict.fromkeys(everything["open_keys"]))
            shown.update(dict.fromkeys(key for layout in layouts for key in layout["removed_keys"]))
        run_rows = await self._run_rows(await self.store.full_runs([key for key in shown if key not in rows]))
        return {
            "rows": [*run_rows, *(rows[key] for key in shown if key in rows)], "grids": grids, "generated_at": now,
            **everything,
        }

    async def _conversations(self, layouts: list[dict]) -> tuple[dict[str, dashboard_grid.Item], dict[str, dict]]:
        """The chats and manual terminals the grids may show, and the row of each one, by session key."""
        ended_before = self.store.ended_conversations  # read before the list: see `terminal_dates`
        # The terminals before the chats: a chat that goes to the terminal in between is then found as the chat it is.
        live = {
            process["session_key"]: process
            for process in (await self._list_pty_processes() if self._list_pty_processes else [])
        }
        since = self._clock() - MONITOR_WINDOW_SECONDS
        items, rows = {}, {}

        def add_chat(session: dict, *, listed: bool) -> None:
            key = session["session_key"]
            # A terminal taken to the chat is as old as the terminal, whose chat session was only created then.
            created_at = min(session["created_at"], imported.get(key, session["created_at"]))
            manual = listed and session["origin"] != "automation" and not session.get("automation_run_id")
            items[key] = dashboard_grid.Item(
                key, "chat", {"chat_session_key": key}, created_at, origin="projects" if manual else None,
                workspace_key=self._scope_of(session["project_ref"]),
                is_open=session["live_status"] is not None or key in live,
            )
            rows[key] = {**self._chat_row(
                session, recent=session["live_status"] is not None or session["updated_at"] >= since or key in live,
            ), "project_ref": session["project_ref"]}

        listed_chats = await self._list_chat_sessions()
        hidden_chats = await self._list_hidden_chat_sessions() if self._list_hidden_chat_sessions else []
        # Only the chats that came from a terminal. One born as a chat has its real date, and the 0 ("old") the
        # migration gave to every known key would only lose it.
        imported = await self.store.noted_terminals([
            session["session_key"] for session in (*listed_chats, *hidden_chats)
            if session["origin"] == "imported_from_pty"
        ])
        for session in listed_chats:
            add_chat(session, listed=True)
        for session in hidden_chats:
            add_chat(session, listed=False)
        terminals = [process for key, process in live.items() if key not in items]
        dates = await self._terminal_dates([process["session_key"] for process in terminals], ended_before)
        for process in terminals:
            key = process["session_key"]
            items[key] = dashboard_grid.Item(
                key, "process", {"pty_session_key": key}, dates[key], origin="projects",
                workspace_key=self._scope_of(process["project_ref"]), is_open=True,
            )
            rows[key] = {
                **self._process_row(process), "project_ref": process["project_ref"],
                "started_at": dates[key] or None,  # 0: older than the record
            }
        # A pinned terminal whose process is gone (a restart, the grace period) is still a conversation to reopen.
        absent = {
            panel_key(panel) for layout in layouts for panel in layout["panels"] if "run_id" not in panel["ref"]
        } - items.keys()
        if absent and self._list_known_terminals is not None:
            for process in await self._list_known_terminals():
                key = process["session_key"]
                if key in absent:
                    items[key] = dashboard_grid.Item(key, "process", {"pty_session_key": key}, 0.0)
                    rows[key] = {**self._process_row(process), "status": "stopped"}
        return items, rows

    async def _terminal_dates(self, session_keys: list[str], ended_before: int) -> dict[str, float]:
        """The dates of the live terminals. A failed write must not take the whole Dashboard down: a terminal without a
        date counts as seen now, and the next read tries to store it again."""
        try:
            return await self.store.terminal_dates(session_keys, ended_before)
        except sqlite3.Error as exc:
            logger.warning("the date of a terminal could not be stored: %r", exc)
            return {**dict.fromkeys(session_keys, self._clock()), **await self.store.noted_terminals(session_keys)}

    async def _grid_runs(self, layout: dict) -> dict[str, dashboard_grid.Item]:
        """The runs one grid may show; the date of its origin and its removed runs bound the query."""
        config = layout["auto_config"] or {"origins": {}}
        pinned = [panel["ref"]["run_id"] for panel in layout["panels"] if "run_id" in panel["ref"]]
        return {run["id"]: _run_item(run) for run in await self.store.dashboard_runs(
            config["origins"].get("automations"), layout["removed_keys"], pinned,
        )}

    async def _schedule_rows(self) -> list[dict]:
        """Every time automation that is not deleted, on or off: its state, its next fire and the last run a time
        trigger made ("Run now" never counts), so the monitor shows a missed or skipped occurrence."""
        automations = [row for row in await self.store.list_automations() if row["trigger_type"] == "schedule"]
        if not automations:
            return []
        slugs = {str(column["slug"]) for column in await self.deps.list_columns()}
        pending = await self.store.count_pending()
        last = await self.store.last_schedule_runs()
        rows = []
        for automation in automations:
            schedule, _problems = self._schedule_out(automation, slugs, pending.get(automation["id"], 0))
            run = last.get(automation["id"])
            detail = (run["trigger_detail"] or {}) if run else {}
            rows.append({
                "automation_id": automation["id"], "name": automation["name"], "kind": schedule["kind"],
                "state": schedule["state"], "next_fire_at": schedule["next_fire_at"],
                "pending_count": schedule["pending_count"], "last_fired_at": automation["last_fired_at"],
                "last_run": {
                    "status": run["status"], "failure_kind": run["failure_kind"],
                    "attempt_count": run["attempt_count"],
                    "occurrence_at": detail.get("occurrence_at"), "ended_at": run["ended_at"],
                    "missed_count": detail.get("missed_count", 0),
                } if run else None,
            })
        return rows

    async def _automation_rows(self) -> list[dict]:
        return await self._run_rows(
            await self.store.recent_and_active_runs(self._clock() - MONITOR_WINDOW_SECONDS)
        )

    async def _run_rows(self, runs: list[dict]) -> list[dict]:
        attempts = await self.store.attempts_of_runs([run["id"] for run in runs])
        rows = []
        for run in runs:
            latest = attempts[run["id"]][-1] if attempts[run["id"]] else None
            kind = run["automation_snapshot"].get("agent_kind")
            card_id = run["card_id"]
            title = run["automation_name"] + (f" · #{card_id}" if card_id is not None else "")
            refs = {"run_id": run["id"]}
            if latest:
                refs["attempt_id"] = latest["id"]
            chat_key = _last_chat_key(attempts[run["id"]])
            if chat_key:
                refs["chat_session_key"] = chat_key
            row = {
                "kind": "run", "id": run["id"], "title": title, "status": run["status"], "origin": "automation",
                "agent_kind": kind, "panel": "chat" if kind == "claude" else "terminal", "refs": refs,
                "card": self._run_out(run, [])["card"], "started_at": run["started_at"], "ended_at": run["ended_at"],
            }
            row.update(
                failure_kind=run["failure_kind"], exit_code=latest["exit_code"] if latest else None,
                max_duration_seconds=run["automation_snapshot"].get("max_duration_seconds"),
            )
            # Phase 2, additive (carry-over of phase E): the waiting, the chain, the warnings and the attention of
            # the run, the same values as `GET /api/automations/runs`.
            row.update(self._run_progress(run, attempts[run["id"]]))
            # Phase 3 (contract C17): what fired the run, and the occurrence of a time trigger.
            row.update(
                trigger_source=run["trigger_source"], occurrence_at=(run["trigger_detail"] or {}).get("occurrence_at"),
            )
            # Lot 3.5 (additive): the project key of the run, so the monitor names the card's project (never a path).
            row["project_ref"] = run["project_ref"]
            if run["status"] == "succeeded_with_warnings":
                # Contract C20: the first warning that made the run "with warnings", in stored order (a run with
                # warnings from before lot 3.5 was always a denied tool).
                row["warning"] = next(
                    (w["code"] for w in run["warnings"] or [] if isinstance(w, dict)
                     and w.get("code") in PROMOTING_WARNING_CODES),
                    "tools_denied",
                )
            rows.append(row)
        return rows

    async def _project_rows(self, workspace_key: str, include_all: bool = False) -> list[dict]:
        """The chats of the project that are live or had activity inside the monitor window, plus its live terminals.
        `include_all` also lists the older chats; each chat row then says which kind it is in `recent`."""
        processes = await self._process_rows(workspace_key)
        process_keys = {row["id"] for row in processes}
        since = self._clock() - MONITOR_WINDOW_SECONDS
        rows = []
        for session in await self._list_chat_sessions():
            if self._scope_of(session["project_ref"]) != workspace_key:
                continue
            recent = session["live_status"] is not None or session["updated_at"] >= since
            if not recent and not include_all:
                continue
            # A chat whose terminal is open stays in sight: its chat row takes the place of the process row.
            rows.append(self._chat_row(session, recent=recent or session["session_key"] in process_keys))
        # A chat switched to the terminal keeps its chat row and its PTY reuses the same session key: the session is
        # listed once, as the chat (the pinnable row; its panel only reads the log, it never starts the engine).
        chat_keys = {row["id"] for row in rows}
        rows.extend(row for row in processes if row["id"] not in chat_keys)
        return rows

    @staticmethod
    def _chat_row(session: dict, *, recent: bool) -> dict:
        refs = {"chat_session_key": session["session_key"]}
        if session.get("automation_run_id"):
            refs["run_id"] = session["automation_run_id"]
        return {
            "kind": "chat", "id": session["session_key"],
            "title": session.get("display_name") or session["agent_id"],
            "status": session["live_status"] or session["status"],
            "origin": "automation" if session["origin"] == "automation" else "manual",
            "agent_kind": "claude", "panel": "chat", "refs": refs, "card": None,
            "started_at": session["created_at"], "ended_at": None, "recent": recent,
        }

    async def _process_rows(self, workspace_key: str) -> list[dict]:
        """The live terminals (PTY) a person opened in this project, from memory. They are listed but not pinnable in
        phase 1 (`panel: null`, ADR-AUT-10): they open on their own screen."""
        if self._list_pty_processes is None:
            return []
        return [
            self._process_row(process) for process in await self._list_pty_processes()
            if self._scope_of(process["project_ref"]) == workspace_key
        ]

    @staticmethod
    def _process_row(process: dict) -> dict:
        return {
            "kind": "process", "id": process["session_key"],
            "title": process.get("display_name") or process.get("agent_id") or process["session_key"],
            "status": "running", "origin": "manual", "agent_kind": process.get("agent_kind") or "terminal",
            "panel": None, "refs": {"pty_session_key": process["session_key"]}, "card": None,
            "started_at": None, "ended_at": None,
        }

    # -- the grids of the monitor (contract C24) -------------------------------------------------------------------

    async def list_grids(self, source: str | None, workspace_key: str | None) -> dict:
        source, workspace_key = _layout_scope(source, workspace_key)
        rows = await self.store.list_layouts(source, workspace_key)
        return {
            "source": source, "workspace_key": workspace_key, "layouts": [_grid_out(row) for row in rows],
            "limits": {
                "max_layouts": MAX_LAYOUTS_PER_SCOPE, "max_panels": MAX_LAYOUT_PANELS,
                "max_terminal_panels": MAX_TERMINAL_PANELS, "max_name_length": MAX_LAYOUT_NAME_CHARS,
            },
        }

    async def create_grid(self, raw: object) -> dict:
        if isinstance(raw, dict) and raw.get("source") == "dashboard":
            return await self._create_dashboard_grid(raw)
        body = parse(GridCreateInput, raw)
        source, workspace_key = _layout_scope(body.source, body.workspace_key)
        name = validate_grid_name(body.name)
        with _layout_refusals():
            return _written(await self.store.create_layout(
                source, workspace_key, name, _checked_panels(body.panels), body.index,
            ))

    async def _create_dashboard_grid(self, raw: dict) -> dict:
        body = parse(DashboardGridCreateInput, raw)
        source, workspace_key = _layout_scope(body.source, body.workspace_key)
        name = validate_grid_name(body.name)
        panels = _checked_panels(body.panels, caps=False)
        if body.overflow:
            _check_overflow(len(panels))
        if not all(map(_is_panel_ref_value, body.removed_keys)):
            raise AutomationError("panel_invalid", "removed_keys takes panel keys", field="removed_keys")
        if body.kind == "waiting" and (body.auto or panels or body.removed_keys):
            raise AutomationError("validation_error", "a waiting widget holds no panels and no automatic entry", field="kind")
        pinned = {panel_key(panel) for panel in panels}
        grid = {
            "panels": panels, "auto_config": None,
            "removed_keys": [key for key in dict.fromkeys(body.removed_keys) if key not in pinned],
        }
        if body.auto:
            grid.update((await self._auto_change(grid, body.auto))(grid))
        with _layout_refusals():
            return _written(await self.store.create_layout(
                source, workspace_key, name, grid["panels"], body.index, kind=body.kind,
                auto_config=grid["auto_config"], removed_keys=grid["removed_keys"], capped=not body.overflow,
            ))

    async def _auto_change(self, layout: dict, auto: AutoInput | None) -> Callable[[dict], dict]:
        """The change of the automatic entry, ready to be applied to the grid inside the transaction of the write."""
        requested = auto.origins if auto else {}
        origins = requested if isinstance(requested, dict) else dict.fromkeys(requested)
        workspace_keys = auto.workspace_keys if auto else None
        # Before the open chats are read: one created meanwhile is on this side of the date, so it enters by itself.
        now = self._clock()
        items: dict[str, dashboard_grid.Item] = {}
        if any(since is None for since in origins.values()):
            items, _rows = await self._conversations([layout])
            active = await self.store.runs_with_status(*ACTIVE_RUN_STATUSES)
            items.update({run["id"]: _run_item({
                **run, "is_chat": run["automation_snapshot"].get("agent_kind") == "claude",
            }) for run in active})
            items.update(await self._grid_runs(layout))
        return lambda current: dashboard_grid.turn_on(current, items, origins, workspace_keys, now)

    async def update_grid(self, layout_id: str, raw: object) -> dict:
        """PATCH: the name of any grid, and the automatic entry of a chat grid of the Dashboard."""
        if not isinstance(raw, dict) or "auto" not in raw:
            return await self.rename_grid(layout_id, raw)
        _check_layout_id(layout_id)
        with _layout_refusals():
            layout = await self.store.get_layout(layout_id)
        if layout["source"] != "dashboard":
            parse(GridRenameInput, raw)  # `auto` is an unknown field there: always a refusal
        body = parse(DashboardGridPatchInput, raw)
        renamed = {"name": validate_grid_name(body.name)} if "name" in body.model_fields_set else {}
        if layout["kind"] != "chat_grid":
            raise AutomationError("validation_error", "a waiting widget has no automatic entry", field="auto")
        change = await self._auto_change(layout, body.auto)
        with _layout_refusals():
            return _written(await self.store.update_layout(layout_id, lambda current: {**change(current), **renamed}))

    async def rename_grid(self, layout_id: str, raw: object) -> dict:
        _check_layout_id(layout_id)
        name = validate_grid_name(parse(GridRenameInput, raw).name)
        with _layout_refusals():
            return _written(await self.store.rename_layout(layout_id, name))

    async def delete_grid(self, layout_id: str, revision: str | None) -> dict:
        _check_layout_id(layout_id)
        if not _REVISION.fullmatch(revision or ""):
            raise AutomationError("revision_invalid", "revision must be a whole number of 0 or more", field="revision")
        with _layout_refusals():
            return _written(await self.store.delete_layout(layout_id, int(revision)))

    async def pin_grid(self, layout_id: str, raw: object) -> dict:
        _check_layout_id(layout_id)
        try:
            layout = await self.store.get_layout(layout_id)
        except LayoutNotFound:
            layout = None  # the body is refused first, then the grid by the write
        dashboard = layout is not None and layout["source"] == "dashboard"
        # A grid that is gone may have been of the Dashboard: its body must get to the 404 of the write.
        body = parse(DashboardGridPinInput if dashboard or layout is None else GridPinInput, raw)
        if not body.panels:
            raise AutomationError("panel_invalid", "there is no panel to pin", field="panels")
        caps = not dashboard and layout is not None
        if dashboard and body.overflow:
            return await self._add_over_caps(layout, _checked_panels(body.panels, caps=False))
        with _layout_refusals():
            return _written(await self.store.pin_panels(layout_id, _checked_panels(body.panels, caps=caps)))

    async def _add_over_caps(self, layout: dict, panels: list[dict]) -> dict:
        items = await self._grid_items({**layout, "panels": [*layout["panels"], *panels]})
        now = self._clock()
        waiting: list[str] = []
        known = set(map(panel_key, layout["panels"]))

        def change(current: dict) -> dict:
            if current["kind"] == "waiting":
                raise LayoutPanelRefused
            changes = _within_bound(
                current, items, known, now, lambda grid: dashboard_grid.add_panels(grid, items, panels, now),
            )
            _, overflow = dashboard_grid.compute_grid({**current, **changes}, items, now)
            waiting.extend(key for key in dict.fromkeys(map(panel_key, panels)) if key in overflow)
            return changes

        with _layout_refusals():
            written = _written(await self.store.update_layout(layout["id"], change))
        return {**written, "waiting_keys": waiting}  # who was added and found no seat

    async def swap_grid(self, layout_id: str, raw: object) -> dict:
        """A panel that waits for a seat trades places with one on the screen, in one write. Dashboard only."""
        _check_layout_id(layout_id)
        body = parse(GridSwapInput, raw)
        if not (_is_panel_ref_value(body.incoming) and _is_panel_ref_value(body.outgoing)):
            raise AutomationError("panel_invalid", "in and out take panel keys", field="in")
        with _layout_refusals():
            layout = await self.store.get_layout(layout_id)
        if layout["source"] != "dashboard":
            raise AutomationError("layout_not_found", "grid not found")
        items = await self._grid_items(layout)
        now = self._clock()
        known = set(map(panel_key, layout["panels"]))

        def trade(grid: dict) -> dict:
            changes = dashboard_grid.swap(grid, items, body.incoming, body.outgoing, now)
            if changes is None:
                raise AutomationError("swap_unavailable", "these panels can no longer trade places")
            return changes

        def change(current: dict) -> dict:
            return _within_bound(current, items, known, now, trade)

        with _layout_refusals():
            return _written(await self.store.update_layout(layout_id, change))

    async def _grid_items(self, layout: dict) -> dict[str, dashboard_grid.Item]:
        """What one grid of the Dashboard may show, by panel key."""
        items, _rows = await self._conversations([layout])
        return {**items, **await self._grid_runs(layout)}

    async def unpin_grid(self, layout_id: str, raw: object) -> dict:
        _check_layout_id(layout_id)
        keys = parse(GridUnpinInput, raw).keys
        if not 1 <= len(keys) <= MAX_LAYOUT_PANELS or not all(map(_is_panel_ref_value, keys)):
            raise AutomationError("panel_invalid", f"keys takes 1 to {MAX_LAYOUT_PANELS} panel keys", field="keys")
        with _layout_refusals():
            return _written(await self.store.unpin_panels(layout_id, keys))

    async def move_grid(self, layout_id: str, raw: object) -> dict:
        _check_layout_id(layout_id)
        direction = parse(GridMoveInput, raw).direction
        with _layout_refusals():
            return _written(await self.store.move_layout(layout_id, direction))

    # The grids saved in the monitors the Dashboard replaced (card 435). Nothing moves without the person asking.

    async def saved_grids(self) -> dict:
        return _saved_out(await self.store.list_saved_grids())

    async def import_saved_grids(self, raw: object) -> dict:
        created, left, rows = await self.store.import_saved_grids(parse(SavedGridsInput, raw).ids)
        return {**_saved_out(left), "created": [_grid_out(row) for row in created], "layouts": [_grid_out(row) for row in rows]}

    async def discard_saved_grids(self, raw: object) -> dict:
        grids = parse(DiscardGridsInput, raw).grids
        return _saved_out(await self.store.discard_saved_grids({grid.id: grid.revision for grid in grids}))

    # The routes of phase 1 (C24.7), only for a tab opened before the update: the whole list, last writer wins.

    async def get_layout(self, layout_id: str) -> dict:
        _check_layout_id(layout_id)
        with _layout_refusals():
            return _grid_out(await self.store.get_layout(layout_id))

    async def put_layout(self, layout_id: str, raw: object) -> dict:
        _check_layout_id(layout_id)
        body = parse(LayoutInput, raw)
        with _layout_refusals():
            return _grid_out(await self.store.replace_layout_panels(layout_id, _checked_panels(body.panels)))


def _within_bound(
    layout: dict, items: dict[str, dashboard_grid.Item], known: set[str], now: float, write: Callable[[dict], dict],
) -> dict:
    """What `write` makes of a grid. Panels nobody can see never refuse it: over the bound, as many as needed leave."""
    changes = write(layout)
    excess = len(changes["panels"]) - MAX_OVERFLOW_PANELS
    if excess > 0:
        changes = write(dashboard_grid.without_unseen(layout, items, known, now, excess))
    _check_overflow(len(changes["panels"]))
    return changes


@contextlib.contextmanager
def _layout_refusals():
    """The refusals of the store about a grid, as errors of the contract."""
    try:
        yield
    except LayoutNotFound:
        raise AutomationError("layout_not_found", "grid not found") from None
    except LayoutConflict as exc:
        raise AutomationError(
            "layout_conflict", "the grid changed since it was read", layout=_grid_out(exc.current),
        ) from None
    except LastLayout:
        raise AutomationError("last_layout", "the last grid cannot be deleted") from None
    except TooManyLayouts:
        raise AutomationError("too_many_layouts", f"a source holds at most {MAX_LAYOUTS_PER_SCOPE} grids") from None
    except LayoutPanelRefused:
        raise AutomationError("panel_invalid", "this grid does not take these panels", field="panels") from None
    except LayoutPanelLimit as exc:
        detail = {
            "too_many_panels": f"a grid holds at most {MAX_LAYOUT_PANELS} panels",
            "too_many_terminal_panels": f"a grid holds at most {MAX_TERMINAL_PANELS} terminal panels",
        }[exc.code]
        raise AutomationError(exc.code, detail, field="panels") from None


def _is_default_layout_id(layout_id: str) -> bool:
    return layout_id == "automations" or _PROJECT_LAYOUT.fullmatch(layout_id) is not None


def _check_layout_id(layout_id: str) -> None:
    """Refuse an id no grid can have, before any query."""
    if not _is_default_layout_id(layout_id) and not _CREATED_LAYOUT.fullmatch(layout_id):
        raise AutomationError(
            "layout_id_invalid", "the layout id is 'automations', 'project:<workspace>' or 'g_<32 hex digits>'",
            field="layout_id",
        )


def _has_surrogate(value: str) -> bool:
    """JSON can carry a lone surrogate, which neither SQLite nor a UTF-8 response can hold."""
    return any(unicodedata.category(char) == "Cs" for char in value)


def _layout_scope(source: object, workspace_key: object) -> tuple[str, str | None]:
    """The scope of a list or of a new grid, with the same keys the id of a default grid accepts."""
    if source in ("automations", "dashboard") and workspace_key is None:
        return source, None
    if source == "project" and isinstance(workspace_key, str) and not _has_surrogate(workspace_key):
        layout_id = f"project:{workspace_key}"
        if _is_default_layout_id(layout_id):
            return default_layout_scope(layout_id)
    field = "workspace_key" if source in ("automations", "project", "dashboard") else "source"
    raise AutomationError(
        "layout_scope_invalid", "source is 'automations' or 'dashboard' alone, or 'project' with its workspace_key",
        field=field,
    )


def validate_grid_name(value: object) -> str:
    """The trimmed name: 1 to 24 code points, nothing invisible but the joiner of composed emoji (C24.6)."""
    name = value.strip() if isinstance(value, str) else ""
    if not 1 <= len(name) <= MAX_LAYOUT_NAME_CHARS or any(
        char in _NAME_REFUSED_CHARS or unicodedata.category(char) in _NAME_REFUSED_CATEGORIES for char in name
    ):
        raise AutomationError(
            "layout_name_invalid", f"a grid name has 1 to {MAX_LAYOUT_NAME_CHARS} visible characters", field="name",
        )
    return name


def _is_panel_ref_value(value: object) -> bool:
    return isinstance(value, str) and 1 <= len(value) <= MAX_PANEL_REF_CHARS and not any(
        unicodedata.category(char) in ("Cc", "Cs") for char in value
    )


def _check_panel_ref(kind: str, ref: dict) -> None:
    if kind == "process":
        if ref.keys() != {"pty_session_key"} or not _is_panel_ref_value(ref["pty_session_key"]):
            raise AutomationError("panel_invalid", "a process panel names one pty_session_key", field="panels")
        return
    if (not ref.keys() <= _PANEL_REF_KEYS or ("run_id" in ref) == ("chat_session_key" in ref)
            or not all(map(_is_panel_ref_value, ref.values()))):
        raise AutomationError(
            "panel_invalid", "a panel ref names exactly one run_id or chat_session_key", field="panels",
        )


def _checked_panels(inputs: list[PanelInput], *, caps: bool = True) -> list[dict]:
    """The panels of a body, in the order of contingency C123: the caps on what was sent, then the content of each
    `ref` (the shape was already checked by `parse`). `caps=False` is for the Dashboard, whose caps depend on which runs
    have ended: the store checks them."""
    panels = [panel.model_dump() for panel in inputs]
    if caps:
        check_panel_caps(panels)
    for panel in panels:
        _check_panel_ref(panel["kind"], panel["ref"])
    return panels


def _check_overflow(count: int) -> None:
    """The bound of the stored panels once the caps of the seats do not apply."""
    if count > MAX_OVERFLOW_PANELS:
        raise AutomationError("too_many_panels", f"a grid stores at most {MAX_OVERFLOW_PANELS} panels", field="panels")


def _saved_out(rows: list[dict]) -> dict:
    return {"grids": [
        {"id": row["id"], "name": row["name"], "source": row["source"], "workspace_key": row["workspace_key"],
         "panel_count": len(row["panels"]), "revision": row["revision"]} for row in rows
    ]}


def _grid_out(row: dict) -> dict:
    """The one public shape of a grid (C24.2); a grid of the Dashboard adds its widget kind and its automatic entry."""
    dashboard = {
        "kind": row["kind"], "auto": row["auto_config"], "removed_keys": row["removed_keys"],
    } if row["source"] == "dashboard" else {}
    return {
        "id": row["id"], "name": row["name"], "source": row["source"], "workspace_key": row["workspace_key"],
        "position": row["position"], "revision": row["revision"], "persisted": row["revision"] > 0,
        "panels": row["panels"], "updated_at": row["updated_at"], **dashboard,
    }


def _last_chat_key(attempts: list[dict]) -> str | None:
    """The conversation "Abrir chat" goes to: a newer attempt may not have opened one."""
    return next((a["chat_session_key"] for a in reversed(attempts) if a["chat_session_key"]), None)


def _run_item(run: dict) -> dashboard_grid.Item:
    active = run["status"] in ACTIVE_RUN_STATUSES
    return dashboard_grid.Item(
        run["id"], "chat" if run["is_chat"] else "terminal", {"run_id": run["id"]}, run["created_at"],
        ended_at=None if active else run["ended_at"], origin="automations", is_open=active,
    )


def _written(result: tuple[dict, list[dict]]) -> dict:
    """The answer of every write: the grid it touched and every grid of its scope."""
    layout, layouts = result
    return {"layout": _grid_out(layout), "layouts": [_grid_out(row) for row in layouts]}


def _variables_key(trigger_type: str, trigger: dict) -> str:
    """The key of `catalog.VARIABLES_BY_TRIGGER` for a stored trigger (decision T9)."""
    if trigger_type == "card_event":
        return trigger["event"]
    if trigger_type == "schedule":
        return "before_due" if trigger.get("kind") == "before_due" else "schedule"
    return "manual"


def _event_trigger(raw: Any) -> TriggerConfig:
    """`trigger_config` of a card event, with the refusal naming the field under `trigger_config` (as when it was a
    nested model of `AutomationInput`)."""
    try:
        return parse(TriggerConfig, raw)
    except AutomationError as exc:
        field = f"trigger_config.{exc.field}" if exc.field else "trigger_config"
        raise AutomationError(exc.code, exc.message, field=field) from None


def _unavailable_reason(executor, agent) -> str | None:
    """Why this agent cannot run now (a codex agent whose `cmd` is not node.exe + codex.js, a terminal agent that is
    not PowerShell), or None. Executors without the question (claude) are always available."""
    check = getattr(executor, "unavailable_reason", None)
    return check(agent) if check is not None else None
