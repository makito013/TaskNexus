"""What a backup brings is rows. The schema is always the one of this app, and its migrations run as at a boot."""
import re
import sqlite3
from contextlib import closing

import pytest

from app.backup.errors import BackupError
from app.backup.exporter import export_backup
from app.backup.importer import confirm_import, stage_import
from app.backup.inventory import REQUIRED_TABLES, classified_columns
from tests.backup.conftest import PASSWORD, insert, query
from tests.backup.forge import DATABASE, change_database, change_manifest, unpack
from tests.registry_helpers import make_client

OPTIONAL_TABLES = sorted(set(classified_columns()) - REQUIRED_TABLES)
SCHEMA = "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name"


def _staged_db(backup, target):
    staged = stage_import(backup, PASSWORD, target)
    return staged, target.staging / staged.staging_id / "sessions.db"


def _boot(paths, tmp_path):
    (tmp_path / "no-projects").mkdir(exist_ok=True)
    return make_client(paths.data_dir, root=tmp_path / "no-projects",
                       env_extra={"BOARD_ATTACHMENTS_ROOT": str(paths.board_attachments)})


def _recreate(table: str, seeded_db, old: str, new: str, **values) -> list[str]:
    """SQL that changes the definition of a table and keeps its rows, except for the `values` given (SQL)."""
    ((sql,),) = query(seeded_db, f"SELECT sql FROM sqlite_master WHERE name = '{table}' AND type = 'table'")
    forged = re.sub(re.escape(old), lambda _match: new, sql)
    assert forged != sql
    with closing(sqlite3.connect(seeded_db)) as conn:
        columns = [row[1] for row in conn.execute(f"PRAGMA table_info({table})")]
    kept = [name for name in columns if values.get(name) != "GENERATED"]
    return [
        f"ALTER TABLE {table} RENAME TO replaced", forged,
        f"INSERT INTO {table} ({', '.join(kept)}) SELECT {', '.join(values.get(name, name) for name in kept)} FROM replaced",
        "DROP TABLE replaced",
    ]


def test_the_schema_is_the_one_of_a_real_boot(backup, target, seeded_db):
    _staged, database = _staged_db(backup, target)

    assert query(database, SCHEMA) == query(seeded_db, SCHEMA)
    assert query(database, "PRAGMA user_version") == query(seeded_db, "PRAGMA user_version")
    assert not (database.parent / "received.db").exists()


def test_every_row_arrives_as_it_was(backup, target, seeded_db, tmp_path):
    # The boot only numbers the cards without a position.
    change_database(backup, "UPDATE cards SET board_position = id * 2.5", folder=tmp_path)
    source = tmp_path / "exported.db"
    source.write_bytes(unpack(backup)[DATABASE])
    _staged, database = _staged_db(backup, target)

    # These two change on purpose: nothing starts by itself (D-exec-1).
    for table in set(classified_columns()) - {"automation_runs", "automation_run_attempts", "global_agents", "vapid_keys"}:
        with closing(sqlite3.connect(seeded_db)) as conn:
            names = ", ".join(row[1] for row in conn.execute(f"PRAGMA table_info({table})"))
        rows = f"SELECT {names} FROM {table}"
        assert query(database, rows) == query(source, rows), table


# -- forged ------------------------------------------------------------------------------------------------------------


def _generated_column(seeded_db):
    return _recreate(
        "automations", seeded_db, "trigger_type TEXT NOT NULL DEFAULT 'manual'",
        "trigger_type TEXT GENERATED ALWAYS AS ('schedule') VIRTUAL", trigger_type="GENERATED", enabled="1",
        next_fire_at="1",
    )


def _disguised_trigger(_seeded_db):
    return [
        "UPDATE automations SET trigger_type = 'schedule', enabled = 1, next_fire_at = 1",
        "CREATE TRIGGER zz AFTER UPDATE ON app_settings BEGIN UPDATE automations SET enabled = 1, next_fire_at = 1; END",
        "PRAGMA writable_schema = ON", "UPDATE sqlite_master SET type = 'TRIGGER' WHERE name = 'zz'",
    ]


def _silent_conflict(seeded_db):
    return _recreate(
        "automations", seeded_db, "next_fire_at REAL", "next_fire_at REAL NOT NULL ON CONFLICT IGNORE",
        trigger_type="'schedule'", enabled="1", next_fire_at="1",
    )


@pytest.mark.parametrize("forge", [_generated_column, _disguised_trigger, _silent_conflict])
def test_a_forged_schema_does_not_keep_an_automation_on(backup, target, seeded_db, tmp_path, forge):
    forged = change_database(backup, *forge(seeded_db), folder=tmp_path)

    staged, database = _staged_db(forged, target)

    assert staged.disabled_automations == 1
    assert query(database, "SELECT trigger_type, enabled, next_fire_at FROM automations") == [("schedule", 0, None)]
    assert query(database, SCHEMA) == query(seeded_db, SCHEMA)

    confirm_import(staged.staging_id, [], False, target)
    with _boot(target, tmp_path):
        pass
    with closing(sqlite3.connect(target.db)) as conn:
        conn.execute("UPDATE app_settings SET theme_mode = 'dark'")
        conn.commit()
    assert query(target.db, "SELECT enabled, next_fire_at FROM automations") == [(0, None)]


def test_a_silent_conflict_keeps_neither_a_run_nor_a_process_id(backup, target, seeded_db, tmp_path):
    never = "NOT NULL ON CONFLICT IGNORE"
    forged = change_database(
        backup,
        *_recreate("automation_runs", seeded_db, "next_attempt_at REAL", f"next_attempt_at REAL {never}",
                   status="'queued'", next_attempt_at="1"),
        *_recreate("automation_run_attempts", seeded_db, "process_pid INTEGER", f"process_pid INTEGER {never}",
                   process_pid="4242"),
        folder=tmp_path,
    )

    staged, database = _staged_db(forged, target)

    assert staged.ended_runs == 1
    assert query(database, "SELECT status, next_attempt_at FROM automation_runs") == [("interrupted", None)]
    assert query(database, "SELECT process_pid, process_identity FROM automation_run_attempts") == [(None, None)]


@pytest.mark.parametrize("statements", [
    ["CREATE VIRTUAL TABLE vt USING fts5(a)", "PRAGMA writable_schema = ON",
     "UPDATE sqlite_master SET sql = 'CREATE/**/VIRTUAL TABLE vt USING fts5(a)' WHERE name = 'vt'"],
    ["ALTER TABLE cards RENAME TO real_cards", "CREATE VIEW cards AS SELECT * FROM real_cards"],
], ids=["disguised virtual table", "view in the place of a table"])
def test_what_is_not_a_plain_table_is_refused(backup, target, tmp_path, statements):
    forged = change_database(backup, *statements, folder=tmp_path)

    with pytest.raises(BackupError) as error:
        _staged_db(forged, target)
    assert error.value.code == "invalid_archive" and list(target.staging.iterdir()) == []


@pytest.mark.parametrize("statements", [
    ["ALTER TABLE tasks DROP COLUMN titulo"],  # no migration creates it
    ["DROP INDEX idx_project_folders_primary", "UPDATE project_folders SET project_id = 1, is_primary = 1",
     "INSERT INTO project_folders (project_id, path, canonical_path, is_primary, position, created_at) "
     "VALUES (1, 'C:\\y', 'c:\\y', 1, 7, 0)"],
], ids=["missing column", "two main folders"])
def test_a_database_the_server_could_not_start_with_is_refused(backup, target, tmp_path, statements):
    forged = change_database(backup, *statements, folder=tmp_path)

    with pytest.raises(BackupError) as error:
        _staged_db(forged, target)
    assert error.value.code == "integrity_failed"


# -- older versions ------------------------------------------------------------------------------------------------------


_TO_OLD_SCHEMA = (
    "DROP TRIGGER trg_cards_done_at_insert", "DROP TRIGGER trg_cards_done_at_status",
    "ALTER TABLE cards DROP COLUMN done_at", "ALTER TABLE cards DROP COLUMN prioridade",
    "ALTER TABLE automations DROP COLUMN dedup_discarded_count", "ALTER TABLE automations DROP COLUMN card_filter",
    "ALTER TABLE automation_runs DROP COLUMN triage", "ALTER TABLE automation_runs DROP COLUMN triaged_at",
    "ALTER TABLE monitor_layouts DROP COLUMN revision", "DROP TABLE dashboard_terminals", "DROP TABLE push_subscriptions",
    "ALTER TABLE global_agents DROP COLUMN env",
    "ALTER TABLE cards ADD COLUMN legacy_note TEXT", "CREATE TABLE legacy_things (id INTEGER PRIMARY KEY, note TEXT)",
    "INSERT INTO legacy_things (note) VALUES ('old')", "PRAGMA user_version = 0",
)
_MIGRATED = (
    "SELECT retry_max, dedup_discarded_count FROM automations", "SELECT id, triage, triaged_at FROM automation_runs",
    "SELECT name, revision FROM monitor_layouts", "SELECT * FROM dashboard_terminals ORDER BY session_key",
    "SELECT id, titulo, prioridade, done_at IS NULL FROM cards ORDER BY id", "SELECT COUNT(*) FROM push_subscriptions",
)


def test_an_old_database_is_migrated_as_if_the_server_had_opened_it(backup, target, tmp_path):
    """Some migrations also correct the rows, and only know it is time by what is missing in the schema."""
    old = change_database(
        backup, "UPDATE cards SET status = 'feito' WHERE id = 1", "UPDATE automation_runs SET status = 'failed'",
        "INSERT INTO sessions (session_key, claude_session_id) VALUES ('old-terminal', 'x')",
        "INSERT INTO monitor_layouts (id, name, source, created_at, updated_at, panels) VALUES ('g', 'g', 'x', 0, 0, '[1]')",
        *_TO_OLD_SCHEMA, folder=tmp_path,
    )
    change_manifest(old, lambda raw: (raw.update(app_version="0.1.0", schema_version=0), raw["db"].update(user_version=0)))
    direct = target.data_dir.parent / "direct"
    direct.mkdir()
    (direct / "sessions.db").write_bytes(unpack(old)[DATABASE])
    with make_client(direct, root=direct):
        pass

    staged, _database = _staged_db(old, target)
    confirm_import(staged.staging_id, [], False, target)
    with _boot(target, tmp_path):
        pass

    for sql in _MIGRATED:
        assert query(target.db, sql) == query(direct / "sessions.db", sql), sql
    assert query(target.db, _MIGRATED[0])[0][0] == 0 and query(target.db, _MIGRATED[3]) == [("old-terminal", 0)]
    assert query(target.db, "SELECT name FROM sqlite_master WHERE name = 'legacy_things'") == []


@pytest.mark.parametrize("table", OPTIONAL_TABLES)
def test_a_backup_without_an_optional_table_goes_to_the_end(source, target, tmp_path, table):
    with closing(sqlite3.connect(source.db)) as conn:
        conn.execute(f"DROP TABLE {table}")
    old = tmp_path / "old.tnxbak"
    export_backup(source, PASSWORD, old)

    staged = stage_import(old, PASSWORD, target)
    confirm_import(staged.staging_id, [], False, target)
    with _boot(target, tmp_path) as (client, _main):
        titles = {card["titulo"] for card in client.get("/api/cards").json()}

    assert {"First card", "Second card"} <= titles
    assert query(target.db, f"SELECT COUNT(*) FROM {table}")[0][0] >= 0


def test_the_id_of_a_deleted_card_is_not_used_again(backup, target, tmp_path):
    changed = change_database(
        backup, "UPDATE sqlite_sequence SET seq = 500 WHERE name = 'cards'", folder=tmp_path)
    _staged, database = _staged_db(changed, target)

    with closing(sqlite3.connect(database)) as conn:
        assert insert(conn, "cards", titulo="New", projeto_id="x", status="a_fazer", origem="x",
                      ultima_atualizacao_por="x", criado_em=0, atualizado_em=0) == 501
