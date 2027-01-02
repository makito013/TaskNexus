import asyncio
import io
import logging
import threading
import time
import tracemalloc

import pytest

from app.backup import api as api_mod
from app.backup.archive import open_archive
from app.backup.errors import BackupError
from tests.backup.conftest import CLONE_ROOT, IMAGE, PASSWORD, query
from tests.backup.forge import add_entry
from tests.registry_helpers import make_client, make_tree
from tests.test_pwa_static_routes import _build_fake_dist

EXPORTS, IMPORTS = "/api/backup/exports", "/api/backup/imports"


@pytest.fixture
def boot(tmp_path):
    """Boot the app over the data of `paths`, with the built interface mounted."""
    projects = make_tree(tmp_path / "projects")
    _build_fake_dist(tmp_path / "dist")

    def _boot(paths):
        return make_client(paths.data_dir, root=projects, env_extra={
            "BOARD_ATTACHMENTS_ROOT": str(paths.board_attachments), "FRONTEND_DIST": str(tmp_path / "dist"),
        })

    return _boot


@pytest.fixture
def server(boot, source):
    with boot(source) as (client, main_mod):
        yield client, main_mod.backup_service


def _wait(client, export_id: str) -> dict:
    deadline = time.monotonic() + 60
    while (body := client.get(f"{EXPORTS}/{export_id}").json())["status"] == "building":
        assert time.monotonic() < deadline
        time.sleep(0.05)
    return body


def _export(client) -> str:
    response = client.post(EXPORTS, json={"password": PASSWORD})
    assert response.status_code == 202 and response.json()["status"] == "building"
    return response.json()["export_id"]


def _error(response, status: int) -> str:
    assert response.status_code == status, response.text
    detail = response.json()["detail"]
    assert detail["message"]
    return detail["code"]


def _upload(client, content, password=PASSWORD, **kwargs):
    return client.post(IMPORTS, files={"file": ("b.tnxbak", content)}, data={"password": password}, **kwargs)


# -- export ------------------------------------------------------------------------------------------------------------


def test_an_export_is_built_downloaded_once_and_erased(server, source, tmp_path):
    client, _service = server
    export_id = _export(client)
    body = _wait(client, export_id)
    (file,) = (source.backups / "exports").iterdir()
    assert body == {
        "export_id": export_id, "status": "ready", "progress": 1.0, "size_bytes": file.stat().st_size,
        "missing_files": 0,
    }
    content = file.read_bytes()

    response = client.get(f"{EXPORTS}/{export_id}/download")

    assert response.content == content and int(response.headers["content-length"]) == len(content)
    assert response.headers["content-type"] == "application/zip"
    name = response.headers["content-disposition"]
    assert name.startswith('attachment; filename="tasknexus-backup-') and name.endswith('.tnxbak"')
    assert not file.exists()
    assert _error(client.get(f"{EXPORTS}/{export_id}/download"), 404) == "export_not_found"
    with open_archive(io.BytesIO(content)) as archive:
        assert archive.manifest.db.counts["cards"] == query(source.db, "SELECT COUNT(*) FROM cards")[0][0]


@pytest.mark.parametrize("body", [
    {"json": {"password": "1234567"}}, {"json": {"password": 12345678}}, {"json": {}}, {},
])
def test_a_weak_password_has_the_code_of_the_contract(server, body):
    response = server[0].post(EXPORTS, **body)

    assert _error(response, 422) == "weak_password" and "1234567" not in response.text


def test_one_export_at_a_time(server, monkeypatch):
    client, _service = server
    go = threading.Event()
    real = api_mod.export_backup
    monkeypatch.setattr(api_mod, "export_backup", lambda *args, **kwargs: (go.wait(30), real(*args, **kwargs))[1])
    export_id = _export(client)

    assert _error(client.post(EXPORTS, json={"password": PASSWORD}), 409) == "export_in_progress"
    assert _error(client.get(f"{EXPORTS}/{export_id}/download"), 409) == "export_not_ready"
    go.set()
    assert _wait(client, export_id)["status"] == "ready"
    _export(client)


def test_a_failed_export_says_why_and_frees_the_place(server, monkeypatch):
    client, _service = server

    def fail(*_args, **_kwargs):
        raise BackupError("insufficient_space", "Sem espaço.", {"required_bytes": 1})

    with monkeypatch.context() as patch:
        patch.setattr(api_mod, "export_backup", fail)
        body = _wait(client, _export(client))
    assert body["status"] == "failed"
    assert body["error"] == {"code": "insufficient_space", "message": "Sem espaço."}

    assert _wait(client, _export(client))["status"] == "ready"


def test_an_export_nobody_downloads_expires(server, source):
    client, service = server
    service._export_ttl = 0.2
    export_id = _export(client)

    deadline = time.monotonic() + 60
    while client.get(f"{EXPORTS}/{export_id}").status_code == 200:
        assert time.monotonic() < deadline
        time.sleep(0.05)
    time.sleep(0.2)
    assert list((source.backups / "exports").iterdir()) == []


def test_a_shutdown_stops_the_export_and_leaves_nothing(boot, source):
    with boot(source) as (client, _main):
        _export(client)
    assert list((source.backups / "exports").iterdir()) == []


def test_the_boot_erases_what_a_killed_export_left(boot, source):
    left = source.backups / "exports" / "work-x"
    left.mkdir(parents=True)
    (left / "sessions.db").write_bytes(b"old snapshot")

    with boot(source):
        assert not left.parent.exists()


# -- import ------------------------------------------------------------------------------------------------------------


def test_an_import_from_the_upload_to_the_next_boot(boot, backup, target, seeded_db, tmp_path):
    with boot(target) as (client, _main):
        response = _upload(client, backup.read_bytes())
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["manifest"]["source"].keys() == {"mode", "os", "path_style"}
        assert body["secrets_status"] == "ok"
        assert (body["ended_runs"], body["disabled_automations"]) == (1, 0)
        # The registry the boot creates is already data.
        assert body["will_replace_existing"] is True
        group = next(group for group in body["path_groups"] if group["prefix"] == CLONE_ROOT)
        assert group["os_style"] == "windows" and group["items"]["projects"] == 1 and group["exists_here"] is False

        confirm = f"{IMPORTS}/{body['staging_id']}/confirm"
        assert _error(client.post(confirm, json={}), 409) == "confirm_replace_required"
        home = tmp_path / "target" / "fake_home" / "proj"
        refused = client.post(confirm, json={
            "confirm_replace": True, "path_mappings": [{"from_prefix": CLONE_ROOT, "to_prefix": "\\\\srv\\x"}],
        })
        assert _error(refused, 422) == "invalid_mapping"
        assert refused.json()["detail"]["mappings"][0]["code"] == "unc_or_device"
        confirmed = client.post(confirm, json={
            "confirm_replace": True, "path_mappings": [{"from_prefix": CLONE_ROOT, "to_prefix": str(home)}],
        })
        assert confirmed.status_code == 202
        assert confirmed.json()["restart_required"] is True and confirmed.json()["restart_hint"]
        assert _error(client.post(confirm, json={"confirm_replace": True}), 409) == "import_already_confirmed"
        assert client.get("/api/cards").json() == []

    with boot(target) as (client, _main):
        assert len(client.get("/api/cards").json()) == body["counts"]["cards"]
        assert client.get("/board_uploads/1/picture.png").content == IMAGE
        projects = client.get("/api/workspaces").text
    assert "fake_home" in projects
    assert query(target.db, "SELECT COUNT(*) FROM tasks") == query(seeded_db, "SELECT COUNT(*) FROM tasks")


def test_a_refused_upload_changes_nothing(boot, backup, target):
    with boot(target) as (client, _main):
        assert _error(_upload(client, add_entry(backup, "../x").read_bytes()), 422) == "unsafe_entry"
        assert _error(_upload(client, b"not a backup"), 422) == "invalid_archive"
    assert list(target.staging.iterdir()) == []


def test_a_new_upload_replaces_the_one_not_confirmed(boot, backup, target):
    with boot(target) as (client, _main):
        first = _upload(client, backup.read_bytes()).json()["staging_id"]
        second = _upload(client, backup.read_bytes()).json()["staging_id"]

        assert [path.name for path in target.staging.iterdir()] == [second]
        assert _error(client.delete(f"{IMPORTS}/{first}"), 404) == "staging_not_found"
        assert client.delete(f"{IMPORTS}/{second}").json() == {"status": "discarded", "staging_id": second}
        assert list(target.staging.iterdir()) == []


@pytest.mark.parametrize("staging_id", ["nothing", "%2e%2e", "0" * 16, "..%2f..%2fx"])
def test_an_unknown_import_is_not_found(server, staging_id):
    client, _service = server

    assert client.delete(f"{IMPORTS}/{staging_id}").status_code in (404, 405)
    assert client.post(f"{IMPORTS}/{staging_id}/confirm", json={}).status_code in (404, 405)


def test_one_import_at_a_time(server, backup):
    client, service = server
    service._importing = True

    assert _error(_upload(client, backup.read_bytes()), 409) == "import_in_progress"


@pytest.mark.parametrize("request_", [
    {}, {"json": {"password": PASSWORD}}, {"data": {"password": PASSWORD}},
    {"content": b"--x\r\nbroken", "headers": {"content-type": "multipart/form-data; boundary=x"}},
    {"content": b"x", "headers": {"content-type": "multipart/form-data"}},
    {"files": {"password": ("p", b"x")}},
    {"files": [("file", ("a", b"x")), ("file", ("b", b"y"))]},
])
def test_an_upload_without_what_it_needs_is_refused(server, request_):
    client, service = server

    assert _error(client.post(IMPORTS, **request_), 422) == "invalid_request"
    assert service._importing is False


def test_an_upload_that_is_too_large_is_refused_before_it_is_stored(server):
    client, service = server
    service._max_upload_bytes = 1000

    assert _error(_upload(client, bytes(5000)), 413) == "archive_too_large"

    def unannounced():
        yield b'--x\r\nContent-Disposition: form-data; name="file"; filename="a"\r\n\r\n'
        for _ in range(50):
            yield bytes(100)

    headers = {"content-type": "multipart/form-data; boundary=x"}
    assert _error(client.post(IMPORTS, content=unannounced(), headers=headers), 413) == "archive_too_large"


def test_an_ordinary_field_cannot_fill_the_memory(server, backup):
    client, _service = server

    assert _error(_upload(client, backup.read_bytes(), password="x" * (api_mod.MAX_FIELD_BYTES + 1)), 422) == "invalid_request"


class _Request:
    """An upload that is produced while it is read, so that only the server could hold it in memory."""

    headers = {"Content-Type": "multipart/form-data; boundary=x", "content-type": "multipart/form-data; boundary=x"}

    def __init__(self, megabytes: int):
        self._megabytes = megabytes

    async def stream(self):
        yield b'--x\r\nContent-Disposition: form-data; name="file"; filename="a"\r\n\r\n'
        for _ in range(self._megabytes):
            yield bytes(2 ** 20)
        yield b"\r\n--x--\r\n"


def test_a_big_upload_goes_to_the_disk_of_the_staging(target):
    async def receive():
        async with api_mod.BackupService()._received(_Request(200), target) as (file, password):
            return file.seek(0, 2), password

    tracemalloc.start()
    try:
        size, password = asyncio.run(receive())
        _current, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    assert (size, password) == (200 * 2 ** 20, None)
    assert peak < 20 * 2 ** 20
    assert list(target.staging.iterdir()) == []


# -- around it ---------------------------------------------------------------------------------------------------------


def test_the_routes_are_not_swallowed_by_the_interface(server):
    client, _service = server
    assert "spa shell" in client.get("/any/unknown/path").text

    response = client.get(f"{EXPORTS}/x")

    assert response.headers["content-type"].startswith("application/json")
    assert _error(response, 404) == "export_not_found"


@pytest.mark.parametrize("headers, code", [
    ({"Host": "rebind.evil.test"}, "host_not_allowed"), ({"Origin": "https://evil.test"}, "origin_not_allowed"),
    ({"Origin": "null"}, "origin_not_allowed"),
])
@pytest.mark.parametrize("method, path", [
    ("POST", EXPORTS), ("GET", f"{EXPORTS}/x"), ("GET", f"{EXPORTS}/x/download"), ("POST", IMPORTS),
    ("POST", f"{IMPORTS}/x/confirm"), ("DELETE", f"{IMPORTS}/x"),
])
def test_every_route_is_behind_the_guard(server, method, path, headers, code):
    response = server[0].request(method, path, headers=headers)

    assert response.status_code == 403 and response.json()["detail"]["code"] == code


def test_nothing_secret_is_logged_nor_answered(boot, backup, target, seeded_secrets, caplog, capsys):
    # Only the loggers of the app: at this level the database driver prints every statement the app has always run.
    with caplog.at_level(logging.DEBUG, logger="app"), boot(target) as (client, _main):
        staged = _upload(client, backup.read_bytes())
        confirmed = client.post(f"{IMPORTS}/{staged.json()['staging_id']}/confirm", json={"confirm_replace": True})
        _wait(client, _export(client))

    output = capsys.readouterr()
    seen = "\n".join((caplog.text, output.out, output.err, staged.text, confirmed.text))
    for secret in (PASSWORD, seeded_secrets.agent_token, seeded_secrets.second_agent_token, "PRIVATE KEY"):
        assert secret not in seen


def test_without_an_import_there_is_nothing_to_say(server):
    client, service = server
    assert client.get("/api/backup/last-import").json() == {"last_import": None}

    summary = service._paths().data_dir / "runtime" / "last-import.json"
    summary.parent.mkdir(exist_ok=True)
    summary.write_text("unreadable", encoding="utf-8")
    assert client.get("/api/backup/last-import").json() == {"last_import": None}


def test_a_confirmed_import_is_found_again_and_survives_a_discarded_upload(server, backup):
    client, _service = server
    assert client.get("/api/backup/import-state").json() == {"pending": None, "last_error": None}
    first = _upload(client, backup.read_bytes()).json()["staging_id"]
    assert client.post(f"{IMPORTS}/{first}/confirm", json={"confirm_replace": True}).status_code == 202

    second = _upload(client, backup.read_bytes()).json()["staging_id"]
    assert client.delete(f"{IMPORTS}/{second}").status_code == 200

    assert client.get("/api/backup/import-state").json()["pending"]["staging_id"] == first
    assert client.delete(f"{IMPORTS}/{first}").status_code == 200
    assert client.get("/api/backup/import-state").json()["pending"] is None
