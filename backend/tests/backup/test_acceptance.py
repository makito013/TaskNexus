"""The acceptance criteria of the backup, from one end to the other: what the other files check by parts."""
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import time
from contextlib import closing
from pathlib import Path

import pytest

from app.backup.archive import open_archive
from app.backup.errors import BackupError
from app.backup.exporter import export_backup
from app.backup.importer import confirm_import, stage_import
from app.backup.inventory import COUNTED_TABLES, REQUIRED_TABLES
from app.backup.manifest import FORMAT_VERSION, secrets_aad
from app.backup.secrets_box import decrypt
from tests.backup.conftest import AGENT_TOKEN, IMAGE, NOTES, PASSWORD, SECOND_AGENT_TOKEN, query, write_card_files
from tests.backup.forge import DATABASE, MANIFEST, change_database, change_manifest, pack, unpack
from tests.registry_helpers import fake_profile_env, make_client

BACKEND = Path(__file__).resolve().parents[2]
OLD_IMAGE, OLD_NOTES = b"old image", b"old notes"


def _boot(paths, tmp_path):
    """A real boot that finds no project on the disk, so that only the import can bring any."""
    (tmp_path / "no-projects").mkdir(exist_ok=True)
    return make_client(paths.data_dir, root=tmp_path / "no-projects", env_extra={
        "BOARD_ATTACHMENTS_ROOT": str(paths.board_attachments),
    })


def _counts(db: Path) -> dict[str, int]:
    return {name: query(db, f"SELECT COUNT(*) FROM {table}")[0][0] for name, table in COUNTED_TABLES.items()}


def _files(folder: Path) -> dict[str, bytes]:
    """Every file outside of the staging. Only reading a database in WAL mode may create its `-shm` and an empty `-wal`."""
    found = {
        str(path.relative_to(folder)): path.read_bytes() for path in folder.rglob("*")
        if path.is_file() and path.relative_to(folder).parts[0] != "import-staging"
    }
    return {name: content for name, content in found.items() if content and not name.endswith("-shm")}


@pytest.fixture
def server(target, seeded_db):
    """A server in use, with one card less than the backup and other files."""
    shutil.copyfile(seeded_db, target.db)
    with closing(sqlite3.connect(target.db)) as conn:
        conn.execute("DELETE FROM cards WHERE titulo = 'Second card'")
        conn.commit()
    write_card_files(target, image=OLD_IMAGE, notes=OLD_NOTES)
    return target


# -- CA01: the button and the command ----------------------------------------------------------------------------------


def _content(backup: Path, folder: Path) -> tuple:
    """All that matters of a backup, after checking every hash of the manifest against the bytes."""
    entries = unpack(backup)
    with open_archive(backup) as archive:
        manifest = archive.manifest
        secrets = decrypt(entries["secrets.enc"], PASSWORD, manifest.secrets, aad=secrets_aad(entries[MANIFEST]))
    assert hashlib.sha256(entries[DATABASE]).hexdigest() == manifest.db.sha256
    for entry in manifest.files:
        assert (len(entries[entry.path]), hashlib.sha256(entries[entry.path]).hexdigest()) == (entry.size, entry.sha256)
    database = folder / f"{backup.stem}.db"
    database.write_bytes(entries[DATABASE])
    with closing(sqlite3.connect(database)) as conn:
        rows = list(conn.iterdump())
    return entries.keys(), manifest.db.counts, manifest.files, manifest.project_roots, secrets, rows


def test_the_button_and_the_command_make_the_same_backup(source, tmp_path, home):
    """Of the same server, which is running: the command does not need it to stop."""
    downloaded, made = tmp_path / "button.tnxbak", tmp_path / "command.tnxbak"
    with _boot(source, tmp_path) as (client, _main):
        export = f"/api/backup/exports/{client.post('/api/backup/exports', json={'password': PASSWORD}).json()['export_id']}"
        deadline = time.monotonic() + 60
        while client.get(export).json()["status"] == "building":
            assert time.monotonic() < deadline
            time.sleep(0.05)
        downloaded.write_bytes(client.get(f"{export}/download").content)
        command = subprocess.run(
            [sys.executable, "-m", "app.backup", "export", "--out", str(made), "--password-env", "BACKUP_PASSWORD"],
            cwd=BACKEND, capture_output=True, encoding="utf-8", timeout=120, stdin=subprocess.DEVNULL, env={
                **os.environ, **fake_profile_env(home), "PYTHONIOENCODING": "utf-8", "BACKUP_PASSWORD": PASSWORD, "SESSIONS_DB": str(source.db),
                "BOARD_UPLOADS_ROOT": str(source.board_uploads), "BOARD_ATTACHMENTS_ROOT": str(source.board_attachments),
            },
        )
        assert command.returncode == 0, command.stdout + command.stderr

        by_button = _content(downloaded, tmp_path)
        assert by_button == _content(made, tmp_path)
        assert by_button[1] == _counts(source.db)
        assert min(by_button[1].values()) > 0, "a count of nothing would prove nothing"


# -- CA02: nothing of `global_agents.env` --------------------------------------------------------------------------------


def test_no_value_of_the_variables_of_an_agent_is_readable(source, tmp_path):
    """Every value, not only the tokens: which ones are secret is not for the backup to guess."""
    backup = tmp_path / "out.tnxbak"
    export_backup(source, PASSWORD, backup)
    values = {
        value for (env,) in query(source.db, "SELECT env FROM global_agents WHERE env IS NOT NULL")
        for value in json.loads(env).values()
    }
    assert len(values) == 3

    for name, content in unpack(backup).items():
        for value in values:
            for written in (value, json.dumps(value)[1:-1], json.dumps(json.dumps(value))[3:-3]):
                assert written.encode() not in content, f"{written} is in {name}"


# -- CA03: there and back ------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("password, tokens", [(PASSWORD, True), ("wrong password", False)], ids=["right", "wrong"])
def test_an_empty_folder_boots_with_the_backup_and_exports_the_same(backup, target, tmp_path, password, tokens):
    staged = stage_import(backup, password, target)
    confirm_import(staged.staging_id, [], False, target)

    with _boot(target, tmp_path) as (client, _main):
        agents = {agent["id"]: agent for agent in client.get("/api/agents").json()}
        last_import = client.get("/api/backup/last-import").json()["last_import"]
        export_backup(target, PASSWORD, tmp_path / "again.tnxbak")

    with open_archive(backup) as first, open_archive(tmp_path / "again.tnxbak") as second:
        assert second.manifest.db.counts == first.manifest.db.counts
        assert [entry.sha256 for entry in second.manifest.files] == [entry.sha256 for entry in first.manifest.files]
    found = (agents["claude-1"]["env"].get("ANTHROPIC_AUTH_TOKEN"), agents["gemini-1"]["env"].get("GEMINI_API_KEY"))
    assert found == ((AGENT_TOKEN, SECOND_AGENT_TOKEN) if tokens else (None, None))
    # "Shell" never had variables, so there is nothing to configure again.
    assert last_import["secrets_status"] == ("ok" if tokens else "wrong_password")
    assert [agent["name"] for agent in last_import["agents_to_reconfigure"]] == ([] if tokens else ["Dev", "QA"])
    assert last_import.keys() == {"imported_at", "secrets_status", "agents_to_reconfigure"}


def test_an_agent_leaves_the_list_when_it_is_configured_or_deleted(backup, target, tmp_path):
    confirm_import(stage_import(backup, "wrong password", target).staging_id, [], False, target)

    with _boot(target, tmp_path) as (client, _main):
        def listed():
            return [agent["id"] for agent in client.get("/api/backup/last-import").json()["last_import"]["agents_to_reconfigure"]]

        assert listed() == ["claude-1", "gemini-1"]
        agent = next(agent for agent in client.get("/api/agents").json() if agent["id"] == "claude-1")
        assert client.put("/api/agents/claude-1", json={**agent, "env": {"ANTHROPIC_AUTH_TOKEN": "new"}}).status_code == 200
        assert listed() == ["gemini-1"]
        assert client.delete("/api/agents/gemini-1").status_code < 300
        assert listed() == []


# -- CA04: a refusal changes nothing -------------------------------------------------------------------------------------


def _change_attachment(backup: Path, _folder: Path) -> Path:
    entries = unpack(backup)
    name = next(name for name in entries if name.startswith("files/board_attachments"))
    return pack(backup, entries | {name: entries[name].upper()})


_REFUSALS = {
    **{f"without {table}": ("missing_required", lambda backup, folder, table=table: change_database(
        backup, f"DROP TABLE {table}", folder=folder)) for table in sorted(REQUIRED_TABLES)},
    "newer format": ("format_too_new", lambda backup, _folder: change_manifest(
        backup, lambda raw: raw.update(format_version=FORMAT_VERSION + 1))),
    "hash of the database": ("checksum_mismatch", lambda backup, _folder: change_manifest(
        backup, lambda raw: raw["db"].update(sha256="0" * 64))),
    "changed attachment": ("checksum_mismatch", _change_attachment),
}


@pytest.mark.parametrize("case", _REFUSALS)
def test_a_refused_backup_leaves_a_server_in_use_as_it_was(backup, server, tmp_path, case):
    code, change = _REFUSALS[case]
    before = _files(server.data_dir)

    with pytest.raises(BackupError) as error:
        stage_import(change(backup, tmp_path), PASSWORD, server)

    assert error.value.code == code and error.value.message
    assert _files(server.data_dir) == before and not list(server.staging.glob("*"))


# -- CA06: killed before the boot that applies it --------------------------------------------------------------------------


_KILLED = """
import os, sys
from pathlib import Path
from app.backup import importer
from app.backup.archive import BackupArchive
from tests.backup.conftest import PASSWORD, paths_in

folder, backup, moment = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
paths = paths_in(folder)
copy, write_json, copies = BackupArchive.copy, importer.write_json, []

def killed_copy(self, *args, **kwargs):
    copy(self, *args, **kwargs)
    copies.append(args[0])
    if moment == f"copy {len(copies)}":
        os._exit(77)

def killed_write(path, content):
    if path.name == moment:
        path.with_name(path.name + ".tmp").write_text("{")
        os._exit(77)
    write_json(path, content)

BackupArchive.copy, importer.write_json = killed_copy, killed_write
importer.confirm_import(importer.stage_import(backup, PASSWORD, paths).staging_id, [], True, paths)
"""


@pytest.mark.parametrize("moment", ["copy 1", "copy 2", "copy 3", "summary.json", "READY"])
def test_an_import_killed_before_it_is_ready_is_discarded_by_the_boot(backup, server, tmp_path, moment):
    before = _files(server.data_dir)
    killed = subprocess.run(
        [sys.executable, "-c", _KILLED, str(server.data_dir), str(backup), moment], cwd=BACKEND, capture_output=True,
        text=True, timeout=60,
    )
    assert killed.returncode == 77, killed.stderr
    assert any(server.staging.iterdir()) and not (server.staging / "READY").exists()
    assert _files(server.data_dir) == before

    with _boot(server, tmp_path) as (client, _main):
        titles = {card["titulo"] for card in client.get("/api/cards").json()}
        assert client.get("/board_uploads/1/picture.png").content == OLD_IMAGE

    assert "First card" in titles and "Second card" not in titles
    assert not server.staging.exists() and not list(server.data_dir.glob("backups/pre-import-*"))
