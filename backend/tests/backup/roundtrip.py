"""A backup that changes system (not a test module): one machine exports, another one imports it with the real command.

    python -m tests.backup.roundtrip export FOLDER     writes FOLDER/<system>.tnxbak, with the paths of this system
    python -m tests.backup.roundtrip import FOLDER     imports the one of every system and checks what arrived

The CI runs the first on each system and the second on each system with the files of all of them.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from app.folder_validation import canonical_folder_path
from tests.backup.conftest import (
    AGENT_TOKEN, IMAGE, NOTES, PASSWORD, SECOND_AGENT_TOKEN, paths_in, query, seeded_database, write_card_files,
)
from tests.backup.forge import MANIFEST, unpack
from tests.registry_helpers import fake_profile_env

BACKEND = Path(__file__).resolve().parents[2]
# The system in the manifest -> where its projects are, and the separator of its paths.
SYSTEMS = {
    "windows": ("C:\\Users\\ci\\proj", "\\"), "macos": ("/Users/ci/proj", "/"), "linux": ("/home/ci/proj", "/"),
}
THIS_SYSTEM = {"win32": "windows", "darwin": "macos"}.get(sys.platform, "linux")


def export_from(system: str, out: Path, work: Path) -> None:
    """The backup of a server whose projects are where they would be in `system`."""
    paths = paths_in(work)
    seeded_database(work, *SYSTEMS[system])
    write_card_files(paths)
    _command(work, "export", "--out", str(out), SESSIONS_DB=str(paths.db), BOARD_UPLOADS_ROOT=str(paths.board_uploads),
             BOARD_ATTACHMENTS_ROOT=str(paths.board_attachments))


def import_and_check(backup: Path, system: str, work: Path) -> None:
    """Import a backup of `system` into an empty folder of this computer, and compare everything that had to arrive."""
    target = paths_in(work / "target")
    target.data_dir.mkdir()
    new_root = work / "home" / "proj"
    _command(work, "import", str(backup), "--data-dir", str(target.data_dir), "--map", f"{SYSTEMS[system][0]}={new_root}",
             "--apply-now")

    _same("the folder of the project", query(target.db, "SELECT path, canonical_path FROM project_folders WHERE project_id = "
          "(SELECT id FROM workspace_projects WHERE key = '.w90/.p90')"),
          [(str(new_root / "Site"), canonical_folder_path(str(new_root / "Site")))])
    _same("the folders of the chats", query(target.db, "SELECT DISTINCT cwd, add_dirs FROM chat_sessions"),
          [(str(new_root / "Site"), json.dumps([str(new_root / "Docs")]))])
    agents = {key: (json.loads(cmd), json.loads(env)) for key, cmd, env in query(
        target.db, "SELECT id, cmd, env FROM global_agents WHERE id IN ('claude-1', 'gemini-1')")}
    _same("the agents", agents, {
        "claude-1": ([str(new_root / "claude.exe"), "--verbose"],
                     {"ANTHROPIC_AUTH_TOKEN": AGENT_TOKEN, "CLAUDE_CONFIG_DIR": str(new_root / ".claude")}),
        "gemini-1": (["gemini"], {"GEMINI_API_KEY": SECOND_AGENT_TOKEN}),
    })
    _same("the picture of the card", (target.board_uploads / "1" / "picture.png").read_bytes(), IMAGE)
    _same("the attachment of the card", (target.board_attachments / "1" / "1" / "notes.md").read_bytes(), NOTES)

    again = work / "again.tnxbak"
    _command(work, "export", "--out", str(again), SESSIONS_DB=str(target.db), BOARD_UPLOADS_ROOT=str(target.board_uploads),
             BOARD_ATTACHMENTS_ROOT=str(target.board_attachments))
    _same("the counts of a new export", _manifest(again)["db"]["counts"], _manifest(backup)["db"]["counts"])


def _same(what: str, found: object, expected: object) -> None:
    if found != expected:
        raise AssertionError(f"{what}: expected {expected!r}, found {found!r}")


def _manifest(backup: Path) -> dict:
    return json.loads(unpack(backup)[MANIFEST])


def _command(work: Path, *args: str, **env: str) -> None:
    """The real command in a profile of its own, where no default reaches the data of this machine."""
    home = work / "home"
    home.mkdir(exist_ok=True)
    nowhere = {name: str(work / "nowhere" / name) for name in ("SESSIONS_DB", "BOARD_UPLOADS_ROOT", "BOARD_ATTACHMENTS_ROOT")}
    result = subprocess.run(
        [sys.executable, "-m", "app.backup", *args, "--password-env", "BACKUP_PASSWORD"], cwd=BACKEND,
        env={**os.environ, **nowhere, **fake_profile_env(home), "PYTHONIOENCODING": "utf-8", "BACKUP_PASSWORD": PASSWORD, **env},
        stdin=subprocess.DEVNULL, capture_output=True, encoding="utf-8", timeout=120,
    )
    if result.returncode != 0:
        raise AssertionError(f"{args[0]} exited with {result.returncode}:\n{result.stdout}{result.stderr}")


def main(action: str, folder: Path) -> None:
    if action == "export":
        folder.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory() as work:
            export_from(THIS_SYSTEM, folder.resolve() / f"{THIS_SYSTEM}.tnxbak", Path(work).resolve())
        return
    if action != "import":
        raise SystemExit(__doc__)
    # By name, not "whatever is in the folder": a system whose file did not arrive must fail.
    for system in SYSTEMS:
        backup = folder.resolve() / f"{system}.tnxbak"
        _same("the system of the backup", _manifest(backup)["source"]["os"], system)
        with tempfile.TemporaryDirectory() as work:
            import_and_check(backup, system, Path(work).resolve())
        print(f"{system} -> {THIS_SYSTEM}: ok", flush=True)


if __name__ == "__main__":
    main(sys.argv[1], Path(sys.argv[2]))
