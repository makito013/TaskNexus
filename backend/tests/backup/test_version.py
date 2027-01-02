import sqlite3
from contextlib import closing

import pytest

from app.version import APP_VERSION, SCHEMA_VERSION, is_newer, parse_semver
from tests.registry_helpers import make_client


def _user_version(path) -> int:
    with closing(sqlite3.connect(path)) as conn:
        return conn.execute("PRAGMA user_version").fetchone()[0]


def test_parse_semver_accepts_three_numbers():
    assert parse_semver("1.2.3") == (1, 2, 3)
    assert parse_semver("0.10.0") == (0, 10, 0)
    assert parse_semver(APP_VERSION)


@pytest.mark.parametrize("version", ["", "1.2", "v1.2.3", "1.2.3-beta", "1.2.3.4", "01.2.3", "1.2.3\n", "1.2.x", " 1.2.3"])
def test_parse_semver_refuses_anything_else(version):
    with pytest.raises(ValueError):
        parse_semver(version)


def test_is_newer_compares_numbers_not_text():
    assert is_newer("0.10.0", "0.9.9")
    assert not is_newer("0.2.0", "0.2.0")
    assert not is_newer("0.2.0", "1.0.0")


def test_boot_writes_the_schema_version(tmp_path):
    with make_client(tmp_path):
        pass

    assert _user_version(tmp_path / "sessions.db") == SCHEMA_VERSION


def test_boot_never_lowers_a_newer_schema_version(tmp_path):
    with closing(sqlite3.connect(tmp_path / "sessions.db")) as conn:
        conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 6}")

    with make_client(tmp_path):
        pass

    assert _user_version(tmp_path / "sessions.db") == SCHEMA_VERSION + 6


def test_boot_survives_a_failure_to_write_the_version(tmp_path, capsys):
    def break_stamp(main_mod):
        def fail(_path):
            raise sqlite3.OperationalError("database is locked")

        main_mod._stamp_schema_version = fail

    with make_client(tmp_path, before_boot=break_stamp) as (client, _main):
        assert client.get("/api/system/info").status_code == 200

    assert "a versão do banco não pôde ser gravada" in capsys.readouterr().out
