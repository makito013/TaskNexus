"""`ExternalSessionProbe` (card 443, T7b): which record of the claude CLI means that another process is working in a
conversation. Real files and real process identities; no claude binary."""
from __future__ import annotations

import json
import logging
import os
import subprocess
import sys

import pytest

from app.chat import external_session
from app.chat.external_session import ExternalSession, ExternalSessionProbe
from app.process_tree import ProcessIdentity, process_identity

SESSION = "33333333-3333-4333-8333-333333333333"
OTHER_SESSION = "44444444-4444-4444-8444-444444444444"


def write_record(config_dir, *, pid=None, session_id=SESSION, **fields):
    """A record as the CLI writes it, by default of a live process (this one)."""
    pid = os.getpid() if pid is None else pid
    identity = process_identity(pid)
    record = {"pid": pid, "sessionId": session_id, "procStart": str(identity.created if identity else 1),
              "entrypoint": "sdk-cli", "status": "busy", **fields}
    folder = config_dir / "sessions"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{pid}.json"
    path.write_text(json.dumps({key: value for key, value in record.items() if value is not None}), "utf-8")
    return path


@pytest.fixture
def probe():
    return ExternalSessionProbe()


def test_a_live_process_working_in_the_conversation_is_found(probe, tmp_path):
    write_record(tmp_path)

    assert probe.find_busy(SESSION, tmp_path) == ExternalSession(os.getpid(), "sdk-cli", "busy")
    assert probe.find_busy(SESSION.upper(), tmp_path) is not None
    assert probe.find_busy(OTHER_SESSION, tmp_path) is None


@pytest.mark.parametrize("status", [None, "waiting", "something new"])
def test_a_missing_or_unknown_status_counts_as_working(probe, tmp_path, status):
    """Contingency C19: right after it comes up a process has no status yet."""
    write_record(tmp_path, status=status)

    assert probe.find_busy(SESSION, tmp_path) == ExternalSession(os.getpid(), "sdk-cli", status)


def test_an_idle_terminal_open_in_the_conversation_does_not_count(probe, tmp_path):
    write_record(tmp_path, status="idle")

    assert probe.find_busy(SESSION, tmp_path) is None


def test_a_dead_process_does_not_count(probe, tmp_path):
    process = subprocess.Popen([sys.executable, "-c", "pass"])
    process.wait()
    write_record(tmp_path, pid=process.pid)
    del process

    assert probe.find_busy(SESSION, tmp_path) is None


def test_a_pid_reused_by_another_process_does_not_count(probe, tmp_path, monkeypatch):
    monkeypatch.setattr(external_session, "process_identity", lambda pid: ProcessIdentity(pid, 2000))
    write_record(tmp_path, procStart="1000")
    assert probe.find_busy(SESSION, tmp_path) is None

    write_record(tmp_path, procStart="2000")
    assert probe.find_busy(SESSION, tmp_path) is not None


def test_the_pid_alone_decides_where_the_platform_has_no_creation_time(probe, tmp_path, monkeypatch):
    monkeypatch.setattr(external_session, "process_identity", lambda pid: ProcessIdentity(pid, 0))
    write_record(tmp_path, procStart="whatever")

    assert probe.find_busy(SESSION, tmp_path) is not None


def test_the_processes_of_the_product_are_ignored(probe, tmp_path):
    write_record(tmp_path)

    assert probe.find_busy(SESSION, tmp_path, {os.getpid(), None}) is None
    assert probe.find_busy(SESSION, tmp_path, {None}) is not None


def test_an_idle_record_does_not_hide_a_working_one(probe, tmp_path):
    write_record(tmp_path, status="idle").rename(tmp_path / "sessions" / "1.json")
    write_record(tmp_path)

    assert probe.find_busy(SESSION, tmp_path) is not None


def test_a_missing_folder_is_nobody_and_is_logged_once(probe, tmp_path, caplog):
    with caplog.at_level(logging.WARNING):
        assert probe.find_busy(SESSION, tmp_path) is None
        assert probe.find_busy(SESSION, tmp_path) is None

    assert len(caplog.records) == 1


def test_no_record_of_the_conversation_is_the_ordinary_case_and_is_not_logged(probe, tmp_path, caplog):
    write_record(tmp_path, session_id=OTHER_SESSION)
    (tmp_path / "sessions" / "1.abc.key").write_bytes(b"\xff not a record")

    with caplog.at_level(logging.WARNING):
        assert probe.find_busy(SESSION, tmp_path) is None

    assert caplog.records == []


@pytest.mark.parametrize("content", [b"", b"{\"pid\": 1", b"[]", b"\xff\xfe"])
def test_an_unreadable_record_is_skipped_and_logged_once(probe, tmp_path, caplog, content):
    write_record(tmp_path, session_id=OTHER_SESSION)
    (tmp_path / "sessions" / "1.json").write_bytes(content)

    with caplog.at_level(logging.WARNING):
        assert probe.find_busy(SESSION, tmp_path) is None
        assert probe.find_busy(SESSION, tmp_path) is None
        assert probe.find_busy(OTHER_SESSION, tmp_path) is not None  # the next record is still read

    assert len(caplog.records) == 1
    assert str(tmp_path) not in caplog.text


def test_a_record_without_a_usable_start_time_does_not_count(probe, tmp_path, monkeypatch, caplog):
    monkeypatch.setattr(external_session, "process_identity", lambda pid: ProcessIdentity(pid, 2000))
    write_record(tmp_path, procStart=None)

    with caplog.at_level(logging.WARNING):
        assert probe.find_busy(SESSION, tmp_path) is None

    assert len(caplog.records) == 1


def test_a_record_caught_half_written_is_read_again(probe, tmp_path, monkeypatch):
    path = write_record(tmp_path)
    complete = path.read_bytes()
    path.write_bytes(complete[:20])
    monkeypatch.setattr(external_session.time, "sleep", lambda seconds: path.write_bytes(complete))

    assert probe.find_busy(SESSION, tmp_path) is not None


@pytest.mark.parametrize("pid", ["12", True, -1, [1]])
def test_a_record_with_a_strange_pid_does_not_break_the_search(probe, tmp_path, pid):
    folder = tmp_path / "sessions"
    folder.mkdir()
    (folder / "1.json").write_text(json.dumps({"pid": pid, "sessionId": SESSION, "status": "busy"}), "utf-8")

    assert probe.find_busy(SESSION, tmp_path, {7}) is None
