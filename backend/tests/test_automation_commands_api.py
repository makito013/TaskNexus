"""Lot 3.5, F2 (contract C19.8): `GET /api/automations/commands` lists every command an automation of an agent would
have (the editor's `/` menu): without a folder the global ones (the card's folder, or no project chosen yet), with a
folder the project's too; each item carries its handling, source and argument hint, and the terminal-only names are
listed as `terminal_only` so the editor blocks them. The user's folder is a temporary one, never the real home."""
from __future__ import annotations

import pytest

from tests.test_chat_endpoints import PROJECT, env  # noqa: F401  (fixture)


def write_command(root, name: str, description: str, hint: str = "") -> None:
    folder = root / "commands"
    folder.mkdir(parents=True, exist_ok=True)
    front = f"description: {description}\n" + (f"argument-hint: {hint}\n" if hint else "")
    (folder / f"{name}.md").write_text(f"---\n{front}---\nDo $ARGUMENTS\n", encoding="utf-8")


@pytest.fixture
def commands_env(env, tmp_path):
    """A fake home with one user command, and the project with one of its own."""
    home = tmp_path / "home"
    write_command(home / ".claude", "global-check", "A global check", "[target]")
    write_command(tmp_path / PROJECT / ".claude", "review", "Review a card", "<card>")
    env.main.chat_service.catalog.home = home
    return env


def listed(env, **params) -> dict[str, dict]:
    response = env.client.get("/api/automations/commands", params={"agent_id": "claude", **params})
    assert response.status_code == 200, response.text
    return {item["name"]: item for item in response.json()}


def test_commands_without_folder_returns_only_globals(commands_env):
    items = listed(commands_env)

    assert "global-check" in items and "review" not in items


def test_commands_with_folder_include_project_and_globals(commands_env):
    items = listed(commands_env, folder_ref=PROJECT)

    assert {"global-check", "review"} <= set(items)
    assert items["review"]["source"] == "project" and items["global-check"]["source"] == "user"


def test_commands_carry_handling_source_and_hint(commands_env):
    items = listed(commands_env, folder_ref=PROJECT)

    assert set(items["review"]) == {"name", "description", "argument_hint", "source", "handling"}
    assert items["review"] == {
        "name": "review", "description": "Review a card", "argument_hint": "<card>", "source": "project",
        "handling": "dispatch",
    }
    assert items["model"]["handling"] == "ui"  # a `ui` command is listed (the editor blocks it, never hides it)


def test_terminal_only_names_are_listed_as_terminal_only(commands_env):
    from app.chat.commands import TERMINAL_ONLY

    items = listed(commands_env)

    for name in TERMINAL_ONLY:
        assert items[name]["handling"] == "terminal_only", name
    assert len([name for name in items if name in TERMINAL_ONLY]) == len(set(TERMINAL_ONLY))  # never twice


def test_the_browser_command_of_the_app_is_listed_as_one_no_automation_runs(commands_env):
    assert listed(commands_env)["chrome"]["handling"] == "ui"


def test_a_chrome_command_of_the_user_is_still_offered(commands_env, tmp_path):
    write_command(tmp_path / PROJECT / ".claude", "chrome", "My own command")

    own = listed(commands_env, folder_ref=PROJECT)["chrome"]

    assert (own["source"], own["handling"]) == ("project", "dispatch")


def test_commands_respect_agent_claude_config_dir(commands_env, tmp_path):
    profile = tmp_path / "profile-b"
    write_command(profile, "profile-only", "Only in profile B")
    commands_env.add_agent(id="claude-b", env={"CLAUDE_CONFIG_DIR": str(profile)})

    own = listed(commands_env, agent_id="claude-b")
    default = listed(commands_env)

    assert "profile-only" in own and "global-check" not in own
    assert "profile-only" not in default and "global-check" in default


def test_commands_unknown_folder_is_folder_not_found(commands_env):
    response = commands_env.client.get("/api/automations/commands", params={"agent_id": "claude", "folder_ref": "ghost"})

    assert response.status_code == 422
    assert (response.json()["code"], response.json()["field"]) == ("folder_not_found", "folder_ref")
