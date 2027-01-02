import json
import os
import sqlite3
import subprocess
import sys
from contextlib import closing
from pathlib import Path

import pytest

from app.backup import __main__ as cli
from app.backup.importer import stage_import
from tests.backup.conftest import CLONE_ROOT, PASSWORD, query
from tests.backup.forge import change_manifest, unpack
from tests.registry_helpers import fake_profile_env

BACKEND = Path(__file__).resolve().parents[2]


@pytest.fixture
def run(tmp_path):
    """The real command, in a profile and with paths of its own: no default may reach the data of this machine."""
    home = tmp_path / "home"
    home.mkdir()
    elsewhere = tmp_path / "elsewhere"
    env = {
        **os.environ, **fake_profile_env(home), "PYTHONIOENCODING": "utf-8", "BACKUP_PASSWORD": PASSWORD,
        "SESSIONS_DB": str(elsewhere / "sessions.db"), "BOARD_UPLOADS_ROOT": str(elsewhere / "board_uploads"),
        "BOARD_ATTACHMENTS_ROOT": str(elsewhere / "board_attachments"),
    }

    def _run(*args, expect: int = 0, **extra):
        result = subprocess.run(
            [sys.executable, "-m", "app.backup", *map(str, args)], cwd=BACKEND, env={**env, **extra},
            stdin=subprocess.DEVNULL, capture_output=True, encoding="utf-8", timeout=120,
        )
        assert result.returncode == expect, result.stdout + result.stderr
        assert PASSWORD not in result.stdout + result.stderr
        return result

    _run.home = home
    return _run


def _server_env(paths) -> dict[str, str]:
    return {
        "SESSIONS_DB": str(paths.db), "BOARD_UPLOADS_ROOT": str(paths.board_uploads),
        "BOARD_ATTACHMENTS_ROOT": str(paths.board_attachments),
    }


def test_export_and_import_into_an_empty_folder(run, source, backup, target, tmp_path):
    out = tmp_path / "out.tnxbak"

    exported = run("export", "--out", out, "--password-env", "BACKUP_PASSWORD", **_server_env(source))

    assert str(source.db) in exported.stdout and "cards: 2" in exported.stdout
    # The same content as a backup made by the library, which is what the button uses.
    assert unpack(out).keys() == unpack(backup).keys()
    assert json.loads(unpack(out)["manifest.json"])["db"]["counts"] == json.loads(
        unpack(backup)["manifest.json"])["db"]["counts"]

    imported = run("import", out, "--data-dir", target.data_dir, "--password-env", "BACKUP_PASSWORD")
    assert "Reinicie o servidor" in imported.stdout and CLONE_ROOT in imported.stdout
    assert "encerradas: 1" in imported.stdout
    assert (target.staging / "READY").exists() and not target.db.exists()


def test_apply_now_puts_the_data_in_place(run, backup, target):
    applied = run(
        "import", backup, "--data-dir", target.data_dir, "--password-env", "BACKUP_PASSWORD", "--apply-now",
        "--map", f"{CLONE_ROOT}={run.home / 'proj'}",
    )

    assert "Importação aplicada" in applied.stdout
    assert query(target.db, "SELECT COUNT(*) FROM cards") == [(2,)]
    assert query(target.db, "SELECT DISTINCT cwd FROM chat_sessions") == [(str(run.home / "proj" / "Site"),)]
    assert not target.staging.exists()


def test_apply_now_is_refused_while_the_server_is_running(run, backup, source):
    with closing(sqlite3.connect(source.db)) as live:
        live.execute("PRAGMA journal_mode=WAL")
        live.execute("SELECT 1 FROM cards").fetchone()
        refused = run(
            "import", backup, "--yes", "--apply-now", "--password-env", "BACKUP_PASSWORD", expect=1, **_server_env(source),
        )

    assert "em uso" in refused.stderr
    assert not source.staging.exists()


def test_replacing_data_needs_yes(run, backup, source):
    args = ("import", backup, "--password-env", "BACKUP_PASSWORD")

    assert "--yes" in run(*args, expect=1, **_server_env(source)).stderr
    assert not source.staging.exists()
    run(*args, "--yes", **_server_env(source))
    assert (source.staging / "READY").exists()


def test_a_wrong_password_is_said_and_imports_the_rest(run, backup, target):
    result = run("import", backup, "--data-dir", target.data_dir, "--password-env", "OTHER", OTHER="not the password")

    assert "NÃO importados" in result.stdout


def test_a_refused_mapping_leaves_nothing_behind(run, backup, target):
    result = run(
        "import", backup, "--data-dir", target.data_dir, "--password-env", "BACKUP_PASSWORD",
        "--map", f"{CLONE_ROOT}=\\\\srv\\share", expect=1,
    )

    assert "Caminhos de rede" in result.stderr
    assert list(target.staging.iterdir()) == []


@pytest.mark.parametrize("make", [
    lambda path: None, lambda path: path.write_bytes(b""), lambda path: path.write_bytes(b"not a database" * 100),
], ids=["missing", "empty", "something else"])
def test_a_wrong_database_is_named_before_the_password_is_asked(run, tmp_path, make):
    path = tmp_path / "wrong.db"
    make(path)

    refused = run("export", "--db", path, expect=1)

    assert str(path.resolve()) in refused.stderr and "cd backend" in refused.stderr
    assert "Senha" not in refused.stdout + refused.stderr


def test_the_default_destination_is_the_folder_of_the_user(run, source):
    result = run("export", "--password-env", "BACKUP_PASSWORD", **_server_env(source))

    (made,) = run.home.glob("tasknexus-backup-*.tnxbak")
    assert str(made) in result.stdout


def test_an_existing_file_is_not_replaced(run, source, tmp_path):
    out = tmp_path / "mine.tnxbak"
    out.write_bytes(b"precious")

    run("export", "--out", out, "--password-env", "BACKUP_PASSWORD", expect=1, **_server_env(source))

    assert out.read_bytes() == b"precious"


@pytest.mark.parametrize("command", ["export", "import"])
def test_the_password_is_never_an_argument(run, command):
    args = ("x.tnxbak",) if command == "import" else ()

    assert "unrecognized arguments" in run(command, *args, "--password", "value", expect=2).stderr


@pytest.mark.parametrize("value", [None, "", "short"])
def test_a_variable_without_a_good_password_is_refused(run, source, value):
    extra = {} if value is None else {"OTHER": value}

    run("export", "--password-env", "OTHER", expect=1, **_server_env(source), **extra)


def test_inspect_shows_and_verifies_without_a_password(run, backup, seeded_secrets):
    result = run("inspect", backup)

    assert "cards: 2" in result.stdout and "Conteúdo conferido" in result.stdout
    assert seeded_secrets.agent_token not in result.stdout


def test_inspect_refuses_what_cannot_be_imported(run, backup, tmp_path):
    assert "mais nova" in run("inspect", change_manifest(backup, lambda raw: raw.update(app_version="9.0.0")), expect=1).stderr
    backup.write_bytes(b"x")
    run("inspect", backup, expect=1)
    run("inspect", tmp_path / "nothing", expect=2)


def test_a_backup_cannot_send_commands_to_the_terminal(run, backup):
    change_manifest(backup, lambda raw: raw["project_roots"].append({"project_key": "x", "path": "\x1b]0;owned\x07"}))

    assert "\x1b" not in run("inspect", backup).stdout


def test_the_command_never_loads_the_server(run, backup):
    script = (
        "import sys; sys.argv = ['x', 'inspect', sys.argv[1]]; from app.backup.__main__ import main; code = main();"
        "assert 'app.main' not in sys.modules; raise SystemExit(code)"
    )

    subprocess.run([sys.executable, "-c", script, str(backup)], cwd=BACKEND, check=True, timeout=60)


def test_a_typed_password_is_confirmed(monkeypatch, capsys):
    answers = iter(["long enough", "something else"])
    monkeypatch.setattr(cli.getpass, "getpass", lambda _prompt: next(answers))

    with pytest.raises(cli.BackupError) as error:
        cli._password(None, new=True)
    assert error.value.code == "password_mismatch"


def test_the_backup_of_the_command_opens_in_the_library(run, source, target, tmp_path):
    out = tmp_path / "out.tnxbak"
    run("export", "--out", out, "--password-env", "BACKUP_PASSWORD", **_server_env(source))

    assert stage_import(out, PASSWORD, target).secrets_status == "ok"
