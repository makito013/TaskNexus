"""Whatever happens while an import is put in place, the data is the old one or the new one, never a mix."""
import json
import shutil
import sqlite3
import subprocess
import sys
from contextlib import closing
from pathlib import Path

import pytest

from app.backup import apply as apply_mod
from app.backup.apply import apply_pending_import, last_import_file, read_import_state, read_last_import
from app.backup.errors import BackupError
from app.backup.exporter import export_backup
from app.backup.importer import confirm_import, stage_import
from app.paths import AppPaths
from tests.backup.conftest import IMAGE, NOTES, PASSWORD, insert, query, write_card_files
from tests.registry_helpers import make_client, make_tree

BACKEND = Path(__file__).resolve().parents[2]
OLD_IMAGE, OLD_NOTES = b"old image", b"old notes"
MOVES = 5  # old uploads, new uploads, old attachments, new attachments, database


@pytest.fixture
def server(target, seeded_db):
    """A server with its own data: one card less than the backup and other files."""
    shutil.copyfile(seeded_db, target.db)
    with closing(sqlite3.connect(target.db)) as conn:
        conn.execute("DELETE FROM cards WHERE titulo = 'Second card'")
        conn.commit()
    write_card_files(target, image=OLD_IMAGE, notes=OLD_NOTES)
    return target


@pytest.fixture
def pending(backup, server):
    """The same server with a confirmed import, waiting for the boot."""
    staged = stage_import(backup, PASSWORD, server)
    return server, confirm_import(staged.staging_id, [], True, server)


def _state(paths) -> tuple:
    return (
        query(paths.db, "SELECT COUNT(*) FROM cards")[0][0],
        (paths.board_uploads / "1" / "picture.png").read_bytes(),
        (paths.board_attachments / "1" / "1" / "notes.md").read_bytes(),
    )


OLD, NEW = (1, OLD_IMAGE, OLD_NOTES), (2, IMAGE, NOTES)


def _error(paths) -> BackupError:
    with pytest.raises(BackupError) as error:
        apply_pending_import(paths)
    return error.value


def _assert_applied(paths, confirmed) -> None:
    kept = confirmed.pre_import_dir
    assert _state(paths) == NEW
    assert (
        query(kept / "sessions.db", "SELECT COUNT(*) FROM cards")[0][0],
        (kept / "board_uploads" / "1" / "picture.png").read_bytes(),
        (kept / "board_attachments" / "1" / "1" / "notes.md").read_bytes(),
    ) == OLD
    assert not paths.staging.exists()


def test_without_a_staging_nothing_happens(target):
    assert apply_pending_import(target) is None
    assert list(target.data_dir.iterdir()) == []


def test_an_import_nobody_confirmed_is_discarded(backup, server):
    stage_import(backup, PASSWORD, server)

    assert apply_pending_import(server) is None
    assert _state(server) == OLD and not server.staging.exists()


def test_the_confirmed_import_takes_the_place_of_the_data(pending, seeded_secrets):
    paths, confirmed = pending

    result = apply_pending_import(paths)

    _assert_applied(paths, confirmed)
    assert result.pre_import_dir == confirmed.pre_import_dir
    text = last_import_file(paths).read_text(encoding="utf-8")
    summary = json.loads(text)
    assert summary["counts"]["cards"] == 2 and summary["secrets_status"] == "ok"
    assert (summary["ended_runs"], summary["disabled_automations"]) == (1, 0)
    assert seeded_secrets.agent_token not in text and "PRIVATE KEY" not in text


def test_an_empty_folder_receives_an_import(backup, target):
    confirm_import(stage_import(backup, PASSWORD, target).staging_id, [], False, target)

    apply_pending_import(target)

    assert _state(target) == NEW


@pytest.mark.parametrize("step", range(MOVES))
def test_a_failure_in_any_step_puts_everything_back(pending, monkeypatch, step):
    paths, confirmed = pending
    real, calls = apply_mod._move, []

    def fail_once(source, target):
        calls.append(target)
        if len(calls) == step + 1:
            raise OSError("held by another program")
        real(source, target)

    monkeypatch.setattr(apply_mod, "_move", fail_once)

    assert _error(paths).code == "import_failed"

    assert _state(paths) == OLD
    assert not paths.staging.exists() and not confirmed.pre_import_dir.exists()
    assert json.loads((paths.data_dir / "import-last-error.json").read_text(encoding="utf-8"))["code"] == "import_failed"
    assert apply_pending_import(paths) is None


_KILLED = """
import os, sys
from pathlib import Path
from app.backup import apply
from tests.backup.conftest import paths_in

folder, step, when, same_volume = Path(sys.argv[1]), int(sys.argv[2]), sys.argv[3], sys.argv[4] == "True"
real, calls = apply._move, []
if not same_volume:
    apply._same_volume = lambda one, other: False

def killed(source, target):
    calls.append(target)
    if len(calls) == step + 1 and when == "before":
        os._exit(77)
    real(source, target)
    if len(calls) == step + 1:
        os._exit(77)

apply._move = killed
apply.apply_pending_import(paths_in(folder))
"""


@pytest.mark.parametrize("same_volume", [True, False], ids=["one volume", "folders on another volume"])
@pytest.mark.parametrize("when", ["before", "after"])
@pytest.mark.parametrize("step", range(MOVES))
def test_a_process_killed_in_any_step_is_settled_by_the_next_boot(pending, monkeypatch, step, when, same_volume):
    paths, confirmed = pending
    killed = subprocess.run(
        [sys.executable, "-c", _KILLED, str(paths.data_dir), str(step), when, str(same_volume)], cwd=BACKEND,
        capture_output=True, text=True, timeout=60,
    )
    assert killed.returncode == 77, killed.stderr
    # The database in use is never missing, and it is the old one until the very last move.
    replaced = (step, when) == (MOVES - 1, "after")
    assert query(paths.db, "SELECT COUNT(*) FROM cards") == [(2 if replaced else 1,)]
    # Importing `app.main` happens before the import is settled, and creates this folder.
    paths.board_uploads.mkdir(exist_ok=True)
    if not same_volume:
        monkeypatch.setattr(apply_mod, "_same_volume", lambda _one, _other: False)

    result = apply_pending_import(paths)

    assert result is not None and _state(paths) == NEW and not paths.staging.exists()
    if same_volume:
        _assert_applied(paths, confirmed)
    leftovers = [path.name for path in paths.data_dir.iterdir() if path.name.startswith(".import-incoming")]
    assert leftovers == []


@pytest.mark.parametrize("step", range(MOVES))
def test_a_killed_import_whose_retry_fails_ends_with_the_old_data(pending, monkeypatch, step):
    """The way back alone: the death is settled, and then the import itself cannot be applied."""
    paths, _confirmed = pending
    subprocess.run(
        [sys.executable, "-c", _KILLED, str(paths.data_dir), str(step), "before", "True"], cwd=BACKEND, timeout=60,
    )
    paths.board_uploads.mkdir(exist_ok=True)
    monkeypatch.setattr(apply_mod, "_check_prepared", lambda *_args: (_ for _ in ()).throw(OSError("no")))

    assert _error(paths).code == "import_failed"
    assert _state(paths) == OLD


def test_folders_on_another_volume_keep_their_old_content_beside_them(pending, monkeypatch):
    paths, confirmed = pending
    monkeypatch.setattr(apply_mod, "_same_volume", lambda _one, _other: False)

    apply_pending_import(paths)

    beside = paths.data_dir / f".{confirmed.pre_import_dir.name}"
    assert _state(paths) == NEW
    assert (beside / "board_uploads" / "1" / "picture.png").read_bytes() == OLD_IMAGE
    assert query(confirmed.pre_import_dir / "sessions.db", "SELECT COUNT(*) FROM cards") == [(1,)]


def test_a_database_in_use_is_never_replaced_and_the_import_waits(pending):
    """Even by a server that is only waiting, which a checkpoint does not notice."""
    paths, confirmed = pending
    with closing(sqlite3.connect(paths.db)) as live:
        live.execute("PRAGMA journal_mode=WAL")
        live.execute("SELECT COUNT(*) FROM cards").fetchone()

        assert _error(paths).code == "database_in_use"

        insert(live, "cards", titulo="While waiting", projeto_id="x", status="a_fazer", origem="bruno",
               ultima_atualizacao_por="bruno", criado_em=0, atualizado_em=0)
        live.commit()
    assert query(paths.db, "SELECT COUNT(*) FROM cards") == [(2,)]

    apply_pending_import(paths)

    assert query(confirmed.pre_import_dir / "sessions.db", "SELECT COUNT(*) FROM cards") == [(2,)]
    assert not list(confirmed.pre_import_dir.glob("sessions.db-*"))


def test_data_still_in_the_wal_goes_to_the_copy(pending):
    paths, confirmed = pending
    script = (
        "import os, sqlite3, sys; c = sqlite3.connect(sys.argv[1]); c.execute('PRAGMA journal_mode=WAL');"
        "c.execute(\"UPDATE cards SET titulo = 'in the wal'\"); c.commit(); os._exit(0)"
    )
    subprocess.run([sys.executable, "-c", script, str(paths.db)], check=True, timeout=60)
    assert Path(f"{paths.db}-wal").stat().st_size > 0

    apply_pending_import(paths)

    assert query(confirmed.pre_import_dir / "sessions.db", "SELECT titulo FROM cards") == [("in the wal",)]
    assert not Path(f"{paths.db}-wal").exists() and _state(paths) == NEW


def test_a_damaged_database_can_be_replaced_and_is_kept(pending):
    paths, confirmed = pending
    paths.db.write_bytes(b"garbage" * 1000)
    Path(f"{paths.db}-wal").write_bytes(b"more garbage")

    apply_pending_import(paths)

    assert _state(paths) == NEW
    assert (confirmed.pre_import_dir / "sessions.db").read_bytes() == b"garbage" * 1000
    assert not Path(f"{paths.db}-wal").exists(), "an old one next to the new database would damage it"


def test_a_prepared_database_that_changed_is_not_applied(pending):
    paths, confirmed = pending
    with open(paths.staging / confirmed.staging_id / "sessions.db", "ab") as file:
        file.write(b"x")

    assert _error(paths).code == "import_failed"
    assert _state(paths) == OLD


@pytest.mark.parametrize("content", ["not json", "[]", "{}", '{"staging_id": "../../x"}', '{"staging_id": "0000000000000000"}'])
def test_a_ready_that_makes_no_sense_is_dropped(server, content):
    server.staging.mkdir()
    (server.staging / "READY").write_text(content, encoding="utf-8")

    assert _error(server).code == "import_failed"
    assert _state(server) == OLD and not server.staging.exists()


def test_when_going_back_fails_the_state_is_kept_for_the_next_boot(pending, monkeypatch):
    paths, confirmed = pending
    real, calls = apply_mod._move, []

    def broken(source, target):
        calls.append(target)
        if len(calls) >= 3:
            raise OSError("disk gone")
        real(source, target)

    with monkeypatch.context() as patch:
        patch.setattr(apply_mod, "_move", broken)
        assert _error(paths).code == "import_rollback_failed"
        assert _error(paths).code == "import_rollback_failed"

    assert apply_pending_import(paths) is not None
    _assert_applied(paths, confirmed)


def test_not_being_able_to_write_the_summary_does_not_undo_the_import(pending):
    paths, confirmed = pending
    (paths.data_dir / "runtime").write_text("a file in the way", encoding="utf-8")

    assert apply_pending_import(paths) is not None
    _assert_applied(paths, confirmed)


@pytest.mark.skipif(sys.platform != "win32", reason="only Windows refuses to rename what is open")
def test_a_file_open_in_another_program_reverts_the_import(pending, monkeypatch):
    paths, _confirmed = pending
    monkeypatch.setattr(apply_mod, "MOVE_WAIT_SECONDS", 0.01)

    with open(paths.board_attachments / "1" / "1" / "notes.md", "rb"):
        assert _error(paths).code == "import_failed"

    assert _state(paths) == OLD


# -- held by another program --------------------------------------------------------------------------------------------


@pytest.fixture
def held_ready(monkeypatch):
    """`READY` cannot be removed while the list has something, as when an antivirus has it open on Windows."""
    monkeypatch.setattr(apply_mod, "MOVE_WAIT_SECONDS", 0)
    held = [True]

    def is_held(path):
        return held and Path(path).name == "READY"

    real_unlink, real_rmtree = Path.unlink, apply_mod.remove_tree

    def unlink(self, missing_ok=False):
        if is_held(self):
            raise PermissionError("held")
        real_unlink(self, missing_ok=missing_ok)

    def remove_tree(path):
        if not (held and path.name == "import-staging"):
            return real_rmtree(path)
        for child in path.iterdir():
            if child.name != "READY":
                real_rmtree(child) if child.is_dir() else real_unlink(child)

    monkeypatch.setattr(Path, "unlink", unlink)
    monkeypatch.setattr(apply_mod, "remove_tree", remove_tree)
    return held


def test_a_ready_that_cannot_be_removed_never_costs_the_copy_of_the_old_data(pending, held_ready):
    paths, confirmed = pending
    apply_pending_import(paths)
    summary = last_import_file(paths).read_text(encoding="utf-8")

    for _boot_number in range(2):
        assert apply_pending_import(paths) is not None
        assert _state(paths) == NEW and (paths.staging / "READY").exists()
        assert query(confirmed.pre_import_dir / "sessions.db", "SELECT COUNT(*) FROM cards") == [(1,)]
        assert last_import_file(paths).read_text(encoding="utf-8") == summary, "a dismissed notice would come back"

    held_ready.clear()
    apply_pending_import(paths)

    _assert_applied(paths, confirmed)
    assert not apply_mod.last_error_file(paths).exists()
    assert apply_pending_import(paths) is None


@pytest.mark.skipif(sys.platform != "win32", reason="only Windows refuses to remove what is open")
def test_a_ready_really_open_in_another_program(pending, monkeypatch):
    paths, confirmed = pending
    monkeypatch.setattr(apply_mod, "MOVE_WAIT_SECONDS", 0.01)
    with open(paths.staging / "READY", "rb"):
        apply_pending_import(paths)
        apply_pending_import(paths)
        assert (confirmed.pre_import_dir / "sessions.db").exists()

    apply_pending_import(paths)

    _assert_applied(paths, confirmed)


def test_giving_up_never_erases_a_copy(pending, monkeypatch):
    """Where the disk has no second names for a file, what is kept aside is a copy."""
    paths, confirmed = pending
    monkeypatch.setattr(apply_mod.os, "link", lambda *_args: (_ for _ in ()).throw(OSError("not supported")))
    monkeypatch.setattr(apply_mod, "_move", lambda *_args: (_ for _ in ()).throw(OSError("held")))

    assert _error(paths).code == "import_failed"

    assert _state(paths) == OLD
    assert query(confirmed.pre_import_dir / "sessions.db", "SELECT COUNT(*) FROM cards") == [(1,)]


# -- two servers in one folder ------------------------------------------------------------------------------------------


@pytest.fixture
def neighbour(server):
    """Another server whose database is beside the first one, with its own folders."""
    paths = AppPaths.from_env({
        "SESSIONS_DB": str(server.data_dir / "copy.db"), "BOARD_UPLOADS_ROOT": str(server.data_dir / "uploads-2"),
        "BOARD_ATTACHMENTS_ROOT": str(server.data_dir / "attachments-2"),
    })
    shutil.copyfile(server.db, paths.db)
    write_card_files(paths, image=OLD_IMAGE, notes=OLD_NOTES)
    return paths


def test_an_import_only_reaches_the_server_it_was_confirmed_in(pending, neighbour):
    paths, confirmed = pending

    assert apply_pending_import(neighbour) is None
    assert _state(neighbour) == OLD and read_import_state(neighbour)["pending"] is None

    assert apply_pending_import(paths) is not None
    _assert_applied(paths, confirmed)
    assert _state(neighbour) == OLD and read_last_import(neighbour) is None


def test_a_server_does_not_discard_what_the_other_is_preparing(backup, server, neighbour):
    staged = stage_import(backup, PASSWORD, server)

    assert apply_pending_import(neighbour) is None

    assert confirm_import(staged.staging_id, [], True, server).staging_id == staged.staging_id


def test_imports_confirmed_together_in_both_are_kept_apart(pending, neighbour, backup):
    paths, confirmed = pending
    other = confirm_import(stage_import(backup, PASSWORD, neighbour).staging_id, [], True, neighbour)

    apply_pending_import(neighbour)
    apply_pending_import(paths)

    assert other.pre_import_dir != confirmed.pre_import_dir
    _assert_applied(paths, confirmed)
    assert _state(neighbour) == NEW and (other.pre_import_dir / "copy.db").exists()


# -- what the screen is told --------------------------------------------------------------------------------------------


def test_the_state_says_what_waits_for_the_boot_and_what_failed(pending, backup):
    paths, confirmed = pending
    state = read_import_state(paths)
    assert state["last_error"] is None
    assert state["pending"]["staging_id"] == confirmed.staging_id
    assert state["pending"]["pre_import_dir"] == str(confirmed.pre_import_dir)
    assert "db_sha256" not in state["pending"]

    (paths.staging / confirmed.staging_id / "sessions.db").unlink()
    _error(paths)
    state = read_import_state(paths)
    assert state["pending"] is None and state["last_error"].keys() == {"failed_at"}

    confirm_import(stage_import(backup, PASSWORD, paths).staging_id, [], True, paths)
    apply_pending_import(paths)
    assert read_import_state(paths) == {"pending": None, "last_error": None}


# -- at boot -----------------------------------------------------------------------------------------------------------


def _boot(paths, tmp_path):
    return make_client(
        paths.data_dir, root=tmp_path / "projects", env_extra={"BOARD_ATTACHMENTS_ROOT": str(paths.board_attachments)},
    )


@pytest.fixture
def projects(tmp_path):
    return make_tree(tmp_path / "projects")


def test_the_boot_applies_the_import_before_anything_opens_the_database(pending, projects, tmp_path, capsys):
    paths, confirmed = pending

    with _boot(paths, tmp_path) as (client, _main):
        cards = client.get("/api/cards").json()
        image = client.get("/board_uploads/1/picture.png").content

    assert image == IMAGE
    assert {"First card", "Second card"} <= {card["titulo"] for card in cards}
    assert query(confirmed.pre_import_dir / "sessions.db", "SELECT COUNT(*) FROM cards") == [(1,)]
    assert "Backup importado" in capsys.readouterr().out


def test_after_a_wrong_password_the_boot_makes_a_new_push_key(backup, target, projects, tmp_path, seeded_secrets):
    confirm_import(stage_import(backup, "wrong password", target).staging_id, [], False, target)

    with _boot(target, tmp_path):
        pass

    ((private_pem,),) = query(target.db, "SELECT private_pem FROM vapid_keys")
    assert "PRIVATE KEY" in private_pem and private_pem != seeded_secrets.private_pem
    # The triggers of the cards, dropped from the backup, are back.
    assert query(target.db, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger'") == [(2,)]


def test_a_failed_import_does_not_stop_the_server(pending, projects, tmp_path, capsys):
    paths, confirmed = pending
    (paths.staging / confirmed.staging_id / "sessions.db").unlink()

    with _boot(paths, tmp_path) as (client, _main):
        titles = {card["titulo"] for card in client.get("/api/cards").json()}

    assert "First card" in titles and "Second card" not in titles
    assert "dados anteriores continuam em uso" in capsys.readouterr().out


def test_data_that_may_be_mixed_stops_the_server(pending, projects, tmp_path):
    paths, _confirmed = pending
    (paths.staging / "APPLYING").write_text("unreadable", encoding="utf-8")

    with pytest.raises(BackupError) as error, _boot(paths, tmp_path):
        pass
    assert error.value.code == "import_rollback_failed"


def test_an_imported_backup_exports_the_same_counts(pending, tmp_path):
    paths, _confirmed = pending
    result = apply_pending_import(paths)

    again = export_backup(paths, PASSWORD, tmp_path / "again.tnxbak")

    assert again.db.counts == result.summary["counts"]
    assert len(again.files) == 2
