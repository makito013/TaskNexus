"""The single clock and time zone of the automations (contract C14, ADR-AUT-22/27).

Every automation component (store, runner, trigger dispatcher, service, scheduler) reads time from one
`AutomationClock`: `now()` is the UTC epoch read from `wall` on every call, `local()` turns an epoch into the local
date and time of the zone in use. `wall` is `time.time` in production; only an entry point outside the product may
replace it, before the app starts, to move the clock forward in a test instance.

The zone name comes from the user's setting when there is one, otherwise from the system (the Windows registry key
`TimeZoneKeyName`, translated by the CLDR table in `windows_zones`). Without the `tzdata` package (Windows has no
system tz database) the state is `tzdata_missing`: nothing raises, `now()` keeps working and `local()` falls back to
the naive system time. UTC is always `datetime.timezone.utc`, never loaded from the tz database."""
from __future__ import annotations

import functools
import logging
import os
import sys
import time
import zoneinfo
from dataclasses import dataclass
from datetime import datetime, tzinfo
from typing import Callable, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .errors import AutomationError
from .windows_zones import iana_for_windows

logger = logging.getLogger(__name__)

ZoneStatus = Literal["ok", "tzdata_missing", "unknown_zone", "undetected"]
ZoneSource = Literal["configured", "detected", "none"]

DEFAULT_REFRESH_SECONDS = 60.0
# The probe of the tz database: a zone every `tzdata` release has. Loading it is how "no tzdata" is told apart from
# "a bad name" (without the package `available_timezones()` is empty, so every name would look invalid).
_PROBE_ZONE = "Etc/UTC"
_ZONE_LOAD_ERRORS = (ZoneInfoNotFoundError, ValueError, OSError)
_WINDOWS_TZ_KEY = r"SYSTEM\CurrentControlSet\Control\TimeZoneInformation"


@dataclass(frozen=True)
class ZoneState:
    name: str | None  # the IANA name in use (configured or detected), even when it does not load
    source: ZoneSource
    detected_windows_id: str | None  # the `TimeZoneKeyName` read from the registry, shown on the correction screen
    status: ZoneStatus
    zone: tzinfo | None  # set only when status == "ok"
    offset_mismatch: bool  # the zone's current offset differs from the system's (a warning, never a block)


@functools.lru_cache(maxsize=1)
def system_available_zones() -> frozenset[str]:
    """The IANA names the tz database offers. Cached for the process: the call scans the package on disk, and the
    tests build many clocks (the cache belongs to the module, not to an instance)."""
    return frozenset(zoneinfo.available_timezones())


def detect_system_zone() -> tuple[str | None, str | None]:
    """(IANA name, Windows id) of the system zone; (None, None) when it cannot be told. On Windows the registry key
    name is used: `time.tzname` is localized (Portuguese on this machine) and maps to nothing."""
    if sys.platform == "win32":
        return _detect_windows_zone()
    configured = os.environ.get("TZ", "").lstrip(":").strip()
    if configured:
        return configured, None
    try:
        target = os.path.realpath("/etc/localtime")
    except OSError:
        return None, None
    marker = "zoneinfo/"
    if marker in target:
        return target.split(marker, 1)[1] or None, None
    return None, None


def _detect_windows_zone() -> tuple[str | None, str | None]:
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, _WINDOWS_TZ_KEY) as key:
            raw, _kind = winreg.QueryValueEx(key, "TimeZoneKeyName")
    except OSError:
        return None, None
    # Some Windows builds leave garbage after a NUL in this value: only the text before it is the key name.
    windows_id = str(raw).split("\x00", 1)[0].strip() or None
    return iana_for_windows(windows_id), windows_id


def system_utc_offset(at: float) -> float:
    """The offset of the system's local time at `at`, in seconds east of UTC."""
    return float(time.localtime(at).tm_gmtoff)


class AutomationClock:
    """See the module docstring. The zone state is computed lazily (the app builds the clock at import, and the
    tests import the app many times) and kept until `configure` or a stale `refresh`."""

    def __init__(
        self, *, wall: Callable[[], float] = time.time,
        detect: Callable[[], tuple[str | None, str | None]] = detect_system_zone,
        zone_override: str | None = None,
        zone_loader: Callable[[str], tzinfo] = ZoneInfo,
        available_zones: Callable[[], frozenset[str] | set[str]] = system_available_zones,
        monotonic: Callable[[], float] = time.monotonic,
        system_offset: Callable[[float], float] = system_utc_offset,
    ):
        self.wall = wall
        self._detect = detect
        self._zone_override = zone_override  # tests only: fixes the zone above everything else
        self._zone_loader = zone_loader
        self._available_zones = available_zones
        self._monotonic = monotonic  # the age of the cached state; never `wall`, which may jump hours forward
        self._system_offset = system_offset
        self._configured: str | None = None
        self._state: ZoneState | None = None
        self._computed_at = 0.0

    def now(self) -> float:
        """The UTC epoch, read from `wall` on every call."""
        return self.wall()

    def local(self, at: float) -> datetime:
        """`at` as an aware local datetime in the zone in use; without a usable zone, the naive system time."""
        zone = self.zone().zone
        if zone is None:
            return datetime.fromtimestamp(at)
        return datetime.fromtimestamp(at, zone)

    def local_now(self) -> datetime:
        return self.local(self.now())

    def zone(self) -> ZoneState:
        if self._state is None:
            self._recompute()
        return self._state

    def refresh(self, *, max_age: float = DEFAULT_REFRESH_SECONDS) -> ZoneState:
        """Detect the system zone again when the name is not the user's and the cached state is older than
        `max_age` (by the monotonic clock). A configured name never changes here."""
        state = self.zone()
        if state.source != "configured" and self._monotonic() - self._computed_at > max_age:
            return self._recompute()
        return state

    def validate_name(self, name: str) -> None:
        """Refuse a zone name the user may not configure, without applying it (contingency C62, in this order):
        no tz database → `tzdata_missing`; a name not exactly in the database's list → `timezone_invalid` (so
        `"America/Sao_Paulo "`, which the file system still opens, is refused); a name that does not load →
        `timezone_invalid`."""
        if not self._tzdata_available():
            raise AutomationError("tzdata_missing", "The time zone database (tzdata) is not installed.")
        if not isinstance(name, str) or name not in self._available_zones():
            raise AutomationError("timezone_invalid", "This time zone name is not known.", field="name")
        try:
            self._zone_loader(name)
        except _ZONE_LOAD_ERRORS:
            raise AutomationError("timezone_invalid", "This time zone name is not known.", field="name") from None

    def configure(self, name: str | None, *, strict: bool = True) -> ZoneState:
        """Use `name` as the zone (`None` = the detected one) and recompute the state. `strict=False` is the boot
        path: a stored name that no longer loads (or a missing tz database) becomes the state shown on screen
        (`unknown_zone`, `tzdata_missing`) instead of an error."""
        if strict and name is not None:
            self.validate_name(name)
        self._configured = name
        return self._recompute()

    def _tzdata_available(self) -> bool:
        try:
            self._zone_loader(_PROBE_ZONE)
        except _ZONE_LOAD_ERRORS:
            return False
        return True

    def _recompute(self) -> ZoneState:
        self._computed_at = self._monotonic()
        if self._zone_override is not None:
            name, source, windows_id = self._zone_override, "configured", None
        else:
            detected, windows_id = self._detect_safely()
            if self._configured is not None:
                name, source = self._configured, "configured"
            else:
                name, source = detected, ("detected" if detected else "none")
        self._state = self._state_for(name, source, windows_id)
        return self._state

    def _detect_safely(self) -> tuple[str | None, str | None]:
        try:
            return self._detect()
        except Exception as exc:  # detection is best effort: a failure is "undetected", never an error of the app
            logger.warning("automations: system time zone detection failed (%s)", type(exc).__name__)
            return None, None

    def _state_for(self, name: str | None, source: ZoneSource, windows_id: str | None) -> ZoneState:
        def state(status: ZoneStatus, zone: tzinfo | None = None, mismatch: bool = False) -> ZoneState:
            return ZoneState(name, source, windows_id, status, zone, mismatch)

        if not self._tzdata_available():
            return state("tzdata_missing")
        if name is None:
            return state("undetected")
        if name not in self._available_zones():
            return state("unknown_zone")
        try:
            zone = self._zone_loader(name)
        except _ZONE_LOAD_ERRORS:
            return state("unknown_zone")
        return state("ok", zone, self._offset_mismatch(zone))

    def _offset_mismatch(self, zone: tzinfo) -> bool:
        try:
            at = self.now()
            offset = datetime.fromtimestamp(at, zone).utcoffset()
            return offset is not None and offset.total_seconds() != self._system_offset(at)
        except (OverflowError, OSError, ValueError):
            return False
