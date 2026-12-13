"""ADR-AUT-18: no test and no automation code ever reaches a database it was not handed. The suite runs on a temporary
`SESSIONS_DB` (conftest), the automation package opens only the path it is given, and the app prints, before it is
ready, which database its automations use."""
from __future__ import annotations

import importlib
import inspect
import os
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.automation.store import AutomationStore

BACKEND = Path(__file__).resolve().parents[1]
REPO_ROOT = Path("D:/projetos/Pessoal/TaskNexus-publico")
AUTOMATION_PACKAGE = BACKEND / "app" / "automation"


def _norm(path) -> str:
    return os.path.normcase(os.path.realpath(str(path)))


def test_conftest_points_sessions_db_to_a_temp_file():
    path = os.environ.get("SESSIONS_DB")

    assert path and os.path.isabs(path)
    resolved = _norm(path)
    assert not resolved.startswith(_norm(BACKEND.parent)), "the suite database is inside the worktree"
    assert not resolved.startswith(_norm(REPO_ROOT)), "the suite database is inside the repository"
    assert resolved != _norm(REPO_ROOT / "backend" / "sessions.db")


def test_automation_package_never_reads_sessions_db_env():
    files = sorted(AUTOMATION_PACKAGE.rglob("*.py"))
    assert files, "the automation package was not found"
    connects = []
    for path in files:
        text = path.read_text(encoding="utf-8")
        relative = path.relative_to(AUTOMATION_PACKAGE).as_posix()
        assert "SESSIONS_DB" not in text, relative
        assert "sqlite3.connect" not in text, relative
        for line in text.splitlines():
            if re.search(r"os\.(getenv|environ)", line):
                assert not re.search(r"DB|sqlite|\.db\b", line, re.IGNORECASE), f"{relative}: {line.strip()}"
        connects += [(relative, line.strip()) for line in text.splitlines() if "aiosqlite.connect" in line]
    assert connects == [("store.py", "self._conn = await aiosqlite.connect(self.db_path)")]


@pytest.mark.parametrize("name", ["scheduler.py", "clock.py", "schedule_rules.py"])
def test_time_trigger_modules_open_no_database(name):
    """Phase 3 (C9): the scheduler, the clock and the rules of a schedule reach the data only through the store and
    the deps they are handed: no connection, no path of a database, no `SESSIONS_DB`."""
    text = (AUTOMATION_PACKAGE / name).read_text(encoding="utf-8")

    assert "SESSIONS_DB" not in text
    assert "aiosqlite" not in text and "sqlite3" not in text
    assert not re.search(r"\.db\b", text)
    env_reads = [line.strip() for line in text.splitlines() if re.search(r"os\.(getenv|environ)", line)]
    assert all(re.search(r"\bTZ\b", line) for line in env_reads), env_reads  # the clock reads TZ, nothing else


def test_automation_store_requires_db_path():
    parameter = inspect.signature(AutomationStore.__init__).parameters["db_path"]

    assert parameter.default is inspect.Parameter.empty
    with pytest.raises(TypeError):
        AutomationStore()  # type: ignore[call-arg]


def test_boot_line_names_the_database_before_backend_ready(tmp_path, monkeypatch, capsys):
    from tests.test_chat_endpoints import _boot

    with _boot(tmp_path, monkeypatch):
        import app.main as main_mod

        importlib.reload(main_mod)
        with TestClient(main_mod.app):
            pass
    out = capsys.readouterr().out

    line = next(text for text in out.splitlines() if text.startswith("==> Automações: banco "))
    assert line == (
        f"==> Automações: banco {os.path.abspath(str(tmp_path / 'sessions.db'))}; "
        "0 reconciliadas; 0 em espera; 0 na fila"
    )
    assert out.index("==> Automações: banco ") < out.index("==> Backend pronto")
