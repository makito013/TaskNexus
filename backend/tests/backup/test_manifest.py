import json
from dataclasses import replace

import pytest

from app.backup.errors import BackupError
from app.backup.inventory import COUNTED_TABLES
from app.backup.manifest import (
    DatabaseInfo, FileEntry, Manifest, ProjectRoot, SourceInfo, check_compat, secrets_aad,
)
from app.backup.secrets_box import KdfParams

SHA = "ab" * 32


def _manifest(**changes) -> Manifest:
    base = Manifest(
        app_version="0.2.0", schema_version=1, created_at="2027-01-01T12:00:00+00:00",
        source=SourceInfo(mode="clone", os="windows", path_style="windows"),
        db=DatabaseInfo(
            sha256=SHA, user_version=1, counts={name: 3 for name in COUNTED_TABLES}, absent_tables=("automations",),
        ),
        files=(FileEntry(path="files/board_uploads/1/imagem-ção.png", size=12, sha256=SHA),),
        missing_files=("files/board_uploads/2/gone.png",),
        project_roots=(ProjectRoot(project_key="Pessoal/site", path="C:\\Users\\ci\\proj"),),
        agents_with_env=("claude-1",),
        secrets=KdfParams(2 ** 17, 8, 1, salt=b"s" * 16, nonce=b"n" * 12),
    )
    return replace(base, **changes)


def _edited(edit) -> bytes:
    raw = json.loads(_manifest().to_json())
    edit(raw)
    return json.dumps(raw).encode()


def _code(data: bytes) -> str:
    with pytest.raises(BackupError) as error:
        Manifest.from_json(data)
    return error.value.code


def test_json_roundtrip():
    assert Manifest.from_json(_manifest().to_json()) == _manifest()
    assert Manifest.from_json(_manifest(secrets=None).to_json()) == _manifest(secrets=None)


def test_unknown_fields_are_ignored():
    def add_fields(raw):
        raw["future"] = {"x": 1}
        raw["db"]["counts"]["future"] = 9
        raw["files"][0]["future"] = True

    assert Manifest.from_json(_edited(add_fields)) == _manifest()


def test_a_backup_without_the_list_of_agents_is_accepted():
    assert Manifest.from_json(_edited(lambda raw: raw.pop("agents_with_env"))) == _manifest(agents_with_env=())


@pytest.mark.parametrize("path", [
    ("format",), ("format_version",), ("app_version",), ("schema_version",), ("created_at",), ("source",), ("db",),
    ("files",), ("missing_files",), ("project_roots",), ("secrets",), ("source", "os"), ("source", "mode"),
    ("source", "path_style"), ("db", "sha256"), ("db", "user_version"), ("db", "counts"), ("db", "absent_tables"),
    ("db", "counts", "cards"), ("files", 0, "sha256"), ("files", 0, "size"), ("project_roots", 0, "path"),
    ("secrets", "present"), ("secrets", "salt_b64"),
], ids=lambda path: ".".join(map(str, path)))
def test_missing_field_is_refused(path):
    def remove(raw):
        *parents, last = path
        for step in parents:
            raw = raw[step]
        del raw[last]

    assert _code(_edited(remove)) == "invalid_archive"


@pytest.mark.parametrize("changes", [
    {"format": "other"}, {"format_version": True}, {"format_version": "1"}, {"format_version": 0},
    {"schema_version": 1.0}, {"schema_version": -1}, {"app_version": "v0.2.0"}, {"app_version": 2}, {"files": {}},
    {"files": ["x"]}, {"secrets": {"present": 1}}, {"missing_files": [1]},
    {"files": [{"path": "a", "size": 1, "sha256": SHA}] * 2}, {"files": [{"path": "a", "size": 1, "sha256": "zz"}]},
    {"source": {"mode": "clone", "os": "plan9", "path_style": "posix"}},
], ids=str)
def test_wrong_type_or_value_is_refused(changes):
    assert _code(_edited(lambda raw: raw.update(changes))) == "invalid_archive"


@pytest.mark.parametrize("data", [b"", b"[]", b"{", b"\xff\xfe\x00", b"[" * 200_000], ids=["empty", "list", "cut", "binary", "deep"])
def test_data_that_is_not_a_manifest_is_refused(data):
    assert _code(data) == "invalid_archive"


def test_newer_format_is_named_even_when_its_fields_changed():
    data = json.dumps({"format": "tasknexus-backup", "format_version": 2, "database": "moved"}).encode()

    assert _code(data) == "format_too_new"


@pytest.mark.parametrize("changes, code", [
    ({}, None),
    ({"app_version": "0.1.9", "schema_version": 0}, None),
    ({"format_version": 2}, "format_too_new"),
    ({"schema_version": 2}, "app_too_new"),
    ({"db": DatabaseInfo(sha256=SHA, user_version=2, counts={})}, "app_too_new"),
    ({"app_version": "0.10.0"}, "app_too_new"),
], ids=["same", "older", "format", "schema", "user_version", "app"])
def test_compatibility(changes, code):
    if code is None:
        check_compat(_manifest(**changes), app_version="0.2.0", schema_version=1)
        return
    with pytest.raises(BackupError) as error:
        check_compat(_manifest(**changes), app_version="0.2.0", schema_version=1)
    assert error.value.code == code


def test_aad_ignores_only_the_secrets_block():
    data = _manifest().to_json()

    assert secrets_aad(data) == secrets_aad(_manifest(secrets=None).to_json())
    assert secrets_aad(data) == secrets_aad(_edited(lambda raw: None)), "formatting must not matter"
    assert secrets_aad(data) != secrets_aad(_edited(lambda raw: raw.update(app_version="0.1.0")))
    assert secrets_aad(data) != secrets_aad(_edited(lambda raw: raw.update(future=1)))
