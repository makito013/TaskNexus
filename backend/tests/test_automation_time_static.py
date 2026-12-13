"""Static guards of the single clock (task A6, ADR-AUT-27): the automation package reads time only through
`clock.py`, never loads UTC from the tz database, and the product holds nothing of the live proof's shifted clock."""
from __future__ import annotations

import re
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
APP = BACKEND / "app"
AUTOMATION_PACKAGE = APP / "automation"

UTC_FROM_TZ_DATABASE = re.compile(r"""ZoneInfo\(\s*["']UTC["']\s*\)""")
# A call, not a default value: `clock: Callable[[], float] = time.time` stays allowed.
DIRECT_TIME_CALL = re.compile(r"\btime\.time\(\)|\bdatetime\.now\(|\bdate\.today\(")
SHIFTED_CLOCK_TOKENS = ("clock-offset", "aut_live_app", "OffsetWall", "SHIFT_CLOCK")


def _python_files(root: Path) -> list[Path]:
    files = sorted(root.rglob("*.py"))
    assert files, f"no Python file under {root}"
    return files


def _hits(files, predicate) -> list[str]:
    hits = []
    for path in files:
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
            if predicate(line):
                hits.append(f"{path.relative_to(BACKEND).as_posix()}:{number}: {line.strip()}")
    return hits


def test_utc_is_never_loaded_from_the_tz_database():
    assert not _hits(_python_files(AUTOMATION_PACKAGE), UTC_FROM_TZ_DATABASE.search)


def test_only_clock_py_reads_the_time():
    files = [path for path in _python_files(AUTOMATION_PACKAGE) if path.name != "clock.py"]

    assert not _hits(files, DIRECT_TIME_CALL.search)


def test_the_guard_patterns_catch_what_they_forbid():
    assert DIRECT_TIME_CALL.search("started = time.time()")
    assert DIRECT_TIME_CALL.search("today = date.today()")
    assert DIRECT_TIME_CALL.search("now = datetime.now(timezone.utc)")
    assert not DIRECT_TIME_CALL.search("clock: Callable[[], float] = time.time,")
    assert UTC_FROM_TZ_DATABASE.search("zone = ZoneInfo('UTC')")


def test_the_product_holds_nothing_of_the_shifted_clock():
    assert not _hits(_python_files(APP), lambda line: any(token in line for token in SHIFTED_CLOCK_TOKENS))
