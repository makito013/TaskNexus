"""The automations clock and time zone (task A2, contract C14, contingencies C62 and C72). Everything is injected:
the wall clock, the system detection, the zone loader, the monotonic clock. No real time, no sleep."""
from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import pytest

from app.automation import schedule_rules
from app.automation.clock import AutomationClock, system_available_zones
from app.automation.errors import AutomationError

SAO_PAULO = "America/Sao_Paulo"
NEW_YORK = "America/New_York"
JAN_15_2026 = datetime(2026, 1, 15, 12, tzinfo=timezone.utc).timestamp()


class FakeMonotonic:
    def __init__(self):
        self.value = 1000.0

    def __call__(self) -> float:
        return self.value


def detect_sao_paulo():
    return SAO_PAULO, "E. South America Standard Time"


def missing_tzdata(_name):
    raise ZoneInfoNotFoundError("No time zone found with key")


def make_clock(**overrides) -> AutomationClock:
    options = {"wall": lambda: JAN_15_2026, "detect": detect_sao_paulo, "system_offset": lambda _at: -3 * 3600.0}
    options.update(overrides)
    return AutomationClock(**options)


def test_tzdata_importable_through_runner():
    import tzdata  # noqa: F401 - the runner puts the isolated pydeps folder on PYTHONPATH

    assert SAO_PAULO in system_available_zones()


def test_detects_windows_key_name_and_maps_to_iana():
    state = make_clock().zone()

    assert (state.name, state.source, state.status) == (SAO_PAULO, "detected", "ok")
    assert state.detected_windows_id == "E. South America Standard Time"
    assert state.zone == ZoneInfo(SAO_PAULO)
    assert state.offset_mismatch is False


def test_configured_name_wins_over_detected():
    clock = make_clock()

    state = clock.configure(NEW_YORK)

    assert (state.name, state.source, state.status) == (NEW_YORK, "configured", "ok")
    assert state.detected_windows_id == "E. South America Standard Time"  # still shown on the correction screen
    assert clock.local(JAN_15_2026).utcoffset().total_seconds() == -5 * 3600
    assert clock.configure(None).source == "detected"


@pytest.mark.parametrize("name", [
    "Nowhere/City", "America/Sao_Paulo ", "america/sao_paulo", "\u0000", "America/Sao_Paulo\u0000", "../../etc",
    "", "x" * 200, 42, ["UTC"],
])
def test_invalid_configured_name_raises_timezone_invalid(name):
    clock = make_clock()
    before = clock.zone()

    with pytest.raises(AutomationError) as caught:
        clock.configure(name)

    assert caught.value.code == "timezone_invalid" and caught.value.field == "name"
    assert clock.zone() == before  # a refused name never touches the clock


def test_legacy_names_in_the_database_are_accepted():
    clock = make_clock()

    for name in ("Factory", "US/Eastern", "Brazil/East"):
        assert clock.configure(name).status == "ok"


def test_validate_name_does_not_apply_it():
    clock = make_clock()

    clock.validate_name(NEW_YORK)

    assert clock.zone().name == SAO_PAULO


def test_zone_loader_failure_is_tzdata_missing():
    clock = make_clock(zone_loader=missing_tzdata)  # the real list of names, but nothing loads

    assert clock.zone().status == "tzdata_missing"
    assert clock.zone().zone is None
    with pytest.raises(AutomationError) as caught:
        clock.configure(NEW_YORK)
    assert caught.value.code == "tzdata_missing"


def test_tzdata_missing_never_raises_from_now_or_local():
    clock = make_clock(zone_loader=missing_tzdata, available_zones=lambda: frozenset())

    assert clock.now() == JAN_15_2026
    local = clock.local(JAN_15_2026)
    assert local.tzinfo is None and local == datetime.fromtimestamp(JAN_15_2026)
    assert clock.local_now() == local


def test_boot_configure_of_a_stored_name_never_raises():
    clock = make_clock()

    assert clock.configure("Gone/Zone", strict=False).status == "unknown_zone"
    assert clock.zone().name == "Gone/Zone" and clock.zone().source == "configured"
    assert make_clock(zone_loader=missing_tzdata).configure(NEW_YORK, strict=False).status == "tzdata_missing"


def test_undetected_zone_state():
    state = make_clock(detect=lambda: (None, None)).zone()

    assert (state.name, state.source, state.status, state.zone) == (None, "none", "undetected", None)


def test_detection_error_is_undetected():
    def broken():
        raise RuntimeError("registry unavailable")

    assert make_clock(detect=broken).zone().status == "undetected"


def test_detected_name_outside_the_database_is_unknown_zone():
    state = make_clock(detect=lambda: ("Mars/Olympus", None)).zone()

    assert (state.name, state.status, state.zone) == ("Mars/Olympus", "unknown_zone", None)


def test_refresh_redetects_only_when_detected_and_stale():
    calls = []
    detected = [SAO_PAULO]

    def detect():
        calls.append(1)
        return detected[0], None

    monotonic = FakeMonotonic()
    # The wall clock jumps a day: the age of the cache comes from the monotonic clock only (C72).
    wall = [JAN_15_2026]
    clock = make_clock(detect=detect, monotonic=monotonic, wall=lambda: wall[0])
    clock.zone()
    wall[0] += 86_400
    detected[0] = NEW_YORK

    assert clock.refresh().name == SAO_PAULO and len(calls) == 1
    monotonic.value += 61
    assert clock.refresh().name == NEW_YORK and len(calls) == 2

    clock.configure(SAO_PAULO)
    monotonic.value += 3600
    calls.clear()
    state = clock.refresh()
    assert (state.name, state.source) == (SAO_PAULO, "configured")
    assert calls == []  # a configured name is never re-detected


def test_refresh_retries_an_undetected_zone():
    detected = [None]
    monotonic = FakeMonotonic()
    clock = make_clock(detect=lambda: (detected[0], None), monotonic=monotonic)
    assert clock.zone().status == "undetected"

    detected[0] = SAO_PAULO
    monotonic.value += 61

    assert clock.refresh().status == "ok"


def test_offset_mismatch_is_a_warning_only():
    clock = make_clock(system_offset=lambda _at: 0.0)  # the system says UTC, the zone says -03:00

    state = clock.zone()

    assert state.status == "ok" and state.offset_mismatch is True
    assert clock.local(JAN_15_2026).utcoffset().total_seconds() == -3 * 3600


def test_now_reads_wall_on_every_call():
    clock = make_clock()
    now = clock.now  # what the components receive: the bound method, never `wall`

    clock.wall = lambda: 2_000_000_000.0

    assert now() == 2_000_000_000.0
    assert clock.local_now() == datetime.fromtimestamp(2_000_000_000.0, ZoneInfo(SAO_PAULO))


def test_local_without_zone_is_naive_system_time():
    clock = make_clock(detect=lambda: (None, None))

    local = clock.local(JAN_15_2026)

    assert local.tzinfo is None and local == datetime.fromtimestamp(JAN_15_2026)


def test_local_with_zone_is_aware():
    local = make_clock().local(JAN_15_2026)

    assert local.tzinfo == ZoneInfo(SAO_PAULO) and local.hour == 9


def test_utc_never_uses_zoneinfo():
    def refuse_everything(name):
        raise ZoneInfoNotFoundError(name)

    clock = make_clock(zone_loader=refuse_everything)
    config = schedule_rules.parse_config({"kind": "interval", "every_minutes": 30})

    assert clock.now() == JAN_15_2026
    occurrence = schedule_rules.next_occurrence(
        config, automation_id=1, after=clock.now(), zone=clock.zone().zone, interval_next=JAN_15_2026 + 60,
    )
    assert occurrence.at == JAN_15_2026 + 60 and occurrence.local.tzinfo is None


def test_zone_override_wins_over_everything():
    clock = make_clock(zone_override=NEW_YORK)

    assert clock.zone().name == NEW_YORK
    assert clock.configure(SAO_PAULO).name == NEW_YORK


def test_construction_is_lazy():
    calls = []

    def detect():
        calls.append(1)
        return SAO_PAULO, None

    clock = AutomationClock(detect=detect)
    assert calls == []
    clock.zone()
    clock.zone()
    assert calls == [1]


# --- detection outside Windows (debt of the phase A review, taken in phase B) ---------------------------------------

def _off_windows(monkeypatch, tz: str | None, localtime_target: str | Exception):
    from app.automation import clock as clock_module

    monkeypatch.setattr(clock_module.sys, "platform", "linux")
    if tz is None:
        monkeypatch.delenv("TZ", raising=False)
    else:
        monkeypatch.setenv("TZ", tz)

    def realpath(path):
        assert path == "/etc/localtime"
        if isinstance(localtime_target, Exception):
            raise localtime_target
        return localtime_target

    monkeypatch.setattr(clock_module.os.path, "realpath", realpath)
    return clock_module.detect_system_zone


@pytest.mark.parametrize(("tz", "target", "expected"), [
    ("Europe/Lisbon", "/usr/share/zoneinfo/America/New_York", ("Europe/Lisbon", None)),
    (":America/Sao_Paulo", "/usr/share/zoneinfo/UTC", ("America/Sao_Paulo", None)),
    (None, "/usr/share/zoneinfo/America/New_York", ("America/New_York", None)),
    ("", "/var/db/timezone/zoneinfo/Asia/Tokyo", ("Asia/Tokyo", None)),
    (None, "/etc/localtime", (None, None)),
    (None, "/usr/share/zoneinfo/", (None, None)),
    (None, OSError("no such file"), (None, None)),
])
def test_detection_outside_windows_reads_tz_then_etc_localtime(monkeypatch, tz, target, expected):
    detect = _off_windows(monkeypatch, tz, target)

    assert detect() == expected
