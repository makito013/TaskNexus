"""Routes of the Board settings and of the files of done cards, over a real app with everything in `tmp_path`."""
from __future__ import annotations

import sqlite3
import time
from contextlib import closing
from unittest.mock import patch

import pytest

DAY = 86400


@pytest.fixture
def main_mod(tmp_path):
    with patch.dict("os.environ", {
        "PROJECTS_ROOT": str(tmp_path),
        "SESSIONS_DB": str(tmp_path / "sessions.db"),
        "BOARD_UPLOADS_ROOT": str(tmp_path / "board_uploads"),
        "BOARD_ATTACHMENTS_ROOT": str(tmp_path / "board_attachments"),
        "CLAUDE_CONFIG_PATH": str(tmp_path / "claude.json"),
        "CLEANUP_DELAY": "0.1",
    }):
        import importlib

        import app.main as module
        importlib.reload(module)
        yield module


@pytest.fixture
def client(main_mod):
    from fastapi.testclient import TestClient

    with TestClient(main_mod.app) as test_client:
        yield test_client


def _card(client, status: str = "feito") -> dict:
    response = client.post("/api/cards", json={"titulo": "Card", "projeto_id": "proj-a", "status": status})
    assert response.status_code == 201, response.text
    return response.json()


def _attach(client, card_id: int, data: bytes = b"12345") -> dict:
    response = client.post(f"/api/cards/{card_id}/attachments", files={"file": ("plano.md", data, "text/markdown")})
    assert response.status_code == 201, response.text
    return response.json()


def _sql(tmp_path, *statements: str) -> None:
    with closing(sqlite3.connect(tmp_path / "sessions.db")) as conn:
        for statement in statements:
            conn.execute(statement)
        conn.commit()


def _age(tmp_path, days: int = 2) -> None:
    """The files and the cards become `days` older (also keeps the tests off the resolution of the real clock)."""
    _sql(
        tmp_path, f"UPDATE cards SET done_at = done_at - {days * DAY}",
        f"UPDATE card_attachments SET created_at = created_at - {days * DAY}",
    )


def _put(client, days, **extra):
    return client.put("/api/settings/board", json={"done_files_retention_days": days, **extra})


def _days(client) -> int:
    return client.get("/api/settings/board").json()["done_files_retention_days"]


def test_the_period_starts_at_zero_and_survives_a_restart(main_mod):
    from fastapi.testclient import TestClient

    with TestClient(main_mod.app) as first:
        assert first.get("/api/settings/board").json() == {"done_files_retention_days": 0}
        response = _put(first, 30)
        assert (response.status_code, response.json()) == (200, {"done_files_retention_days": 30})
    with TestClient(main_mod.app) as second:
        assert _days(second) == 30


@pytest.mark.parametrize("body", [
    '{"done_files_retention_days": -1}', '{"done_files_retention_days": 3651}', '{"done_files_retention_days": 1.5}',
    '{"done_files_retention_days": "30"}', '{"done_files_retention_days": ""}', '{"done_files_retention_days": true}',
    '{"done_files_retention_days": null}', '{"done_files_retention_days": NaN}',
    '{"done_files_retention_days": 1e999}', '{"done_files_retention_days": 5, "confirm_expired": "true"}', "{}",
])
def test_an_invalid_period_is_refused_and_changes_nothing(client, body):
    assert _put(client, 7).status_code == 200
    response = client.put("/api/settings/board", content=body, headers={"content-type": "application/json"})
    assert response.status_code == 422
    assert _days(client) == 7


@pytest.mark.parametrize("days", [0, 1, 3650])
def test_the_limits_of_the_period_are_accepted(client, days):
    assert _put(client, days).status_code == 200
    assert _days(client) == days


def test_a_period_with_expired_files_is_saved_only_when_confirmed(client, tmp_path):
    _attach(client, _card(client)["id"])
    _age(tmp_path)
    refused = _put(client, 1)
    assert refused.status_code == 409
    detail = refused.json()["detail"]
    assert detail.pop("message")
    assert detail == {"code": "confirmation_required", "files": 1, "bytes": 5}
    assert _days(client) == 0

    assert _put(client, 1, confirm_expired=True).status_code == 200
    assert _days(client) == 1


def test_usage_and_purge_agree_and_the_card_stays_as_it_was(client, tmp_path):
    card = _card(client)
    _attach(client, card["id"])
    _attach(client, card["id"], b"1234567")
    _attach(client, _card(client, "a_fazer")["id"], b"1")
    _age(tmp_path)
    before = {c["id"]: c for c in client.get("/api/cards").json()}[card["id"]]

    usage = client.get("/api/board/files/usage")
    assert usage.status_code == 200
    body = usage.json()
    assert abs(body.pop("as_of") - time.time()) < 60
    assert body == {
        "done_column": {"slug": "feito", "label": "Feito"},
        "total": {"files": 3, "bytes": 13}, "deletable": {"files": 2, "bytes": 12},
    }

    purge = client.post("/api/board/files/purge", json={"as_of": usage.json()["as_of"]})
    assert (purge.status_code, purge.json()) == (
        200, {"deleted_files": 2, "freed_bytes": 12, "failed_files": 0, "skipped_files": 0},
    )
    after = {c["id"]: c for c in client.get("/api/cards").json()}[card["id"]]
    assert after == {**before, "attachments": []}
    assert client.get("/api/board/files/usage").json()["deletable"] == {"files": 0, "bytes": 0}
    assert not (tmp_path / "board_attachments" / str(card["id"])).exists()


def test_a_card_done_after_the_numbers_were_read_keeps_its_files(client, tmp_path):
    attachment = _attach(client, _card(client)["id"])
    response = client.post("/api/board/files/purge", json={"as_of": time.time() - 1000})
    assert response.json()["deleted_files"] == 0
    assert client.get(f"/api/card-attachments/{attachment['id']}/content").status_code == 200


def test_as_of_accepts_a_whole_number(client):
    assert client.post("/api/board/files/purge", json={"as_of": 1798637066}).status_code == 200


@pytest.mark.parametrize("body", [
    '{"as_of": NaN}', '{"as_of": Infinity}', '{"as_of": -Infinity}', '{"as_of": 1e999}', '{"as_of": "1798637066"}',
    '{"as_of": true}', '{"as_of": null}', "{}", '{"as_of": 1' + "0" * 400 + "}",
])
def test_an_invalid_as_of_is_refused(client, tmp_path, body):
    attachment = _attach(client, _card(client)["id"])
    _age(tmp_path)
    response = client.post(
        "/api/board/files/purge", content=body, headers={"content-type": "application/json"}
    )
    assert response.status_code == 422
    assert client.get(f"/api/card-attachments/{attachment['id']}/content").status_code == 200


def test_a_board_without_done_column(client, tmp_path):
    _attach(client, _card(client)["id"])
    _sql(tmp_path, "UPDATE board_columns SET is_done = 0")
    usage = client.get("/api/board/files/usage")
    assert usage.status_code == 200
    assert usage.json()["total"] == {"files": 1, "bytes": 5}
    assert usage.json()["done_column"] is None and usage.json()["deletable"] is None
    for response in (client.post("/api/board/files/purge", json={"as_of": time.time()}), _put(client, 5)):
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "done_column_missing"
    assert _put(client, 0).status_code == 200


def test_an_absent_folder_is_an_error_and_not_zero(client, tmp_path):
    _attach(client, _card(client)["id"])
    (tmp_path / "board_attachments").rename(tmp_path / "unmounted")
    for response in (
        client.get("/api/board/files/usage"), client.post("/api/board/files/purge", json={"as_of": time.time()}),
        _put(client, 5),
    ):
        assert response.status_code == 500
        assert response.json()["detail"]["code"] == "files_unavailable"
    assert _put(client, 0).status_code == 200


def test_a_copy_of_the_database_never_erases_from_the_default_folders(client, main_mod, tmp_path, monkeypatch):
    attachment = _attach(client, _card(client)["id"])
    _age(tmp_path)
    # The folder in use stands for the default one: the real default is never involved in a test.
    monkeypatch.setattr(
        main_mod.card_file_retention, "_default_roots", (str(tmp_path / "board_attachments"), str(tmp_path / "x"))
    )
    response = client.post("/api/board/files/purge", json={"as_of": time.time()})
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "unsafe_instance"
    assert client.get(f"/api/card-attachments/{attachment['id']}/content").status_code == 200


def test_the_defaults_are_the_real_paths_of_the_backend(main_mod):
    from pathlib import Path

    backend = Path(main_mod.__file__).resolve().parents[1]
    service = main_mod.card_file_retention
    assert Path(service._default_db_path).resolve() == backend / "sessions.db"
    assert [Path(root).resolve() for root in service._default_roots] == [
        backend / "board_attachments", backend / "board_uploads",
    ]


def test_expired_files_are_erased_when_the_server_starts(main_mod, tmp_path):
    from fastapi.testclient import TestClient

    with TestClient(main_mod.app) as first:
        card = _card(first)
        _attach(first, card["id"])
        assert _put(first, 1).status_code == 200
    _age(tmp_path)
    path = tmp_path / "board_attachments" / str(card["id"])
    assert path.exists()
    with TestClient(main_mod.app) as second:
        deadline = time.time() + 5
        while path.exists() and time.time() < deadline:
            time.sleep(0.02)
        assert not path.exists()
        [listed] = second.get("/api/cards").json()
        assert listed["attachments"] == []
