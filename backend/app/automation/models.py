"""The shapes of the automation domain: the input of the API (ranges of contract C4), the states of a run and of
an attempt, and what a trigger hands the runner."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from .errors import AutomationError

RUN_STATUSES = (
    "queued", "running", "waiting_retry", "succeeded", "succeeded_with_warnings", "failed", "skipped",
    "interrupted", "cancelled",
)
ACTIVE_RUN_STATUSES = ("queued", "running", "waiting_retry")
ATTEMPT_STATUSES = (
    "starting", "running", "succeeded", "succeeded_with_warnings", "failed", "cancelled", "interrupted", "abandoned",
)
PARAM_NAME_PATTERN = r"^[a-z][a-z0-9_]{0,31}$"
MAX_PARAMS = 10
MAX_COMMAND_CHARS = 20_000
MAX_NAME_CHARS = 80


class ParamInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(pattern=PARAM_NAME_PATTERN)
    type: Literal["text", "column", "project"]
    label: str = Field(min_length=1, max_length=80)


def _lstrip_command(value: str) -> str:
    """A blank before the `/` would hide a slash command from every check, so the command is stored without it."""
    return value.lstrip()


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
    folder_ref: str = Field(min_length=1, max_length=512)
    use_card_folder: bool = True
    permission_mode: Literal["tool_list", "approve_all"] = "tool_list"
    allowed_tools: list[str] = Field(default_factory=list, max_length=200)
    approve_all_confirmed: bool = False
    # In `tool_list`, a list with a shell of the family (`catalog.SHELL_CONFIRMATION_TOOLS`: Bash, Monitor, PowerShell)
    # is refused with `shell_not_confirmed` unless this is true: the editor asks the same confirmation as "approve
    # all". Not stored: like `approve_all_confirmed`, a guard against turning it on by accident, sent on every save.
    shell_confirmed: bool = False
    model: str | None = Field(default=None, max_length=200)
    max_duration_seconds: int | None = None
    idle_end_seconds: int | None = None
    enabled: bool = True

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


class EnabledInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool


# SQLite stores a signed 64-bit integer: a larger id never reaches a query.
SQLITE_INT_MIN, SQLITE_INT_MAX = -(2 ** 63), 2 ** 63 - 1
SqliteInt = Annotated[int, Field(ge=SQLITE_INT_MIN, le=SQLITE_INT_MAX)]



class RunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    card_id: SqliteInt | None = None
    params: dict[str, str] = Field(default_factory=dict)


class PreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    agent_id: str
    command: str = Field(max_length=MAX_COMMAND_CHARS)
    params: dict[str, str] = Field(default_factory=dict)
    card_id: SqliteInt | None = None

    _strip_command = field_validator("command")(_lstrip_command)


class PanelInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["chat", "terminal"]
    ref: dict[str, str] = Field(default_factory=dict)


class LayoutInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    panels: list[PanelInput] = Field(default_factory=list)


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


def parse(model: type[BaseModel], raw: object) -> BaseModel:
    """Validate a body into `model`; a bad body is a `validation_error` naming the first field, never a 500."""
    try:
        return model.model_validate(raw)
    except ValidationError as exc:
        first = exc.errors()[0]
        where = ".".join(str(part) for part in first.get("loc", ()))
        raise AutomationError("validation_error", first.get("msg", "invalid input"), field=where or None) from None
