"""`AutomationStore`: the four tables of the automations, in `sessions.db` next to the other stores (own connection,
WAL, `busy_timeout`, one lock for the writes: the same pattern as `ChatStore`). Every `CREATE ... IF NOT EXISTS` and
every column added by phase 2 only when missing: a second boot changes nothing (CA30, RNF08).

The path of the database is always given (ADR-AUT-18): no component of the automations opens a database of its own
or falls back to a default file. Every timestamp the store writes comes from the injected clock (contingency C36), so
the hourly limits and the grouping window read the same time the tests drive."""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import time
import uuid
from dataclasses import dataclass, field
from typing import Callable

import aiosqlite

from . import capabilities, instruction_checks
from .errors import GROUPED_SCHEDULE_FAILURES, AutomationError
from .models import (
    ACTIVE_RUN_STATUSES, DEFAULT_LAYOUT_NAME, ERROR_STATUSES, LIMIT_SKIP_KINDS, MAX_COMMAND_CHARS, MAX_LAYOUT_PANELS,
    MAX_LAYOUT_NAME_CHARS, MAX_LAYOUTS_PER_SCOPE, MAX_TERMINAL_PANELS, TRIAGE_STATUSES,
)

logger = logging.getLogger(__name__)

_SCHEMA = (
    """CREATE TABLE IF NOT EXISTS automations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        product TEXT NOT NULL DEFAULT 'board',
        trigger_type TEXT NOT NULL DEFAULT 'manual',
        trigger_config TEXT NOT NULL DEFAULT '{}',
        command TEXT NOT NULL,
        params TEXT NOT NULL DEFAULT '[]',
        agent_id TEXT NOT NULL,
        agent_kind TEXT NOT NULL,
        model TEXT,
        folder_ref TEXT NOT NULL,
        use_card_folder INTEGER NOT NULL DEFAULT 1,
        card_filter TEXT,
        permission_mode TEXT NOT NULL DEFAULT 'tool_list',
        allowed_tools TEXT NOT NULL DEFAULT '[]',
        approve_all_confirmed_at REAL,
        max_duration_seconds INTEGER NOT NULL,
        idle_end_seconds INTEGER,
        on_start TEXT NOT NULL DEFAULT '{}',
        on_finish TEXT NOT NULL DEFAULT '{}',
        retry_max INTEGER NOT NULL DEFAULT 6,
        max_concurrent_runs INTEGER,
        enabled INTEGER NOT NULL DEFAULT 1,
        next_fire_at REAL,
        fire_count INTEGER NOT NULL DEFAULT 0,
        last_fired_at REAL,
        deleted_at REAL,
        created_at REAL NOT NULL,
        updated_at REAL NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS automation_runs (
        id TEXT PRIMARY KEY,
        automation_id INTEGER NOT NULL,
        automation_name TEXT NOT NULL,
        automation_snapshot TEXT NOT NULL,
        status TEXT NOT NULL,
        trigger_source TEXT NOT NULL,
        trigger_event_id TEXT,
        dedupe_key TEXT,
        chain_depth INTEGER NOT NULL DEFAULT 0,
        parent_run_id TEXT,
        card_id INTEGER,
        project_ref TEXT NOT NULL,
        context TEXT NOT NULL DEFAULT '{}',
        attempt_count INTEGER NOT NULL DEFAULT 0,
        next_attempt_at REAL,
        warnings TEXT NOT NULL DEFAULT '[]',
        failure_kind TEXT,
        failure_detail TEXT,
        created_at REAL NOT NULL,
        queued_at REAL NOT NULL,
        started_at REAL,
        ended_at REAL,
        updated_at REAL NOT NULL,
        cancel_requested_at REAL
    )""",
    """CREATE UNIQUE INDEX IF NOT EXISTS ux_automation_runs_dedupe ON automation_runs(dedupe_key)
       WHERE dedupe_key IS NOT NULL""",
    "CREATE INDEX IF NOT EXISTS ix_automation_runs_status ON automation_runs(status, queued_at)",
    "CREATE INDEX IF NOT EXISTS ix_automation_runs_automation ON automation_runs(automation_id, created_at)",
    # Card 415: the "Runs" section of a card and `ver_card` read the runs of one card. `card_id` exists since phase 1.
    "CREATE INDEX IF NOT EXISTS ix_automation_runs_card ON automation_runs(card_id, created_at)",
    # The one scheduler (ADR-AUT-15): the next run due, among the queued and the waiting ones.
    "CREATE INDEX IF NOT EXISTS ix_automation_runs_wake ON automation_runs(status, next_attempt_at)",
    """CREATE TABLE IF NOT EXISTS automation_run_attempts (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        attempt_no INTEGER NOT NULL,
        agent_id TEXT NOT NULL,
        agent_kind TEXT NOT NULL,
        status TEXT NOT NULL,
        chat_session_key TEXT,
        pty_key TEXT,
        process_pid INTEGER,
        process_identity TEXT,
        codex_thread_id TEXT,
        prompt_sha256 TEXT,
        prompt_echo_ok INTEGER,
        exit_code INTEGER,
        error_kind TEXT,
        error_detail TEXT,
        api_error_status INTEGER,
        resets_at REAL,
        permission_denials TEXT NOT NULL DEFAULT '[]',
        output_tail TEXT,
        started_at REAL NOT NULL,
        ended_at REAL,
        UNIQUE(run_id, attempt_no)
    )""",
    """CREATE TABLE IF NOT EXISTS monitor_layouts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        source TEXT NOT NULL,
        workspace_key TEXT,
        panels TEXT NOT NULL DEFAULT '[]',
        position INTEGER NOT NULL DEFAULT 0,
        created_at REAL NOT NULL,
        updated_at REAL NOT NULL,
        kind TEXT NOT NULL DEFAULT 'chat_grid',
        auto_config TEXT,
        removed_keys TEXT NOT NULL DEFAULT '[]'
    )""",
    # `revision` (phase 4) is missing above on purpose: only `_migrate_layouts_phase4` creates it, on every database.
    "CREATE INDEX IF NOT EXISTS ix_monitor_layouts_scope ON monitor_layouts(source, workspace_key, position)",
    # Phase 3 (ADR-AUT-24): one active run without a card per time automation, so a recurrence never overlaps itself.
    # Only `trigger_source = 'schedule'`: "Run now" and the card runs never meet it. Its columns exist since phase 1.
    """CREATE UNIQUE INDEX IF NOT EXISTS ux_automation_runs_active_schedule ON automation_runs(automation_id)
       WHERE card_id IS NULL AND trigger_source = 'schedule' AND status IN ('queued','running','waiting_retry')""",
    # Phase 3 (ADR-AUT-25): the `before_due` occurrences that found the queue full, waiting for room. No text of a card.
    """CREATE TABLE IF NOT EXISTS automation_pending_occurrences (
        automation_id INTEGER NOT NULL,
        card_id INTEGER NOT NULL,
        occurrence_key TEXT NOT NULL,
        due_at REAL NOT NULL,
        due_date TEXT NOT NULL,
        created_at REAL NOT NULL,
        PRIMARY KEY (automation_id, card_id)
    )""",
    "CREATE INDEX IF NOT EXISTS ix_pending_due ON automation_pending_occurrences(automation_id, due_at)",
    # Phase 3 (ADR-AUT-22): settings of the automations; the only key is `timezone` (absent = detected).
    """CREATE TABLE IF NOT EXISTS automation_settings (
        key TEXT PRIMARY KEY,
        value TEXT,
        updated_at REAL NOT NULL
    )""",
)
# One active run per (automation, card): atomic, so two clicks never start two runs (RF17). Card 465 gave it a new name
# because it covers one more state; `_replace_active_pair_index` creates it and drops the old one.
_ACTIVE_PAIR_INDEX = "ux_automation_runs_active_pair_v2"
_OLD_ACTIVE_PAIR_INDEX = "ux_automation_runs_active_pair"
# No index on these columns goes into `_SCHEMA`: it runs before the migrations, on a database that may not have them
# yet (contingency C71).
_AUTOMATION_COLUMNS_PHASE3 = {
    "schedule_checked_at": "REAL",  # the watermark: occurrences up to this instant were already evaluated
    "schedule_zone": "TEXT",  # the IANA name `next_fire_at` was computed with (NULL for `interval`, C59)
}
_AUTOMATION_COLUMNS_CARD_FILTER = {"card_filter": "TEXT"}  # JSON {kind, keys}; NULL = no filter
_AUTOMATION_COLUMNS_CONCURRENCY = {"max_concurrent_runs": "INTEGER"}  # NULL = only the global limit
_AUTOMATION_COLUMNS_ON_START = {"on_start": "TEXT NOT NULL DEFAULT '{}'"}  # JSON {move_to_column}; {} = no step
# Card 411: the custom final step was removed and its text goes to the end of the instruction. When the result would
# not be a valid instruction, the text stays here: no save writes this column, so the owner never loses it.
_AUTOMATION_COLUMNS_REMOVED_STEP = {"on_finish_unmigrated": "TEXT"}
_REMOVED_STEP_SEPARATOR = "\n\nAo terminar:\n"  # product text: it becomes part of the user's instruction
# The schedule columns a save writes together with the automation (decision T3).
_SCHEDULE_COLUMNS = ("next_fire_at", "schedule_checked_at", "schedule_zone")

# Phase 2 columns of `automation_runs`, added only when missing (`PRAGMA table_info` + `ALTER TABLE ADD COLUMN`).
_RUN_COLUMNS_PHASE2 = {
    "trigger_detail": "TEXT NOT NULL DEFAULT '{}'",  # {event, from_column, to_column, field, cause_run_id}
    "repeat_count": "INTEGER NOT NULL DEFAULT 0",  # a grouped `skipped` row counts its repeats here
    "main_outcome": "TEXT",
    "on_finish_state": "TEXT",
    "attention_at": "REAL",
}
# The column the automation last left the card in; NULL = it has not moved it (the card is expected where the run fired).
_RUN_COLUMNS_CARD_MOVES = {"card_column": "TEXT"}
# The pause for answers: `answer_wait.py` owns the JSON of `wait_state` (ids and times, never text). `resume_priority_at`
# is the instant the last answer came: the run goes before every ordinary one. NULL = an ordinary run.
_RUN_COLUMNS_ANSWER_WAIT = {"wait_state": "TEXT", "resume_priority_at": "REAL"}
# Card 414: the user's decision about a finished run, created together with the backfill of the history, in one
# transaction. `triage` is NULL (not decided), 'done' or 'error'; `triaged_at` is NULL too when the backfill decided.
_TRIAGE_COLUMNS = {"triage": "TEXT", "triaged_at": "REAL"}
# The order of the tabs of finished runs: a run just triaged comes first in the tab it went to.
_HISTORY_SORT = "COALESCE(triaged_at, ended_at, created_at)"
# Its own migration (contingency C34): created together with the reset of the phase 1 retries, in one transaction.
_DEDUP_COLUMN = "dedup_discarded_count"

# Phase 4 (ADR-AUT-38): the grids get a revision and a readable name. A stored row has revision 0 only when the code of
# phase 3 wrote it: before the migration, or after it, when the server went back to that version for a while. The first
# step drops the empty rows its GET wrote when the screen was just opened (`name = id`, no panel): nothing the user made
# is in them, and a default grid deleted in phase 4 does not come back through them. `position` stays as it is: phase 3
# never wrote it, and the scope may already have other grids.
_LAYOUTS_NORMALIZE_STEPS = (
    "DELETE FROM monitor_layouts WHERE revision = 0 AND name = id AND panels = '[]'",
    f"UPDATE monitor_layouts SET name = '{DEFAULT_LAYOUT_NAME}' WHERE revision = 0 AND name = id",
    "UPDATE monitor_layouts SET revision = 1 WHERE revision = 0",
)
_LAYOUTS_PHASE4_STEPS = (
    "ALTER TABLE monitor_layouts ADD COLUMN revision INTEGER NOT NULL DEFAULT 0",
    *_LAYOUTS_NORMALIZE_STEPS,
)

# The grids of the Dashboard (scope `dashboard`): the widget kind, the rule of the automatic entry (NULL = a manual grid)
# and the panels the user took out, which never come back by themselves. The panels of an automatic grid are computed on
# every read (`dashboard_grid.py`), never stored. The other scopes keep the defaults. An older database gets them after
# the phase 4 migration, which must find the table exactly as phase 3 left it.
_LAYOUT_COLUMNS_DASHBOARD = {
    "kind": "TEXT NOT NULL DEFAULT 'chat_grid'",
    "auto_config": "TEXT",
    "removed_keys": "TEXT NOT NULL DEFAULT '[]'",
}
_LAYOUT_DASHBOARD_DEFAULTS = {"kind": "chat_grid", "auto_config": None, "removed_keys": []}
# How many ended runs of each panel kind one read of a grid considers, the newest ended first. Well above the 12 panels:
# it only bounds how many ended runs "Sem espaço" can list.
ENDED_RUNS_PER_KIND = 100

_JSON_COLUMNS = {
    "automations": ("trigger_config", "params", "allowed_tools", "on_start", "on_finish", "card_filter"),
    "automation_runs": ("automation_snapshot", "context", "warnings", "trigger_detail", "wait_state"),
    "automation_run_attempts": ("permission_denials", "process_identity"),
    "monitor_layouts": ("panels", "auto_config", "removed_keys"),
}
# Set on an automation row whose JSON columns could not be read: the names of those columns (absent otherwise).
UNREADABLE_KEY = "unreadable_columns"
_BOOLEAN_COLUMNS = ("use_card_folder", "enabled", "prompt_echo_ok")
_RUN_UPDATABLE = frozenset({
    "status", "attempt_count", "warnings", "failure_kind", "failure_detail", "started_at", "ended_at",
    "cancel_requested_at", "next_attempt_at", "queued_at", "repeat_count", "main_outcome", "on_finish_state",
    "attention_at", "automation_snapshot", "triage", "triaged_at", "card_column", "wait_state", "resume_priority_at",
})
_ATTEMPT_UPDATABLE = frozenset({
    "status", "chat_session_key", "pty_key", "process_pid", "process_identity", "codex_thread_id", "prompt_sha256",
    "prompt_echo_ok", "exit_code", "error_kind", "error_detail", "api_error_status", "resets_at",
    "permission_denials", "output_tail", "ended_at",
})
# What an automation's POST/PUT writes. The counters (`fire_count`, `last_fired_at`, `dedup_discarded_count`) are not
# here on purpose: a PUT never resets them (contingency C35).
_AUTOMATION_COLUMNS = (
    "name", "product", "trigger_type", "command", "params", "agent_id", "agent_kind", "model", "folder_ref",
    "use_card_folder", "card_filter", "permission_mode", "allowed_tools", "approve_all_confirmed_at",
    "max_duration_seconds",
    "idle_end_seconds", "enabled", "trigger_config", "on_start", "on_finish", "retry_max", "max_concurrent_runs",
)
# Columns a caller may leave out of `create_automation`: the table default applies ({}, {}, {}, 6, NULL, NULL).
_AUTOMATION_OPTIONAL = frozenset({
    "trigger_config", "on_start", "on_finish", "retry_max", "card_filter", "max_concurrent_runs",
})
# The fields `insert_run` takes besides the required ones, with their default.
_RUN_INSERT_OPTIONAL = {
    "trigger_event_id": None, "dedupe_key": None, "chain_depth": 0, "parent_run_id": None, "card_id": None,
    "next_attempt_at": None, "failure_kind": None, "failure_detail": None,
}
_INSERTABLE_RUN_STATUSES = ("queued", "failed", "skipped")
# How many run ids one `runs_by_ids` query binds (SQLite's default limit of host parameters is far above it).
_RUN_IDS_CHUNK = 500


@dataclass
class SchedulePassResult:
    """What `apply_schedule_pass` wrote: the runs inserted (`{id, status}`), the skipped rows (`{id, failure_kind,
    repeat}`), the refusals counted as a repeat on an open `failed` row (`{id, failure_kind}`, contract C25), the
    occurrences discarded by the pair rule, and whether the pass was stale (nothing written)."""

    inserted: list[dict] = field(default_factory=list)
    skipped: list[dict] = field(default_factory=list)
    repeated: list[dict] = field(default_factory=list)
    discarded: int = 0
    stale: bool = False


class ActivePairError(Exception):
    """The (automation, card) pair already has an active run."""


class DuplicateEventError(Exception):
    """A run with this `dedupe_key` exists: the same card event reached this automation twice."""


class LayoutNotFound(Exception):
    """No grid with this id, and the id is not the default grid of an empty scope."""


class LayoutConflict(Exception):
    """The grid changed since the caller read it; `current` is the stored one."""

    def __init__(self, current: dict):
        super().__init__("the grid changed")
        self.current = current


class LastLayout(Exception):
    """The only grid of a scope is never deleted."""


class TooManyLayouts(Exception):
    """The scope already has `MAX_LAYOUTS_PER_SCOPE` grids."""


class LayoutPanelLimit(Exception):
    """The panels do not fit in one grid; `code` is `too_many_panels` or `too_many_terminal_panels`."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class LayoutPanelRefused(Exception):
    """The grid does not take these panels: a `process` outside the Dashboard, or any panel on a `waiting` widget."""


def _takes_appended_text(row: aiosqlite.Row, command: str) -> bool:
    """Whether `command` (the instruction plus the text of the removed step) passes the checks a save of this
    automation runs on its instruction. A terminal script never takes it: the text would run as PowerShell."""
    caps = capabilities.CAPABILITIES.get(row["agent_kind"])
    if caps is None or caps.template_mode == "env" or len(command) > MAX_COMMAND_CHARS:
        return False
    try:
        params = json.loads(row["params"])
        instruction_checks.check_variable_syntax(command, {spec["name"] for spec in params})
        instruction_checks.check_trigger_variables(
            command, row["trigger_type"], json.loads(row["trigger_config"]), params, caps.template_mode,
        )
    except (AutomationError, ValueError, KeyError, TypeError, AttributeError):
        # A column that cannot be read (a row edited by hand) is a text that cannot be checked.
        return False
    return True


def check_panel_caps(panels: list[dict]) -> None:
    if len(panels) > MAX_LAYOUT_PANELS:
        raise LayoutPanelLimit("too_many_panels")
    if sum(panel["kind"] == "terminal" for panel in panels) > MAX_TERMINAL_PANELS:
        raise LayoutPanelLimit("too_many_terminal_panels")


def default_layout_scope(layout_id: str) -> tuple[str, str | None] | None:
    """The scope `(source, workspace_key)` whose default grid has this id, or None for the id of a created grid."""
    if layout_id == "automations":
        return "automations", None
    prefix, separator, workspace_key = layout_id.partition(":")
    return ("project", workspace_key) if prefix == "project" and separator else None


def _virtual_layout(source: str, workspace_key: str | None) -> dict:
    """The default grid of a scope nobody wrote to yet (ADR-AUT-39): shown, never stored."""
    return {
        "id": "automations" if source == "automations" else f"project:{workspace_key}", "name": DEFAULT_LAYOUT_NAME,
        "source": source, "workspace_key": workspace_key, "panels": [], "position": 0, "revision": 0,
        "created_at": None, "updated_at": None,
    }


def _imported_name(layout: dict) -> str:
    """The name of a saved grid in the Dashboard. Every monitor had its own default grid: it takes the name of its scope."""
    if layout["name"] != DEFAULT_LAYOUT_NAME:
        return layout["name"]
    return (layout["workspace_key"] or "Automações")[:MAX_LAYOUT_NAME_CHARS].strip() or layout["name"]


def panel_key(panel: dict) -> str | None:
    """The identity of a panel (the `panelKey` of the frontend)."""
    ref = panel["ref"]
    return ref.get("run_id") or ref.get("chat_session_key") or ref.get("pty_session_key")


def _check_panels_fit(layout: dict, panels: list[dict]) -> None:
    if layout.get("kind") == "waiting" or (
        layout["source"] != "dashboard" and any(panel["kind"] == "process" for panel in panels)
    ):
        raise LayoutPanelRefused


def _merge_panels(current: list[dict], added: list[dict]) -> list[dict]:
    """`current` followed by the panels of `added` it does not have yet, in their order."""
    merged, seen = list(current), {panel_key(panel) for panel in current}
    for panel in added:
        if panel_key(panel) not in seen:
            merged.append(panel)
            seen.add(panel_key(panel))
    return merged


def _marks(values: tuple) -> str:
    return ",".join("?" for _ in values)


def _full_automations(taken: dict[int, int]) -> str:
    """The query of the automations whose own limit `taken` (id -> slots in use) reaches, for its `(id, count)` pairs."""
    return f"SELECT id FROM automations WHERE {' OR '.join('(id = ? AND max_concurrent_runs <= ?)' for _ in taken)}"


def _view_clause(view: str) -> tuple[str, tuple]:
    """The predicate of one tab of the list of runs (card 414) and its parameters: every run is in exactly one. The
    triage decides when there is one; without it, a pending notice ("Me avisar") or a status of `TRIAGE_STATUSES` waits
    in `attention`, a failure is in `errors` and the rest is in `done`. `skipped` never waits."""
    active = f"status IN ({_marks(ACTIVE_RUN_STATUSES)})"
    if view == "active":
        return active, ACTIVE_RUN_STATUSES
    waits = f"((attention_at IS NOT NULL AND status != 'skipped') OR status IN ({_marks(TRIAGE_STATUSES)}))"
    failed = f"status IN ({_marks(ERROR_STATUSES)})"
    natural = (*TRIAGE_STATUSES, *ERROR_STATUSES)
    clause, params = {
        "attention": (f"triage IS NULL AND {waits}", TRIAGE_STATUSES),
        "errors": (f"(triage = 'error' OR (triage IS NULL AND NOT {waits} AND {failed}))", natural),
        "done": (f"(triage = 'done' OR (triage IS NULL AND NOT {waits} AND NOT {failed}))", natural),
    }[view]
    return f"NOT {active} AND {clause}", (*ACTIVE_RUN_STATUSES, *params)


def _row(table: str, row: aiosqlite.Row | None) -> dict | None:
    if row is None:
        return None
    data = dict(row)
    unreadable = []
    for name in _JSON_COLUMNS[table]:
        if name in data and isinstance(data[name], str):
            try:
                data[name] = json.loads(data[name])
            except ValueError:
                if table != "automations":
                    raise
                # A column of an automation that cannot be read (a row edited by hand) stops only that automation:
                # the scheduler leaves it alone, a run of it is refused and the list shows the problem, instead of
                # every read failing (carry-over 3 of the phase C review, QA-E1).
                data[name] = None
                unreadable.append(name)
    if unreadable:
        data[UNREADABLE_KEY] = tuple(unreadable)
    # ADR-AUT-30: "no folder saved" is '' in the NOT NULL column and None everywhere else. Only this store sees ''.
    if table == "automations" and data.get("folder_ref") == "":
        data["folder_ref"] = None
    for name in _BOOLEAN_COLUMNS:
        if name in data and data[name] is not None:
            data[name] = bool(data[name])
    return data


def _dump(value) -> str:
    return json.dumps(value, ensure_ascii=False)


class AutomationStore:
    def __init__(self, db_path: str, *, clock: Callable[[], float] = time.time):
        self.db_path = db_path
        self._clock = clock
        self._conn: aiosqlite.Connection | None = None
        self._tx_lock = asyncio.Lock()
        # How many conversations ended in this process: how `terminal_dates` knows that a list of terminals got old.
        self.ended_conversations = 0
        # Contingency C7 of card 465: without its index a paused run would not hold its pair, so no run pauses.
        self.answer_pause_ready = False

    async def initialize(self) -> None:
        self._conn = await aiosqlite.connect(self.db_path)
        self._conn.row_factory = aiosqlite.Row
        try:
            await self._conn.execute("PRAGMA journal_mode=WAL")
        except aiosqlite.OperationalError:
            pass
        await self._conn.execute("PRAGMA busy_timeout=5000")
        for statement in _SCHEMA:
            await self._conn.execute(statement)
        await self._conn.commit()
        await self._add_dedup_column_and_reset_phase1_retries()
        await self._add_missing_columns("automation_runs", _RUN_COLUMNS_PHASE2)
        await self._add_missing_columns("automation_runs", _RUN_COLUMNS_CARD_MOVES)
        await self._add_missing_columns("automation_runs", _RUN_COLUMNS_ANSWER_WAIT)
        await self._replace_active_pair_index()
        await self._add_triage_columns_and_backfill()  # after phase 2: the backfill reads `attention_at`
        await self._add_missing_columns("automations", _AUTOMATION_COLUMNS_PHASE3)
        await self._add_missing_columns("automations", _AUTOMATION_COLUMNS_CARD_FILTER)
        await self._add_missing_columns("automations", _AUTOMATION_COLUMNS_CONCURRENCY)
        await self._add_missing_columns("automations", _AUTOMATION_COLUMNS_ON_START)
        await self._add_missing_columns("automations", _AUTOMATION_COLUMNS_REMOVED_STEP)
        await self._move_custom_step_into_instruction()
        await self._migrate_layouts_phase4()
        await self._add_missing_columns("monitor_layouts", _LAYOUT_COLUMNS_DASHBOARD)
        await self._create_dashboard_terminals()

    async def _columns(self, table: str) -> set[str]:
        async with self._conn.execute(f"PRAGMA table_info({table})") as cursor:
            return {row[1] for row in await cursor.fetchall()}

    async def _add_missing_columns(self, table: str, columns: dict[str, str]) -> None:
        """Add each column the table lacks (the pattern of `chat/store.py`); a column already there is left alone."""
        existing = await self._columns(table)
        missing = {name: ddl for name, ddl in columns.items() if name not in existing}
        if not missing:
            return
        async with self._write():
            for name, ddl in missing.items():
                await self._conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}")

    async def _replace_active_pair_index(self) -> None:
        """Both steps or none. A database where the new index cannot exist (two active runs of one pair) keeps the old
        one and no run pauses: nothing of the user is deleted to make it fit."""
        rows = await self._query(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (?, ?)",
            (_ACTIVE_PAIR_INDEX, _OLD_ACTIVE_PAIR_INDEX),
        )
        if [row[0] for row in rows] != [_ACTIVE_PAIR_INDEX]:
            try:
                await self._swap_active_pair_index()
            except aiosqlite.IntegrityError:
                logger.exception("automations: the index of the active runs could not be replaced; no run will pause")
                return
        self.answer_pause_ready = True

    async def _swap_active_pair_index(self) -> None:
        states = ",".join(f"'{status}'" for status in ACTIVE_RUN_STATUSES)
        async with self._write():
            await self._conn.execute(
                f"CREATE UNIQUE INDEX IF NOT EXISTS {_ACTIVE_PAIR_INDEX} ON automation_runs(automation_id, card_id) "
                f"WHERE card_id IS NOT NULL AND status IN ({states})"
            )
            await self._conn.execute(f"DROP INDEX IF EXISTS {_OLD_ACTIVE_PAIR_INDEX}")

    async def _add_dedup_column_and_reset_phase1_retries(self) -> None:
        """Decision T1 with contingency C34: the automations of phase 1 never wrote `retry_max`, so the schema default
        (6) sits in every one of them; they keep the phase 1 meaning (no retry). The reset runs once, in the same
        transaction that creates `dedup_discarded_count`, triggered only by that column being missing: a crash between
        the two rolls both back and the next boot does it again; an automation created afterwards keeps its value."""
        if _DEDUP_COLUMN in await self._columns("automations"):
            return
        async with self._write():
            await self._conn.execute(f"ALTER TABLE automations ADD COLUMN {_DEDUP_COLUMN} INTEGER NOT NULL DEFAULT 0")
            await self._reset_phase1_retries()

    async def _reset_phase1_retries(self) -> None:
        await self._conn.execute("UPDATE automations SET retry_max = 0")

    async def _add_triage_columns_and_backfill(self) -> None:
        """Card 414: the columns of the triage and, in the same transaction, the history filed so the tab "Pedem atenção"
        starts empty. Triggered only by the missing column, so it runs once: a crash in between rolls all back."""
        if "triage" in await self._columns("automation_runs"):
            return
        async with self._write():
            for name, ddl in _TRIAGE_COLUMNS.items():
                await self._conn.execute(f"ALTER TABLE automation_runs ADD COLUMN {name} {ddl}")
            await self._backfill_triage()

    async def _backfill_triage(self) -> None:
        """Every run that would wait in `attention` is filed: a failure as an error, the others as done. `triaged_at`
        stays NULL (nobody decided, and "now" would move the whole history to the top of its tab)."""
        clause, params = _view_clause("attention")
        await self._conn.execute(
            f"UPDATE automation_runs SET triage = CASE WHEN status IN ({_marks(ERROR_STATUSES)}) THEN 'error' "
            f"ELSE 'done' END WHERE {clause}",
            (*ERROR_STATUSES, *params),
        )

    async def _move_custom_step_into_instruction(self) -> None:
        """Card 411, in one transaction: the `on_finish.custom` of each automation goes to the end of its instruction
        and the key leaves, so the next boot finds nothing to do. When the instruction would not be valid with it, the
        automation is turned off and the text is kept in `on_finish_unmigrated`. Only ids are logged. The snapshots of
        the runs are history and are never rewritten."""
        candidates = "SELECT * FROM automations WHERE on_finish LIKE '%\"custom\"%'"
        if not await self._query(candidates):
            return
        async with self._write():
            async with self._conn.execute(candidates) as cursor:
                rows = await cursor.fetchall()
            for row in rows:
                await self._move_custom_step(row)

    async def _move_custom_step(self, row: aiosqlite.Row) -> None:
        automation_id = row["id"]
        try:
            on_finish = json.loads(row["on_finish"])
        except ValueError:
            logger.warning("automation %s: its final steps cannot be read, left as they are", automation_id)
            return
        if not isinstance(on_finish, dict) or "custom" not in on_finish:
            return
        custom = on_finish.pop("custom")
        changes: dict = {"on_finish": _dump(on_finish)}
        if isinstance(custom, str) and custom.strip():
            command = f"{row['command']}{_REMOVED_STEP_SEPARATOR}{custom}"
            if _takes_appended_text(row, command):
                changes["command"] = command
                logger.info("automation %s (%s): the custom final step went into the instruction",
                            automation_id, row["agent_kind"])
                if custom.lstrip().startswith("/"):
                    logger.warning("automation %s: the moved step starts with '/' and is now plain text", automation_id)
            else:
                changes.update(on_finish_unmigrated=custom, enabled=0, next_fire_at=None)
                await self._drop_pending(automation_id)
                logger.warning("automation %s turned off: its instruction does not take the custom final step, "
                               "kept in on_finish_unmigrated", automation_id)
        assignments = ", ".join(f"{name} = ?" for name in changes)
        await self._conn.execute(
            f"UPDATE automations SET {assignments}, updated_at = MAX(?, updated_at + 0.000001) WHERE id = ?",
            (*changes.values(), self._clock(), automation_id),
        )

    async def _migrate_layouts_phase4(self) -> None:
        """All the steps or none: a failure rolls the column back and the next boot starts over. Once the column is
        there only the rows with revision 0 are normalized, whatever name the other grids have; without any, the boot
        writes nothing."""
        steps = _LAYOUTS_PHASE4_STEPS
        if "revision" in await self._columns("monitor_layouts"):
            if not await self._query("SELECT 1 FROM monitor_layouts WHERE revision = 0 LIMIT 1"):
                return
            steps = _LAYOUTS_NORMALIZE_STEPS
        async with self._write():
            for statement in steps:
                await self._conn.execute(statement)

    async def _create_dashboard_terminals(self) -> None:
        """The creation date of the manual terminals, which nothing else stores. Created together with the backfill, in
        one transaction: every conversation already known is old (0), so it never enters an automatic grid by itself.
        The tables read belong to `ConversationStore`; a store alone on its file does not have them."""
        if await self._table_exists("dashboard_terminals"):
            return
        known = [name for name in ("sessions", "session_was_chat") if await self._table_exists(name)]
        async with self._write():
            await self._conn.execute(
                "CREATE TABLE dashboard_terminals (session_key TEXT PRIMARY KEY, first_seen_at REAL NOT NULL)"
            )
            for name in known:
                await self._conn.execute(
                    f"INSERT OR IGNORE INTO dashboard_terminals (session_key, first_seen_at) SELECT session_key, 0 FROM {name}"
                )

    async def _table_exists(self, name: str) -> bool:
        return bool(await self._query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)))

    async def close(self) -> None:
        if self._conn:
            await self._conn.close()
            self._conn = None

    @contextlib.asynccontextmanager
    async def _write(self):
        """The lock and the transaction of one write; a failure (cancellation included) rolls it back, so the open
        transaction never holds SQLite's write lock against the other stores of the file."""
        async with self._tx_lock:
            try:
                # IMMEDIATE takes the write lock up front and waits for it (`busy_timeout`). A deferred transaction
                # that reads first and writes after fails at once with "database is locked" when another store of
                # the file commits in between (the chat writes events all the time).
                await self._conn.execute("BEGIN IMMEDIATE")
                yield
            except BaseException:
                await self._conn.rollback()
                raise
            await self._conn.commit()

    async def _query(self, query: str, params: tuple = ()) -> list[aiosqlite.Row]:
        """A read, under the same lock as the writes. The connection is shared by every task: a SELECT left open
        between two awaits keeps a read snapshot, and a write of another task that starts meanwhile fails at once
        with "database is locked" when another store of the file has committed after that snapshot."""
        async with self._tx_lock:
            async with self._conn.execute(query, params) as cursor:
                return await cursor.fetchall()

    async def _fetch(self, table: str, query: str, params: tuple = ()) -> list[dict]:
        return [_row(table, row) for row in await self._query(query, params)]

    async def _one(self, table: str, query: str, params: tuple = ()) -> dict | None:
        rows = await self._fetch(table, query, params)
        return rows[0] if rows else None

    # -- automations --------------------------------------------------------------------------------------

    @staticmethod
    def _automation_columns(values: dict, *, required: bool) -> dict:
        """The writable columns present in `values`, with every JSON column serialized (contingency C35)."""
        columns = {
            name: values[name] for name in _AUTOMATION_COLUMNS
            if name in values or (required and name not in _AUTOMATION_OPTIONAL)
        }
        for name in _JSON_COLUMNS["automations"]:
            if name in columns:
                columns[name] = _dump(columns[name])
        # ADR-AUT-30: the column is NOT NULL, so "no folder saved" (None) is stored as the sentinel ''.
        if "folder_ref" in columns and columns["folder_ref"] is None:
            columns["folder_ref"] = ""
        return columns

    @staticmethod
    def _schedule_assignments(schedule_state: dict | None) -> tuple[list[str], list]:
        """The `SET` of the schedule columns present in `schedule_state` (decision T3); a column left out keeps what is
        stored. The watermark never goes back (contingency C60): a clock that jumped back cannot reopen a window."""
        assignments, params = [], []
        for name in _SCHEDULE_COLUMNS:
            if schedule_state is None or name not in schedule_state:
                continue
            value = schedule_state[name]
            if name == "schedule_checked_at" and value is not None:
                assignments.append("schedule_checked_at = MAX(COALESCE(schedule_checked_at, ?), ?)")
                params.extend((value, value))
            else:
                assignments.append(f"{name} = ?")
                params.append(value)
        return assignments, params

    async def _drop_pending(self, automation_id: int) -> None:
        await self._conn.execute("DELETE FROM automation_pending_occurrences WHERE automation_id = ?", (automation_id,))

    async def create_automation(self, values: dict, schedule_state: dict | None = None) -> dict:
        """Insert an automation; `schedule_state` (`next_fire_at`, `schedule_checked_at`, `schedule_zone`) goes into
        the same row, so a time automation is never seen on without its schedule."""
        now = self._clock()
        columns = self._automation_columns(values, required=True)
        for name in _SCHEDULE_COLUMNS:
            if schedule_state is not None and name in schedule_state:
                columns[name] = schedule_state[name]
        columns["created_at"] = columns["updated_at"] = now
        names = ", ".join(columns)
        marks = ", ".join("?" for _ in columns)
        async with self._write():
            cursor = await self._conn.execute(
                f"INSERT INTO automations ({names}) VALUES ({marks})", tuple(columns.values())
            )
            automation_id = cursor.lastrowid
        return await self.get_automation(automation_id, include_deleted=True)

    async def get_automation(self, automation_id: int, include_deleted: bool = False) -> dict | None:
        query = "SELECT * FROM automations WHERE id = ?"
        if not include_deleted:
            query += " AND deleted_at IS NULL"
        return await self._one("automations", query, (automation_id,))

    async def list_automations(self) -> list[dict]:
        return await self._fetch("automations", "SELECT * FROM automations WHERE deleted_at IS NULL ORDER BY id")

    async def event_automations(self) -> list[dict]:
        """The automations a card event may fire: on, of the card_event trigger, not deleted."""
        return await self._fetch(
            "automations",
            "SELECT * FROM automations WHERE enabled = 1 AND trigger_type = 'card_event' AND deleted_at IS NULL "
            "ORDER BY id",
        )

    async def bump_dedup_discarded(self, automation_id: int) -> None:
        async with self._write():
            await self._conn.execute(
                f"UPDATE automations SET {_DEDUP_COLUMN} = {_DEDUP_COLUMN} + 1 WHERE id = ?", (automation_id,)
            )

    async def bump_fired(self, automation_id: int, at: float) -> None:
        async with self._write():
            await self._conn.execute(
                "UPDATE automations SET fire_count = fire_count + 1, last_fired_at = ? WHERE id = ?",
                (at, automation_id),
            )

    async def update_automation(
        self, automation_id: int, values: dict, schedule_state: dict | None = None,
    ) -> dict | None:
        """Update an automation and, in the same transaction (decision T3), its schedule: the columns of
        `schedule_state` and, with `drop_pending`, its pending occurrences. Without that, a pass of the scheduler read
        between two writes would see an automation just turned on with the watermark of days ago.

        `updated_at` always changes (contingency C53): `MAX(now, updated_at + 1 µs)`, so an edit in the same tick of
        a coarse clock (15.6 ms here) still differs from what the scheduler read, and its compare-and-set sees it."""
        columns = self._automation_columns(values, required=False)
        assignments = [f"{name} = ?" for name in columns]
        params = list(columns.values())
        schedule_assignments, schedule_params = self._schedule_assignments(schedule_state)
        assignments += [*schedule_assignments, "updated_at = MAX(?, updated_at + 0.000001)"]
        params += [*schedule_params, self._clock()]
        async with self._write():
            cursor = await self._conn.execute(
                f"UPDATE automations SET {', '.join(assignments)} WHERE id = ? AND deleted_at IS NULL",
                (*params, automation_id),
            )
            if cursor.rowcount and schedule_state and schedule_state.get("drop_pending"):
                await self._drop_pending(automation_id)
        return await self.get_automation(automation_id)

    async def set_schedule_state(
        self, automation_id: int, *, checked_at: float | None, next_fire_at: float | None, zone: str | None,
        drop_pending: bool,
    ) -> None:
        """The schedule of an automation alone (contract C16): the same SQL as a save, but machine state, so
        `updated_at` stays (the scheduler's compare-and-set looks for edits of the user). `checked_at=None` keeps the
        watermark."""
        state = {"next_fire_at": next_fire_at, "schedule_zone": zone}
        if checked_at is not None:
            state["schedule_checked_at"] = checked_at
        assignments, params = self._schedule_assignments(state)
        async with self._write():
            await self._conn.execute(
                f"UPDATE automations SET {', '.join(assignments)} WHERE id = ? AND deleted_at IS NULL",
                (*params, automation_id),
            )
            if drop_pending:
                await self._drop_pending(automation_id)

    async def delete_automation(self, automation_id: int) -> bool:
        """Remove it for good when it never ran; with history it is only marked (the runs keep their snapshot).
        Its pending occurrences go in the same transaction. False when it did not exist."""
        async with self._write():
            async with self._conn.execute(
                "SELECT 1 FROM automations WHERE id = ? AND deleted_at IS NULL", (automation_id,)
            ) as cursor:
                if await cursor.fetchone() is None:
                    return False
            async with self._conn.execute(
                "SELECT 1 FROM automation_runs WHERE automation_id = ? LIMIT 1", (automation_id,)
            ) as cursor:
                has_history = await cursor.fetchone() is not None
            if has_history:
                now = self._clock()
                await self._conn.execute(
                    "UPDATE automations SET deleted_at = ?, enabled = 0, updated_at = MAX(?, updated_at + 0.000001) "
                    "WHERE id = ?",
                    (now, now, automation_id),
                )
            else:
                await self._conn.execute("DELETE FROM automations WHERE id = ?", (automation_id,))
            await self._drop_pending(automation_id)
        return True

    # -- schedule (phase 3) -----------------------------------------------------------------------------------

    async def schedule_automations(self) -> list[dict]:
        """The automations the scheduler evaluates: on, of the schedule trigger, not deleted. A JSON column that cannot
        be read comes as None and is named in `UNREADABLE_KEY` (`_row`); the scheduler leaves that one alone."""
        return await self._fetch(
            "automations",
            "SELECT * FROM automations WHERE enabled = 1 AND trigger_type = 'schedule' AND deleted_at IS NULL "
            "ORDER BY id",
        )

    async def next_schedule_wake(self, after: float) -> float | None:
        """The earliest `next_fire_at` after `after` among the time automations that are on, else None. Only the future
        one, as `next_wake_at` (contingency C42): an overdue one is picked by the tick."""
        rows = await self._query(
            "SELECT MIN(next_fire_at) FROM automations WHERE enabled = 1 AND trigger_type = 'schedule' "
            "AND deleted_at IS NULL AND next_fire_at > ?",
            (after,),
        )
        return rows[0][0]

    async def pending_of(self, automation_id: int) -> list[dict]:
        """The pending occurrences of an automation, the oldest due first."""
        rows = await self._query(
            "SELECT * FROM automation_pending_occurrences WHERE automation_id = ? ORDER BY due_at, card_id",
            (automation_id,),
        )
        return [dict(row) for row in rows]

    async def count_pending(self) -> dict[int, int]:
        rows = await self._query(
            "SELECT automation_id, COUNT(*) AS n FROM automation_pending_occurrences GROUP BY automation_id"
        )
        return {row["automation_id"]: row["n"] for row in rows}

    async def last_schedule_runs(self) -> dict[int, dict]:
        """The most recent run of each automation that a time trigger made (`trigger_source = 'schedule'`): "Run now"
        never counts. Ties as in `last_runs`."""
        rows = await self._fetch(
            "automation_runs",
            "SELECT r.* FROM automation_runs r WHERE r.rowid = (SELECT rowid FROM automation_runs "
            "WHERE automation_id = r.automation_id AND trigger_source = 'schedule' "
            "ORDER BY created_at DESC, rowid DESC LIMIT 1)",
        )
        return {row["automation_id"]: row for row in rows}

    async def existing_dedupe_keys(self, keys) -> set[str]:
        """The keys among `keys` that a run already has (contingency C57: the scheduler skips them before any render or
        preflight). In chunks, under the limit of SQLite variables."""
        keys = list(dict.fromkeys(keys))
        found: set[str] = set()
        for start in range(0, len(keys), 500):
            chunk = keys[start:start + 500]
            marks = ",".join("?" for _ in chunk)
            rows = await self._query(f"SELECT dedupe_key FROM automation_runs WHERE dedupe_key IN ({marks})", tuple(chunk))
            found.update(row[0] for row in rows)
        return found

    async def has_active_schedule_run(self, automation_id: int) -> bool:
        """Whether a run of a time trigger without a card is still active (the overlap rule, ADR-AUT-24)."""
        rows = await self._query(
            "SELECT 1 FROM automation_runs WHERE automation_id = ? AND card_id IS NULL AND trigger_source = 'schedule' "
            "AND status IN ('queued','running','waiting_retry') LIMIT 1",
            (automation_id,),
        )
        return bool(rows)

    async def active_card_ids(self, automation_id: int) -> set[int]:
        """The cards that have an active run of this automation (the pair rule), whatever fired it."""
        rows = await self._query(
            "SELECT card_id FROM automation_runs WHERE automation_id = ? AND card_id IS NOT NULL "
            f"AND status IN ({_marks(ACTIVE_RUN_STATUSES)})",
            (automation_id, *ACTIVE_RUN_STATUSES),
        )
        return {row[0] for row in rows}

    async def apply_schedule_pass(
        self, automation_id: int, *, expected_updated_at: float, runs: list[dict], skipped: list[dict],
        pending_upserts: list[dict], pending_deletes: list[int], checked_at: float, next_fire_at: float | None,
        zone: str | None, discarded: int = 0, group_window_start: float,
    ) -> SchedulePassResult:
        """What one pass of the scheduler decided for one automation, in ONE transaction (contract C16, ADR-AUT-20): a
        crash anywhere rolls all of it back, and the logical key of each occurrence is the second barrier.

        - Stale first (contingency C54): the automation gone, off, deleted, of another trigger or edited since it was
          read (`updated_at` differs) makes the whole pass a no-op; the next pass evaluates it again.
        - `runs` (`queued` or `failed`): a key that already exists is ignored; a queued run without a card while a
          time run of the automation is active becomes a grouped `skipped previous_run_active`; a queued run of a card
          whose pair is active is discarded (`dedup_discarded_count`). An `IntegrityError` of the insert is the last
          barrier, caught around that insert only (C55): SQLite undoes the statement, the transaction goes on.
        - A `failed` run of a refusal in `GROUPED_SCHEDULE_FAILURES` (contract C25): while the last time run of the
          automation that is not `skipped` is a `failed` row of the same code written since the save the pass read
          (`expected_updated_at`), it only counts one more repeat there, and writes no key of its own.
        - `skipped`: grouped per (automation, card, reason) since `group_window_start`, the first row keeps its key.
        - The pending occurrences of "N days before the due date", the watermark (never back, C60), `next_fire_at`,
          `schedule_zone`, `fire_count` and `last_fired_at`. Never `updated_at`: it is the mark of the user's edits."""
        result = SchedulePassResult()
        now = self._clock()
        async with self._write():
            async with self._conn.execute(
                "SELECT updated_at, enabled, deleted_at, trigger_type FROM automations WHERE id = ?", (automation_id,),
            ) as cursor:
                current = await cursor.fetchone()
            if (
                current is None or not current[1] or current[2] is not None or current[3] != "schedule"
                or current[0] != expected_updated_at
            ):
                result.stale = True
                return result
            result.discarded = discarded
            overlap_skips: list[dict] = []
            for values in runs:
                outcome, run_id = await self._insert_schedule_run(
                    self._run_row(values, now), saved_at=expected_updated_at,
                )
                if outcome == "inserted":
                    result.inserted.append({"id": run_id, "status": values.get("status", "queued")})
                elif outcome == "repeated":
                    result.repeated.append({"id": run_id, "failure_kind": values["failure_kind"]})
                elif outcome == "discarded":
                    result.discarded += 1
                elif outcome == "overlap":
                    overlap_skips.append({**values, "status": "skipped", "failure_kind": "previous_run_active",
                                          "failure_detail": None, "next_attempt_at": None})
            for values in [*skipped, *overlap_skips]:
                key = values.get("dedupe_key")
                if key is not None and await self._key_exists(key):
                    continue
                row = self._run_row({**values, "status": "skipped"}, now)
                try:
                    run_id, repeat = await self._insert_skipped_locked(row, group_window_start)
                except aiosqlite.IntegrityError:  # the key landed in between: the occurrence was handled
                    continue
                result.skipped.append({"id": run_id, "failure_kind": values["failure_kind"], "repeat": repeat})
            # Deletes before upserts: a card whose old pending occurrence went (its due date changed) may get a new one
            # in the same pass.
            for card_id in pending_deletes:
                await self._conn.execute(
                    "DELETE FROM automation_pending_occurrences WHERE automation_id = ? AND card_id = ?",
                    (automation_id, card_id),
                )
            for pending in pending_upserts:
                await self._conn.execute(
                    "INSERT INTO automation_pending_occurrences "
                    "(automation_id, card_id, occurrence_key, due_at, due_date, created_at) VALUES (?, ?, ?, ?, ?, ?) "
                    "ON CONFLICT(automation_id, card_id) DO UPDATE SET occurrence_key = excluded.occurrence_key, "
                    "due_at = excluded.due_at, due_date = excluded.due_date",
                    (automation_id, pending["card_id"], pending["occurrence_key"], pending["due_at"],
                     pending["due_date"], now),
                )
            fired = len(result.inserted) + len(result.repeated)  # a repeat is a fire that was refused (CA25)
            await self._conn.execute(
                "UPDATE automations SET schedule_checked_at = MAX(COALESCE(schedule_checked_at, ?), ?), "
                "next_fire_at = ?, schedule_zone = ?, fire_count = fire_count + ?, "
                "last_fired_at = CASE WHEN ? > 0 THEN ? ELSE last_fired_at END, "
                f"{_DEDUP_COLUMN} = {_DEDUP_COLUMN} + ? WHERE id = ?",
                (checked_at, checked_at, next_fire_at, zone, fired, fired, checked_at, result.discarded, automation_id),
            )
        return result

    async def _key_exists(self, key: str) -> bool:
        async with self._conn.execute("SELECT 1 FROM automation_runs WHERE dedupe_key = ? LIMIT 1", (key,)) as cursor:
            return await cursor.fetchone() is not None

    async def _insert_schedule_run(self, row: dict, *, saved_at: float) -> tuple[str, str]:
        """One run of a pass, inside its transaction: `(outcome, run id)`. The outcome is "inserted", "repeated" (a
        grouped refusal counted on the open row, whose id comes back), "duplicate" (its key exists), "discarded" (the
        pair is active) or "overlap" (a time run without a card is active). The checks run first; the unique indexes
        are the last barrier, told apart by the columns SQLite names (decision T5)."""
        if row["dedupe_key"] is not None and await self._key_exists(row["dedupe_key"]):
            return "duplicate", row["id"]
        if row["status"] == "failed" and row["failure_kind"] in GROUPED_SCHEDULE_FAILURES:
            open_id = await self._open_grouped_failure(row, saved_at)
            if open_id is not None:
                # A1 = B: `ended_at` moves too, so a row refused every day stays in the 48 h window of the monitor.
                # Card 414: a repeat undoes the triage, so a failure already filed shows up again in its natural tab.
                await self._conn.execute(
                    "UPDATE automation_runs SET repeat_count = repeat_count + 1, updated_at = ?, ended_at = ?, "
                    "triage = NULL, triaged_at = NULL WHERE id = ?",
                    (row["updated_at"], row["updated_at"], open_id),
                )
                return "repeated", open_id
        if row["status"] == "queued":
            if row["card_id"] is None:
                async with self._conn.execute(
                    "SELECT 1 FROM automation_runs WHERE automation_id = ? AND card_id IS NULL "
                    "AND trigger_source = 'schedule' AND status IN ('queued','running','waiting_retry') LIMIT 1",
                    (row["automation_id"],),
                ) as cursor:
                    if await cursor.fetchone() is not None:
                        return "overlap", row["id"]
            else:
                async with self._conn.execute(
                    "SELECT 1 FROM automation_runs WHERE automation_id = ? AND card_id = ? "
                    f"AND status IN ({_marks(ACTIVE_RUN_STATUSES)}) LIMIT 1",
                    (row["automation_id"], row["card_id"], *ACTIVE_RUN_STATUSES),
                ) as cursor:
                    if await cursor.fetchone() is not None:
                        return "discarded", row["id"]
        try:
            await self._insert_row(row)
        except aiosqlite.IntegrityError as exc:
            message = str(exc)
            if "automation_runs.dedupe_key" in message:
                return "duplicate", row["id"]
            if "automation_runs.card_id" in message:
                return "discarded", row["id"]
            if "automation_runs.automation_id" in message:
                return "overlap", row["id"]
            raise
        return "inserted", row["id"]

    async def _open_grouped_failure(self, row: dict, saved_at: float) -> str | None:
        """The id of the row a grouped refusal counts on (contract C25): the latest time run of the automation that is
        not `skipped` (a skipped occurrence in between never opens a second failure), when it is a `failed` row of the
        same code written since the last save (`saved_at`, the `updated_at` the pass read). A run in between (it ran
        because the model came back) or a save starts a new row."""
        async with self._conn.execute(
            "SELECT id, status, failure_kind, created_at FROM automation_runs WHERE automation_id = ? "
            "AND trigger_source = 'schedule' AND status != 'skipped' ORDER BY created_at DESC, rowid DESC LIMIT 1",
            (row["automation_id"],),
        ) as cursor:
            latest = await cursor.fetchone()
        if latest is None or latest[1] != "failed" or latest[2] != row["failure_kind"] or latest[3] < saved_at:
            return None
        return latest[0]

    async def touch_schedule_watermarks(self, items: list[tuple[int, float, float | None]], now: float) -> None:
        """The watermark of every time automation a pass evaluated without writing anything else goes up to `now`, with
        its recomputed `next_fire_at` (decision T6), in one transaction. Each item is `(id, updated_at read,
        next_fire_at)`; an automation edited, turned off or deleted since the read is left alone (C54). Never
        `updated_at`."""
        if not items:
            return
        async with self._write():
            await self._conn.executemany(
                "UPDATE automations SET schedule_checked_at = MAX(COALESCE(schedule_checked_at, ?), ?), next_fire_at = ? "
                "WHERE id = ? AND updated_at = ? AND enabled = 1 AND deleted_at IS NULL AND trigger_type = 'schedule'",
                [(now, now, next_fire_at, automation_id, expected) for automation_id, expected, next_fire_at in items],
            )

    async def get_setting(self, key: str) -> str | None:
        rows = await self._query("SELECT value FROM automation_settings WHERE key = ?", (key,))
        return rows[0][0] if rows else None

    async def put_setting(self, key: str, value: str | None) -> None:
        """Store a setting; `None` removes it (the timezone goes back to the detected one)."""
        async with self._write():
            if value is None:
                await self._conn.execute("DELETE FROM automation_settings WHERE key = ?", (key,))
            else:
                await self._conn.execute(
                    "INSERT INTO automation_settings (key, value, updated_at) VALUES (?, ?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                    (key, value, self._clock()),
                )

    async def active_run_counts(self) -> dict[int, int]:
        return await self.run_counts(*ACTIVE_RUN_STATUSES)

    async def run_counts(self, *statuses: str) -> dict[int, int]:
        """Runs in these states, per automation."""
        marks = ",".join("?" for _ in statuses)
        rows = await self._query(
            f"SELECT automation_id, COUNT(*) AS n FROM automation_runs WHERE status IN ({marks}) GROUP BY automation_id",
            statuses,
        )
        return {row["automation_id"]: row["n"] for row in rows}

    async def count_with_status(self, *statuses: str) -> int:
        marks = ",".join("?" for _ in statuses)
        rows = await self._query(f"SELECT COUNT(*) FROM automation_runs WHERE status IN ({marks})", statuses)
        return rows[0][0]

    async def last_runs(self) -> dict[int, dict]:
        """The most recent run of each automation. Ties of the timestamp (an injected clock, a coarse one) go to the
        row inserted last (`rowid`), never to the random id."""
        rows = await self._fetch(
            "automation_runs",
            "SELECT r.* FROM automation_runs r WHERE r.rowid = (SELECT rowid FROM automation_runs "
            "WHERE automation_id = r.automation_id ORDER BY created_at DESC, rowid DESC LIMIT 1)",
        )
        return {row["automation_id"]: row for row in rows}

    async def last_runs_by_card(self, card_ids) -> dict[int, dict]:
        """The one run each card shows (card 424), across every automation; only the run's own `card_id` counts, never
        the parent of the card. An active run wins (`running > queued > any wait`); without one, the run that ended
        last, a missing end date ordered last. A grouped refusal (`repeat_count > 0`) moves its `ended_at` on every
        repeat, so it is placed by its creation. `skipped` never counts. The active runs are read first: a run that ends
        between the two reads is then still seen by one of them."""
        wanted = set(card_ids)
        if not wanted:
            return {}
        columns = ("card_id, id, automation_id, automation_name, status, created_at, started_at, ended_at, triage, "
                   "attention_at")
        active = await self._query(
            f"SELECT {columns} FROM automation_runs WHERE status IN ({_marks(ACTIVE_RUN_STATUSES)}) "
            "AND card_id IS NOT NULL "
            "ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, created_at DESC, rowid DESC",
            ACTIVE_RUN_STATUSES,
        )
        ended = await self._query(
            f"SELECT {columns} FROM (SELECT {columns}, ROW_NUMBER() OVER (PARTITION BY card_id ORDER BY "
            "CASE WHEN repeat_count > 0 THEN created_at ELSE ended_at END DESC, created_at DESC, rowid DESC) AS position "
            "FROM automation_runs WHERE card_id IN (SELECT value FROM json_each(?)) "
            f"AND status NOT IN ({_marks(ACTIVE_RUN_STATUSES)}) AND status != 'skipped') WHERE position = 1",
            (_dump(list(wanted)), *ACTIVE_RUN_STATUSES),
        )
        runs: dict[int, dict] = {}
        for row in active:
            if row["card_id"] in wanted:
                runs.setdefault(row["card_id"], dict(row))
        for row in ended:
            runs.setdefault(row["card_id"], dict(row))
        return runs

    # -- runs ------------------------------------------------------------------------------------------------

    def _run_row(self, values: dict, now: float) -> dict:
        status = values.get("status", "queued")
        if status not in _INSERTABLE_RUN_STATUSES:
            raise ValueError(f"a run is inserted queued, failed or skipped, not {status}")
        # Contract C19.6: the folder of a run is always a real key, never the sentinel of an automation without one.
        project_ref = values.get("project_ref")
        if not isinstance(project_ref, str) or not project_ref.strip():
            raise ValueError("a run needs a project_ref")
        row = {
            "id": values["id"], "automation_id": values["automation_id"], "automation_name": values["automation_name"],
            "automation_snapshot": _dump(values["automation_snapshot"]), "status": status,
            "trigger_source": values["trigger_source"], "project_ref": values["project_ref"],
            "context": _dump(values.get("context", {})), "trigger_detail": _dump(values.get("trigger_detail", {})),
            "created_at": now, "queued_at": now, "updated_at": now,
            # A run refused before it could run (a `failed` preflight of an event, a `skipped` limit) ends at once.
            "ended_at": None if status == "queued" else now,
        }
        row.update({name: values.get(name, default) for name, default in _RUN_INSERT_OPTIONAL.items()})
        return row

    async def _insert_row(self, row: dict) -> None:
        names = ", ".join(row)
        marks = ", ".join("?" for _ in row)
        await self._conn.execute(f"INSERT INTO automation_runs ({names}) VALUES ({marks})", tuple(row.values()))

    async def insert_run(self, values: dict) -> dict:
        """Insert a run (`queued` unless `values["status"]` says `failed` or `skipped`). `ActivePairError` when the
        (automation, card) pair already has an active one, `DuplicateEventError` when its `dedupe_key` exists."""
        row = self._run_row(values, self._clock())
        try:
            async with self._write():
                await self._insert_row(row)
        except aiosqlite.IntegrityError as exc:
            if "automation_runs.automation_id" in str(exc):
                raise ActivePairError(str(exc)) from None
            if "automation_runs.dedupe_key" in str(exc):
                raise DuplicateEventError(str(exc)) from None
            raise
        return await self.get_run(values["id"])

    async def insert_skipped(self, values: dict, group_window_start: float) -> dict:
        """A `skipped` run of a limit (ADR-AUT-14): when the same (automation, card, `failure_kind`) was already skipped
        since `group_window_start`, that row counts one more repeat instead of a new row, so a burst never grows the
        table without bound. Returns the row written."""
        row = self._run_row({**values, "status": "skipped"}, self._clock())
        async with self._write():
            run_id, _repeat = await self._insert_skipped_locked(row, group_window_start)
        return await self.get_run(run_id)

    async def _insert_skipped_locked(self, row: dict, group_window_start: float) -> tuple[str, bool]:
        """The body of `insert_skipped`, inside a write already open (decision T4: the scheduler's pass groups its
        skipped rows in its own transaction). `(run id, whether it only counted a repeat)`; the first row of a group
        keeps its `dedupe_key`, a repeat only adds to `repeat_count`."""
        async with self._conn.execute(
            "SELECT id FROM automation_runs WHERE automation_id = ? AND card_id IS ? AND status = 'skipped' "
            "AND failure_kind = ? AND created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
            (row["automation_id"], row["card_id"], row["failure_kind"], group_window_start),
        ) as cursor:
            found = await cursor.fetchone()
        if found is None:
            await self._insert_row(row)
            return row["id"], False
        await self._conn.execute(
            "UPDATE automation_runs SET repeat_count = repeat_count + 1, updated_at = ? WHERE id = ?",
            (row["updated_at"], found[0]),
        )
        return found[0], True

    async def has_dedupe_key(self, dedupe_key: str) -> bool:
        rows = await self._query("SELECT 1 FROM automation_runs WHERE dedupe_key = ? LIMIT 1", (dedupe_key,))
        return bool(rows)

    async def count_event_fires(self, automation_id: int, card_id: int, since: float) -> int:
        """Event fires of the pair since `since` (the hourly limit, counted from the table so it survives a restart):
        every `card_event` row, but the ones the limits themselves skipped and the ones whose card was already gone."""
        excluded = (*LIMIT_SKIP_KINDS, "card_gone")
        marks = ",".join("?" for _ in excluded)
        rows = await self._query(
            "SELECT COUNT(*) FROM automation_runs WHERE automation_id = ? AND card_id = ? "
            "AND trigger_source = 'card_event' AND created_at >= ? "
            f"AND NOT (status = 'skipped' AND failure_kind IN ({marks}))",
            (automation_id, card_id, since, *excluded),
        )
        return rows[0][0]

    async def count_automation_event_fires(self, automation_id: int, since: float) -> int:
        """Event fires of the automation since `since`, whatever the card: the same rows `count_event_fires` counts."""
        excluded = (*LIMIT_SKIP_KINDS, "card_gone")
        marks = ",".join("?" for _ in excluded)
        rows = await self._query(
            "SELECT COUNT(*) FROM automation_runs WHERE automation_id = ? "
            "AND trigger_source = 'card_event' AND created_at >= ? "
            f"AND NOT (status = 'skipped' AND failure_kind IN ({marks}))",
            (automation_id, since, *excluded),
        )
        return rows[0][0]

    async def count_backlog(self, automation_id: int) -> int:
        """Runs of the automation still waiting to run: `queued` and `waiting_retry` (the queue limit, RF07). A paused
        run and an answered one were admitted long ago: they never keep a new card out."""
        rows = await self._query(
            "SELECT COUNT(*) FROM automation_runs WHERE automation_id = ? AND status IN ('queued', 'waiting_retry') "
            "AND resume_priority_at IS NULL",
            (automation_id,),
        )
        return rows[0][0]

    async def next_wake_at(self, after: float) -> float | None:
        """The earliest `next_attempt_at` after `after` among the queued, waiting and answered runs, else None. Only the
        future one: an overdue run that could not start is woken by the end of a run or the tick (contingency C42)."""
        rows = await self._query(
            "SELECT MIN(next_attempt_at) FROM automation_runs "
            "WHERE status IN ('queued', 'waiting_retry', 'waiting_answers') AND next_attempt_at > ?",
            (after,),
        )
        return rows[0][0]

    async def promote_due_retries(self, now: float) -> int:
        """Every `waiting_retry` run that is due goes back to the queue (ADR-AUT-15). Its `queued_at` becomes the time
        it was due, so the FIFO of the queue serves the runs in the order they became due, not in the order they were
        first queued; `next_attempt_at` stays (already past, so `next_queued` takes it). One UPDATE: an action on a
        waiting run (cancel, retry now, switch agent) and this promotion never both win. The number promoted."""
        async with self._write():
            cursor = await self._conn.execute(
                "UPDATE automation_runs SET status = 'queued', queued_at = next_attempt_at, updated_at = ? "
                "WHERE status = 'waiting_retry' AND next_attempt_at <= ?",
                (self._clock(), now),
            )
            return cursor.rowcount

    async def paused_runs(self) -> list[dict]:
        """The runs waiting for the answers of their card, with only what a review of them reads."""
        return await self._fetch(
            "automation_runs",
            "SELECT id, automation_id, card_id, next_attempt_at, resume_priority_at, wait_state FROM automation_runs "
            "WHERE status = 'waiting_answers' ORDER BY rowid",
        )

    async def get_run(self, run_id: str) -> dict | None:
        return await self._one("automation_runs", "SELECT * FROM automation_runs WHERE id = ?", (run_id,))

    async def active_run_of_pair(self, automation_id: int, card_id: int) -> dict | None:
        marks = ",".join("?" for _ in ACTIVE_RUN_STATUSES)
        return await self._one(
            "automation_runs",
            f"SELECT * FROM automation_runs WHERE automation_id = ? AND card_id = ? AND status IN ({marks})",
            (automation_id, card_id, *ACTIVE_RUN_STATUSES),
        )

    async def list_runs(
        self, status: str | None = None, automation_id: int | None = None, limit: int = 50, before: float | None = None,
        *, view: str | None = None, before_id: str | None = None,
    ) -> list[dict]:
        """Newest first. The views of finished runs are ordered by `sort_at` (a column of their rows), the others by
        `created_at`. `before` is a value of that key; with `before_id`, the runs of the same instant that come after
        that id are included, so a tie on the edge of a page loses nothing."""
        history = view is not None and view != "active"
        key = _HISTORY_SORT if history else "created_at"
        columns = f"*, {key} AS sort_at" if history else "*"
        clauses, params = [], []
        if view is not None:
            clause, view_params = _view_clause(view)
            clauses.append(clause)
            params.extend(view_params)
        if status:
            clauses.append("status = ?")
            params.append(status)
        if automation_id is not None:
            clauses.append("automation_id = ?")
            params.append(automation_id)
        if before is not None and before_id is not None:
            clauses.append(f"({key} < ? OR ({key} = ? AND id < ?))")
            params.extend((before, before, before_id))
        elif before is not None:
            clauses.append(f"{key} < ?")
            params.append(before)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        return await self._fetch(
            "automation_runs",
            f"SELECT {columns} FROM automation_runs {where} ORDER BY {key} DESC, id DESC LIMIT ?", (*params, limit),
        )

    async def count_attention(self, cap: int) -> int:
        """How many runs wait in `attention`, counted up to `cap + 1` (above `cap` the exact number is not needed)."""
        clause, params = _view_clause("attention")
        rows = await self._query(
            f"SELECT COUNT(*) FROM (SELECT 1 FROM automation_runs WHERE {clause} LIMIT ?)", (*params, cap + 1),
        )
        return rows[0][0]

    async def set_triage(self, run_id: str, outcome: str) -> dict | None:
        """File a finished run as `done` or `error`; the run as it is afterwards, None when it does not exist. An active
        or a skipped run is left alone (its `triage` stays NULL: the caller tells). The same outcome again writes
        nothing. `attention_at` is never touched, so `clear_triage` gives the run back to the tab it came from."""
        now = self._clock()
        return await self._write_triage(
            run_id,
            "UPDATE automation_runs SET triage = ?, triaged_at = ?, updated_at = ? WHERE id = ? "
            f"AND status NOT IN ({_marks(ACTIVE_RUN_STATUSES)}) AND status != 'skipped' AND triage IS NOT ?",
            (outcome, now, now, run_id, *ACTIVE_RUN_STATUSES, outcome),
        )

    async def clear_triage(self, run_id: str) -> dict | None:
        """Undo the triage; without one nothing is written. The run as it is afterwards, None when it does not exist."""
        return await self._write_triage(
            run_id,
            "UPDATE automation_runs SET triage = NULL, triaged_at = NULL, updated_at = ? "
            "WHERE id = ? AND triage IS NOT NULL",
            (self._clock(), run_id),
        )

    async def _write_triage(self, run_id: str, statement: str, params: tuple) -> dict | None:
        """The write and the read of its result in one transaction. The read uses the connection itself: `get_run` takes
        the lock `_write` already holds."""
        async with self._write():
            await self._conn.execute(statement, params)
            async with self._conn.execute("SELECT * FROM automation_runs WHERE id = ?", (run_id,)) as cursor:
                return _row("automation_runs", await cursor.fetchone())

    async def runs_by_ids(self, run_ids: list[str]) -> dict[str, dict]:
        """`{id: {id, automation_id, status, created_at, ended_at}}` of the runs that exist (card 415: the retention of
        the automation chats). Read in chunks, so a database with thousands of legacy chats never builds one huge IN."""
        found: dict[str, dict] = {}
        unique = list(dict.fromkeys(run_id for run_id in run_ids if run_id))
        for start in range(0, len(unique), _RUN_IDS_CHUNK):
            chunk = unique[start:start + _RUN_IDS_CHUNK]
            marks = ",".join("?" for _ in chunk)
            rows = await self._query(
                f"SELECT id, automation_id, status, created_at, ended_at FROM automation_runs WHERE id IN ({marks})",
                tuple(chunk),
            )
            found.update({row["id"]: dict(row) for row in rows})
        return found

    async def list_card_runs(self, card_id: int, limit: int) -> list[dict]:
        """The runs of one card, newest first, the skipped ones included: the card says why a run did not go on."""
        return await self._fetch(
            "automation_runs",
            "SELECT * FROM automation_runs WHERE card_id = ? "
            "ORDER BY created_at DESC, rowid DESC LIMIT ?",
            (card_id, limit),
        )

    async def count_card_runs(self, card_id: int) -> int:
        rows = await self._query("SELECT COUNT(*) FROM automation_runs WHERE card_id = ?", (card_id,))
        return rows[0][0]

    async def runs_with_status(self, *statuses: str) -> list[dict]:
        marks = ",".join("?" for _ in statuses)
        return await self._fetch(
            "automation_runs",
            f"SELECT * FROM automation_runs WHERE status IN ({marks}) ORDER BY queued_at, rowid", tuple(statuses),
        )

    async def recent_and_active_runs(self, since: float) -> list[dict]:
        marks = ",".join("?" for _ in ACTIVE_RUN_STATUSES)
        return await self._fetch(
            "automation_runs",
            f"SELECT * FROM automation_runs WHERE status IN ({marks}) OR COALESCE(ended_at, created_at) >= ? "
            "ORDER BY created_at DESC, id DESC",
            (*ACTIVE_RUN_STATUSES, since),
        )

    async def next_queued(
        self, now: float | None = None, live_runs: dict[int, int] | None = None,
        reserved: dict[int, int] | None = None, free_slots: int | None = None,
    ) -> dict | None:
        """The next queued run that is due: no `next_attempt_at` (a manual run) or one that has passed (the 5 s
        wait of an event, ADR-AUT-14). First the answered runs, in the order their answers were complete, then the
        oldest queued. Equal times go in insertion order (`rowid`), never by the random id. `now` defaults to the
        store's clock.

        `live_runs` (automation id -> attempts alive now) leaves out the runs of an automation that reached its
        `max_concurrent_runs`, read from its row as it is now, so it never holds the queue of the others.

        `reserved` (automation id -> answered runs about to resume) keeps those slots from the ordinary runs of the same
        automation, both within its own limit and within the `free_slots` of everybody."""
        query = "SELECT * FROM automation_runs WHERE status = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)"
        params: list = [self._clock() if now is None else now]
        if live_runs:
            query += f" AND automation_id NOT IN ({_full_automations(live_runs)})"
            params += [value for pair in live_runs.items() for value in pair]
        if reserved:
            taken = {key: count + (live_runs or {}).get(key, 0) for key, count in reserved.items()}
            held = [key for key, count in reserved.items() if free_slots is not None and count >= free_slots]
            query += (
                f" AND (resume_priority_at IS NOT NULL OR (automation_id NOT IN ({_full_automations(taken)}) "
                f"AND automation_id NOT IN ({_marks(held)})))"
            )
            params += [*(value for pair in taken.items() for value in pair), *held]
        order = " ORDER BY resume_priority_at IS NULL, resume_priority_at, queued_at, rowid LIMIT 1"
        return await self._one("automation_runs", query + order, tuple(params))

    async def cardless_run_number(self, run_id: str) -> int:
        """The position of this run among the started runs without a card of its automation, itself included. Stable:
        `started_at` is written at the first opening and kept by retries, and runs are never deleted. 0 when the run
        has not started."""
        rows = await self._query(
            "SELECT COUNT(*) AS number FROM automation_runs AS other JOIN automation_runs AS run ON run.id = ? "
            "WHERE other.automation_id = run.automation_id AND other.card_id IS NULL "
            "AND (other.started_at < run.started_at "
            "OR (other.started_at = run.started_at AND other.rowid <= run.rowid))",
            (run_id,),
        )
        return rows[0]["number"]

    async def update_run(self, run_id: str, only_if: tuple[str, ...] | None = None, **fields) -> bool:
        """Update columns of a run (`only_if`: only while it is in one of these states, so a late event never
        rewrites a final state). True when a row changed."""
        unknown = set(fields) - _RUN_UPDATABLE
        if unknown:
            raise ValueError(f"cannot update automation_runs columns: {sorted(unknown)}")
        values = dict(fields)
        for name in ("warnings", "automation_snapshot", "wait_state"):
            if name in values:
                values[name] = _dump(values[name])
        values["updated_at"] = self._clock()
        assignments = ", ".join(f"{name} = ?" for name in values)
        query = f"UPDATE automation_runs SET {assignments} WHERE id = ?"
        params = [*values.values(), run_id]
        if only_if:
            query += f" AND status IN ({','.join('?' for _ in only_if)})"
            params.extend(only_if)
        async with self._write():
            cursor = await self._conn.execute(query, tuple(params))
            return cursor.rowcount > 0

    # -- attempts --------------------------------------------------------------------------------------------

    async def insert_attempt(self, run_id: str, attempt_no: int, agent_id: str, agent_kind: str) -> dict:
        attempt_id = uuid.uuid4().hex
        async with self._write():
            await self._conn.execute(
                "INSERT INTO automation_run_attempts (id, run_id, attempt_no, agent_id, agent_kind, status, started_at) "
                "VALUES (?, ?, ?, ?, ?, 'starting', ?)",
                (attempt_id, run_id, attempt_no, agent_id, agent_kind, self._clock()),
            )
        return await self.get_attempt(attempt_id)

    async def get_attempt(self, attempt_id: str) -> dict | None:
        return await self._one(
            "automation_run_attempts", "SELECT * FROM automation_run_attempts WHERE id = ?", (attempt_id,)
        )

    async def attempts_of(self, run_id: str) -> list[dict]:
        return await self._fetch(
            "automation_run_attempts",
            "SELECT * FROM automation_run_attempts WHERE run_id = ? ORDER BY attempt_no", (run_id,),
        )

    async def attempts_of_runs(self, run_ids: list[str]) -> dict[str, list[dict]]:
        if not run_ids:
            return {}
        marks = ",".join("?" for _ in run_ids)
        rows = await self._fetch(
            "automation_run_attempts",
            f"SELECT * FROM automation_run_attempts WHERE run_id IN ({marks}) ORDER BY run_id, attempt_no",
            tuple(run_ids),
        )
        grouped: dict[str, list[dict]] = {run_id: [] for run_id in run_ids}
        for row in rows:
            grouped[row["run_id"]].append(row)
        return grouped

    async def update_attempt(self, attempt_id: str, **fields) -> None:
        unknown = set(fields) - _ATTEMPT_UPDATABLE
        if unknown:
            raise ValueError(f"cannot update automation_run_attempts columns: {sorted(unknown)}")
        values = dict(fields)
        for name in ("permission_denials", "process_identity"):
            if name in values and values[name] is not None:
                values[name] = _dump(values[name])
        assignments = ", ".join(f"{name} = ?" for name in values)
        async with self._write():
            await self._conn.execute(
                f"UPDATE automation_run_attempts SET {assignments} WHERE id = ?", (*values.values(), attempt_id)
            )

    # -- monitor layouts (contract C24) ----------------------------------------------------------------------
    # Every write is one `_write()`: the read it decides on, the caps, the write and the list it returns see the same
    # state. Inside it only `_layout_rows_locked` reads: `_query` would wait forever for the lock the write holds.
    # `workspace_key IS ?` because the key of `automations` is NULL, which `=` never matches.

    _SCOPE_QUERY = (
        "SELECT * FROM monitor_layouts WHERE source = ? AND workspace_key IS ? ORDER BY position, created_at, id"
    )

    async def list_layouts(self, source: str, workspace_key: str | None) -> list[dict]:
        """The grids of a scope in their order; the virtual default grid when it has none (the Dashboard has no default
        grid: its list may be empty). Never writes."""
        rows = await self._fetch("monitor_layouts", self._SCOPE_QUERY, (source, workspace_key))
        if source == "dashboard":
            return rows
        return rows or [_virtual_layout(source, workspace_key)]

    async def get_layout(self, layout_id: str) -> dict:
        """One grid; the virtual one for the default id of an empty scope. Never writes."""
        scope = default_layout_scope(layout_id)
        if scope is None:
            rows = await self._fetch("monitor_layouts", "SELECT * FROM monitor_layouts WHERE id = ?", (layout_id,))
        else:
            rows = await self.list_layouts(*scope)
        found = next((row for row in rows if row["id"] == layout_id), None)
        if found is None:
            raise LayoutNotFound(layout_id)
        return found

    async def create_layout(
        self, source: str, workspace_key: str | None, name: str, panels: list[dict], index: int | None = None,
        *, kind: str = "chat_grid", auto_config: dict | None = None, removed_keys: list[str] | None = None,
        capped: bool = True,
    ) -> tuple[dict, list[dict]]:
        """Add a grid at `index` (at the end without it). In an empty scope the virtual default grid the user was
        seeing is stored first, so it does not vanish. The keyword fields are of the Dashboard only."""
        _check_panels_fit({"source": source}, panels)
        merged = _merge_panels([], panels)
        async with self._write():
            if capped:
                await self._check_caps_locked(source, merged)
            now = self._clock()
            rows = await self._layout_rows_locked(self._SCOPE_QUERY, (source, workspace_key))
            if not rows and source != "dashboard":
                rows = [await self._save_layout_locked(_virtual_layout(source, workspace_key), {}, now)]
            if len(rows) >= MAX_LAYOUTS_PER_SCOPE:
                raise TooManyLayouts
            position = len(rows) if index is None else min(index, len(rows))
            created = await self._save_layout_locked(
                {**_virtual_layout(source, workspace_key), "id": f"g_{uuid.uuid4().hex}", "position": position},
                {"name": name, "panels": merged, "kind": kind, "auto_config": auto_config,
                 "removed_keys": removed_keys or []}, now,
            )
            await self._renumber_layouts_locked([*rows[:position], created, *rows[position:]])
            return await self._layout_result_locked(created)

    async def rename_layout(self, layout_id: str, name: str) -> tuple[dict, list[dict]]:
        async with self._write():
            layout = await self._target_layout_locked(layout_id)
            if layout["name"] != name or not layout["revision"]:
                layout = await self._save_layout_locked(layout, {"name": name}, self._clock())
            return await self._layout_result_locked(layout)

    async def update_layout(self, layout_id: str, change: Callable[[dict], dict]) -> tuple[dict, list[dict]]:
        """Write what `change` answers for the grid as it is now (columns and their new values), as one revision;
        nothing when no value differs."""
        async with self._write():
            layout = await self._target_layout_locked(layout_id)
            changes = {name: value for name, value in change(layout).items() if layout[name] != value}
            if changes:
                layout = await self._save_layout_locked(layout, changes, self._clock())
            return await self._layout_result_locked(layout)

    async def pin_panels(self, layout_id: str, panels: list[dict]) -> tuple[dict, list[dict]]:
        """Append the panels the stored grid does not have yet; over a cap nothing is written. A pinned panel is no
        longer a removed one."""
        async with self._write():
            layout = await self._target_layout_locked(layout_id)
            _check_panels_fit(layout, panels)
            changes = {}
            merged = _merge_panels(layout["panels"], panels)
            if len(merged) > len(layout["panels"]):
                await self._check_caps_locked(layout["source"], merged)
                changes["panels"] = merged
            removed = layout.get("removed_keys") or []
            pinned = {panel_key(panel) for panel in panels}
            if pinned.intersection(removed):
                changes["removed_keys"] = [key for key in removed if key not in pinned]
            if changes:
                layout = await self._save_layout_locked(layout, changes, self._clock())
            return await self._layout_result_locked(layout)

    async def unpin_panels(self, layout_id: str, keys: list[str]) -> tuple[dict, list[dict]]:
        """Remove the panels with these identities; an unknown key is ignored. A chat grid of the Dashboard also
        remembers every key, stored or not: one taken out never comes back by itself, even if an origin is turned on
        later."""
        async with self._write():
            layout = await self._target_layout_locked(layout_id)
            _check_panels_fit(layout, [])
            changes = {}
            kept = [panel for panel in layout["panels"] if panel_key(panel) not in keys]
            if len(kept) < len(layout["panels"]):
                changes["panels"] = kept
            if layout["source"] == "dashboard" and layout["kind"] == "chat_grid":
                removed = list(dict.fromkeys([*layout["removed_keys"], *keys]))
                if len(removed) > len(layout["removed_keys"]):
                    changes["removed_keys"] = removed
            if changes:
                layout = await self._save_layout_locked(layout, changes, self._clock())
            return await self._layout_result_locked(layout)

    async def replace_layout_panels(self, layout_id: str, panels: list[dict]) -> dict:
        """The legacy PUT: the whole list, last writer wins. A repeated panel is stored once (contingency C124). A tab
        old enough to use it does not know the Dashboard, whose rules (`removed_keys`) it would bypass."""
        async with self._write():
            layout = await self._target_layout_locked(layout_id)
            if layout["source"] == "dashboard":
                raise LayoutNotFound(layout_id)
            _check_panels_fit(layout, panels)
            return await self._save_layout_locked(layout, {"panels": _merge_panels([], panels)}, self._clock())

    async def move_layout(self, layout_id: str, direction: str) -> tuple[dict, list[dict]]:
        """Swap with the neighbour in the stored order; at the edge nothing changes. The revision stays."""
        async with self._write():
            layout = await self._target_layout_locked(layout_id)
            rows = await self._layout_rows_locked(self._SCOPE_QUERY, (layout["source"], layout["workspace_key"]))
            if rows:  # none while the default grid is still virtual
                here = next(n for n, row in enumerate(rows) if row["id"] == layout_id)
                there = here - 1 if direction == "earlier" else here + 1
                if 0 <= there < len(rows):
                    rows[here], rows[there] = rows[there], rows[here]
                    await self._renumber_layouts_locked(rows)
            return await self._layout_result_locked(layout)

    async def delete_layout(self, layout_id: str, revision: int) -> tuple[dict, list[dict]]:
        """Delete the grid the caller saw (`revision`); returns it as it was stored and the grids that are left."""
        async with self._write():
            layout = await self._target_layout_locked(layout_id)
            # The virtual default grid is the only one of its scope. The same sign as `_save_layout_locked`: a stored row
            # may have revision 0 (a phase 3 server still running on the file wrote it), and it is not the last one.
            if layout["created_at"] is None:
                raise LastLayout
            if layout["revision"] != revision:
                raise LayoutConflict(layout)
            scope = (layout["source"], layout["workspace_key"])
            rows = await self._layout_rows_locked(self._SCOPE_QUERY, scope)
            if len(rows) == 1 and layout["source"] != "dashboard":
                raise LastLayout
            await self._conn.execute("DELETE FROM monitor_layouts WHERE id = ?", (layout_id,))
            await self._renumber_layouts_locked([row for row in rows if row["id"] != layout_id])
            return layout, await self._layout_rows_locked(self._SCOPE_QUERY, scope)

    # The grids of the monitors the Dashboard replaced (card 435): read, brought to the Dashboard or thrown away.
    _SAVED_GRIDS_QUERY = (
        "SELECT * FROM monitor_layouts WHERE source != 'dashboard' AND panels != '[]' "
        "ORDER BY source, workspace_key, position, created_at, id"
    )

    async def list_saved_grids(self) -> list[dict]:
        return await self._fetch("monitor_layouts", self._SAVED_GRIDS_QUERY, ())

    async def import_saved_grids(self, layout_ids: list[str]) -> tuple[list[dict], list[dict], list[dict]]:
        """Each of these grids becomes a manual grid at the end of the Dashboard, while there is room, and leaves its old
        place. Returns the new ones, the saved ones that are left and the grids of the Dashboard. A new id: the one of a
        default grid names its old scope (`default_layout_scope`)."""
        async with self._write():
            now = self._clock()
            saved = await self._layout_rows_locked(self._SAVED_GRIDS_QUERY, ())
            count = len(await self._layout_rows_locked(self._SCOPE_QUERY, ("dashboard", None)))
            asked = [row for row in saved if row["id"] in layout_ids][:max(0, MAX_LAYOUTS_PER_SCOPE - count)]
            created = []
            for position, row in enumerate(asked, start=count):
                created.append(await self._save_layout_locked(
                    {**_virtual_layout("dashboard", None), "id": f"g_{uuid.uuid4().hex}", "position": position},
                    {"name": _imported_name(row), "panels": row["panels"]}, now,
                ))
            await self._drop_saved_locked(asked)
            left = await self._layout_rows_locked(self._SAVED_GRIDS_QUERY, ())
            return created, left, await self._layout_rows_locked(self._SCOPE_QUERY, ("dashboard", None))

    async def discard_saved_grids(self, seen: dict[str, int]) -> list[dict]:
        """Delete these saved grids (id -> the revision the person saw); one that changed since then stays. Returns the
        ones that are left."""
        async with self._write():
            saved = await self._layout_rows_locked(self._SAVED_GRIDS_QUERY, ())
            await self._drop_saved_locked([row for row in saved if seen.get(row["id"]) == row["revision"]])
            return await self._layout_rows_locked(self._SAVED_GRIDS_QUERY, ())

    async def _drop_saved_locked(self, rows: list[dict]) -> None:
        for row in rows:
            await self._conn.execute("DELETE FROM monitor_layouts WHERE id = ?", (row["id"],))
        for scope in {(row["source"], row["workspace_key"]) for row in rows}:
            await self._renumber_layouts_locked(await self._layout_rows_locked(self._SCOPE_QUERY, scope))

    async def _check_caps_locked(self, source: str, panels: list[dict]) -> None:
        """The caps of the stored panels. In the Dashboard an ended run does not count: it gives its seat up when the
        grid is computed, so it never blocks a write and is never erased to make room."""
        if source == "dashboard":
            run_ids = [panel["ref"]["run_id"] for panel in panels if "run_id" in panel["ref"]]
            async with self._conn.execute(
                "SELECT id FROM automation_runs WHERE id IN (SELECT value FROM json_each(?)) "
                f"AND status NOT IN ({_marks(ACTIVE_RUN_STATUSES)})",
                (_dump(run_ids), *ACTIVE_RUN_STATUSES),
            ) as cursor:
                ended = {row["id"] for row in await cursor.fetchall()}
            panels = [panel for panel in panels if panel["ref"].get("run_id") not in ended]
        check_panel_caps(panels)

    async def _layout_rows_locked(self, query: str, params: tuple) -> list[dict]:
        """A read of `monitor_layouts` inside the open transaction."""
        async with self._conn.execute(query, params) as cursor:
            return [_row("monitor_layouts", row) for row in await cursor.fetchall()]

    async def _target_layout_locked(self, layout_id: str) -> dict:
        """The grid a write applies to: the stored one, or the virtual default grid while its scope is empty. A default
        grid deleted from a scope that still has others is gone: an old write never brings it back (C24.5)."""
        rows = await self._layout_rows_locked("SELECT * FROM monitor_layouts WHERE id = ?", (layout_id,))
        if rows:
            return rows[0]
        scope = default_layout_scope(layout_id)
        if scope is None or await self._layout_rows_locked(self._SCOPE_QUERY, scope):
            raise LayoutNotFound(layout_id)
        return _virtual_layout(*scope)

    async def _save_layout_locked(self, layout: dict, changes: dict, now: float) -> dict:
        """Store `layout` with `changes` (columns and values) and return it: one more revision, or a new row born with
        revision 1 and the changes already in it (contingency C126). Only the virtual grid has no `created_at`; a
        stored row may have revision 0, when a phase 3 server still running on the file wrote it."""
        saved = {**_LAYOUT_DASHBOARD_DEFAULTS, **layout, **changes, "revision": layout["revision"] + 1, "updated_at": now}
        auto_config = _dump(saved["auto_config"]) if saved["auto_config"] else None
        if layout["created_at"] is not None:
            await self._conn.execute(
                "UPDATE monitor_layouts SET name = ?, panels = ?, kind = ?, auto_config = ?, removed_keys = ?, "
                "revision = ?, updated_at = ? WHERE id = ?",
                (saved["name"], _dump(saved["panels"]), saved["kind"], auto_config, _dump(saved["removed_keys"]),
                 saved["revision"], now, saved["id"]),
            )
            return saved
        saved["created_at"] = now
        await self._conn.execute(
            "INSERT INTO monitor_layouts (id, name, source, workspace_key, panels, position, kind, auto_config, "
            "removed_keys, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (saved["id"], saved["name"], saved["source"], saved["workspace_key"], _dump(saved["panels"]),
             saved["position"], saved["kind"], auto_config, _dump(saved["removed_keys"]), saved["revision"], now, now),
        )
        return saved

    async def _renumber_layouts_locked(self, rows: list[dict]) -> None:
        """Store the order of `rows` as the dense positions `0..n-1`."""
        for position, row in enumerate(rows):
            if row["position"] != position:
                await self._conn.execute(
                    "UPDATE monitor_layouts SET position = ? WHERE id = ?", (position, row["id"])
                )

    async def _layout_result_locked(self, layout: dict) -> tuple[dict, list[dict]]:
        """What a write returns: the grid and every grid of its scope, as they are now."""
        rows = await self._layout_rows_locked(self._SCOPE_QUERY, (layout["source"], layout["workspace_key"]))
        if not rows:  # an unpin or a move that left the default grid virtual
            return layout, [layout]
        return next(row for row in rows if row["id"] == layout["id"]), rows

    # -- the automatic grids of the Dashboard ------------------------------------------------------------------

    async def dashboard_runs(self, since: float | None, removed: list[str], pinned: list[str]) -> list[dict]:
        """The runs one grid may show, only with what `dashboard_grid` needs: `{id, status, created_at, ended_at,
        is_chat}`. The pinned ones always; with `since` (the automations origin is on), also every active run created
        from then on and the newest ended ones (a run skipped before any attempt never showed, so it is not one of them). The removed are left out before that limit, and the order is the one
        the grid evicts by, so a run that has a seat is never cut. The limit is per panel kind: the terminals have a
        cap of their own, and a flood of them must not hide the chats that still fit."""
        active = _marks(ACTIVE_RUN_STATUSES)
        rows = await self._query(
            "WITH runs AS (SELECT id, status, created_at, COALESCE(ended_at, created_at) AS ended_at, "
            f"status IN ({active}) AS active, "
            "json_extract(automation_snapshot, '$.agent_kind') IS 'claude' AS is_chat, "
            "id IN (SELECT value FROM json_each(?)) AS pinned FROM automation_runs "
            "WHERE id IN (SELECT value FROM json_each(?)) OR (created_at >= ? AND (status != 'skipped' OR attempt_count > 0) "
            "AND id NOT IN (SELECT value FROM json_each(?)))), "
            "ranked AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY active, pinned, is_chat ORDER BY ended_at DESC, id DESC) "
            "AS place FROM runs) "
            "SELECT id, status, created_at, ended_at, is_chat FROM ranked WHERE active OR pinned OR place <= ?",
            # Without `since` the comparison with NULL is never true: only the pinned runs are left.
            (*ACTIVE_RUN_STATUSES, _dump(pinned), _dump(pinned), since, _dump(removed), ENDED_RUNS_PER_KIND),
        )
        return [dict(row) for row in rows]

    async def full_runs(self, run_ids: list[str]) -> list[dict]:
        """The runs with these ids, newest first."""
        return await self._fetch(
            "automation_runs",
            "SELECT * FROM automation_runs WHERE id IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC, id DESC",
            (_dump(run_ids),),
        )

    async def note_terminal(self, session_key: str) -> None:
        """A manual terminal was opened: its first instant is stored once and never overwritten."""
        await self.terminal_dates([session_key])

    async def noted_terminals(self, session_keys: list[str]) -> dict[str, float]:
        """`{session_key: first_seen_at}` of the keys that have a date. Never writes."""
        if not session_keys:
            return {}
        rows = await self._query(
            "SELECT session_key, first_seen_at FROM dashboard_terminals WHERE session_key IN (SELECT value FROM json_each(?))",
            (_dump(session_keys),),
        )
        return {row["session_key"]: row["first_seen_at"] for row in rows}

    async def terminal_dates(self, session_keys: list[str], ended_before: int | None = None) -> dict[str, float]:
        """`{session_key: first_seen_at}` of live terminals. One nobody noted yet is stored as seen now; when all are
        known, the usual case, nothing is written. `ended_before` is `ended_conversations` as it was before the caller
        listed the terminals: if one ended since, the list may name a dead one and nothing is stored (the next read
        does it), or its date would pass on to a new terminal with the same key."""
        dates = await self.noted_terminals(session_keys)
        missing = [key for key in session_keys if key not in dates]
        if missing:
            now = self._clock()
            async with self._write():
                if ended_before in (None, self.ended_conversations):
                    await self._conn.executemany(
                        "INSERT OR IGNORE INTO dashboard_terminals (session_key, first_seen_at) VALUES (?, ?)",
                        [(key, now) for key in missing],
                    )
            dates.update(dict.fromkeys(missing, now))
        return dates

    async def forget_conversation(self, session_key: str) -> None:
        """A conversation was really ended: the Dashboard forgets its key, since the V2 reuses `project::agent` and a new
        chat there must not be born removed. No revision: it is not an edit of the user. Never called because a key is
        absent from a list: after a restart every terminal is, and the removed ones would come back."""
        async with self._write():
            self.ended_conversations += 1
            await self._conn.execute("DELETE FROM dashboard_terminals WHERE session_key = ?", (session_key,))
            for layout in await self._layout_rows_locked(self._SCOPE_QUERY, ("dashboard", None)):
                panels = [panel for panel in layout["panels"] if panel_key(panel) != session_key]
                removed = [key for key in layout["removed_keys"] if key != session_key]
                if panels != layout["panels"] or removed != layout["removed_keys"]:
                    await self._conn.execute(
                        "UPDATE monitor_layouts SET panels = ?, removed_keys = ? WHERE id = ?",
                        (_dump(panels), _dump(removed), layout["id"]),
                    )
