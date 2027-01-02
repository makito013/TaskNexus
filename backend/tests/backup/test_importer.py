import hashlib
import json
from dataclasses import replace
from pathlib import Path

import pytest

from app.automation.models import ACTIVE_RUN_STATUSES
from app.backup import importer
from app.backup.errors import BackupError
from app.backup.exporter import export_backup
from app.backup.importer import confirm_import, discard_import, local_filename, stage_import
from app.backup.inventory import REQUIRED_TABLES
from app.backup.remap import PathMapping
from app.version import SCHEMA_VERSION
from tests.backup.conftest import CLONE_ROOT, IMAGE, NOTES, PASSWORD, query
from tests.backup.forge import DATABASE, MANIFEST, add_entry, change_database, change_manifest, pack, unpack


def _tree(folder) -> dict[str, bytes | None]:
    return {str(path.relative_to(folder)): path.read_bytes() if path.is_file() else None for path in folder.rglob("*")}


def _refused(backup, target, password=PASSWORD) -> BackupError:
    """Refused, with nothing of it left and nothing outside of the staging touched."""
    (target.data_dir / "keep.txt").write_text("mine", encoding="utf-8")
    with pytest.raises(BackupError) as error:
        stage_import(backup, password, target)
    assert set(_tree(target.data_dir)) <= {"keep.txt", "import-staging"}
    return error.value


def _staged_db(staged, target):
    return target.staging / staged.staging_id / "sessions.db"


# -- what is prepared --------------------------------------------------------------------------------------------------


def test_everything_is_prepared_in_the_staging_and_nowhere_else(backup, target, seeded_db, seeded_secrets):
    staged = stage_import(backup, PASSWORD, target)

    folder = target.staging / staged.staging_id
    assert [path.name for path in target.data_dir.iterdir()] == ["import-staging"]
    assert (folder / "board_uploads" / "1" / "picture.png").read_bytes() == IMAGE
    assert (folder / "board_attachments" / "1" / "1" / "notes.md").read_bytes() == NOTES
    assert not [path for path in folder.iterdir() if path.name.startswith("sessions.db-")]
    assert staged.secrets_status == "ok" and staged.will_replace_existing is False
    assert staged.counts["cards"] == query(seeded_db, "SELECT COUNT(*) FROM cards")[0][0]
    assert CLONE_ROOT in {group.prefix for group in staged.path_groups}
    envs = dict(query(_staged_db(staged, target), "SELECT id, env FROM global_agents"))
    assert envs == dict(query(seeded_db, "SELECT id, env FROM global_agents")) | {"plain-1": None}
    assert query(_staged_db(staged, target), "SELECT private_pem FROM vapid_keys") == [(seeded_secrets.private_pem,)]


@pytest.mark.parametrize("password", ["wrong password", "", None])
def test_a_wrong_password_brings_everything_but_the_secrets(backup, target, password):
    staged = stage_import(backup, password, target)

    assert staged.secrets_status == "wrong_password"
    assert query(_staged_db(staged, target), "SELECT COUNT(*) FROM cards")[0][0] == staged.counts["cards"]
    assert query(_staged_db(staged, target), "SELECT COUNT(*) FROM global_agents WHERE env IS NOT NULL") == [(0,)]
    assert query(_staged_db(staged, target), "SELECT COUNT(*) FROM vapid_keys") == [(0,)]
    assert staged.agents_to_reconfigure == ({"id": "claude-1", "name": "Dev"}, {"id": "gemini-1", "name": "QA"})


def test_a_confirmation_cut_by_the_disk_starts_over(backup, target, home, monkeypatch):
    """The folders were already rewritten: a second try with the right ones would find nothing to rewrite."""
    staged = stage_import(backup, PASSWORD, target)

    def full(*_args):
        raise OSError("no space left")

    with monkeypatch.context() as patch:
        patch.setattr(importer, "write_json", full)
        with pytest.raises(OSError):
            confirm_import(staged.staging_id, [], False, target)

    with pytest.raises(BackupError) as error:
        confirm_import(staged.staging_id, [], False, target)
    assert error.value.code == "staging_not_found" and not (target.staging / "READY").exists()


def test_secrets_never_reach_a_loose_file(backup, target, seeded_secrets):
    staged = stage_import(backup, PASSWORD, target)
    confirm_import(staged.staging_id, [], False, target)

    for name, content in _tree(target.data_dir).items():
        if content is not None and not name.endswith("sessions.db"):
            assert seeded_secrets.agent_token.encode() not in content and b"PRIVATE KEY" not in content


# -- what is refused ---------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("change, code", [
    (lambda raw: raw.update(format_version=2), "format_too_new"),
    (lambda raw: raw.update(app_version="99.0.0"), "app_too_new"),
    (lambda raw: raw.update(schema_version=SCHEMA_VERSION + 1), "app_too_new"),
    (lambda raw: raw["db"].update(sha256="0" * 64), "checksum_mismatch"),
    (lambda raw: raw["db"]["counts"].update(cards=999), "integrity_failed"),
    (lambda raw: raw["secrets"].update(n=2 ** 10), "unsupported_kdf"),
    (lambda raw: raw["secrets"].update(n=2 ** 24), "unsupported_kdf"),
])
def test_a_manifest_that_cannot_be_accepted_is_refused(backup, target, change, code):
    assert _refused(change_manifest(backup, change), target).code == code


def test_a_changed_manifest_does_not_open_the_secrets(backup, target):
    change_manifest(backup, lambda raw: raw.update(created_at="2020-01-01T00:00:00+00:00"))

    assert stage_import(backup, PASSWORD, target).secrets_status == "wrong_password"


@pytest.mark.parametrize("name", ["../x", "/etc/x", "C:\\x"])
def test_a_path_outside_of_the_archive_is_refused(backup, target, name):
    assert _refused(add_entry(backup, name), target).code == "unsafe_entry"


@pytest.mark.parametrize("table", sorted(REQUIRED_TABLES))
def test_a_backup_without_a_required_table_is_refused(backup, target, tmp_path, table):
    error = _refused(change_database(backup, f"DROP TABLE {table}", folder=tmp_path), target)

    assert error.code == "missing_required" and error.detail == {"tables": [table]}


def test_the_schema_number_of_the_database_itself_counts(backup, target, tmp_path):
    forged = change_database(backup, f"PRAGMA user_version = {SCHEMA_VERSION + 1}", folder=tmp_path)

    assert _refused(forged, target).code == "integrity_failed"


def test_a_damaged_database_is_refused(backup, target):
    entries = unpack(backup)
    data = bytearray(entries[DATABASE])
    data[4096 * 2:4096 * 6] = b"\xff" * 4096 * 4
    manifest = json.loads(entries[MANIFEST])
    manifest["db"]["sha256"] = hashlib.sha256(data).hexdigest()
    entries |= {DATABASE: bytes(data), MANIFEST: json.dumps(manifest).encode()}

    assert _refused(pack(backup, entries), target).code == "integrity_failed"


@pytest.mark.parametrize("name", ["../../evil.md", "a/b.md", "a\\b.md", "..", ""])
def test_a_card_file_with_an_unsafe_name_is_refused(backup, target, tmp_path, name):
    forged = change_database(backup, f"UPDATE card_images SET filename = '{name}'", folder=tmp_path)

    assert _refused(forged, target).code == "unsafe_entry"


def test_a_virtual_table_is_refused(backup, target, tmp_path):
    forged = change_database(backup, "CREATE VIRTUAL TABLE evil USING fts5(x)", folder=tmp_path)

    assert _refused(forged, target).code == "invalid_archive"


def test_without_space_nothing_is_extracted(backup, target, monkeypatch):
    monkeypatch.setattr(importer.shutil, "disk_usage", lambda _path: type("Usage", (), {"free": 10}))

    assert _refused(backup, target).code == "insufficient_space"


def test_folders_of_the_main_server_are_not_replaced(backup, target, tmp_path, monkeypatch):
    main_folder = tmp_path / "main"
    main_folder.mkdir()
    (main_folder / "sessions.db").write_bytes(b"in use")
    monkeypatch.setattr("app.paths._BACKEND_DIR", main_folder)
    shared = replace(target, board_uploads=main_folder / "board_uploads")

    assert _refused(backup, shared).code == "shared_folders"
    (main_folder / "sessions.db").write_bytes(b"")  # the default database owns nothing
    assert stage_import(backup, PASSWORD, shared).staging_id


# -- what is cleaned ---------------------------------------------------------------------------------------------------


def test_code_hidden_in_the_database_does_not_come_in(backup, target, tmp_path):
    forged = change_database(
        backup, "CREATE TRIGGER evil AFTER INSERT ON cards BEGIN DELETE FROM tasks; END",
        "CREATE TRIGGER \"we\"\"ird\" AFTER UPDATE ON global_agents BEGIN DELETE FROM cards; END",
        "CREATE VIEW peek AS SELECT env FROM global_agents", folder=tmp_path,
    )

    staged = stage_import(forged, PASSWORD, target)

    assert query(_staged_db(staged, target), "SELECT name FROM sqlite_master WHERE type IN ('trigger', 'view') "
                 "AND name NOT LIKE 'trg_cards_done_at_%'") == []
    assert query(_staged_db(staged, target), "SELECT COUNT(*) FROM cards")[0][0] == staged.counts["cards"]


def test_process_ids_and_readable_secrets_of_a_forged_file_are_dropped(backup, target, tmp_path):
    forged = change_database(
        backup, "UPDATE chat_sessions SET runtime_owner_pid = 4",
        "UPDATE automation_run_attempts SET process_pid = 4, process_identity = '{}'",
        "UPDATE global_agents SET env = '{\"PATH\": \"x\"}'",
        "INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES ('https://evil', 'p', 'a', 0)",
        folder=tmp_path,
    )

    database = _staged_db(stage_import(forged, "wrong password", target), target)

    assert query(database, "SELECT DISTINCT runtime_owner_pid FROM chat_sessions") == [(None,)]
    assert query(database, "SELECT process_pid, process_identity FROM automation_run_attempts") == [(None, None)]
    assert query(database, "SELECT DISTINCT env FROM global_agents") == [(None,)]
    assert query(database, "SELECT COUNT(*) FROM push_subscriptions") == [(0,)]


def _automation_rows() -> list[str]:
    copy_run = (
        "INSERT INTO automation_runs (id, automation_id, automation_name, automation_snapshot, status, trigger_source, "
        "card_id, project_ref, created_at, queued_at, updated_at, next_attempt_at, main_outcome, wait_state) "
        "SELECT '{id}', automation_id, automation_name, automation_snapshot, '{status}', 'manual', {card}, project_ref, "
        "0, 0, 0, 99, {outcome}, '{{}}' FROM automation_runs WHERE id = 'run-1'"
    )
    copy_automation = (
        "INSERT INTO automations (name, command, agent_id, agent_kind, folder_ref, max_duration_seconds, created_at, updated_at, "
        "trigger_type, enabled, next_fire_at) SELECT '{type}', command, agent_id, agent_kind, folder_ref, 600, 0, 0, '{type}', 1, 99 "
        "FROM automations WHERE name = 'Review'"
    )
    return [
        *(copy_run.format(id=status, status=status, card=number, outcome="NULL")
          for number, status in enumerate((*ACTIVE_RUN_STATUSES, "succeeded", "skipped"), start=10)),
        copy_run.format(id="final-step", status="running", card=50, outcome="'succeeded'"),
        *(copy_automation.format(type=name) for name in ("card_event", "schedule")),
        "INSERT INTO automation_pending_occurrences VALUES (1, 1, 'k', 0, '2027-01-01', 0)",
    ]


def test_no_automation_starts_by_itself_after_an_import(backup, target, tmp_path):
    forged = change_database(backup, *_automation_rows(), folder=tmp_path)
    change_manifest(forged, lambda raw: raw["db"]["counts"].update(automations=3))

    staged = stage_import(forged, PASSWORD, target)

    database = _staged_db(staged, target)
    runs = dict(query(database, "SELECT id, status FROM automation_runs"))
    assert runs == {
        "run-1": "interrupted", **dict.fromkeys(ACTIVE_RUN_STATUSES, "interrupted"), "final-step": "succeeded",
        "succeeded": "succeeded", "skipped": "skipped",
    }
    assert staged.ended_runs == len(ACTIVE_RUN_STATUSES) + 2
    assert query(
        database, "SELECT COUNT(*) FROM automation_runs WHERE status = 'interrupted' AND (next_attempt_at IS NOT NULL "
        "OR wait_state IS NOT NULL OR ended_at IS NULL OR failure_kind != 'server_restart')",
    ) == [(0,)]
    assert query(database, "SELECT status, error_kind FROM automation_run_attempts") == [("interrupted", "server_restart")]
    assert sorted(query(database, "SELECT trigger_type, enabled, next_fire_at FROM automations")) == [
        ("card_event", 0, None), ("manual", 1, None), ("schedule", 0, None),
    ]
    assert staged.disabled_automations == 2
    assert query(database, "SELECT COUNT(*) FROM automation_pending_occurrences") == [(0,)]


def test_a_backup_of_an_older_version_is_accepted(backup, target, tmp_path):
    forged = change_database(
        backup, "PRAGMA user_version = 0", "DROP TABLE automations", "DROP TABLE automation_runs",
        "DROP TABLE automation_run_attempts", "DROP TABLE automation_pending_occurrences", "DROP TABLE vapid_keys",
        folder=tmp_path,
    )
    change_manifest(forged, lambda raw: (
        raw.update(app_version="0.1.0", schema_version=0),
        raw["db"].update(user_version=0), raw["db"]["counts"].update(automations=0),
    ))

    staged = stage_import(forged, "wrong password", target)

    assert (staged.ended_runs, staged.disabled_automations, staged.counts["automations"]) == (0, 0, 0)


@pytest.mark.parametrize("name, expected", [
    ("relatório 10:30?.md", "relatório 10_30_.md"), ("CON.txt", "_CON.txt"), ("com1", "_com1"), ("a. ", "a"),
    ("...", "_"), ("console.txt", "console.txt"), ("a\tb", "a_b"),
])
def test_names_windows_refuses_are_corrected_there(name, expected):
    assert local_filename(name, windows=True) == expected
    assert local_filename(name, windows=False) == name


def test_a_corrected_name_is_the_same_on_the_disk_and_in_the_card(source, target, tmp_path, monkeypatch):
    monkeypatch.setattr(importer, "local_filename", lambda name: name.replace("notes", "renamed"))
    out = tmp_path / "x.tnxbak"
    export_backup(source, PASSWORD, out)

    staged = stage_import(out, PASSWORD, target)

    assert query(_staged_db(staged, target), "SELECT filename FROM card_attachments") == [("renamed.md",)]
    folder = target.staging / staged.staging_id / "board_attachments" / "1" / "1"
    assert [path.name for path in folder.iterdir()] == ["renamed.md"]


# -- confirming --------------------------------------------------------------------------------------------------------


def test_ready_is_written_by_the_confirmation_only(backup, target):
    staged = stage_import(backup, PASSWORD, target)
    assert not (target.staging / "READY").exists()

    confirmed = confirm_import(staged.staging_id, [], False, target)

    ready = json.loads((target.staging / "READY").read_text(encoding="utf-8"))
    assert ready["staging_id"] == staged.staging_id
    assert ready["db_sha256"] == importer.file_sha256(_staged_db(staged, target))
    assert confirmed.pre_import_dir.parent == target.backups and not target.backups.exists()


def test_replacing_data_has_to_be_confirmed(backup, source):
    staged = stage_import(backup, PASSWORD, source)
    assert staged.will_replace_existing is True

    with pytest.raises(BackupError) as error:
        confirm_import(staged.staging_id, [], False, source)
    assert error.value.code == "confirm_replace_required"
    assert confirm_import(staged.staging_id, [], True, source).staging_id == staged.staging_id


def test_a_refused_mapping_can_be_corrected(backup, target, tmp_path):
    staged = stage_import(backup, PASSWORD, target)
    with pytest.raises(BackupError) as error:
        confirm_import(staged.staging_id, [PathMapping(CLONE_ROOT, "\\\\srv\\share")], False, target)
    assert error.value.code == "invalid_mapping"
    assert not (target.staging / "READY").exists()

    assert confirm_import(staged.staging_id, [], False, target).rewritten_paths == 0


def test_a_projects_root_that_cannot_be_used_here_is_forgotten(backup, target, tmp_path, home):
    """It is served over HTTP like the folder of a project, so the same rules apply."""
    good, disk = tmp_path / "projects", Path(tmp_path.anchor)
    good.mkdir()
    (home / ".ssh").mkdir()
    for root, expected in (
        (good, str(good)), (tmp_path / "gone", None), (disk, None), (home, None), (home / ".ssh", None),
        ("\\\\srv\\share", None),
    ):
        forged = change_database(backup, f"UPDATE app_settings SET projects_root_path = '{root}'", folder=tmp_path)
        staged = stage_import(forged, PASSWORD, target)
        confirm_import(staged.staging_id, [], False, target)
        assert query(_staged_db(staged, target), "SELECT projects_root_path FROM app_settings") == [(expected,)]


def test_a_second_confirmation_is_refused_and_another_import_takes_its_place(backup, target):
    first, second = stage_import(backup, PASSWORD, target), stage_import(backup, PASSWORD, target)
    confirm_import(first.staging_id, [], False, target)
    with pytest.raises(BackupError) as error:
        confirm_import(first.staging_id, [], False, target)
    assert error.value.code == "import_already_confirmed"

    confirm_import(second.staging_id, [], False, target)

    assert json.loads((target.staging / "READY").read_text(encoding="utf-8"))["staging_id"] == second.staging_id
    assert not (target.staging / first.staging_id).exists()


@pytest.mark.parametrize("staging_id", ["", "..", "../..", "0" * 15, "0" * 16, "A" * 16, "0" * 16 + "\n", None, "C:\\x"])
def test_an_id_that_is_not_an_import_is_not_found(target, staging_id):
    target.staging.mkdir()
    for action in (lambda: confirm_import(staging_id, [], True, target), lambda: discard_import(staging_id, target)):
        with pytest.raises(BackupError) as error:
            action()
        assert error.value.code == "staging_not_found"


def test_discarding_takes_back_a_confirmed_import(backup, target):
    staged = stage_import(backup, PASSWORD, target)
    confirm_import(staged.staging_id, [], False, target)

    discard_import(staged.staging_id, target)

    assert list(target.staging.iterdir()) == []


def test_an_import_half_applied_is_left_for_the_boot(backup, target):
    staged = stage_import(backup, PASSWORD, target)
    (target.staging / "APPLYING").write_text("{}", encoding="utf-8")

    for action in (
        lambda: stage_import(backup, PASSWORD, target), lambda: discard_import(staged.staging_id, target),
        lambda: confirm_import(staged.staging_id, [], True, target),
    ):
        with pytest.raises(BackupError) as error:
            action()
        assert error.value.code == "import_interrupted"
    assert _staged_db(staged, target).exists()
