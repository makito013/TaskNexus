"""Static guards of the single clock (task A6, ADR-AUT-27): the automation package reads time only through
`clock.py`, never loads UTC from the tz database, and the product holds nothing of the live proof's shifted clock.

The guard of the time reads walks the syntax tree (carry-over of the phase A review, ressalva 3): a regex over a line
missed `time.time_ns()`, `datetime.utcnow()`, `time.localtime()`, `from time import time` and spaces inside a call."""
from __future__ import annotations

import ast
import re
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]
APP = BACKEND / "app"
AUTOMATION_PACKAGE = APP / "automation"

UTC_FROM_TZ_DATABASE = re.compile(r"""ZoneInfo\(\s*["']UTC["']\s*\)""")
SHIFTED_CLOCK_TOKENS = ("clock-offset", "aut_live_app", "OffsetWall", "SHIFT_CLOCK")

# Calls of the `time` module that read the wall clock: always, or only without the argument that gives them a time.
_TIME_ALWAYS = {"time", "time_ns"}
_TIME_WITHOUT_ARGUMENT = {"localtime": 1, "gmtime": 1, "ctime": 1, "asctime": 1, "strftime": 2}
# Methods of `datetime`/`date` that read the wall clock.
_DATETIME_READS = {"now", "utcnow", "today"}
# What a bare name means when the file does not import it (a snippet, or a name imported under another one).
_DEFAULT_NAMES = {"time": "time", "datetime": "datetime", "date": "datetime.date"}


def _imported_names(tree: ast.AST) -> dict[str, str]:
    """Local name -> canonical dotted name, by every import of the file (aliases included)."""
    names = dict(_DEFAULT_NAMES)
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for item in node.names:
                if item.name in ("time", "datetime"):
                    names[item.asname or item.name] = item.name
        elif isinstance(node, ast.ImportFrom) and node.module in ("time", "datetime"):
            for item in node.names:
                names[item.asname or item.name] = f"{node.module}.{item.name}"
    return names


def _dotted(node: ast.AST, names: dict[str, str]) -> str | None:
    parts = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if not isinstance(node, ast.Name):
        return None
    root = names.get(node.id, node.id)
    return ".".join([root, *reversed(parts)])


def _reads_wall_clock(name: str, arguments: int) -> bool:
    parts = name.split(".")
    if parts[0] == "time" and len(parts) == 2:
        function = parts[1]
        return function in _TIME_ALWAYS or arguments < _TIME_WITHOUT_ARGUMENT.get(function, 0)
    return parts[0] == "datetime" and len(parts) >= 2 and parts[-1] in _DATETIME_READS


def wall_clock_reads(source: str) -> list[str]:
    """The calls of `source` that read the wall clock, by any spelling its imports allow (an alias of the module or
    of the function, a `from ... import`, blanks inside the call). A default value (`clock=time.time`) is no call."""
    tree = ast.parse(source)
    names = _imported_names(tree)
    reads = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            name = _dotted(node.func, names)
            if name and _reads_wall_clock(name, len(node.args) + len(node.keywords)):
                reads.append(name)
    return reads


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
    offenders = []
    for path in _python_files(AUTOMATION_PACKAGE):
        if path.name == "clock.py":
            continue
        reads = wall_clock_reads(path.read_text(encoding="utf-8"))
        if reads:
            offenders.append(f"{path.relative_to(BACKEND).as_posix()}: {reads}")
    assert not offenders, offenders


@pytest.mark.parametrize("snippet", [
    "started = time.time()",
    "today = date.today()",
    "now = datetime.now(timezone.utc)",
    "now = datetime.datetime.now(tz)",
    "x = time . time ( )",
    "x = time.time_ns()",
    "x = datetime.utcnow()",
    "x = time.localtime()",
    "x = time.strftime('%H')",
    "from time import time\nx = time()",
    "from time import time as wall\nx = wall()",
    "import time as t\nx = t.time()",
    "import datetime as dt\nx = dt.datetime.now()",
    "from datetime import datetime as D\nx = D.utcnow()",
    "from datetime import date as day\nx = day.today()",
])
def test_the_guard_catches_every_spelling_of_a_wall_clock_read(snippet):
    assert wall_clock_reads(snippet)


@pytest.mark.parametrize("snippet", [
    "def f(clock: Callable[[], float] = time.time): pass",
    "x = time.monotonic()",
    "x = time.localtime(at).tm_gmtoff",
    "x = time.strftime('%H', parts)",
    "x = datetime.fromtimestamp(at, zone)",
    "x = date.fromisoformat(raw)",
])
def test_the_guard_lets_what_reads_no_clock_through(snippet):
    assert wall_clock_reads(snippet) == []


def test_utc_pattern_catches_what_it_forbids():
    assert UTC_FROM_TZ_DATABASE.search("zone = ZoneInfo('UTC')")


def test_the_product_holds_nothing_of_the_shifted_clock():
    assert not _hits(_python_files(APP), lambda line: any(token in line for token in SHIFTED_CLOCK_TOKENS))
