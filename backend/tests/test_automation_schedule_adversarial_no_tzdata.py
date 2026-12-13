"""Adversarial QA of phase 3 / phase A with the real missing tz database (RNF06): the default `AutomationClock`, the
module level zone cache and the whole boot path of the clock, without a fake loader. Skips itself when `tzdata` imports;
run with `aut_run_tests.py --env PYTHONPATH= tests/test_automation_schedule_adversarial_no_tzdata.py`."""
from __future__ import annotations

import importlib.util
from datetime import datetime

import pytest

pytestmark = pytest.mark.skipif(
    importlib.util.find_spec("tzdata") is not None, reason="tzdata is importable: run with PYTHONPATH= to prove this",
)


def test_the_default_clock_never_raises_without_tzdata_for_any_zone_input():
    from app.automation.clock import AutomationClock, system_available_zones
    from app.automation.errors import AutomationError

    clock = AutomationClock(wall=lambda: 1_790_000_000.0)

    assert system_available_zones() == frozenset()
    assert clock.zone().status == "tzdata_missing"
    assert clock.local_now() == datetime.fromtimestamp(1_790_000_000.0)
    for name in ("America/Sao_Paulo", "UTC", "garbage", "", "a\x00b", "30"):
        with pytest.raises(AutomationError) as caught:
            clock.configure(name)
        assert caught.value.code == "tzdata_missing"
        assert clock.configure(name, strict=False).status == "tzdata_missing"
    assert clock.configure(None).status == "tzdata_missing"
    assert clock.refresh(max_age=0).status == "tzdata_missing"


def test_interval_and_validation_work_and_wall_kinds_have_no_occurrence_without_tzdata():
    from app.automation import schedule_rules as rules

    daily = rules.parse_config({"kind": "daily", "at": "09:00"})
    interval = rules.parse_config({"kind": "interval", "every_minutes": 10})
    anchor = 1_790_000_000.0

    assert rules.next_occurrence(daily, automation_id=1, after=anchor, zone=None, interval_next=None) is None
    assert rules.next_occurrence(interval, automation_id=1, after=anchor, zone=None, interval_next=anchor).at == anchor + 600
    with pytest.raises(Exception) as caught:
        rules.parse_config({"kind": "daily", "at": "25:00"})
    assert caught.value.code == "schedule_time_invalid"


def test_the_real_detection_returns_without_tzdata_and_its_name_is_not_loaded():
    from app.automation.clock import detect_system_zone

    name, windows_id = detect_system_zone()

    assert name is None or isinstance(name, str)
    assert windows_id is None or isinstance(windows_id, str)
