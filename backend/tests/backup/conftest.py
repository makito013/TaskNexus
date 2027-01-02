"""A database with the real schema of a boot and a few rows in every table a backup treats in a special way."""
from __future__ import annotations

import json
import shutil
import sqlite3
import time
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.backup.exporter import export_backup
from app.paths import AppPaths
from app.vapid_keys import generate_vapid_keypair
from tests.registry_helpers import fake_profile_env, make_client, make_tree

AGENT_TOKEN = "sk-ant-seeded-token-5f0c1d"
SECOND_AGENT_TOKEN = "gemini-seeded-token-91ab77"
PUSH_AUTH = "push-auth-seeded-3b1e"
CLONE_ROOT = "C:\\Users\\ci\\proj"
PASSWORD = "correct horse"
IMAGE = b"\x89PNG-seeded"
NOTES = b"# seeded notes"


def paths_in(folder: Path) -> AppPaths:
    """The paths of a server whose data is all in `folder`: no test may ever reach the folders of the repository."""
    return AppPaths(
        db=folder / "sessions.db", board_uploads=folder / "board_uploads",
        board_attachments=folder / "board_attachments", frontend_dist=folder / "dist", data_dir=folder,
        staging=folder / "import-staging", backups=folder / "backups", config_env=None,
    )


def write_card_files(paths: AppPaths, *, image: bytes = IMAGE, notes: bytes = NOTES) -> None:
    for path, content in (
        (paths.board_uploads / "1" / "picture.png", image), (paths.board_attachments / "1" / "1" / "notes.md", notes),
    ):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)


def query(db: Path, sql: str) -> list[tuple]:
    with closing(sqlite3.connect(db)) as conn:
        return conn.execute(sql).fetchall()


def insert(conn: sqlite3.Connection, table: str, **columns) -> int:
    names = ", ".join(columns)
    marks = ", ".join("?" for _ in columns)
    return conn.execute(f"INSERT INTO {table} ({names}) VALUES ({marks})", tuple(columns.values())).lastrowid


def seed(conn: sqlite3.Connection, root: str = CLONE_ROOT, separator: str = "\\") -> None:
    """The rows of a server whose projects are in `root`, a path of the system that `separator` belongs to."""
    def under(name: str) -> str:
        return root + separator + name

    now = time.time()
    stamps = {"created_at": now, "updated_at": now}
    conn.execute("UPDATE app_settings SET projects_root_path = ?", (root,))
    for title in ("First card", "Second card"):
        insert(conn, "cards", titulo=title, projeto_id="Pessoal/site", status="a_fazer", origem="bruno",
               ultima_atualizacao_por="bruno", criado_em=now, atualizado_em=now)
    insert(conn, "card_images", card_id=1, filename="picture.png", mime_type="image/png", size_bytes=3, criado_em=now)
    insert(conn, "card_attachments", card_id=1, filename="notes.md", mime_type="text/markdown", size_bytes=3,
           created_at=now)
    for title in ("one", "two", "three"):
        insert(conn, "tasks", session_key="Pessoal/site::dev", titulo=title, descricao_markdown="", descricao_html="",
               status="pending", created_at=now)
    workspace = insert(conn, "workspaces", key=".w90", name="Moved", origin="user", **stamps)
    project = insert(conn, "workspace_projects", key=".w90/.p90", workspace_id=workspace, name="Site", origin="user",
                     **stamps)
    insert(conn, "project_folders", project_id=project, path=under("Site"),
           canonical_path=under("Site").lower() if separator == "\\" else under("Site"), is_primary=1, position=0,
           created_at=now)
    for number in (1, 2):
        insert(conn, "chat_sessions", session_key=f"chat-{number}", project_ref="Pessoal/site", agent_id="claude-1",
               cli_path=under("claude.exe"), cli_version="2.1.0", cwd=under("Site"),
               add_dirs=json.dumps([under("Docs")]), runtime_owner_pid=4321, **stamps)
    insert(conn, "global_agents", id="claude-1", nome="Dev", papel="Dev", ia="claude",
           cmd=json.dumps([under("claude.exe"), "--verbose"]),
           env=json.dumps({"ANTHROPIC_AUTH_TOKEN": AGENT_TOKEN, "CLAUDE_CONFIG_DIR": under(".claude")}),
           **stamps)
    insert(conn, "global_agents", id="gemini-1", nome="QA", papel="QA", ia="gemini", cmd=json.dumps(["gemini"]),
           env=json.dumps({"GEMINI_API_KEY": SECOND_AGENT_TOKEN}), **stamps)
    insert(conn, "global_agents", id="plain-1", nome="Shell", papel="Shell", ia="codex", cmd=json.dumps(["codex"]),
           env=json.dumps({}), **stamps)
    automation = insert(conn, "automations", name="Review", command="/review the card", agent_id="claude-1",
                        agent_kind="claude", folder_ref="Pessoal/site", max_duration_seconds=600, **stamps)
    insert(conn, "automation_runs", id="run-1", automation_id=automation, automation_name="Review",
           automation_snapshot=json.dumps({"folder_ref": "Pessoal/site"}), status="running", trigger_source="manual",
           project_ref="Pessoal/site", queued_at=now, **stamps)
    insert(conn, "automation_run_attempts", id="attempt-1", run_id="run-1", attempt_no=1, agent_id="claude-1",
           agent_kind="claude", status="running", process_pid=4321,
           process_identity=json.dumps({"pid": 4321, "created": 0}), started_at=now)
    insert(conn, "viewer_items", item_id="item-1", session_key="chat-1", project_id="Pessoal/site", path="docs/a.md",
           title="a.md", kind="markdown", opened_by="user", **stamps)
    insert(conn, "artifacts", artifact_id="artifact-1", project_id="Pessoal/site", cliente_id="Pessoal",
           path="docs/b.md", kind="markdown", title="b", created_by="user", **stamps)
    insert(conn, "push_subscriptions", endpoint="https://push.example/seeded", p256dh="p", auth=PUSH_AUTH,
           created_at=now)
    if conn.execute("SELECT COUNT(*) FROM vapid_keys").fetchone()[0] == 0:
        pair = generate_vapid_keypair()
        insert(conn, "vapid_keys", id=1, private_pem=pair["private_pem"], public_key=pair["public_key"], created_at=now)


def seeded_database(folder: Path, root: str = CLONE_ROOT, separator: str = "\\") -> Path:
    """The database of a real boot in `folder` (every store creates its tables), with the rows."""
    with make_client(folder, root=make_tree(folder / "projects")):
        pass
    with closing(sqlite3.connect(folder / "sessions.db")) as conn:
        seed(conn, root, separator)
        conn.commit()
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    return folder / "sessions.db"


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch) -> Path:
    """A profile of its own: the temporary folder is inside the real one, which the rules for project folders refuse."""
    folder = tmp_path / "home"
    folder.mkdir()
    for name, value in fake_profile_env(folder).items():
        monkeypatch.setenv(name, value)
    return folder


@pytest.fixture(scope="session")
def _seeded_template(tmp_path_factory) -> Path:
    """One real boot per session, then the rows."""
    return seeded_database(tmp_path_factory.mktemp("backup-template"))


@pytest.fixture
def seeded_db(_seeded_template, tmp_path) -> Path:
    path = tmp_path / "source" / "sessions.db"
    path.parent.mkdir()
    shutil.copyfile(_seeded_template, path)
    return path


@pytest.fixture
def source(seeded_db) -> AppPaths:
    """The server a backup comes from: the seeded database and the files of its cards."""
    paths = paths_in(seeded_db.parent)
    write_card_files(paths)
    return paths


@pytest.fixture(scope="session")
def _backup_template(_seeded_template, tmp_path_factory) -> Path:
    """One export for every test that only needs a good backup (deriving the key takes a while)."""
    paths = paths_in(tmp_path_factory.mktemp("backup-source"))
    shutil.copyfile(_seeded_template, paths.db)
    write_card_files(paths)
    out = paths.data_dir / "good.tnxbak"
    export_backup(paths, PASSWORD, out)
    return out


@pytest.fixture
def backup(_backup_template, tmp_path) -> Path:
    path = tmp_path / "good.tnxbak"
    shutil.copyfile(_backup_template, path)
    return path


@pytest.fixture
def target(tmp_path) -> AppPaths:
    """An empty data folder."""
    folder = tmp_path / "target"
    folder.mkdir()
    return paths_in(folder)


@pytest.fixture
def seeded_secrets(seeded_db) -> SimpleNamespace:
    with closing(sqlite3.connect(seeded_db)) as conn:
        private_pem = conn.execute("SELECT private_pem FROM vapid_keys").fetchone()[0]
    return SimpleNamespace(
        agent_token=AGENT_TOKEN, second_agent_token=SECOND_AGENT_TOKEN, push_auth=PUSH_AUTH, private_pem=private_pem,
    )
