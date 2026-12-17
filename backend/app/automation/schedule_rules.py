"""The rules of time triggers (contract C15, ADR-AUT-20/23). Pure: no I/O and no clock of its own; every instant and
zone comes from the caller.

- Wall-clock kinds (`once`, `daily`, `weekly`, `before_due`) fire at a local `HH:MM`. An hour that does not exist (the
  spring-forward gap) fires at the transition instant; an hour that happens twice (the fall-back fold) fires on the
  first pass (`fold=0`). There is exactly one occurrence per local date. Without a zone they have no occurrence.
- `interval` is absolute time: a chain `anchor + k * every`, independent of any zone.
- Each occurrence has a logical key (the run's `dedupe_key`). Wall keys use the rule's local date and `HH:MM`, so the
  key survives a change of zone; `interval` keys use the epoch; `before_due` keys use the card and its due date."""
from __future__ import annotations

import math
import re
from collections import deque
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone, tzinfo
from typing import Annotated, Callable, Iterable, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .errors import AutomationError

ScheduleKind = Literal["once", "interval", "daily", "weekly", "before_due"]
SCHEDULE_KINDS: tuple[str, ...] = ("once", "interval", "daily", "weekly", "before_due")
WALL_KINDS: tuple[str, ...] = ("once", "daily", "weekly", "before_due")
DstMark = Literal["normal", "gap", "fold"]

# Contract C16 (the service, the scheduler and `capabilities` read these).
SCHEDULE_MISSED_WINDOW_SECONDS = 24 * 3600  # a delay up to this fires (once); above it the run is `schedule_missed`
SCHEDULE_PASS_GAP_SECONDS = 120.0  # a gap between the end of a pass and the next one above this is a suspend/jump
SCHEDULE_INTERVAL_MINUTES = (10, 10080)
SCHEDULE_DAYS_BEFORE = (0, 365)
SCHEDULE_PENDING_MAX = 200  # per automation
SCHEDULE_PREVIEW_COUNT = 5
SCHEDULE_DEFAULT_AT = "09:00"  # `before_due` without `at`
SCHEDULE_OCCURRENCE_LIMIT = 2000  # occurrences listed by `occurrences_in` (about 5 years of `daily`)
# The years a `once` date may take: on Windows `datetime.fromtimestamp` refuses negative epochs and the far future
# (measured: 1969-12-31 in Tokyo, 0001-01-01 and 9999-12-31 raise), so a date outside this range is refused on input.
SCHEDULE_ONCE_YEARS = (1971, 2999)
SCHEDULE_MAX_COLUMNS = 50
SCHEDULE_MAX_COLUMN_CHARS = 80

# `[0-9]`, not `\d` (which takes any Unicode digit), and `fullmatch` (where `$` would accept a trailing newline).
_HHMM = re.compile(r"([01][0-9]|2[0-3]):[0-5][0-9]")
_ISO_DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
# A key of the body echoed back in `field`: only a short plain name; anything else (a key of 5 000 characters, one with
# a newline) is reported on `trigger_config` itself, never copied into the error.
_ECHOABLE_FIELD = re.compile(r"[A-Za-z0-9_]{1,40}")
# What `datetime.fromtimestamp` and date arithmetic raise for an instant the platform cannot represent.
_NO_INSTANT = (OverflowError, OSError, ValueError)

# The fields each kind takes; `skip_missed` belongs to every kind.
_REQUIRED_FIELDS = {
    "once": ("date", "at"), "interval": ("every_minutes",), "daily": ("at",), "weekly": ("weekdays", "at"),
    "before_due": ("days_before",),
}
_OPTIONAL_FIELDS = {"before_due": ("at", "columns")}
_VARIANT_FIELDS = ("at", "date", "every_minutes", "weekdays", "days_before", "columns")
_TIME_FIELDS = ("at", "date")


class ScheduleConfig(BaseModel):
    """`automations.trigger_config` when `trigger_type == 'schedule'`. Strict (contingency C61): `"30"` is not 30
    and `true` is not a weekday. `kind` is plain text so the refusal is named (`schedule_invalid`)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    kind: str = Field(max_length=20)
    at: str | None = Field(default=None, max_length=5)  # "HH:MM" 00:00-23:59
    date: str | None = Field(default=None, max_length=10)  # "YYYY-MM-DD": once
    every_minutes: int | None = None  # interval
    weekdays: list[int] | None = Field(default=None, max_length=7)  # ISO 1 (Monday) .. 7 (Sunday)
    days_before: int | None = None  # before_due
    columns: list[Annotated[str, Field(max_length=SCHEDULE_MAX_COLUMN_CHARS)]] | None = Field(
        default=None, max_length=SCHEDULE_MAX_COLUMNS,
    )  # before_due: optional filter of column slugs (checked against the board by the service)
    skip_missed: bool = False


@dataclass(frozen=True)
class Occurrence:
    at: float  # UTC epoch of the fire
    key: str  # logical key (the run's `dedupe_key`)
    local: datetime  # local date and time of the fire (`trigger.date`); naive system time without a zone (C67)
    dst: DstMark


@dataclass(frozen=True)
class DueCandidates:
    """The cards a `before_due` automation watches (the same rule for the scheduler and the preview)."""

    cards: list[dict]  # in scope, not done, in the column filter, with a valid due date
    invalid_due_dates: int  # cards that would be watched but whose due date does not parse


def _error(code: str, field: str | None, detail: str) -> AutomationError:
    return AutomationError(code, detail, field=f"trigger_config.{field}" if field else "trigger_config")


def parse_config(raw: object) -> ScheduleConfig:
    """Validate a raw `trigger_config` of a time trigger: a refusal is always a named code with the field at fault
    (`schedule_time_invalid` for `at`/`date`, `schedule_invalid` otherwise), never a generic validation error."""
    if not isinstance(raw, dict):
        raise _error("schedule_invalid", None, "The schedule must be an object.")
    try:
        config = ScheduleConfig.model_validate(raw)
    except ValidationError as exc:
        first = exc.errors()[0]
        loc = first.get("loc") or ()
        field = str(loc[0]) if loc else None
        if field is not None and not _ECHOABLE_FIELD.fullmatch(field):
            field = None
        code = "schedule_time_invalid" if field in _TIME_FIELDS else "schedule_invalid"
        raise _error(code, field, first.get("msg", "invalid schedule")) from None
    validate_config(config)
    return config


def validate_config(config: ScheduleConfig) -> None:
    """The rules of each kind (contract C17): unknown kind, fields of another kind, missing fields and ranges."""
    kind = config.kind
    if kind not in SCHEDULE_KINDS:
        raise _error("schedule_invalid", "kind", f"Unknown schedule kind: {kind[:20]}.")
    allowed = _REQUIRED_FIELDS[kind] + _OPTIONAL_FIELDS.get(kind, ())
    for name in _VARIANT_FIELDS:
        if name not in allowed and getattr(config, name) is not None:
            raise _error("schedule_invalid", name, f"{name} does not apply to a {kind} schedule.")
    for name in _REQUIRED_FIELDS[kind]:
        if getattr(config, name) is None:
            raise _error("schedule_invalid", name, f"{name} is required by a {kind} schedule.")
    if config.at is not None and not _HHMM.fullmatch(config.at):
        raise _error("schedule_time_invalid", "at", "at must be a time between 00:00 and 23:59.")
    if config.date is not None:
        day = parse_due_date(config.date)
        if day is None or not SCHEDULE_ONCE_YEARS[0] <= day.year <= SCHEDULE_ONCE_YEARS[1]:
            low, high = SCHEDULE_ONCE_YEARS
            raise _error("schedule_time_invalid", "date", f"date must be a valid YYYY-MM-DD date from {low} to {high}.")
    if config.every_minutes is not None:
        low, high = SCHEDULE_INTERVAL_MINUTES
        if config.every_minutes < low:
            raise _error("schedule_interval_too_short", "every_minutes", f"every_minutes must be at least {low}.")
        if config.every_minutes > high:
            raise _error("schedule_invalid", "every_minutes", f"every_minutes must be at most {high}.")
    if config.weekdays is not None:
        days = config.weekdays
        if not days or len(set(days)) != len(days) or any(day < 1 or day > 7 for day in days):
            raise _error("schedule_invalid", "weekdays", "weekdays must hold 1 to 7 distinct days from 1 to 7.")
    if config.days_before is not None:
        low, high = SCHEDULE_DAYS_BEFORE
        if not low <= config.days_before <= high:
            raise _error("schedule_invalid", "days_before", f"days_before must be between {low} and {high}.")
    if config.columns is not None and any(not slug for slug in config.columns):
        raise _error("schedule_invalid", "columns", "columns must not hold an empty name.")


def parse_due_date(raw: str | None) -> date | None:
    """A card's `prazo` as a date: only an exact `YYYY-MM-DD` that is a real date. Anything else (blanks around it,
    `2026-2-3`, `2026-02-30`) is invalid and never "fixed"."""
    if not isinstance(raw, str) or not _ISO_DATE.fullmatch(raw):
        return None
    try:
        return date.fromisoformat(raw)
    except ValueError:
        return None


def _parse_hhmm(hhmm: str) -> time:
    hours, minutes = hhmm.split(":")
    return time(int(hours), int(minutes))


def wall_instant(day: date, hhmm: str, zone: tzinfo) -> tuple[float, DstMark]:
    """The UTC epoch of `HH:MM` on the local date `day`, and how daylight saving time shaped it:
    - "gap": the hour does not exist that day; the fire is the transition instant (the first instant whose local
      time is at or after HH:MM), found by a binary search between the two readings of the hour;
    - "fold": the hour happens twice; the first pass (`fold=0`) wins;
    - "normal" otherwise."""
    wall = datetime.combine(day, _parse_hhmm(hhmm))
    first = wall.replace(tzinfo=zone, fold=0).astimezone(timezone.utc)
    second = wall.replace(tzinfo=zone, fold=1).astimezone(timezone.utc)
    if first.astimezone(zone).replace(tzinfo=None) != wall:
        # A gap: one reading lands before the transition, the other after it. Search, by whole seconds, the first
        # instant whose local wall time is not before the requested one.
        low, high = sorted((math.floor(first.timestamp()), math.ceil(second.timestamp())))
        while high - low > 1:
            middle = (low + high) // 2
            if _local_wall(middle, zone) >= wall:
                high = middle
            else:
                low = middle
        return float(high), "gap"
    if first != second and second.astimezone(zone).replace(tzinfo=None) == wall:
        return first.timestamp(), "fold"
    return first.timestamp(), "normal"


def _local_wall(at: float, zone: tzinfo) -> datetime:
    return datetime.fromtimestamp(at, zone).replace(tzinfo=None)


def _local(at: float, zone: tzinfo | None) -> datetime:
    return datetime.fromtimestamp(at, zone) if zone is not None else datetime.fromtimestamp(at)


def wall_key(automation_id: int, day: date, hhmm: str) -> str:
    return f"schedule:{automation_id}:t:{day.isoformat()}T{hhmm}"


def interval_key(automation_id: int, at: float) -> str:
    return f"schedule:{automation_id}:i:{int(at)}"


def due_key(automation_id: int, card_id: int, due: date) -> str:
    return f"schedule:{automation_id}:c{card_id}:{due.isoformat()}"


def _wall_occurrence(automation_id: int, day: date, hhmm: str, zone: tzinfo) -> Occurrence:
    at, dst = wall_instant(day, hhmm, zone)
    return Occurrence(at=at, key=wall_key(automation_id, day, hhmm), local=_local(at, zone), dst=dst)


def _interval_occurrence(automation_id: int, at: float, zone: tzinfo | None) -> Occurrence:
    return Occurrence(at=at, key=interval_key(automation_id, at), local=_local(at, zone), dst="normal")


def _fires_on(config: ScheduleConfig, day: date) -> bool:
    return config.kind == "daily" or (config.kind == "weekly" and day.isoweekday() in config.weekdays)


def next_occurrence(
    config: ScheduleConfig, *, automation_id: int, after: float, zone: tzinfo | None, interval_next: float | None,
) -> Occurrence | None:
    """The first occurrence strictly after `after`. `interval` needs its stored anchor (`interval_next`); the wall
    kinds need a zone; `before_due` has one occurrence per card (see `due_occurrence`), so it returns None here."""
    kind = config.kind
    if kind == "interval":
        if not _usable_anchor(interval_next):
            return None
        every = config.every_minutes * 60.0
        try:
            k = _first_index_after(interval_next, every, after)
            return _interval_occurrence(automation_id, interval_next + k * every, zone)
        except _NO_INSTANT:
            return None
    if zone is None or kind == "before_due":
        return None
    if kind == "once":
        occurrence = _wall_occurrence(automation_id, parse_due_date(config.date), config.at, zone)
        return occurrence if occurrence.at > after else None
    day = _local(after, zone).date()
    for offset in range(9):  # a weekly rule fires at least once in any 8 consecutive dates
        candidate = day + timedelta(days=offset)
        if _fires_on(config, candidate):
            occurrence = _wall_occurrence(automation_id, candidate, config.at, zone)
            if occurrence.at > after:
                return occurrence
    return None


def occurrences_in(
    config: ScheduleConfig, *, automation_id: int, start: float, end: float, zone: tzinfo | None,
    interval_next: float | None, limit: int = SCHEDULE_OCCURRENCE_LIMIT,
) -> tuple[list[Occurrence], int]:
    """The occurrences in the window `(start, end]`: the **latest** `limit` of them in ascending order (the scheduler
    fires only the most recent one) and the true total, counted without enumerating the whole window."""
    if end <= start or limit < 1:
        return [], 0
    kind = config.kind
    if kind == "interval":
        return _interval_window(config, automation_id, start, end, zone, interval_next, limit)
    if zone is None or kind == "before_due":
        return [], 0
    if kind == "once":
        occurrence = _wall_occurrence(automation_id, parse_due_date(config.date), config.at, zone)
        return ([occurrence], 1) if start < occurrence.at <= end else ([], 0)
    return _wall_window(config, automation_id, start, end, zone, limit)


def _first_index_after(anchor: float, every: float, after: float) -> int:
    """The smallest k >= 0 with `anchor + k * every > after`."""
    if anchor > after:
        return 0
    k = math.floor((after - anchor) / every) + 1
    while k > 0 and anchor + (k - 1) * every > after:
        k -= 1
    while anchor + k * every <= after:
        k += 1
    return k


def _usable_anchor(anchor: float | None) -> bool:
    """A stored `interval` anchor the arithmetic can use: a finite number (a corrupted row may hold NaN or 1e18)."""
    return isinstance(anchor, (int, float)) and math.isfinite(anchor)


def _interval_window(config, automation_id, start, end, zone, anchor, limit):
    if not _usable_anchor(anchor):
        return [], 0
    every = config.every_minutes * 60.0
    try:
        first = _first_index_after(anchor, every, start)
        last = _first_index_after(anchor, every, end) - 1  # the largest k with anchor + k * every <= end
        total = max(0, last - first + 1)
        keep = range(max(first, last - limit + 1), last + 1)
        return [_interval_occurrence(automation_id, anchor + k * every, zone) for k in keep], total
    except _NO_INSTANT:
        return [], 0


def _wall_window(config, automation_id, start, end, zone, limit):
    """`daily`/`weekly`: one occurrence per matching local date. Walks back from the last date until `limit`
    occurrences are kept; the dates left before that are counted by arithmetic (every date strictly between the
    first and the last local date of the window fires inside it)."""
    first_day, last_day = _local(start, zone).date(), _local(end, zone).date()
    kept: deque[Occurrence] = deque()
    day = last_day
    while day >= first_day and len(kept) < limit:
        if _fires_on(config, day):
            occurrence = _wall_occurrence(automation_id, day, config.at, zone)
            if start < occurrence.at <= end:
                kept.appendleft(occurrence)
        day -= timedelta(days=1)
    total = len(kept)
    if day >= first_day:  # stopped by the limit: count the dates not walked
        total += _count_firing_dates(config, first_day + timedelta(days=1), day)
        if _fires_on(config, first_day) and start < wall_instant(first_day, config.at, zone)[0] <= end:
            total += 1
    return list(kept), total


def _count_firing_dates(config: ScheduleConfig, first: date, last: date) -> int:
    if last < first:
        return 0
    days = (last - first).days + 1
    if config.kind == "daily":
        return days
    weeks, rest = divmod(days, 7)
    weekdays = set(config.weekdays)
    tail = first + timedelta(days=weeks * 7)
    return weeks * len(weekdays) + sum((tail + timedelta(days=i)).isoweekday() in weekdays for i in range(rest))


def due_occurrence(config: ScheduleConfig, *, automation_id: int, card: dict, zone: tzinfo | None) -> Occurrence | None:
    """The `before_due` occurrence of a card: `days_before` days before its due date, at `at` (09:00 by default),
    local. None without a zone or when the due date is invalid (or so far back that it has no instant)."""
    if zone is None:
        return None
    due = parse_due_date(card.get("prazo"))
    day = _fire_day(due, config)
    if day is None:
        return None
    try:
        at, dst = wall_instant(day, config.at or SCHEDULE_DEFAULT_AT, zone)
        local = _local(at, zone)
    except _NO_INSTANT:
        return None
    return Occurrence(at=at, key=due_key(automation_id, card["id"], due), local=local, dst=dst)


def _fire_day(due: date | None, config: ScheduleConfig) -> date | None:
    """The local date a `before_due` fires for this due date, or None when it has no instant: the due date did not
    parse, or the fire date falls outside the years an instant can take on this platform (`SCHEDULE_ONCE_YEARS`), as
    `9999-12-31` does. The same test for the scheduler and the preview, so a card the preview counts as watched always
    has an occurrence, whatever the zone."""
    if due is None:
        return None
    try:
        day = due - timedelta(days=config.days_before or 0)
    except OverflowError:
        return None
    low, high = SCHEDULE_ONCE_YEARS
    return day if low <= day.year <= high else None


def card_in_scope(
    project: str, folder_ref: str | None, card_filter: dict | None, same_scope: Callable[[str, str], bool],
) -> bool:
    """Whether the card of `project` is watched. With a `card_filter`: in one of its workspaces, or exactly in one of its
    folders. Without one, the saved folder limits to its workspace, and no folder watches every project."""
    if card_filter:
        keys = card_filter.get("keys") or ()
        if card_filter.get("kind") == "workspaces":
            return any(same_scope(project, key) for key in keys)
        return project in keys
    return not folder_ref or same_scope(project, folder_ref)


def before_due_candidates(
    cards: Iterable[dict], config: ScheduleConfig, folder_ref: str | None, same_scope: Callable[[str, str], bool],
    done_slug: str | None, card_filter: dict | None = None,
) -> DueCandidates:
    """The cards a `before_due` automation watches, from the top-level cards with a due date: in the workspace of
    `folder_ref` (of every project when there is none: "the card's folder" without a filter, C19.5), not in the done
    column, in the column filter when there is one. A card that passes all of that but whose due date does not parse,
    or has no instant to fire at, is counted apart (the preview shows how many). A card without a project is never in
    scope."""
    columns = set(config.columns) if config.columns else None
    watched, invalid = [], 0
    for card in cards:
        project = card.get("projeto_id")
        if not project or not card_in_scope(project, folder_ref, card_filter, same_scope):
            continue
        if done_slug is not None and card.get("status") == done_slug:
            continue
        if columns is not None and card.get("status") not in columns:
            continue
        if _fire_day(parse_due_date(card.get("prazo")), config) is None:
            invalid += 1
        else:
            watched.append(card)
    return DueCandidates(cards=watched, invalid_due_dates=invalid)
