"""Without the `tzdata` package (RNF06, the production venv until it is installed by hand): the app's clock reports
`tzdata_missing` without raising and the `interval` rule still works. Run with the package off the path:
`aut_run_tests.py --env PYTHONPATH= tests/test_automation_no_tzdata.py`; with `tzdata` importable it skips itself."""
from __future__ import annotations

import importlib.util
from datetime import datetime

import pytest

pytestmark = pytest.mark.skipif(
    importlib.util.find_spec("tzdata") is not None, reason="tzdata is importable: run with PYTHONPATH= to prove this",
)


def test_app_clock_reports_tzdata_missing_without_package():
    from app.automation.clock import AutomationClock
    from app.automation.errors import AutomationError

    clock = AutomationClock(wall=lambda: 1_765_900_000.0)

    state = clock.zone()
    assert state.status == "tzdata_missing" and state.zone is None
    assert clock.local_now() == datetime.fromtimestamp(1_765_900_000.0)
    with pytest.raises(AutomationError) as caught:
        clock.configure("America/Sao_Paulo")
    assert caught.value.code == "tzdata_missing"
    assert clock.configure("America/Sao_Paulo", strict=False).status == "tzdata_missing"


def test_interval_rules_work_without_package():
    from app.automation import schedule_rules as rules

    interval = rules.parse_config({"kind": "interval", "every_minutes": 30})
    daily = rules.parse_config({"kind": "daily", "at": "09:00"})
    anchor = 1_765_900_000.0

    occurrences, total = rules.occurrences_in(interval, automation_id=1, start=anchor - 1, end=anchor + 3600,
                                              zone=None, interval_next=anchor)
    assert total == 3 and occurrences[-1].at == anchor + 3600
    assert rules.next_occurrence(daily, automation_id=1, after=anchor, zone=None, interval_next=None) is None
