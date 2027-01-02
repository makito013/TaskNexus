"""The inventory against the real schema: a column nobody classified would leak a secret or keep a dead path."""
from __future__ import annotations

import json
import re
import sqlite3
from contextlib import closing

import pytest

from app.backup import inventory

ABSOLUTE_PATH = re.compile(r"^(?:[A-Za-z]:[\\/]|\\\\|/)")
# Plain columns that may hold something that looks like an absolute path, and why that is right.
PATH_SCAN_EXEMPT = {
    ("automations", "command"): "an instruction may start with a slash command",
    ("workspace_registry_meta", "value"): "the root the one-time seed ran with, never read back",
}


def _real_columns(conn: sqlite3.Connection) -> dict[str, dict[str, bool]]:
    """table -> column -> nullable, without the internal tables of SQLite."""
    tables = [name for (name,) in conn.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'"
    )]
    return {
        table: {row[1]: not row[3] and not row[5] for row in conn.execute(f'PRAGMA table_info("{table}")')}
        for table in tables
    }


def _strings(value):
    if isinstance(value, dict):
        for item in value.values():
            yield from _strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from _strings(item)
    elif isinstance(value, str):
        yield value
        if value[:1] in "[{":
            try:
                yield from _strings(json.loads(value))
            except ValueError:
                pass


def test_every_column_of_a_real_boot_is_classified(seeded_db):
    with closing(sqlite3.connect(seeded_db)) as conn:
        real = {(table, column) for table, columns in _real_columns(conn).items() for column in columns}
    known = {(table, column) for table, columns in inventory.classified_columns().items() for column in columns}
    known |= {(table, column) for table, column in real if table in inventory.EMPTY_TABLES}

    assert sorted(real - known) == [], "classify these columns in app/backup/inventory.py"
    assert sorted(known - real) == [], "these columns are not in the schema any more"


def test_special_tables_exist_and_cleared_columns_are_nullable(seeded_db):
    with closing(sqlite3.connect(seeded_db)) as conn:
        real = _real_columns(conn)

    assert inventory.REQUIRED_TABLES <= set(real)
    assert set(inventory.COUNTED_TABLES.values()) <= set(real)
    assert inventory.EMPTY_TABLES <= set(real)
    for table, columns in inventory.CLEARED_COLUMNS.items():
        for column in columns:
            assert real[table][column], f"{table}.{column} cannot be set to NULL"


def test_no_plain_column_holds_an_absolute_path(seeded_db):
    found = []
    with closing(sqlite3.connect(seeded_db)) as conn:
        for table, columns in inventory.PLAIN_COLUMNS.items():
            for column in columns:
                if (table, column) in PATH_SCAN_EXEMPT:
                    continue
                for (value,) in conn.execute(f'SELECT "{column}" FROM "{table}" WHERE typeof("{column}") = \'text\''):
                    found += [(table, column, text) for text in _strings(value) if ABSOLUTE_PATH.match(text)]

    assert found == []


def test_a_column_classified_twice_is_refused(monkeypatch):
    monkeypatch.setitem(inventory.CLEARED_COLUMNS, "cards", ("titulo",))

    with pytest.raises(ValueError, match="cards.titulo"):
        inventory.classified_columns()


def test_only_portable_settings_of_the_env_file_travel():
    for name in ("PROJECTS_ROOT", "SESSIONS_DB", "CHAT_CLI_PATH", "CHAT_ALLOWED_HOSTS", "CHAT_ALLOWED_ORIGINS",
                 "HOOK_LOOPBACK_PORT", "HOOK_CALLBACK_BASE_URL", "CHAT_RETENTION_DRY_RUN_ONLY"):
        assert name not in inventory.ENV_ALLOWLIST
        assert not inventory.ENV_SECRET_PATTERN.search(name)
    for name in ("OPENAI_API_KEY", "GH_TOKEN", "client_secret", "DB_PASSWORD"):
        assert inventory.ENV_SECRET_PATTERN.search(name)


@pytest.mark.parametrize("name, is_path", [
    ("CLAUDE_CONFIG_DIR", True), ("CODEX_HOME", True), ("TOOL_PATH", True),
    ("PATH", False), ("ANTHROPIC_AUTH_TOKEN", False), ("HOMEPAGE", False),
])
def test_agent_variables_that_hold_a_path(name, is_path):
    assert bool(inventory.AGENT_ENV_PATH_PATTERN.fullmatch(name)) is is_path
