import hashlib
import json
import os
import stat
import sys
import zipfile
from dataclasses import replace

import pytest

from app.backup import archive as archive_mod
from app.backup import exporter
from app.backup.archive import open_archive
from app.backup.errors import BackupError
from app.backup.exporter import export_backup
from app.backup.importer import stage_import
from app.backup.inventory import COUNTED_TABLES
from app.backup.manifest import Manifest, secrets_aad
from app.backup.secrets_box import decrypt
from tests.backup.conftest import IMAGE, NOTES, PASSWORD, query
from tests.backup.forge import unpack

UPLOAD, ATTACHMENT = "files/board_uploads/1/picture.png", "files/board_attachments/1/1/notes.md"


@pytest.fixture
def out(tmp_path):
    folder = tmp_path / "out"
    folder.mkdir()
    return folder / "backup.tnxbak"


def _nothing_left(paths, out) -> None:
    assert list(out.parent.iterdir()) == []
    assert list(exporter.exports_dir(paths).iterdir()) == []


def test_the_archive_holds_the_database_the_files_and_the_secrets(source, out):
    manifest = export_backup(source, PASSWORD, out)

    entries = unpack(out)
    with zipfile.ZipFile(out) as archive:
        assert archive.namelist()[-1] == "manifest.json"
        assert archive.testzip() is None
    assert set(entries) == {"db/sessions.db", UPLOAD, ATTACHMENT, "secrets.enc", "manifest.json"}
    assert (entries[UPLOAD], entries[ATTACHMENT]) == (IMAGE, NOTES)
    assert Manifest.from_json(entries["manifest.json"]) == manifest
    assert hashlib.sha256(entries["db/sessions.db"]).hexdigest() == manifest.db.sha256
    for entry in manifest.files:
        assert (entry.size, entry.sha256) == (len(entries[entry.path]), hashlib.sha256(entries[entry.path]).hexdigest())
    assert manifest.db.counts == {
        name: query(source.db, f"SELECT COUNT(*) FROM {table}")[0][0] for name, table in COUNTED_TABLES.items()
    }
    assert [(root.project_key, root.path) for root in manifest.project_roots if root.project_key == ".w90/.p90"] == [
        (".w90/.p90", "C:\\Users\\ci\\proj\\Site"),
    ]
    assert list(exporter.exports_dir(source).iterdir()) == []


def test_no_secret_is_readable_anywhere_and_the_password_opens_them(source, out, seeded_secrets, tmp_path, monkeypatch):
    monkeypatch.setattr(exporter, "ENV_ALLOWLIST", frozenset({"CHAT_MAX_PROCESSES", "SOME_API_KEY"}))
    env_file = tmp_path / ".env"
    env_file.write_text("CHAT_MAX_PROCESSES=4\nSOME_API_KEY=env-secret-77aa\n", encoding="utf-8")

    export_backup(replace(source, config_env=env_file), PASSWORD, out)

    entries = unpack(out)
    everything = b"\n".join(entries.values())
    for secret in (*vars(seeded_secrets).values(), "env-secret-77aa", PASSWORD):
        assert secret.encode() not in everything
    manifest = Manifest.from_json(entries["manifest.json"])
    secrets = decrypt(entries["secrets.enc"], PASSWORD, manifest.secrets, aad=secrets_aad(entries["manifest.json"]))
    assert json.loads(secrets["agents"]["claude-1"])["ANTHROPIC_AUTH_TOKEN"] == seeded_secrets.agent_token
    assert secrets["vapid"]["private_pem"] == seeded_secrets.private_pem
    assert secrets["env_secrets"] == {"SOME_API_KEY": "env-secret-77aa"}


def test_only_the_allowed_settings_travel_and_keep_their_value(source, out, target, tmp_path):
    env_file = tmp_path / ".env"
    env_file.write_text(
        "HOOK_LOOPBACK_PORT=8765\nCHAT_ALLOWED_HOSTS=evil.test\nPROJECTS_ROOT=/home/ana\n"
        "CHAT_IDLE_TIMEOUT=900\nVAPID_SUBJECT=\"mailto:o'neil\\\\x ${HOME}@test\"\n", encoding="utf-8",
    )

    export_backup(replace(source, config_env=env_file), PASSWORD, out)

    settings = unpack(out)["config/settings.env"].decode()
    assert not any(name in settings for name in ("HOOK_", "CHAT_ALLOWED", "PROJECTS_ROOT"))
    assert stage_import(out, PASSWORD, target).settings == {
        "CHAT_IDLE_TIMEOUT": "900", "VAPID_SUBJECT": "mailto:o'neil\\x ${HOME}@test",
    }


def test_a_file_that_is_gone_is_listed_and_does_not_stop_the_export(source, out):
    (source.board_uploads / "1" / "picture.png").unlink()

    manifest = export_backup(source, PASSWORD, out)

    assert manifest.missing_files == (UPLOAD,)
    assert [entry.path for entry in manifest.files] == [ATTACHMENT]


def test_files_no_card_points_to_stay_out(source, out):
    (source.board_uploads / "1" / "orphan.png").write_bytes(b"orphan")

    assert not any("orphan" in name for name in export_backup(source, PASSWORD, out).to_json().decode().split())


def test_a_link_in_place_of_a_file_is_not_followed(source, out, tmp_path):
    outside = tmp_path / "outside.txt"
    outside.write_text("private", encoding="utf-8")
    image = source.board_uploads / "1" / "picture.png"
    image.unlink()
    try:
        image.symlink_to(outside)
    except OSError:
        pytest.skip("this account cannot create links")

    assert export_backup(source, PASSWORD, out).missing_files == (UPLOAD,)


@pytest.mark.parametrize("fail_at", [0.1, 0.6])
def test_a_cancelled_export_leaves_nothing_behind(source, out, fail_at):
    class Cancelled(Exception):
        pass

    def progress(share):
        if share >= fail_at:
            raise Cancelled

    with pytest.raises(Cancelled):
        export_backup(source, PASSWORD, out, progress=progress)

    _nothing_left(source, out)


def test_a_failure_at_the_end_leaves_nothing_behind(source, out, monkeypatch):
    def fail(*_args, **_kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(exporter, "encrypt", fail)
    with pytest.raises(OSError):
        export_backup(source, PASSWORD, out)

    _nothing_left(source, out)


def test_progress_only_grows_and_ends_at_one(source, out):
    seen = []
    export_backup(source, PASSWORD, out, progress=seen.append)

    assert seen == sorted(seen) and seen[-1] == 1.0


@pytest.mark.parametrize("password", ["", "1234567", None, 12345678])
def test_a_weak_password_is_refused_before_anything_is_read(source, out, password):
    with pytest.raises(BackupError) as error:
        export_backup(source, password, out)

    assert error.value.code == "weak_password"
    assert not source.backups.exists()


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no permission bits; the folder inherits its ACL")
def test_the_backup_is_private_to_the_user(source, out):
    export_backup(source, PASSWORD, out)

    assert stat.S_IMODE(os.stat(out).st_mode) == 0o600
    assert stat.S_IMODE(os.stat(exporter.exports_dir(source)).st_mode) == 0o700


def test_the_import_accepts_what_compresses_too_well(source, out, target, monkeypatch):
    # Zeros compress about 1000 times, like a bomb. The limits are lowered so that the whole archive is above them.
    monkeypatch.setattr(archive_mod, "RATIO_FREE_BYTES", 0)
    monkeypatch.setattr(archive_mod, "MAX_TOTAL_RATIO", 2)
    (source.board_attachments / "1" / "1" / "notes.md").write_bytes(bytes(2 ** 20))

    export_backup(source, PASSWORD, out)

    with open_archive(out) as archive:
        archive.verify()
    assert stage_import(out, PASSWORD, target).secrets_status == "ok"
