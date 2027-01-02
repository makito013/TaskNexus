"""What every column of the database means to a backup. Data only: the snapshot, the exporter and the remap read it.

`tests/backup/test_inventory_scan.py` boots the app and compares this file with the real schema, both ways: a new
table or column must be classified here before the suite passes again. The classes:

- plain: travels as it is (numbers, text, ids, and keys such as `folder_ref`, which are ids and not folders);
- secret: removed from the snapshot, travels only encrypted;
- abs_path: a folder of the machine that made the backup, rewritten on import (`PATH_COLUMNS` says how);
- rel_path: relative to a folder the backup already knows, so nothing to rewrite;
- cleared: only true on the machine that wrote it, emptied in the snapshot;
- derived: computed again on import from another column.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

ColumnClass = Literal["plain", "secret", "abs_path", "rel_path", "cleared", "derived"]


@dataclass(frozen=True)
class ColumnRule:
    """How the folders inside a column are written.

    `path`: the value is one path. `path_list_json`: a JSON list of paths; with `first_only`, a command line, where
    only the executable is a path. `canonical`: the normalized form of the `path` column of the same table."""

    column: str
    kind: Literal["path", "path_list_json", "canonical"]
    first_only: bool = False


# An import is refused without these tables (they may be empty).
REQUIRED_TABLES = frozenset({
    "cards", "board_columns", "tasks", "workspaces", "workspace_projects", "project_folders",
})

# The numbers a backup shows and verifies: name in the manifest -> table.
COUNTED_TABLES: dict[str, str] = {
    "cards": "cards",
    "tasks": "tasks",
    "workspaces": "workspaces",
    "projects": "workspace_projects",
    "chats": "chat_sessions",
    "automations": "automations",
    "agents": "global_agents",
}

SECRET_COLUMNS: dict[str, tuple[str, ...]] = {
    "global_agents": ("env",),
    "vapid_keys": ("id", "private_pem", "public_key", "created_at"),
}

PATH_COLUMNS: dict[str, tuple[ColumnRule, ...]] = {
    "app_settings": (ColumnRule("projects_root_path", "path"),),
    "chat_sessions": (ColumnRule("cwd", "path"), ColumnRule("add_dirs", "path_list_json")),
    "global_agents": (ColumnRule("cmd", "path_list_json", first_only=True),),
    "project_folders": (ColumnRule("path", "path"), ColumnRule("canonical_path", "canonical")),
}

# Set to NULL in the snapshot, so all of them must be nullable. The CLI is resolved again on the next use. The process
# ids must not travel: the boot kills the tree of a run that was active, and on macOS and Linux it recognizes the
# process by the number alone, which on another machine belongs to something else.
CLEARED_COLUMNS: dict[str, tuple[str, ...]] = {
    "automation_run_attempts": ("process_pid", "process_identity"),
    "chat_sessions": ("cli_path", "cli_version", "runtime_owner_pid"),
}

# Emptied in the snapshot: a subscription belongs to the address and to the VAPID key of the original server.
EMPTY_TABLES = frozenset({"push_subscriptions"})

# Relative to the uploads folders (cards) or to the folder of the project (viewer and artifacts).
RELATIVE_PATH_COLUMNS: dict[str, tuple[str, ...]] = {
    "artifacts": ("path",),
    "card_attachments": ("filename",),
    "card_images": ("filename",),
    "viewer_items": ("path",),
}

# `workspace_registry_meta.value` holds the projects root the one-time seed ran with: a record nobody reads back. The
# history columns (`chat_events.payload`, `permission_requests.input`, `automation_runs.context`...) quote folders
# inside text; rewriting them would falsify what happened.
PLAIN_COLUMNS: dict[str, tuple[str, ...]] = {
    "agent_chat_settings": (
        "agent_id", "mcp_allowlist", "known_connectors", "connectors_probed_at", "updated_at",
    ),
    "app_settings": (
        "id", "layout_version", "theme_mode", "updated_at", "quiet_hours_enabled", "quiet_hours_start",
        "quiet_hours_end", "notifications_enabled", "done_files_retention_days",
    ),
    "artifacts": (
        "artifact_id", "project_id", "cliente_id", "kind", "title", "description", "excerpt", "size", "mtime",
        "created_by", "agent_label", "session_key", "title_custom", "created_at", "updated_at",
    ),
    "automation_pending_occurrences": (
        "automation_id", "card_id", "occurrence_key", "due_at", "due_date", "created_at",
    ),
    "automation_run_attempts": (
        "id", "run_id", "attempt_no", "agent_id", "agent_kind", "status", "chat_session_key", "pty_key",
        "codex_thread_id", "prompt_sha256", "prompt_echo_ok", "exit_code", "error_kind", "error_detail",
        "api_error_status", "resets_at", "permission_denials", "output_tail", "started_at", "ended_at",
    ),
    "automation_runs": (
        "id", "automation_id", "automation_name", "automation_snapshot", "status", "trigger_source",
        "trigger_event_id", "dedupe_key", "chain_depth", "parent_run_id", "card_id", "project_ref", "context",
        "attempt_count", "next_attempt_at", "warnings", "failure_kind", "failure_detail", "created_at", "queued_at",
        "started_at", "ended_at", "updated_at", "cancel_requested_at", "trigger_detail", "repeat_count",
        "main_outcome", "on_finish_state", "attention_at", "card_column", "wait_state", "resume_priority_at",
        "triage", "triaged_at",
    ),
    "automation_settings": ("key", "value", "updated_at"),
    "automations": (
        "id", "name", "product", "trigger_type", "trigger_config", "command", "params", "agent_id", "agent_kind",
        "model", "folder_ref", "use_card_folder", "card_filter", "permission_mode", "allowed_tools",
        "approve_all_confirmed_at", "max_duration_seconds", "idle_end_seconds", "on_start", "on_finish", "retry_max",
        "max_concurrent_runs", "enabled", "next_fire_at", "fire_count", "last_fired_at", "deleted_at", "created_at",
        "updated_at", "dedup_discarded_count", "schedule_checked_at", "schedule_zone", "on_finish_unmigrated",
    ),
    "board_columns": ("slug", "label", "position", "is_done"),
    "card_attachments": ("id", "card_id", "mime_type", "size_bytes", "created_at"),
    "card_images": ("id", "card_id", "mime_type", "size_bytes", "criado_em"),
    "card_questions": ("id", "card_id", "question", "answer", "asked_by", "created_at", "answered_at"),
    "cards": (
        "id", "titulo", "projeto_id", "parent_id", "status", "origem", "ultima_atualizacao_por", "descricao",
        "session_key", "criado_em", "atualizado_em", "deleted_at", "tipo", "prazo", "board_position", "prioridade",
        "done_at",
    ),
    "chat_commands": (
        "name", "description", "argument_hint", "handling", "enabled", "sort", "source", "updated_at",
    ),
    "chat_events": ("session_key", "seq", "ts", "kind", "payload"),
    "chat_models": ("value", "display_name", "description", "enabled", "sort", "source", "updated_at"),
    "chat_sessions": (
        "session_key", "project_ref", "agent_id", "model", "permission_mode", "status", "last_error", "last_seq",
        "origin", "automation_run_id", "unattended_policy", "hidden_at", "created_at", "updated_at",
    ),
    "dashboard_terminals": ("session_key", "first_seen_at"),
    "global_agents": ("id", "nome", "papel", "ia", "created_at", "updated_at"),
    "monitor_layouts": (
        "id", "name", "source", "workspace_key", "panels", "position", "created_at", "updated_at", "kind",
        "auto_config", "removed_keys", "revision",
    ),
    "permission_requests": (
        "id", "session_key", "tool_use_id", "kind", "tool_name", "input", "suggestions", "connector", "status",
        "decision", "decided_by", "created_at", "decided_at",
    ),
    "project_folders": ("id", "project_id", "is_primary", "position", "created_at"),
    "session_claude_ids": ("claude_session_id", "session_key", "created_at"),
    "session_was_chat": ("session_key",),
    "sessions": (
        "session_key", "claude_session_id", "updated_at", "display_name", "needs_attention",
        "last_activity_seen_at", "push_notified", "engine", "attention_kind",
    ),
    "tasks": (
        "id", "session_key", "titulo", "descricao_markdown", "descricao_html", "status", "created_at",
        "completed_at", "projeto_id",
    ),
    "viewer_items": (
        "item_id", "session_key", "project_id", "title", "line", "kind", "language", "opened_by", "created_at",
        "updated_at",
    ),
    "workspace_projects": (
        "id", "key", "workspace_id", "name", "origin", "created_at", "updated_at", "archived_at",
    ),
    "workspace_registry_meta": ("name", "value"),
    "workspaces": ("id", "key", "name", "origin", "created_at", "updated_at", "archived_at"),
}

# The lines of `.env` that travel, by exact name: machine-bound settings (folders, ports, `HOOK_*`, accepted hosts and
# origins) must never come in through a pattern. A line whose name matches `ENV_SECRET_PATTERN` travels encrypted.
ENV_ALLOWLIST = frozenset({
    "AUTOMATION_MAX_CONCURRENT",
    "AUTOMATION_PTY_RETENTION_SECONDS",
    "CHAT_COMMAND_TIMEOUT",
    "CHAT_CONNECT_TIMEOUT",
    "CHAT_IDLE_TIMEOUT",
    "CHAT_MAX_PROCESSES",
    "CHAT_MIN_CLI_VERSION",
    "CHAT_PENDING_TTL",
    "VAPID_SUBJECT",
})
ENV_SECRET_PATTERN = re.compile(r"KEY|TOKEN|SECRET|PASSWORD", re.IGNORECASE)

# The variables of an agent (`global_agents.env`, once decrypted) whose value is a folder or a file to rewrite.
AGENT_ENV_PATH_PATTERN = re.compile(r"CLAUDE_CONFIG_DIR|.*_(?:DIR|PATH|HOME)", re.IGNORECASE)


def classified_columns() -> dict[str, dict[str, ColumnClass]]:
    """Every table and column this inventory knows, with its class. A column listed twice is a ValueError."""
    known: dict[str, dict[str, ColumnClass]] = {}

    def add(table: str, column: str, column_class: ColumnClass) -> None:
        columns = known.setdefault(table, {})
        if column in columns:
            raise ValueError(f"{table}.{column} is classified twice: {columns[column]} and {column_class}")
        columns[column] = column_class

    groups: tuple[tuple[dict[str, tuple[str, ...]], ColumnClass], ...] = (
        (PLAIN_COLUMNS, "plain"), (SECRET_COLUMNS, "secret"), (CLEARED_COLUMNS, "cleared"),
        (RELATIVE_PATH_COLUMNS, "rel_path"),
    )
    for group, column_class in groups:
        for table, columns in group.items():
            for column in columns:
                add(table, column, column_class)
    for table, rules in PATH_COLUMNS.items():
        for rule in rules:
            add(table, rule.column, "derived" if rule.kind == "canonical" else "abs_path")
    return known
