"""codex_env (ADR-AUT-08, P1, P2, P9): the agent's cmd, the trust of the folder (read only), the command line limit."""
import os
import sys

import pytest

from app.automation.codex_env import (
    MAX_COMMAND_LINE_CHARS, MAX_ENV_VALUE_UNITS, check_command_line, check_env_values, codex_home, is_project_trusted,
    utf16_units, validate_codex_cmd,
)
from app.automation.executors.base import PreflightError

NODE = "node.exe" if sys.platform == "win32" else "node"


@pytest.fixture
def binaries(tmp_path):
    node = tmp_path / "nvm" / NODE
    script = tmp_path / "nvm" / "node_modules" / "@openai" / "codex" / "bin" / "codex.js"
    script.parent.mkdir(parents=True)
    node.write_bytes(b"")
    script.write_text("// codex", encoding="utf-8")
    shim = tmp_path / "nvm" / "codex.cmd"
    shim.write_text("@echo off", encoding="utf-8")
    return str(node), str(script), str(shim)


def test_a_node_and_codex_js_pair_of_absolute_files_is_accepted(binaries):
    node, script, _ = binaries
    assert validate_codex_cmd([node, script]) == (node, script)


@pytest.mark.parametrize("make", [
    lambda node, script, shim: None,
    lambda node, script, shim: [],
    lambda node, script, shim: ["codex"],
    lambda node, script, shim: [shim],                       # the .cmd shim: cmd.exe would parse the prompt
    lambda node, script, shim: [node, shim],                 # not a .js
    lambda node, script, shim: [script, node],               # order
    lambda node, script, shim: ["node.exe", script],         # relative
    lambda node, script, shim: [node, "codex.js"],           # relative
    lambda node, script, shim: [node, script, "--yolo"],     # extra argument
    lambda node, script, shim: [node, script + ".missing.js"],  # missing file
    lambda node, script, shim: [node, script.replace("codex.js", "co\ndex.js")],  # control character
    lambda node, script, shim: ["-" + node, script],         # starts with a dash
    lambda node, script, shim: [node, 3],
])
def test_anything_else_is_codex_cmd_not_configured(binaries, make):
    with pytest.raises(PreflightError) as refused:
        validate_codex_cmd(make(*binaries))
    assert refused.value.code == "codex_cmd_not_configured"
    assert "node.exe" in refused.value.detail and "codex.js" in refused.value.detail


def test_a_node_with_another_name_is_refused(tmp_path, binaries):
    _, script, _ = binaries
    other = tmp_path / "python.exe"
    other.write_bytes(b"")
    with pytest.raises(PreflightError):
        validate_codex_cmd([str(other), script])


def _config(home, body):
    os.makedirs(home, exist_ok=True)
    with open(os.path.join(home, "config.toml"), "w", encoding="utf-8") as handle:
        handle.write(body)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows paths: case and separators")
def test_trust_matches_the_key_whatever_its_case_and_separators(tmp_path):
    home = str(tmp_path / ".codex")
    _config(home, "[projects.'d:\\tn-aut-sandbox\\projects\\codex-git']\ntrust_level = \"trusted\"\n")
    assert is_project_trusted("D:/tn-aut-sandbox/projects/codex-git", home)
    assert is_project_trusted("D:\\TN-AUT-SANDBOX\\projects\\codex-git\\", home)
    assert not is_project_trusted("D:/tn-aut-sandbox/projects/other", home)


def test_trust_needs_the_trusted_level(tmp_path):
    home = str(tmp_path / ".codex")
    folder = str(tmp_path / "proj")
    _config(home, f"[projects.'{folder}']\ntrust_level = \"untrusted\"\n")
    assert not is_project_trusted(folder, home)
    _config(home, f"[projects.'{folder}']\ntrust_level = \"trusted\"\n")
    assert is_project_trusted(folder, home)


@pytest.mark.parametrize("body", [None, "this is = = not toml", "projects = 3\n", "[other]\nx = 1\n"])
def test_a_missing_broken_or_empty_config_is_not_trusted(tmp_path, body):
    home = str(tmp_path / ".codex")
    if body is not None:
        _config(home, body)
    assert not is_project_trusted(str(tmp_path), home)


def test_the_config_is_only_read(tmp_path):
    home = str(tmp_path / ".codex")
    folder = str(tmp_path / "proj")
    _config(home, f"[projects.'{folder}']\ntrust_level = \"trusted\"\n")
    path = os.path.join(home, "config.toml")
    before = (os.path.getmtime(path), open(path, "rb").read())
    is_project_trusted(folder, home)
    is_project_trusted(str(tmp_path / "unknown"), home)
    assert (os.path.getmtime(path), open(path, "rb").read()) == before


def test_codex_home_comes_from_the_agent_env_or_the_user_profile(monkeypatch, tmp_path):
    assert codex_home({"CODEX_HOME": str(tmp_path / "alt")}) == str(tmp_path / "alt")
    assert codex_home({}) == os.path.join(os.path.expanduser("~"), ".codex")
    assert codex_home(None) == os.path.join(os.path.expanduser("~"), ".codex")


def test_the_command_line_limit_counts_the_quoting_windows_receives():
    check_command_line(["node.exe", "x" * (MAX_COMMAND_LINE_CHARS - 20)])
    with pytest.raises(PreflightError) as refused:
        check_command_line(["node.exe", "x" * MAX_COMMAND_LINE_CHARS])
    assert refused.value.code == "prompt_too_long"
    # Quotes double their backslashes and gain an escape: the raw length alone would let this through.
    with pytest.raises(PreflightError):
        check_command_line(["node.exe", '\\"' * (MAX_COMMAND_LINE_CHARS // 3)])


# -- UTF-16 units (phase 2, B5) ------------------------------------------------------------------------------------


def test_command_line_counts_utf16_units_for_emoji():
    emoji = "\U0001F600"  # one code point, two UTF-16 units: Windows counts the units
    assert utf16_units(emoji) == 2 and utf16_units("a—b") == 3
    fits_as_code_points = emoji * (MAX_COMMAND_LINE_CHARS // 2 - 20)
    check_command_line(["node.exe", fits_as_code_points])
    over_in_units = emoji * (MAX_COMMAND_LINE_CHARS // 2 + 10)  # fewer code points than the limit, more units
    assert len(over_in_units) < MAX_COMMAND_LINE_CHARS
    with pytest.raises(PreflightError) as refused:
        check_command_line(["node.exe", over_in_units])
    assert refused.value.code == "prompt_too_long"


def test_env_value_over_32767_units_is_prompt_too_long():
    check_env_values({"TN_CARD_TITLE": "x" * MAX_ENV_VALUE_UNITS, "TN_RUN_ID": "abc"})
    with pytest.raises(PreflightError) as refused:
        check_env_values({"TN_CARD_DESCRIPTION": "\U0001F600" * (MAX_ENV_VALUE_UNITS // 2 + 1)})
    assert refused.value.code == "prompt_too_long" and "TN_CARD_DESCRIPTION" in refused.value.detail
    assert MAX_ENV_VALUE_UNITS == 32767
