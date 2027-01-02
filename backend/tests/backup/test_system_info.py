import pytest

from app.version import APP_VERSION
from tests.registry_helpers import make_client
from tests.test_pwa_static_routes import _build_fake_dist

EXPECTED = {
    "product": "tasknexus",
    "api_version": 1,
    "version": APP_VERSION,
    "mode": "clone",
    "admin": {"system": False, "import_backup": True},
}


@pytest.fixture
def client(tmp_path):
    dist = tmp_path / "dist"
    _build_fake_dist(dist)
    with make_client(tmp_path, env_extra={"FRONTEND_DIST": str(dist)}) as (client, _main):
        yield client


def test_info_is_json_with_the_built_interface_mounted(client):
    # The catch-all of the interface is active, so a router registered after it would answer with HTML.
    assert "spa shell" in client.get("/any/unknown/path").text

    response = client.get("/api/system/info")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/json")
    assert response.json() == EXPECTED


def test_info_keeps_the_exact_types(client):
    body = client.get("/api/system/info").json()

    assert type(body["api_version"]) is int
    assert type(body["admin"]["system"]) is bool
    assert type(body["admin"]["import_backup"]) is bool


@pytest.mark.parametrize("host", ["192.168.0.10:8000", "100.64.0.7", "127.0.0.1"])
def test_info_answers_a_native_client_by_ip_and_without_origin(client, host):
    response = client.get("/api/system/info", headers={"Host": host})

    assert "origin" not in response.request.headers
    assert response.status_code == 200
    assert response.json() == EXPECTED


def test_info_still_goes_through_the_host_guard(client):
    assert client.get("/api/system/info", headers={"Host": "rebind.evil.test"}).status_code == 403
