"""Lot 3.5 on a database of phase 3 (CA1.6, ADR-AUT-30): the DDL does not change, so a phase 3 database is used as it
is. Its rows always carry a folder (phase 3 required one): with "the card's folder" that folder is now the legacy
filter, and the same cards fire as before. Initialising the store again changes nothing."""
from __future__ import annotations

import json
import sqlite3

import pytest

from app.automation.errors import REASON_CODES
from app.automation.models import TriggerContext
from app.automation.store import AutomationStore
from tests.automation_schedule_rig import SP, local, make_schedule_rig

pytestmark = pytest.mark.asyncio

START = local(SP, 2027, 1, 15, 8, 0)
NINE = local(SP, 2027, 1, 15, 9, 0)
DUE = "2027-01-16"
DUE_RULE = {"kind": "before_due", "days_before": 1, "at": "09:00", "skip_missed": False}


def phase3_rows(db_path: str) -> None:
    """The rows a phase 3 server wrote, by raw SQL: every automation has a real `folder_ref` (never the sentinel), and
    an old run was refused with `card_out_of_scope`."""
    conn = sqlite3.connect(db_path)
    try:
        with conn:
            columns = [row[1] for row in conn.execute("PRAGMA table_info(automations)")]
            for name, trigger_type, config in (
                ("Manual", "manual", "{}"),
                ("On review", "card_event", '{"event": "entered_column", "column": "em_revisao"}'),
                ("Due", "schedule", None),
            ):
                row = {
                    "name": name, "product": "board", "trigger_type": trigger_type, "trigger_config": config,
                    "command": "Responda só OK.", "params": "[]", "agent_id": "claude", "agent_kind": "claude",
                    "model": None, "folder_ref": "proj", "use_card_folder": 1, "permission_mode": "tool_list",
                    "allowed_tools": '["Read"]', "approve_all_confirmed_at": None, "max_duration_seconds": 3600,
                    "idle_end_seconds": None, "enabled": 1, "on_finish": "{}", "retry_max": 0,
                    "created_at": START - 86400, "updated_at": START - 86400,
                }
                if trigger_type == "schedule":
                    row["trigger_config"] = json.dumps(DUE_RULE)
                    row["schedule_checked_at"] = START
                    row["schedule_zone"] = "America/Sao_Paulo"
                row = {key: value for key, value in row.items() if key in columns}
                names = ", ".join(row)
                conn.execute(f"INSERT INTO automations ({names}) VALUES ({', '.join('?' for _ in row)})", tuple(row.values()))
    finally:
        conn.close()


async def boot_phase3(tmp_path):
    """A store created by the current code (same DDL as phase 3), its rows written as phase 3 wrote them, then the rig."""
    store = AutomationStore(db_path=str(tmp_path / "automations.db"))
    await store.initialize()
    await store.close()
    phase3_rows(str(tmp_path / "automations.db"))
    rig = await make_schedule_rig(tmp_path, start=START)
    await rig.warm_up()
    return rig


async def test_phase3_database_keeps_behaviour(tmp_path):
    rig = await boot_phase3(tmp_path)
    try:
        automations = {row["name"]: row for row in await rig.store.list_automations()}
        assert {row["folder_ref"] for row in automations.values()} == {"proj"}
        inside = await rig.card("Inside", prazo=DUE)
        outside = await rig.card("Outside", project="other-client/site", prazo=DUE)

        # The event automation: the folder is the legacy filter, the same card fires as in phase 3.
        for card in (inside, outside):
            await rig.move(card, "em_revisao")
        await rig.settle()
        event_rows = await rig.runs(automations["On review"]["id"])
        assert [(row["card_id"], row["project_ref"]) for row in event_rows] == [(inside, "proj")]

        # "N days before the due date": the same filter.
        await rig.tick(START + 60)
        await rig.tick(NINE + 1)
        due_rows = [row for row in await rig.runs(automations["Due"]["id"]) if row["trigger_source"] == "schedule"]
        assert [(row["card_id"], row["project_ref"]) for row in due_rows] == [(inside, "proj")]

        # The manual one without a card variable runs in its folder without a card.
        manual = await rig.runner.enqueue(automations["Manual"]["id"], TriggerContext(source="manual"))
        assert manual["project_ref"] == "proj" and manual["card_id"] is None

        # An old run refused with `card_out_of_scope` still has a text on the client.
        old = await rig.store.insert_run({
            "id": "old-run", "automation_id": automations["Manual"]["id"], "automation_name": "Manual",
            "automation_snapshot": {}, "trigger_source": "manual", "project_ref": "proj", "card_id": inside,
            "status": "failed", "failure_kind": "card_out_of_scope",
        })
        assert old["failure_kind"] == "card_out_of_scope" and "card_out_of_scope" in REASON_CODES
    finally:
        await rig.stop()


async def test_store_init_twice_is_noop(tmp_path):
    db = str(tmp_path / "automations.db")
    store = AutomationStore(db_path=db)
    await store.initialize()
    await store.close()
    phase3_rows(db)

    def snapshot():
        conn = sqlite3.connect(db)
        try:
            tables = ("automations", "automation_runs")
            return (
                {table: conn.execute(f"PRAGMA table_info({table})").fetchall() for table in tables},
                conn.execute("SELECT * FROM automations ORDER BY id").fetchall(),
            )
        finally:
            conn.close()

    before = snapshot()
    for _ in range(2):
        again = AutomationStore(db_path=db)
        await again.initialize()
        await again.close()

    assert snapshot() == before
