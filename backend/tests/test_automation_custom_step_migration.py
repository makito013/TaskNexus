"""Card 411: the custom final step was removed. At boot the store moves its saved text to the end of the instruction,
or, when that is not a valid instruction, turns the automation off and keeps the text where no save reaches it. Real
store on a temporary database."""
from __future__ import annotations

import json
import sqlite3

import pytest
import pytest_asyncio

from app.automation.models import MAX_COMMAND_CHARS
from app.automation.store import AutomationStore

SEPARATOR = "\n\nAo terminar:\n"


def values(**fields):
    return {
        "name": "Review", "product": "board", "trigger_type": "manual", "command": "Review {{card.id}}", "params": [],
        "agent_id": "claude", "agent_kind": "claude", "model": None, "folder_ref": "proj", "use_card_folder": True,
        "permission_mode": "tool_list", "allowed_tools": [], "approve_all_confirmed_at": None,
        "max_duration_seconds": 600, "idle_end_seconds": None, "enabled": True, **fields,
    }


@pytest.fixture
def path(tmp_path):
    return str(tmp_path / "sessions.db")


@pytest_asyncio.fixture
async def boot(path):
    """Opens the store on the same file again, as a restart of the server does."""
    stores = []

    async def start() -> AutomationStore:
        if stores:
            await stores[-1].close()
        store = AutomationStore(path)
        await store.initialize()
        stores.append(store)
        return store

    yield start
    await stores[-1].close()


async def saved(boot, **fields):
    store = await boot()
    return (await store.create_automation(values(**fields)))["id"]


def column(path, automation_id, name):
    connection = sqlite3.connect(path)
    try:
        return connection.execute(f"SELECT {name} FROM automations WHERE id = ?", (automation_id,)).fetchone()[0]
    finally:
        connection.close()


@pytest.mark.asyncio
async def test_the_text_goes_to_the_instruction_once_however_many_restarts(boot, path):
    automation_id = await saved(boot, on_finish={"notify": True, "custom": "Move {{card.id}} to done."})

    await boot()
    store = await boot()
    row = await store.get_automation(automation_id)

    assert row["command"] == f"Review {{{{card.id}}}}{SEPARATOR}Move {{{{card.id}}}} to done."
    assert row["on_finish"] == {"notify": True} and row["enabled"] is True
    assert column(path, automation_id, "on_finish_unmigrated") is None


@pytest.mark.asyncio
@pytest.mark.parametrize("custom", ["", "   \n", None])
async def test_an_empty_step_only_loses_its_key(boot, custom):
    automation_id = await saved(boot, on_finish={"custom": custom})

    row = await (await boot()).get_automation(automation_id)

    assert row["command"] == "Review {{card.id}}" and row["on_finish"] == {} and row["enabled"] is True


@pytest.mark.asyncio
async def test_the_separator_counts_in_the_limit_of_the_instruction(boot, path):
    command = "c" * 100
    room = MAX_COMMAND_CHARS - len(command) - len(SEPARATOR)
    fits = await saved(boot, command=command, on_finish={"custom": "x" * room})
    over = await saved(boot, command=command, on_finish={"custom": "x" * (room + 1)})

    store = await boot()
    kept, refused = await store.get_automation(fits), await store.get_automation(over)

    assert len(kept["command"]) == MAX_COMMAND_CHARS and kept["enabled"] is True
    assert refused["command"] == command and refused["enabled"] is False and refused["on_finish"] == {}
    assert column(path, over, "on_finish_unmigrated") == "x" * (room + 1)


@pytest.mark.asyncio
@pytest.mark.parametrize("fields", [
    {"on_finish": {"custom": "{{nope}}"}},
    {"on_finish": {"custom": "Close {{card.id"}},
    {"on_finish": {"custom": "From {{card.previous_column}}"}},
    {"on_finish": {"custom": "Use {{param.target}}"}, "trigger_type": "card_event",
     "trigger_config": {"event": "created"}, "params": [{"name": "target", "type": "text", "label": "T", "value": None}]},
    {"on_finish": {"custom": "next"}, "agent_id": "pwsh", "agent_kind": "terminal", "command": "Write-Output ok"},
], ids=["unknown_variable", "broken_syntax", "variable_of_another_trigger", "param_without_value", "terminal"])
async def test_a_text_the_instruction_does_not_take_turns_the_automation_off_and_is_kept(boot, path, fields):
    automation_id = await saved(boot, **fields)
    command = column(path, automation_id, "command")

    row = await (await boot()).get_automation(automation_id)

    assert row["enabled"] is False and row["command"] == command and row["on_finish"] == {}
    assert column(path, automation_id, "on_finish_unmigrated") == fields["on_finish"]["custom"]


@pytest.mark.asyncio
async def test_an_automation_the_owner_turned_on_again_stays_on_and_a_save_keeps_the_text(boot, path):
    automation_id = await saved(boot, on_finish={"custom": "{{nope}}"})
    store = await boot()

    await store.update_automation(automation_id, {"enabled": True, "on_finish": {"notify": True}})
    row = await (await boot()).get_automation(automation_id)

    assert row["enabled"] is True
    assert column(path, automation_id, "on_finish_unmigrated") == "{{nope}}"


@pytest.mark.asyncio
async def test_a_row_that_cannot_be_read_does_not_stop_the_boot(boot, path):
    broken = await saved(boot)
    good = await saved(boot, on_finish={"custom": "Then stop."})
    connection = sqlite3.connect(path)
    with connection:
        connection.execute("UPDATE automations SET on_finish = ? WHERE id = ?", ('{"custom": ', broken))
    connection.close()

    row = await (await boot()).get_automation(good)

    assert row["command"].endswith(f"{SEPARATOR}Then stop.")
    assert column(path, broken, "on_finish") == '{"custom": '


@pytest.mark.asyncio
async def test_the_log_carries_ids_and_never_the_text(boot, caplog):
    caplog.set_level("INFO", logger="app")
    await saved(boot, agent_id="codex", agent_kind="codex", on_finish={"custom": "/secret-command 7f3a"})

    await boot()

    logged = "\n".join(record.getMessage() for record in caplog.records if record.name == "app.automation.store")
    assert "(codex)" in logged and "starts with '/'" in logged and "7f3a" not in logged


@pytest.mark.asyncio
async def test_the_snapshots_of_the_runs_are_not_rewritten(boot, path):
    await saved(boot, on_finish={"custom": "Then stop."})
    snapshot = json.dumps({"on_finish": {"custom": "Then stop."}})
    connection = sqlite3.connect(path)
    with connection:
        connection.execute(
            "INSERT INTO automation_runs (id, automation_id, automation_name, automation_snapshot, status, "
            "trigger_source, project_ref, created_at, queued_at, updated_at) "
            "VALUES ('r1', 1, 'Review', ?, 'succeeded', 'manual', 'proj', 1, 1, 1)", (snapshot,),
        )
    connection.close()

    await boot()

    connection = sqlite3.connect(path)
    assert connection.execute("SELECT automation_snapshot FROM automation_runs").fetchone()[0] == snapshot
    connection.close()
