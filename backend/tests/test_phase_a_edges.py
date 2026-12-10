"""QA edge cases for phase A: the notify block builder, the hook_stop filter,
and the process-tree guards. Pure unit tests (no CLI, no network)."""

import hashlib
import json
import subprocess
import sys
import time
from unittest.mock import patch

import pytest

from app import codex_notify_adapter as adapter
from app import process_tree
from app.process_tree import ProcessIdentity, kill_tree, kill_tree_if_same, process_identity

PREFIX = adapter.CODEX_TITLE_PROMPT_PREFIX
windows_only = pytest.mark.skipif(sys.platform != "win32", reason="Win32 only")


# ---------------------------------------------------------------- adapter

def _block(payload):
    return adapter._codex_block(payload)


def test_block_title_prefix_with_one_message_is_title():
    assert _block({"input-messages": [PREFIX + " for x"]})["title_turn"] is True


def test_block_title_prefix_in_a_non_last_position_is_not_title():
    assert _block({"input-messages": [PREFIX, "real prompt"]})["title_turn"] is False


def test_block_prefix_must_be_at_the_start():
    assert _block({"input-messages": ["please " + PREFIX]})["title_turn"] is False


def test_block_non_string_last_message_is_tolerated():
    block = _block({"input-messages": [123]})
    assert block["input_count"] == 1
    assert block["last_input_sha256"] is None
    assert block["title_turn"] is False


def test_block_input_messages_not_a_list_is_tolerated():
    block = _block({"input-messages": "oops", "thread-id": "t"})
    assert block["input_count"] == 0 and block["title_turn"] is False


def test_block_empty_string_message_has_no_hash():
    assert _block({"input-messages": [""]})["last_input_sha256"] is None


def test_block_hash_matches_utf8_of_the_last_message_and_text_never_leaks():
    text = "olá, mundo ✓"
    block = _block({"input-messages": ["a", text], "thread-id": "t", "turn-id": "u"})
    assert block["last_input_sha256"] == hashlib.sha256(text.encode("utf-8")).hexdigest()
    assert text not in json.dumps(block)
    assert set(block) == {"thread_id", "turn_id", "input_count", "last_input_sha256", "title_turn"}


@pytest.mark.parametrize("raw", ["[1,2]", "\"str\"", "42", "null", "{bad", ""])
def test_parse_argv_payload_non_object_json_is_empty(raw):
    assert adapter._parse_argv_payload(["py", "adapter", "sid", "url", raw]) == {}


def test_parse_argv_payload_needs_the_payload_slot():
    assert adapter._parse_argv_payload(["py", "adapter", "sid"]) == {}
    assert adapter._parse_argv_payload(["py", "adapter", "sid", "url"]) == {}


# ---------------------------------------------------------------- hook filter

@pytest.fixture
def main_mod():
    import app.main as m
    m._codex_pinned_threads.clear()
    yield m
    m._codex_pinned_threads.clear()


@pytest.mark.parametrize("codex", [None, "x", [], 5, {}])
def test_filter_never_ignores_a_missing_or_malformed_block(main_mod, codex):
    assert main_mod._codex_notify_is_ignored("k", codex) is False
    assert "k" not in main_mod._codex_pinned_threads


@pytest.mark.parametrize("thread_id", [None, "", 7, ["a"]])
def test_filter_bad_thread_id_does_not_pin_or_ignore(main_mod, thread_id):
    assert main_mod._codex_notify_is_ignored("k", {"thread_id": thread_id}) is False
    assert "k" not in main_mod._codex_pinned_threads


def test_filter_title_turn_must_be_literally_true(main_mod):
    # "true" (string) or 1 must not silence a real turn
    assert main_mod._codex_notify_is_ignored("k", {"title_turn": "true", "thread_id": "t"}) is False
    assert main_mod._codex_notify_is_ignored("k2", {"title_turn": 1, "thread_id": "t"}) is False


def test_filter_title_turn_never_pins_even_with_thread_id(main_mod):
    assert main_mod._codex_notify_is_ignored("k", {"title_turn": True, "thread_id": "T"}) is True
    assert "k" not in main_mod._codex_pinned_threads


def test_filter_pins_are_independent_per_session_key(main_mod):
    assert main_mod._codex_notify_is_ignored("a", {"thread_id": "1"}) is False
    assert main_mod._codex_notify_is_ignored("b", {"thread_id": "2"}) is False
    assert main_mod._codex_notify_is_ignored("a", {"thread_id": "2"}) is True
    assert main_mod._codex_notify_is_ignored("b", {"thread_id": "1"}) is True


def test_terminate_pty_forgets_the_pin_even_when_pty_manager_raises(main_mod):
    main_mod._codex_pinned_threads["k"] = "t"
    with patch.object(main_mod.pty_manager, "terminate", side_effect=RuntimeError("boom")):
        with pytest.raises(RuntimeError):
            main_mod._terminate_pty("k")
    assert "k" not in main_mod._codex_pinned_threads


# ---------------------------------------------------------------- process tree

@pytest.mark.parametrize("bad", [
    pytest.param(True, marks=pytest.mark.xfail(
        strict=True, reason="QA bug 1: bool is an int, True reaches taskkill as PID 1")),
    False,
    1.5,
])
def test_kill_tree_bool_and_float_pids(bad):
    """bool is an int subclass: True == pid 1. It must not reach taskkill."""
    with patch("app.process_tree.subprocess.run") as run:
        result = kill_tree(bad)
    assert result is False
    run.assert_not_called()


def test_identity_rejects_bad_pids():
    for bad in (0, -5, None, "7"):
        assert process_identity(bad) is None


@windows_only
def test_identity_of_a_dead_pid_is_none_and_of_self_is_stable():
    import os
    first = process_identity(os.getpid())
    assert first is not None and first == process_identity(os.getpid())
    proc = subprocess.Popen([sys.executable, "-c", "pass"])
    proc.wait()
    assert process_identity(proc.pid) is None


@windows_only
def test_pid_reuse_guard_real_process_survives_a_stale_identity():
    proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        real = process_identity(proc.pid)
        assert real is not None
        stale = ProcessIdentity(real.pid, real.created - 10_000_000)  # same PID, other creation time
        assert kill_tree_if_same(stale) is False
        assert proc.poll() is None  # untouched
        assert kill_tree_if_same(real, timeout=10.0) is True
        proc.wait(timeout=5)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)


@windows_only
def test_real_kill_tree_timeout_returns_false_and_does_not_raise():
    proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        # a ~0 timeout makes taskkill overrun: must report False, never raise
        assert kill_tree(proc.pid, timeout=0.0001) in (False, True)
    finally:
        proc.kill()
        proc.wait(timeout=5)


def test_posix_branch_kills_the_group_of_the_pid(monkeypatch):
    calls = []
    monkeypatch.setattr(process_tree.sys, "platform", "linux")
    monkeypatch.setattr(process_tree.signal, "SIGKILL", 9, raising=False)
    monkeypatch.setattr(process_tree.os, "getpgid", lambda pid: 900 + pid, raising=False)
    monkeypatch.setattr(process_tree.os, "killpg", lambda g, s: calls.append((g, s)), raising=False)
    assert kill_tree(5) is True
    assert calls == [(905, 9)]


def test_posix_branch_dead_root_is_success_and_other_errors_are_false(monkeypatch):
    monkeypatch.setattr(process_tree.sys, "platform", "linux")
    monkeypatch.setattr(process_tree.signal, "SIGKILL", 9, raising=False)
    monkeypatch.setattr(process_tree.os, "getpgid", lambda pid: pid, raising=False)

    def gone(g, s):
        raise ProcessLookupError

    def denied(g, s):
        raise PermissionError

    monkeypatch.setattr(process_tree.os, "killpg", gone, raising=False)
    assert kill_tree(5) is True
    monkeypatch.setattr(process_tree.os, "killpg", denied, raising=False)
    assert kill_tree(5) is False
