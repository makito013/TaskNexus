"""QA adversarial cases for the protected-path guard (phase 2)."""
from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest

from app.chat import permissions

pytestmark = pytest.mark.skipif(os.name != "nt", reason="Windows path spellings")


def _ask(tool, path, cwd, add_dirs=()):
    key = "notebook_path" if tool == "NotebookEdit" else "file_path"
    return permissions.edit_gate_reason(tool, {key: str(path)}, str(cwd), [str(d) for d in add_dirs])


def _junction(link: Path, target: Path):
    subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)], check=True, capture_output=True)


@pytest.fixture
def proj(tmp_path):
    cwd = tmp_path / "proj"
    (cwd / ".claude").mkdir(parents=True)
    (cwd / ".git").mkdir()
    (cwd / "src").mkdir()
    return cwd


@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit", "NotebookEdit"])
@pytest.mark.parametrize("rel", [
    ".claude\\settings.json", ".claude/settings.json", ".claude\\.\\settings.json", "src\\..\\.claude\\settings.json",
    "src\\..\\.git\\config", ".claude\\\\settings.json", ".Claude\\Settings.JSON",
    ".claude.\\settings.json", ".claude..\\settings.json", ".claude . \\settings.json", ".git\\config.", ".mcp.json",
    "src\\.mcp.json", "src\\.MCP.JSON.", "src\\.claude\\x", "src\\.git\\x",
    ".claude\\a\\b\\c\\d\\e\\f.json",
])
def test_every_edit_tool_asks_for_protected_spellings(tool, rel, proj):
    assert _ask(tool, str(proj) + "\\" + rel, proj) == permissions.REASON_PROTECTED


@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit", "NotebookEdit"])
def test_a_protected_file_with_a_trailing_blank_is_not_a_clean_path_so_the_outside_gate_asks_first(tool, proj):
    assert _ask(tool, str(proj) + "\\src\\.mcp.json ", proj) == permissions.REASON_OUTSIDE


@pytest.mark.parametrize("prefix", ["\\\\?\\", "//?/"])
def test_long_path_prefix_asks(prefix, proj):
    p = prefix + str(proj / ".claude" / "settings.json")
    assert _ask("Write", p, proj) == permissions.REASON_PROTECTED


def test_device_namespace_asks(proj):
    p = "\\\\.\\" + str(proj / ".claude" / "settings.json")
    assert _ask("Write", p, proj) == permissions.REASON_PROTECTED


def test_unc_loopback_share_asks(proj):
    drive, rest = os.path.splitdrive(str(proj))
    unc = "\\\\localhost\\" + drive[0] + "$" + rest + "\\.claude\\settings.json"
    # the network name of the same file is not mapped back to the local folder: outside, and it asks
    assert _ask("Write", unc, proj) == permissions.REASON_OUTSIDE


def test_unc_long_prefix_asks(proj):
    drive, rest = os.path.splitdrive(str(proj))
    unc = "\\\\?\\UNC\\localhost\\" + drive[0] + "$" + rest + "\\.claude\\settings.json"
    assert _ask("Write", unc, proj) == permissions.REASON_OUTSIDE


def test_junction_to_claude_asks_existing_and_new_target(proj):
    _junction(proj / "src" / "cfg", proj / ".claude")
    assert _ask("Write", proj / "src" / "cfg" / "settings.json", proj) == permissions.REASON_PROTECTED
    assert _ask("Write", proj / "src" / "cfg" / "brand-new" / "x.json", proj) == permissions.REASON_PROTECTED


def test_junction_to_git_asks(proj):
    _junction(proj / "src" / "g", proj / ".git")
    assert _ask("Edit", proj / "src" / "g" / "config", proj) == permissions.REASON_PROTECTED


def test_junction_to_outside_asks(proj, tmp_path):
    out = tmp_path / "outside"
    out.mkdir()
    _junction(proj / "src" / "out", out)
    assert _ask("Write", proj / "src" / "out" / "x.txt", proj) == permissions.REASON_OUTSIDE


def test_junction_to_other_root_protected_folder_asks(proj, tmp_path):
    other = tmp_path / "other"
    (other / ".claude").mkdir(parents=True)
    _junction(proj / "src" / "o", other)
    # the junction leads out of the folders, which is what the first gate sees
    assert _ask("Write", proj / "src" / "o" / ".claude" / "x", proj) == permissions.REASON_OUTSIDE


def test_junction_chain_asks(proj):
    _junction(proj / "src" / "a", proj / ".claude")
    _junction(proj / "src" / "b", proj / "src" / "a")
    assert _ask("Write", proj / "src" / "b" / "settings.json", proj) == permissions.REASON_PROTECTED


def test_nested_protected_folder_deep_asks(proj):
    deep = proj / "a" / "b" / "c"
    deep.mkdir(parents=True)
    assert _ask("Write", deep / ".claude" / "x", proj) == permissions.REASON_PROTECTED
    assert _ask("Write", deep / ".git" / "HEAD", proj) == permissions.REASON_PROTECTED


def test_extra_folder_protected_and_outside(proj, tmp_path):
    extra = tmp_path / "extra"
    (extra / ".claude").mkdir(parents=True)
    assert _ask("Write", extra / ".claude" / "x", proj, [extra]) == permissions.REASON_PROTECTED
    assert _ask("Write", extra / "ok.txt", proj, [extra]) is None
    assert _ask("Write", tmp_path / "nope.txt", proj, [extra]) == permissions.REASON_OUTSIDE


def test_extra_folder_that_is_itself_a_claude_subfolder(proj, tmp_path):
    target = tmp_path / "other" / ".claude" / "agents"
    target.mkdir(parents=True)
    assert _ask("Write", target / "a.md", proj, [target]) == permissions.REASON_PROTECTED


def test_cwd_itself_is_a_claude_folder(tmp_path):
    cwd = tmp_path / ".claude"
    cwd.mkdir()
    assert _ask("Write", cwd / "settings.json", cwd) == permissions.REASON_PROTECTED


def test_cwd_itself_is_a_git_folder(tmp_path):
    cwd = tmp_path / "r" / ".git"
    cwd.mkdir(parents=True)
    assert _ask("Write", cwd / "config", cwd) == permissions.REASON_PROTECTED


def test_cwd_inside_claude_worktrees(tmp_path):
    cwd = tmp_path / "r" / ".claude" / "worktrees" / "x"
    cwd.mkdir(parents=True)
    assert _ask("Write", cwd / "src" / "a.py", cwd) is None
    assert _ask("Write", cwd / ".claude" / "settings.json", cwd) == permissions.REASON_PROTECTED
    assert _ask("Write", tmp_path / "r" / ".claude" / "settings.json", cwd) == permissions.REASON_OUTSIDE


def test_prefix_sibling_is_not_inside(proj):
    sib = Path(str(proj) + "-evil")
    sib.mkdir()
    assert _ask("Write", sib / "x", proj) == permissions.REASON_OUTSIDE


@pytest.mark.parametrize("raw", ["", "   ", ".claude/settings.json", "~/x", "settings.json", "\\.claude\\x",
                                 "C:.claude\\x", "C:relative\\x"])
def test_non_clean_inputs_ask(raw, proj):
    assert permissions.edit_gate_reason("Write", {"file_path": raw}, str(proj), []) == permissions.REASON_OUTSIDE


def test_notebook_with_file_path_only_asks(proj):
    assert permissions.edit_gate_reason("NotebookEdit", {"file_path": str(proj / "a.ipynb")}, str(proj), []) == permissions.REASON_OUTSIDE


@pytest.mark.parametrize("rel", [".claude::$DATA", ".claude:x", "src\\a.txt:.claude", ".git::$INDEX_ALLOCATION\\config"])
def test_alternate_stream_variants_ask(rel, proj):
    assert _ask("Write", str(proj) + "\\" + rel, proj) == permissions.REASON_PROTECTED


def test_ordinary_new_path_passes(proj):
    assert _ask("Write", proj / "new" / "deep" / "x.py", proj) is None


def test_case_variant_of_the_cwd(proj):
    assert _ask("Write", str(proj).upper() + "\\.CLAUDE\\x", proj) == permissions.REASON_PROTECTED
    assert _ask("Write", str(proj).upper() + "\\src\\x", proj) is None


def test_forward_slash_drive_path(proj):
    assert _ask("Write", str(proj).replace("\\", "/") + "/.claude/x", proj) == permissions.REASON_PROTECTED


def test_dotdot_from_extra_into_protected_of_cwd(proj, tmp_path):
    extra = tmp_path / "extra"
    extra.mkdir()
    assert _ask("Write", str(extra) + "\\..\\proj\\.claude\\x", proj, [extra]) == permissions.REASON_PROTECTED


@pytest.mark.xfail(strict=True, reason="Known residual (left to the Security stage): a hard link to a protected file, made outside the protected folder, looks like an ordinary file; only a hard-link check on the target would catch it")
def test_hardlink_to_settings_is_a_known_residual(proj):
    (proj / ".claude" / "settings.json").write_text("{}")
    os.link(proj / ".claude" / "settings.json", proj / "src" / "h.json")
    assert _ask("Write", proj / "src" / "h.json", proj) == permissions.REASON_PROTECTED
