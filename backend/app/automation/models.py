"""The shapes of the automation domain: the input of the API (ranges of contract C4), the states of a run and of
an attempt, and what a trigger hands the runner."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from .errors import AutomationError
# The time triggers (phase 3): their config and limits live with their pure rules, re-exported here with the shapes of
# the API. `schedule_rules` never imports this module (no cycle).
from .schedule_rules import (  # noqa: F401  (re-exported)
    SCHEDULE_DAYS_BEFORE, SCHEDULE_DEFAULT_AT, SCHEDULE_INTERVAL_MINUTES, SCHEDULE_KINDS, SCHEDULE_MISSED_WINDOW_SECONDS,
    SCHEDULE_PASS_GAP_SECONDS, SCHEDULE_PENDING_MAX, SCHEDULE_PREVIEW_COUNT, WALL_KINDS, ScheduleConfig,
)

RUN_STATUSES = (
    "queued", "running", "waiting_retry", "waiting_answers", "succeeded", "succeeded_with_warnings", "failed", "skipped",
    "interrupted", "cancelled",
)
# `waiting_answers` (card 465): the work paused because its card has questions without an answer. No slot, no deadline.
ACTIVE_RUN_STATUSES = ("queued", "running", "waiting_retry", "waiting_answers")
# Card 414: the tabs of the list of runs. A run is in exactly one of them; `store._view_clause` is the one predicate and
# `runStates.js` mirrors it (both are tested with `runViewCases.json`).
RUN_VIEWS = ("active", "attention", "errors", "done")
TRIAGE_STATUSES = ("succeeded_with_warnings",)  # these wait for the user's decision even without a pending notice
ERROR_STATUSES = ("failed", "interrupted")  # these go straight to `errors`, unless a notice is pending
ATTEMPT_STATUSES = (
    "starting", "running", "succeeded", "succeeded_with_warnings", "failed", "cancelled", "interrupted", "abandoned",
)
PARAM_NAME_PATTERN = r"^[a-z][a-z0-9_]{0,31}$"
MAX_PARAMS = 10
MAX_COMMAND_CHARS = 20_000
MAX_NAME_CHARS = 80
MAX_PARAM_VALUE_CHARS = 2_000  # finding G of the phase 1 security review

# The limits of an event trigger (ADR-AUT-14, decision 1 = B of the gate).
EVENT_DELAY_SECONDS = 5.0  # a fired run waits this long, then the card is checked again before anything opens
CHAIN_MAX_DEPTH = 3  # `chain_depth` is stored from 0: a run at depth 3 would be the 4th automation of a chain
CHAIN_MAX_FIRES_PER_HOUR = 3  # per (automation, card), every event fire ("Run now" never counts)
AUTOMATION_MAX_FIRES_PER_HOUR = 20  # per automation whatever the card: stops a loop that makes a new card each run
EVENT_QUEUE_MAX = 20  # `queued` + `waiting_retry` per automation
CHAIN_WINDOW_SECONDS = 3600.0
LIMIT_SKIP_KINDS = ("chain_depth_exceeded", "chain_rate_limited", "automation_rate_limited", "queue_full")
RETRY_MAX_LIMITS = (0, 20, 6)  # (min, max, default)

# The grids of the monitor (phase 4, contract C24). A scope is one source of rows: `automations` or one workspace.
MAX_LAYOUTS_PER_SCOPE = 8
MAX_LAYOUT_PANELS = 12
MAX_TERMINAL_PANELS = 6
MAX_OVERFLOW_PANELS = 48  # stored panels of a grid of the Dashboard, the tray included
MAX_LAYOUT_NAME_CHARS = 24  # code points
DEFAULT_LAYOUT_NAME = "Grade 1"  # product text: the name of the default grid until the user renames it

TRIGGER_EVENTS = ("created", "moved", "entered_column", "left_column", "field_changed")


class ParamInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(pattern=PARAM_NAME_PATTERN)
    type: Literal["text", "column", "project"]
    label: str = Field(min_length=1, max_length=80)
    # The stored value: what an event run uses (nobody types it) and what "Run now" starts from.
    value: str | None = Field(default=None, max_length=MAX_PARAM_VALUE_CHARS)


class TriggerConfig(BaseModel):
    """`automations.trigger_config` (contract C9). `event` and `field` are plain text here on purpose: the service
    names the refusal (`trigger_config_invalid`, `field_not_allowed`, `column_not_found`), not a generic error."""

    model_config = ConfigDict(extra="forbid")

    event: str = Field(max_length=40)
    column: str | None = Field(default=None, max_length=80)
    field: str | None = Field(default=None, max_length=40)


class OnStartInput(BaseModel):
    """`automations.on_start`: where the card goes once the work has begun. `{}` is no step."""

    model_config = ConfigDict(extra="forbid")

    move_to_column: str | None = Field(default=None, max_length=80)


class MoveByQuestionsInput(BaseModel):
    """Where the card of a successful run goes: `open` when it has a question without an answer, `none` when it has
    none. A destination left out does not move the card."""

    model_config = ConfigDict(extra="forbid")

    open: str | None = Field(default=None, max_length=80)
    none: str | None = Field(default=None, max_length=80)


class OnFinishInput(BaseModel):
    """`automations.on_finish` (contract C12). `{}` is no step. `move_to_column` ("always the same column") and
    `move_by_questions` exclude each other; `move_on_failure` goes with either. With `pause_on_questions` a run never
    ends with an open question, so it excludes `move_by_questions.open`."""

    model_config = ConfigDict(extra="forbid")

    notify: bool = False
    move_to_column: str | None = Field(default=None, max_length=80)
    move_by_questions: MoveByQuestionsInput | None = None
    move_on_failure: str | None = Field(default=None, max_length=80)
    pause_on_questions: bool = False

    @field_validator("move_by_questions")
    @classmethod
    def _without_destinations_is_absent(cls, value: MoveByQuestionsInput | None) -> MoveByQuestionsInput | None:
        return None if value is None or (value.open is None and value.none is None) else value


def _lstrip_command(value: str) -> str:
    """A blank before the `/` would hide a slash command from every check, so the command is stored without it."""
    return value.lstrip()


MAX_CARD_FILTER_KEYS = 200


class CardFilterInput(BaseModel):
    """Which cards of the Board fire an automation that runs in the card's folder: the cards of whole workspaces, or of
    the exact folders (project keys) picked."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["workspaces", "folders"]
    keys: list[Annotated[str, Field(min_length=1, max_length=512)]] = Field(max_length=MAX_CARD_FILTER_KEYS)


class AutomationInput(BaseModel):
    """What POST and PUT take. Ranges that depend on the agent (the time limit, the tool list) are checked by the
    service against the capabilities of the chosen agent."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=MAX_NAME_CHARS)
    product: Literal["board"] = "board"
    trigger_type: Literal["manual", "card_event", "schedule"] = "manual"
    command: str = Field(min_length=1, max_length=MAX_COMMAND_CHARS)
    params: list[ParamInput] = Field(default_factory=list, max_length=MAX_PARAMS)
    agent_id: str = Field(min_length=1, max_length=200)
    # Optional since lot 3.5 (contract C19.2): with "the card's folder" and a trigger that carries a card, None is "no
    # folder saved"; the service says when one is required (`folder_required`).
    folder_ref: str | None = Field(default=None, max_length=512)
    use_card_folder: bool = True
    # Only with "the card's folder" and a trigger that fires by itself. On a PUT, left out keeps what is stored.
    card_filter: CardFilterInput | None = None
    permission_mode: Literal["tool_list", "approve_all"] = "tool_list"
    allowed_tools: list[str] = Field(default_factory=list, max_length=200)
    approve_all_confirmed: bool = False
    model: str | None = Field(default=None, max_length=200)
    max_duration_seconds: int | None = None
    idle_end_seconds: int | None = None
    enabled: bool = True
    # Required by `card_event` (`TriggerConfig`) and `schedule` (`ScheduleConfig`), ignored by `manual`. Any JSON here:
    # the service parses it by `trigger_type` (decision T8), so every refusal carries the code of its trigger
    # (`schedule_invalid` for a schedule that is not an object, not a generic `validation_error`).
    trigger_config: Any = None
    # On a PUT, left out keeps what is stored; `{}` clears it.
    on_start: OnStartInput = Field(default_factory=OnStartInput)
    on_finish: OnFinishInput = Field(default_factory=OnFinishInput)
    retry_max: int = RETRY_MAX_LIMITS[2]  # the range is checked by the service (`retry_max_out_of_range`)
    # None = no limit of its own. The range (1..the global limit) is checked by the service.
    max_concurrent_runs: int | None = None

    @field_validator("name")
    @classmethod
    def _strip_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("the name is empty")
        return value

    @field_validator("command")
    @classmethod
    def _strip_command(cls, value: str) -> str:
        value = _lstrip_command(value)
        if not value.strip():
            raise ValueError("the command is empty")
        return value

    @field_validator("folder_ref")
    @classmethod
    def _blank_folder_is_none(cls, value: str | None) -> str | None:
        """An empty folder sent by an older editor is no folder, never the store's sentinel by accident (C89)."""
        return value if value is not None and value.strip() else None


class EnabledInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool


# SQLite stores a signed 64-bit integer: a larger id never reaches a query.
SQLITE_INT_MIN, SQLITE_INT_MAX = -(2 ** 63), 2 ** 63 - 1
SqliteInt = Annotated[int, Field(ge=SQLITE_INT_MIN, le=SQLITE_INT_MAX)]



ParamValue = Annotated[str, Field(max_length=MAX_PARAM_VALUE_CHARS)]


class RunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    card_id: SqliteInt | None = None
    params: dict[str, ParamValue] = Field(default_factory=dict)


class SwitchAgentInput(BaseModel):
    """The body of `POST /api/automations/runs/{id}/switch-agent` (phase C uses it)."""

    model_config = ConfigDict(extra="forbid")

    agent_id: str = Field(min_length=1, max_length=200)


class TriageInput(BaseModel):
    """The body of `POST /api/automations/runs/{id}/triage` (card 414): the tab the user files the run under."""

    model_config = ConfigDict(extra="forbid")

    outcome: Literal["done", "error"]


class PreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    agent_id: str
    command: str = Field(max_length=MAX_COMMAND_CHARS)
    params: dict[str, str] = Field(default_factory=dict)
    card_id: SqliteInt | None = None

    _strip_command = field_validator("command")(_lstrip_command)


class TimezoneInput(BaseModel):
    """The body of `PUT /api/automations/timezone`: an IANA name, or null for the detected zone. Strict (C61): any
    refusal of this shape is `timezone_invalid` on `name`."""

    model_config = ConfigDict(extra="forbid", strict=True)

    name: str | None = Field(max_length=64)


class SchedulePreviewRequest(BaseModel):
    """The body of `POST /api/automations/schedule-preview`. `trigger_config` is checked by the schedule rules."""

    model_config = ConfigDict(extra="forbid")

    trigger_config: Any
    folder_ref: str | None = Field(default=None, min_length=1, max_length=512)
    # Lot 3.5 (C19.5): with the card's folder and no folder, a `before_due` rule watches the cards of every project.
    use_card_folder: bool = False
    card_filter: CardFilterInput | None = None
    automation_id: SqliteInt | None = None


class PanelInput(BaseModel):
    """One panel of a grid. The content of `ref` is checked by the service (`panel_invalid`), after the caps. `process`,
    the compact card of a manual terminal, exists only in the grids of the Dashboard."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["chat", "terminal", "process"]
    ref: dict[str, Any] = Field(default_factory=dict)


class LayoutInput(BaseModel):
    """The body of the legacy `PUT /api/monitor/layouts/{id}`: the whole list of panels."""

    model_config = ConfigDict(extra="forbid")

    panels: list[PanelInput] = Field(default_factory=list)


# The grids of phase 4 (contract C24.3). A value typed `Any` is checked by the service, so its refusal carries the code
# of the contract (`layout_scope_invalid`, `layout_name_invalid`, `panel_invalid`), not a generic `validation_error`.


GridOrigin = Literal["automations", "projects"]
OriginDate = Annotated[float, Field(strict=True, ge=0, allow_inf_nan=False)]


class AutoInput(BaseModel):
    """The automatic entry of a grid: the origins that are on, or `{origin: since}` to restore their dates (the undo of a
    delete). `workspace_keys` filters the projects origin; null is every project."""

    model_config = ConfigDict(extra="forbid")

    origins: list[GridOrigin] | dict[GridOrigin, OriginDate]
    workspace_keys: list[Annotated[str, Field(min_length=1, max_length=512)]] | None = None


class GridCreateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: Any = None
    workspace_key: Any = None
    name: Any = None
    panels: list[PanelInput] = Field(default_factory=list)
    index: int | None = Field(default=None, strict=True, ge=0, le=MAX_LAYOUTS_PER_SCOPE)


class DashboardGridCreateInput(GridCreateInput):
    """A widget of the Dashboard. The other sources refuse these fields as unknown ones."""

    kind: Literal["chat_grid", "waiting"] = "chat_grid"
    auto: AutoInput | None = None
    removed_keys: list[Any] = Field(default_factory=list)
    overflow: bool = False  # the panels may be more than the seats: who does not fit waits in "Sem espaço"


class GridRenameInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Any = None


class DashboardGridPatchInput(GridRenameInput):
    """`auto: null` turns the automatic entry off, so the caller tells it from an absent one by `model_fields_set`."""

    auto: AutoInput | None = None


class GridPinInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    panels: list[PanelInput]


class DashboardGridPinInput(GridPinInput):
    overflow: bool = False


class GridSwapInput(BaseModel):
    """The panel keys that trade places: `in` waits for a seat, `out` holds one."""

    model_config = ConfigDict(extra="forbid")

    incoming: Any = Field(default=None, alias="in")
    outgoing: Any = Field(default=None, alias="out")


class GridUnpinInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    keys: list[Any]


class SavedGridsInput(BaseModel):
    """The saved grids of the old monitors the person saw when deciding."""

    model_config = ConfigDict(extra="forbid")

    ids: list[str] = Field(min_length=1, max_length=500)


class SeenGrid(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    revision: int


class DiscardGridsInput(BaseModel):
    """The saved grids to throw away, each at the revision the person saw."""

    model_config = ConfigDict(extra="forbid")

    grids: list[SeenGrid] = Field(min_length=1, max_length=500)


class GridMoveInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    direction: Literal["earlier", "later"]


@dataclass(frozen=True)
class TriggerContext:
    """What a trigger hands the runner: the same shape for the manual run of phase 1 and the events of phase 2."""

    source: Literal["manual", "card_event", "schedule", "chain"] = "manual"
    card_id: int | None = None
    params: dict = field(default_factory=dict)
    event_id: str | None = None
    parent_run_id: str | None = None
    chain_depth: int = 0
    now_local: datetime | None = None
    # {event, from_column, to_column, field, cause_run_id} of an event run; never text of the card.
    trigger_detail: dict = field(default_factory=dict)
    # The project of the card as the event or the pass saw it: the `project_ref` of a refused or skipped row when the
    # card itself can no longer be read (C91). Internal, never stored as such.
    card_project: str | None = None


def parse(model: type[BaseModel], raw: object) -> BaseModel:
    """Validate a body into `model`; a bad body is a `validation_error` naming the first field, never a 500."""
    try:
        return model.model_validate(raw)
    except ValidationError as exc:
        first = exc.errors()[0]
        where = ".".join(str(part) for part in first.get("loc", ()))
        raise AutomationError("validation_error", first.get("msg", "invalid input"), field=where or None) from None
