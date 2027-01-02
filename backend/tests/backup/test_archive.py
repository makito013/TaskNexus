import struct
import zipfile

import pytest

from app.backup import archive as archive_mod
from app.backup.archive import open_archive
from app.backup.errors import BackupError
from tests.backup.forge import add_entry, change_manifest, pack, unpack


def _refused(path) -> BackupError:
    with pytest.raises(BackupError) as error, open_archive(path) as archive:
        archive.verify()
    return error.value


@pytest.mark.parametrize("name", [
    "../x", "files/board_uploads/../../../x", "/etc/x", "C:\\x", "C:/x", "c:x", "..\\x", "files\\board_uploads\\1\\x",
    "\\\\server\\share\\x", "files//x", "./x", "files/board_uploads/1/..",
])
def test_a_name_that_leads_elsewhere_is_refused(backup, name):
    assert _refused(add_entry(backup, name)).code == "unsafe_entry"


def test_a_name_cut_at_a_nul_is_judged_whole(backup):
    add_entry(backup, "files/board_uploads/1/a@../../x")
    data = backup.read_bytes()
    assert data.count(b"1/a@..") == 2
    backup.write_bytes(data.replace(b"1/a@..", b"1/a\0.."))

    assert _refused(backup).code == "unsafe_entry"


@pytest.mark.parametrize("mode", [0o120777, 0o020600, 0o010600], ids=["symlink", "device", "fifo"])
def test_an_entry_that_is_not_a_plain_file_is_refused(backup, mode):
    assert _refused(add_entry(backup, "files/board_uploads/1/link.png", b"/etc/passwd", mode=mode)).code == "unsafe_entry"


@pytest.mark.filterwarnings("ignore:Duplicate name")
@pytest.mark.parametrize("name", [
    "manifest.json", "files/board_uploads/1/PICTURE.png",
], ids=["same", "other case"])
def test_two_entries_for_one_file_are_refused(backup, name):
    assert _refused(add_entry(backup, name)).code == "unsafe_entry"


@pytest.mark.parametrize("name", [
    "extra.txt", "files/", "files/board_uploads/x/picture.png", "files/board_uploads/1/2/picture.png",
    "files/board_uploads/0/picture.png", "files/board_attachments/1/notes.md", "files/board_uploads/1/unlisted.png",
])
def test_an_entry_the_manifest_or_the_format_does_not_know_is_refused(backup, name):
    assert _refused(add_entry(backup, name)).code == "invalid_archive"


@pytest.mark.parametrize("name", ["db/sessions.db", "secrets.enc", "manifest.json", "files/board_uploads/1/picture.png"])
def test_a_missing_entry_is_refused(backup, name):
    entries = unpack(backup)
    del entries[name]

    assert _refused(pack(backup, entries)).code == "invalid_archive"


@pytest.mark.parametrize("name", ["db/sessions.db", "files/board_uploads/1/picture.png"])
def test_changed_content_is_refused(backup, name):
    entries = unpack(backup)
    entries[name] = entries[name][:-1] + b"!"

    assert _refused(pack(backup, entries)).code == "checksum_mismatch"


def test_a_damaged_byte_of_the_compressed_data_is_refused(backup):
    with zipfile.ZipFile(backup) as archive:
        info = archive.getinfo("db/sessions.db")
    data = bytearray(backup.read_bytes())
    data[info.header_offset + info.compress_size // 2] ^= 0xFF
    backup.write_bytes(data)

    assert _refused(backup).code == "checksum_mismatch"


@pytest.mark.parametrize("content", [b"", b"not a zip", b"PK\x05\x06" + bytes(18), b"PK\x03\x04" + bytes(100)])
def test_what_is_not_a_backup_is_refused(tmp_path, content):
    path = tmp_path / "file.tnxbak"
    path.write_bytes(content)

    assert _refused(path).code == "invalid_archive"


def test_a_truncated_file_is_refused(backup):
    backup.write_bytes(backup.read_bytes()[:-200])

    assert _refused(backup).code == "invalid_archive"


def test_another_compression_is_refused(backup):
    entries = unpack(backup)
    with zipfile.ZipFile(backup, "w", zipfile.ZIP_LZMA) as archive:
        for name, data in entries.items():
            archive.writestr(name, data)

    assert _refused(backup).code == "invalid_archive"


def test_an_encrypted_entry_is_refused(backup):
    data = bytearray(backup.read_bytes())
    directory = data.index(b"PK\x01\x02")
    data[directory + 8] |= 1
    backup.write_bytes(data)

    assert _refused(backup).code == "invalid_archive"


# -- bombs -----------------------------------------------------------------------------------------------------------


def _with_sizes(backup, size: int):
    """Declare another uncompressed size for the database, in the directory only."""
    data = bytearray(backup.read_bytes())
    position = 0
    while True:
        position = data.index(b"PK\x01\x02", position)
        length = struct.unpack_from("<H", data, position + 28)[0]
        if data[position + 46:position + 46 + length] == b"db/sessions.db":
            struct.pack_into("<I", data, position + 24, size)
            backup.write_bytes(data)
            return backup
        position += 4


def test_a_bomb_is_refused_by_its_declared_size(backup):
    assert _refused(_with_sizes(backup, 3 * 2 ** 30)).code == "archive_too_large"


def test_a_lie_about_the_size_never_yields_more_than_declared(backup, tmp_path):
    lied = _with_sizes(backup, 4096)
    dest = tmp_path / "out.db"

    with pytest.raises(BackupError) as error, open_archive(lied) as archive:
        archive.copy("db/sessions.db", archive.manifest.db.sha256, dest)

    assert error.value.code == "checksum_mismatch"
    assert dest.stat().st_size <= 4096


def test_the_ratio_of_one_entry_and_of_the_whole_are_limited(backup, monkeypatch):
    monkeypatch.setattr(archive_mod, "RATIO_FREE_BYTES", 0)
    monkeypatch.setattr(archive_mod, "MAX_TOTAL_RATIO", 1)
    assert _refused(backup).code == "archive_too_large"

    monkeypatch.setattr(archive_mod, "MAX_TOTAL_RATIO", 1000)
    monkeypatch.setattr(archive_mod, "MAX_ENTRY_RATIO", 2)
    assert _refused(backup).code == "archive_too_large"


@pytest.mark.parametrize("limit", ["MAX_ENTRIES", "MAX_DIRECTORY_BYTES"])
def test_a_huge_list_of_entries_is_refused_before_it_is_loaded(backup, monkeypatch, limit):
    monkeypatch.setattr(archive_mod, limit, 3)
    monkeypatch.setattr(zipfile.ZipFile, "__init__", lambda *_args, **_kwargs: pytest.fail("the list was loaded"))

    assert _refused(backup).code == "invalid_archive"


def test_a_huge_manifest_is_refused(backup, monkeypatch):
    monkeypatch.setattr(archive_mod, "MAX_MANIFEST_BYTES", 100)

    assert _refused(backup).code == "invalid_archive"


def test_a_newer_format_says_so(backup):
    assert _refused(change_manifest(backup, lambda raw: raw.update(format_version=2))).code == "format_too_new"


def test_a_missing_file_is_not_a_bad_backup(tmp_path):
    with pytest.raises(FileNotFoundError), open_archive(tmp_path / "nothing.tnxbak"):
        pass
