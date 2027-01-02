"""The round trip the CI makes between systems, here with the paths of each system on this one."""
import pytest

from tests.backup.roundtrip import SYSTEMS, export_from, import_and_check


@pytest.mark.parametrize("system", SYSTEMS)
def test_a_backup_with_the_paths_of_another_system_arrives_whole(system, tmp_path):
    (tmp_path / "origin").mkdir()
    (tmp_path / "destination").mkdir()
    backup = tmp_path / "moved.tnxbak"

    export_from(system, backup, tmp_path / "origin")
    import_and_check(backup, system, tmp_path / "destination")
