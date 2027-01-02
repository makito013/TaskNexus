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

from app.vapid_keys import generate_vapid_keypair
from tests.registry_helpers import make_client, make_tree

AGENT_TOKEN = "sk-ant-seeded-token-5f0c1d"
SECOND_AGENT_TOKEN = "gemini-seeded-token-91ab77"
PUSH_AUTH = "push-auth-seeded-3b1e"
CLONE_ROOT = "C:\\Users\\ci\\proj"


def insert(conn: sqlite3.Connection, table: str, **columns) -> int:
    names = ", ".join(columns)
    marks = ", ".join("?" for _ in columns)
    return conn.execute(f"INSERT INTO {table} ({names}) VALUES ({marks})", tuple(columns.values())).lastrowid


def _seed(conn: sqlite3.Connection) -> None:
    now = time.time()
    stamps = {"created_at": now, "updated_at": now}
    conn.execute("UPDATE app_settings SET projects_root_path = ?", (CLONE_ROOT,))
    for title in ("First card", "Second card"):
        insert(conn, "cards", titulo=title, projeto_id="Pessoal/site", status="a_fazer", origem="bruno",
               ultima_atualizacao_por="bruno", criado_em=now, atualizado_em=now)
    insert(conn, "card_images", card_id=1, filename="1/picture.png", mime_type="image/png", size_bytes=3, criado_em=now)
    insert(conn, "card_attachments", card_id=1, filename="1/notes.md", mime_type="text/markdown", size_bytes=3,
           created_at=now)
    for title in ("one", "two", "three"):
        insert(conn, "tasks", session_key="Pessoal/site::dev", titulo=title, descricao_markdown="", descricao_html="",
               status="pending", created_at=now)
    workspace = insert(conn, "workspaces", key=".w90", name="Moved", origin="user", **stamps)
    project = insert(conn, "workspace_projects", key=".w90/.p90", workspace_id=workspace, name="Site", origin="user",
                     **stamps)
    insert(conn, "project_folders", project_id=project, path=CLONE_ROOT + "\\Site",
           canonical_path=CLONE_ROOT.lower() + "\\site", is_primary=1, position=0, created_at=now)
    for number in (1, 2):
        insert(conn, "chat_sessions", session_key=f"chat-{number}", project_ref="Pessoal/site", agent_id="claude-1",
               cli_path=CLONE_ROOT + "\\claude.exe", cli_version="2.1.0", cwd=CLONE_ROOT + "\\Site",
               add_dirs=json.dumps([CLONE_ROOT + "\\Docs"]), runtime_owner_pid=4321, **stamps)
    insert(conn, "global_agents", id="claude-1", nome="Dev", papel="Dev", ia="claude",
           cmd=json.dumps([CLONE_ROOT + "\\claude.exe", "--verbose"]),
           env=json.dumps({"ANTHROPIC_AUTH_TOKEN": AGENT_TOKEN, "CLAUDE_CONFIG_DIR": CLONE_ROOT + "\\.claude"}),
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


@pytest.fixture(scope="session")
def _seeded_template(tmp_path_factory) -> Path:
    """One real boot per session (every store creates its tables), then the rows."""
    root = tmp_path_factory.mktemp("backup-template")
    with make_client(root, root=make_tree(root / "projects")):
        pass
    with closing(sqlite3.connect(root / "sessions.db")) as conn:
        _seed(conn)
        conn.commit()
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    return root / "sessions.db"


@pytest.fixture
def seeded_db(_seeded_template, tmp_path) -> Path:
    path = tmp_path / "source" / "sessions.db"
    path.parent.mkdir()
    shutil.copyfile(_seeded_template, path)
    return path


@pytest.fixture
def seeded_secrets(seeded_db) -> SimpleNamespace:
    with closing(sqlite3.connect(seeded_db)) as conn:
        private_pem = conn.execute("SELECT private_pem FROM vapid_keys").fetchone()[0]
    return SimpleNamespace(
        agent_token=AGENT_TOKEN, second_agent_token=SECOND_AGENT_TOKEN, push_auth=PUSH_AUTH, private_pem=private_pem,
    )
