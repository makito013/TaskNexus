from __future__ import annotations

import hashlib
import json
import os
import shutil
import sqlite3
import stat
import sys
import threading
from contextlib import closing
from types import SimpleNamespace

import pytest

from app.backup import snapshot as snapshot_mod
from app.backup.errors import BackupError
from app.backup.inventory import COUNTED_TABLES, REQUIRED_TABLES
from app.backup.snapshot import make_snapshot
from app.version import SCHEMA_VERSION


def _query(path, sql):
    with closing(sqlite3.connect(path)) as conn:
        return conn.execute(sql).fetchall()



@pytest.fixture
def dest(tmp_path):
    folder = tmp_path / "out"
    folder.mkdir()
    return folder / "snapshot.db"


def _refused(db, dest) -> BackupError:
    secrets = {}
    with pytest.raises(BackupError) as error:
        make_snapshot(db, dest, secrets_out=secrets)
    assert secrets == {}
    assert list(dest.parent.iterdir()) == []
    return error.value


def test_counts_match_the_source(seeded_db, dest):
    result = make_snapshot(seeded_db, dest, secrets_out={})

    expected = {name: _query(seeded_db, f"SELECT COUNT(*) FROM {table}")[0][0] for name, table in COUNTED_TABLES.items()}
    assert all(expected.values()), "the seed must populate every counted table"
    assert result.counts == expected
    assert result.absent_tables == ()
    assert result.user_version == SCHEMA_VERSION
    for name, table in COUNTED_TABLES.items():
        assert _query(dest, f"SELECT COUNT(*) FROM {table}")[0][0] == expected[name]


def test_secrets_leave_the_file_and_are_handed_over(seeded_db, dest, seeded_secrets):
    secrets = {}
    make_snapshot(seeded_db, dest, secrets_out=secrets)

    # Before anything reopens the database: one file, and the values are nowhere in its bytes.
    assert [path.name for path in dest.parent.iterdir()] == [dest.name]
    content = dest.read_bytes()
    pem_line = seeded_secrets.private_pem.splitlines()[1]
    for value in (seeded_secrets.agent_token, seeded_secrets.second_agent_token, seeded_secrets.push_auth, pem_line):
        assert value.encode() not in content

    assert json.loads(secrets["agents"]["claude-1"])["ANTHROPIC_AUTH_TOKEN"] == seeded_secrets.agent_token
    assert set(secrets["agents"]) == {"claude-1", "gemini-1"}, "an agent without variables has nothing to restore"
    assert secrets["vapid"]["private_pem"] == seeded_secrets.private_pem
    assert secrets["vapid"]["id"] == 1
    assert _query(dest, "SELECT COUNT(*) FROM global_agents WHERE env IS NOT NULL") == [(0,)]
    assert _query(dest, "SELECT COUNT(*) FROM vapid_keys") == [(0,)]
    assert _query(dest, "SELECT COUNT(*) FROM push_subscriptions") == [(0,)]


def test_secret_left_in_the_free_pages_of_the_source_does_not_travel(seeded_db, dest):
    old_token = "sk-old-token-rotated-away"
    with closing(sqlite3.connect(seeded_db)) as conn:
        conn.execute("PRAGMA secure_delete=OFF")
        conn.execute("CREATE TABLE scratch (value TEXT)")
        conn.executemany("INSERT INTO scratch VALUES (?)", [(old_token + "x" * 3000,)] * 20)
        conn.commit()
        conn.execute("DROP TABLE scratch")
        conn.commit()
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    assert old_token.encode() in seeded_db.read_bytes(), "the scenario needs the old value in a free page"

    make_snapshot(seeded_db, dest, secrets_out={})

    assert old_token.encode() not in dest.read_bytes()


def test_data_of_this_machine_is_cleared(seeded_db, dest):
    make_snapshot(seeded_db, dest, secrets_out={})

    assert _query(dest, "SELECT DISTINCT cli_path, cli_version, runtime_owner_pid FROM chat_sessions") == [(None,) * 3]
    assert _query(dest, "SELECT process_pid, process_identity FROM automation_run_attempts") == [(None, None)]
    # Folders stay: only the import knows where they go.
    assert _query(dest, "SELECT cwd FROM chat_sessions LIMIT 1") == _query(seeded_db, "SELECT cwd FROM chat_sessions LIMIT 1")


def test_snapshot_is_a_single_private_file_in_rollback_mode(seeded_db, dest):
    assert _query(seeded_db, "PRAGMA journal_mode") == [("wal",)]

    make_snapshot(seeded_db, dest, secrets_out={})

    assert _query(dest, "PRAGMA journal_mode") == [("delete",)]
    assert _query(dest, "PRAGMA integrity_check") == [("ok",)]
    if sys.platform != "win32":
        assert stat.S_IMODE(dest.stat().st_mode) == 0o600


def test_source_is_not_changed(seeded_db, dest):
    before = hashlib.sha256(seeded_db.read_bytes()).hexdigest()

    make_snapshot(seeded_db, dest, secrets_out={})

    assert hashlib.sha256(seeded_db.read_bytes()).hexdigest() == before


def test_rows_still_in_the_wal_are_copied(seeded_db, dest):
    with closing(sqlite3.connect(seeded_db)) as writer:
        writer.execute("PRAGMA wal_autocheckpoint=0")
        writer.execute("UPDATE cards SET titulo = 'only in the wal' WHERE id = 1")
        writer.commit()
        assert b"only in the wal" not in seeded_db.read_bytes()

        make_snapshot(seeded_db, dest, secrets_out={})

    assert _query(dest, "SELECT titulo FROM cards WHERE id = 1") == [("only in the wal",)]


def test_wal_left_by_a_killed_server_is_read(seeded_db, dest, tmp_path):
    crashed = tmp_path / "crashed" / "sessions.db"
    crashed.parent.mkdir()
    with closing(sqlite3.connect(seeded_db)) as writer:
        writer.execute("PRAGMA wal_autocheckpoint=0")
        writer.execute("UPDATE cards SET titulo = 'only in the wal' WHERE id = 1")
        writer.commit()
        shutil.copyfile(seeded_db, crashed)
        shutil.copyfile(f"{seeded_db}-wal", f"{crashed}-wal")

    make_snapshot(crashed, dest, secrets_out={})

    assert _query(dest, "SELECT titulo FROM cards WHERE id = 1") == [("only in the wal",)]


def test_finishes_and_stays_consistent_while_the_app_keeps_writing(seeded_db, dest, monkeypatch):
    """One commit between every two steps: without the read transaction the copy would start over forever."""
    monkeypatch.setattr(snapshot_mod, "PAGES_PER_STEP", 4)
    steps = []
    with closing(sqlite3.connect(seeded_db, isolation_level=None, check_same_thread=False)) as writer:
        cards_before = writer.execute("SELECT COUNT(*) FROM cards").fetchone()[0]

        def write_a_pair(_fraction):
            steps.append(1)
            if len(steps) > 5000:
                raise TimeoutError("the copy keeps starting over")
            writer.execute("BEGIN")
            for table in ("cards", "tasks"):
                columns = [row[1] for row in writer.execute(f"PRAGMA table_info({table})") if row[1] != "id"]
                names = ", ".join(columns)
                writer.execute(f"INSERT INTO {table} ({names}) SELECT {names} FROM {table} WHERE id = 1")
            writer.execute("COMMIT")

        result = make_snapshot(seeded_db, dest, secrets_out={}, progress=write_a_pair)
        cards_after = writer.execute("SELECT COUNT(*) FROM cards").fetchone()[0]

    assert len(steps) > 5
    assert cards_after == cards_before + len(steps)
    assert result.counts["cards"] == cards_before, "the copy is the database as it was when it started"
    assert _query(dest, "PRAGMA integrity_check") == [("ok",)]


def test_concurrent_writer_thread(seeded_db, dest):
    stop, failures = threading.Event(), []

    def write():
        try:
            with closing(sqlite3.connect(seeded_db, timeout=10)) as conn:
                while not stop.is_set():
                    conn.execute("UPDATE cards SET titulo = titulo || '.' WHERE id = 1")
                    conn.commit()
        except sqlite3.Error as exc:
            failures.append(exc)

    writer = threading.Thread(target=write)
    writer.start()
    try:
        make_snapshot(seeded_db, dest, secrets_out={})
    finally:
        stop.set()
        writer.join(timeout=30)

    assert failures == []
    assert _query(dest, "PRAGMA integrity_check") == [("ok",)]


def test_progress_goes_up_to_the_end(seeded_db, dest, monkeypatch):
    monkeypatch.setattr(snapshot_mod, "PAGES_PER_STEP", 8)
    seen = []

    make_snapshot(seeded_db, dest, secrets_out={}, progress=seen.append)

    assert seen == sorted(seen)
    assert seen[-1] == 1.0


@pytest.mark.parametrize("table", sorted(REQUIRED_TABLES))
def test_missing_required_table_is_refused(seeded_db, dest, table):
    with closing(sqlite3.connect(seeded_db)) as conn:
        conn.execute(f"DROP TABLE {table}")
        conn.commit()

    error = _refused(seeded_db, dest)

    assert error.code == "missing_required"
    assert error.detail == {"tables": [table]}


def test_database_of_an_older_version(seeded_db, dest):
    with closing(sqlite3.connect(seeded_db)) as conn:
        for table in ("automations", "push_subscriptions", "vapid_keys"):
            conn.execute(f"DROP TABLE {table}")
        conn.execute("ALTER TABLE global_agents DROP COLUMN env")
        conn.commit()
    secrets = {}

    result = make_snapshot(seeded_db, dest, secrets_out=secrets)

    assert result.absent_tables == ("automations", "push_subscriptions", "vapid_keys")
    assert result.counts["automations"] == 0
    assert result.counts["agents"] == 3
    assert secrets == {"agents": {}, "vapid": None}


def test_missing_database_is_refused_and_not_created(tmp_path, dest):
    missing = tmp_path / "nowhere.db"

    assert _refused(missing, dest).code == "database_not_found"
    assert not missing.exists()


def test_empty_file_is_refused(tmp_path, dest):
    empty = tmp_path / "empty.db"
    empty.touch()

    assert _refused(empty, dest).code == "missing_required"


def test_file_that_is_not_a_database_is_refused(tmp_path, dest):
    text = tmp_path / "text.db"
    text.write_bytes(b"this is not a database " * 200)

    assert _refused(text, dest).code == "integrity_failed"


def test_not_enough_disk_space(seeded_db, dest, monkeypatch):
    monkeypatch.setattr(snapshot_mod.shutil, "disk_usage", lambda _path: SimpleNamespace(free=1))

    error = _refused(seeded_db, dest)

    assert error.code == "insufficient_space"
    assert error.detail["required_bytes"] == seeded_db.stat().st_size * 3


def test_failure_in_the_middle_leaves_no_file(seeded_db, dest):
    secrets = {}

    def cancel(_fraction):
        raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        make_snapshot(seeded_db, dest, secrets_out=secrets, progress=cancel)

    assert list(dest.parent.iterdir()) == []
    assert secrets == {}


def test_secret_without_a_rule_stops_the_backup(seeded_db, dest, monkeypatch):
    monkeypatch.setitem(snapshot_mod.SECRET_COLUMNS, "cards", ("titulo",))

    error = _refused(seeded_db, dest)

    assert error.code == "sanitize_failed"
    assert error.detail == {"column": "cards.titulo"}


def test_existing_file_is_never_overwritten(seeded_db, dest):
    dest.write_text("keep me", encoding="utf-8")

    with pytest.raises(FileExistsError):
        make_snapshot(seeded_db, dest, secrets_out={})

    assert dest.read_text(encoding="utf-8") == "keep me"


def test_path_with_spaces_accents_and_uri_characters(seeded_db, tmp_path):
    folder = tmp_path / "pasta é 100% #1"
    folder.mkdir()
    source = folder / "sessions.db"
    shutil.copyfile(seeded_db, source)

    make_snapshot(source, folder / "cópia.db", secrets_out={})

    assert _query(folder / "cópia.db", "PRAGMA integrity_check") == [("ok",)]
    assert os.path.getsize(folder / "cópia.db") > 0
