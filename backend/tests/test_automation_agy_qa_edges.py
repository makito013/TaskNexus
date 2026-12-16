"""QA edges of the agy profile (lot 3.5, phase 5): the exact size limit of the prompt, every place the ConPTY may cut the
`AGY_ERROR:` line, the last error line winning, and executables that look like an `.exe` but are not one."""
from __future__ import annotations

import subprocess
from types import SimpleNamespace

import pytest

from app.automation.codex_env import MAX_COMMAND_LINE_CHARS, utf16_units
from app.automation.executors.base import AttemptSpec, ExitInfo, Failed, PreflightError
from app.automation.executors.pty import AgyProfile, agy_argv, resolve_agy

_TIMEOUT_LINE = 'AGY_ERROR: {"status":"DEADLINE_EXCEEDED","retryable":false,"reason":"print_timeout"}'
_UNAVAILABLE_LINE = 'AGY_ERROR: {"status":"UNAVAILABLE","code":503,"retryable":true}'


def _spec(prompt: str, max_duration: int = 300) -> AttemptSpec:
    return AttemptSpec(
        attempt_id="att-1", run_id="run-1", attempt_no=1, agent_id="agy", project_ref="proj", cwd="C:/work",
        add_dirs=(), prompt=prompt, script=None, extra_env={}, policy=None, model=None,
        max_duration_seconds=max_duration, idle_end_seconds=None,
    )


@pytest.fixture
def agy_exe(tmp_path):
    exe = tmp_path / "agy.exe"
    exe.write_bytes(b"")
    return exe


def _cut(text: str, cols: int) -> str:
    """The ConPTY look of a line: cut at `cols` columns, CRLF and a colour reset between the pieces."""
    return "\x1b[m\r\n".join(text[index:index + cols] for index in range(0, len(text), cols)) + "\r\n"


def test_prompt_limit_is_exact_at_30000_utf16_units(agy_exe):
    agent = SimpleNamespace(cmd=[str(agy_exe)], env={})
    profile = AgyProfile()
    overhead = utf16_units(subprocess.list2cmdline(agy_argv(str(agy_exe), _spec("a")))) - 1
    fits = MAX_COMMAND_LINE_CHARS - overhead

    profile.preflight(_spec("a" * fits), agent)  # exactly the limit: allowed
    with pytest.raises(PreflightError) as caught:
        profile.preflight(_spec("a" * (fits + 1)), agent)  # one unit over: refused
    assert caught.value.code == "prompt_too_long"


@pytest.mark.parametrize("padding", range(0, 125))
def test_the_error_line_is_read_wherever_the_conpty_cuts_it(padding):
    """Whatever the column the 120-wide wrap falls on (even inside `print_timeout`), the reason is still found."""
    tail = _cut("p" * padding + _TIMEOUT_LINE, 120)
    event = AgyProfile.exit_event(ExitInfo(3, 5.0, tail, 280))
    assert event == Failed(kind="timeout", detail="the agy reached its print timeout", exit_code=3)


@pytest.mark.parametrize("padding", range(0, 125, 7))
def test_a_cut_error_line_keeps_its_status(padding):
    tail = _cut("p" * padding + _UNAVAILABLE_LINE, 120)
    event = AgyProfile.exit_event(ExitInfo(3, 5.0, tail, 280))
    assert event.kind == "agent_error" and event.detail == "UNAVAILABLE"


def test_the_last_error_line_wins():
    tail = f"{_TIMEOUT_LINE}\r\nretrying\r\n{_UNAVAILABLE_LINE}\r\n"
    assert AgyProfile.exit_event(ExitInfo(3, 5.0, tail, 280)).kind == "agent_error"


def test_without_a_time_limit_a_late_code_3_is_not_a_timeout():
    event = AgyProfile.exit_event(ExitInfo(3, 99999.0, _UNAVAILABLE_LINE, None))
    assert event.kind == "agent_error"


@pytest.mark.parametrize("code", [-1, 4, 255, 4294967295])
def test_other_exit_codes_are_a_plain_nonzero_exit(code):
    event = AgyProfile.exit_event(ExitInfo(code, 1.0, _TIMEOUT_LINE, 280))
    assert event == Failed(kind="nonzero_exit", detail=f"exit code {code}", exit_code=code)


def test_a_folder_named_like_an_exe_and_an_unexpanded_variable_are_refused(tmp_path):
    folder = tmp_path / "agy.exe"
    folder.mkdir()
    (tmp_path / "agy.exe.cmd").write_bytes(b"")  # exists, and starts with the name of an exe
    for cmd in ([str(folder)], ["%LOCALAPPDATA%\\agy.exe"], [str(tmp_path / "agy.exe.cmd")], [str(tmp_path / "agy.exe ")]):
        with pytest.raises(PreflightError) as caught:
            resolve_agy(cmd)
        assert caught.value.code == "agy_cmd_unsupported"
