"""Disk side of the file retention: one regular file at a time, inside its own folder, and never a hidden failure."""
from __future__ import annotations

import os
import subprocess

import pytest

from app.card_attachment_files import (
    UnsafeFilePathError,
    measure_folder,
    remove_empty_folders,
    remove_stored_file,
    stored_file_size,
)


@pytest.fixture
def root(tmp_path):
    folder = tmp_path / "root"
    folder.mkdir()
    return folder


def _write(path, data: bytes = b"12345"):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def _link_folder(link, target) -> None:
    """A junction on Windows (a symlink may need a privilege), a symlink elsewhere."""
    link.parent.mkdir(parents=True, exist_ok=True)
    if os.name == "nt":
        subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)], check=True, capture_output=True)
    else:
        os.symlink(target, link, target_is_directory=True)


def test_removes_the_file_and_reports_its_size(root):
    path = _write(root / "7" / "3" / "plano final.md")
    sibling = _write(root / "7" / "4" / "outro.md")
    assert stored_file_size(str(root), (7, 3), "plano final.md") == 5
    assert remove_stored_file(str(root), (7, 3), "plano final.md") == 5
    assert not path.exists()
    assert sibling.exists()


def test_missing_file_or_folder_is_not_a_failure(root):
    (root / "7").mkdir()
    for folders in ((7,), (7, 3), (8, 1)):
        assert stored_file_size(str(root), folders, "a.md") is None
        assert remove_stored_file(str(root), folders, "a.md") is None


@pytest.mark.parametrize("filename", ["", ".", "..", "../secret.md", "..\\secret.md", "sub/secret.md", "a\0.md"])
def test_a_name_that_is_not_plain_is_refused(root, filename):
    secret = _write(root / "secret.md")
    _write(root / "7" / "sub" / "secret.md")
    with pytest.raises(UnsafeFilePathError):
        remove_stored_file(str(root), (7,), filename)
    with pytest.raises(UnsafeFilePathError):
        stored_file_size(str(root), (7,), filename)
    assert secret.exists()
    assert (root / "7" / "sub" / "secret.md").exists()


@pytest.mark.skipif(os.name != "nt", reason="drives and alternate streams only exist on Windows")
@pytest.mark.parametrize("filename", ["C:secret.md", "a.md:stream"])
def test_drive_and_stream_names_are_refused(root, filename):
    path = _write(root / "7" / "a.md")
    with pytest.raises(UnsafeFilePathError):
        remove_stored_file(str(root), (7,), filename)
    assert path.exists()


def test_a_link_to_another_folder_is_refused(root, tmp_path):
    outside = _write(tmp_path / "outside" / "a.md")
    _link_folder(root / "7" / "3", outside.parent)
    with pytest.raises(UnsafeFilePathError):
        remove_stored_file(str(root), (7, 3), "a.md")
    assert outside.exists()


def test_a_link_to_another_card_of_the_same_root_is_refused(root):
    other = _write(root / "8" / "a.md")
    _link_folder(root / "7", other.parent)
    with pytest.raises(UnsafeFilePathError):
        remove_stored_file(str(root), (7,), "a.md")
    assert other.exists()


def test_the_root_itself_may_be_a_link(root, tmp_path):
    path = _write(root / "7" / "a.md")
    _link_folder(tmp_path / "alias", root)
    assert remove_stored_file(str(tmp_path / "alias"), (7,), "a.md") == 5
    assert not path.exists()


def test_a_folder_in_place_of_the_file_is_refused(root):
    (root / "7" / "a.md").mkdir(parents=True)
    with pytest.raises(UnsafeFilePathError):
        remove_stored_file(str(root), (7,), "a.md")
    assert (root / "7" / "a.md").is_dir()


@pytest.mark.skipif(os.name != "nt", reason="an open file only blocks its removal on Windows")
def test_a_file_in_use_propagates_the_failure(root):
    path = _write(root / "7" / "a.md")
    with open(path, "rb"):
        with pytest.raises(PermissionError):
            remove_stored_file(str(root), (7,), "a.md")
    assert path.exists()


def test_only_empty_folders_are_removed(root):
    _write(root / "7" / "4" / "outro.md")
    (root / "7" / "3").mkdir()
    remove_empty_folders(str(root), (7, 3))
    assert not (root / "7" / "3").exists()
    assert (root / "7" / "4" / "outro.md").exists()

    (root / "8" / "1").mkdir(parents=True)
    remove_empty_folders(str(root), (8, 1))
    assert not (root / "8").exists()
    assert root.exists()


def test_measures_every_file_without_following_links(root, tmp_path):
    _write(root / "7" / "3" / "a.md", b"1" * 10)
    _write(root / "orphan.bin", b"1" * 7)
    _write(root / "8" / "empty.md", b"")
    outside = _write(tmp_path / "outside" / "big.bin", b"1" * 1000)
    _link_folder(root / "9", outside.parent)
    assert measure_folder(str(root)) == (3, 17)


def test_measuring_an_absent_or_unreadable_root_fails(root, monkeypatch):
    with pytest.raises(FileNotFoundError):
        measure_folder(str(root / "absent"))

    _write(root / "7" / "a.md")
    real_scandir = os.scandir

    def denied(path):
        if os.path.basename(path) == "7":
            raise PermissionError("denied")
        return real_scandir(path)

    monkeypatch.setattr(os, "scandir", denied)
    with pytest.raises(PermissionError):
        measure_folder(str(root))
