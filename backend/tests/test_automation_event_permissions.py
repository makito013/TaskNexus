"""CA33: an event fire runs with exactly the permissions saved with the automation, the same as "Run now". No extra
field, no second confirmation (the single-developer threat model): the confirmation of "approve all" is the one
given when the automation was saved."""
from __future__ import annotations

import pytest
import pytest_asyncio

from app.automation.models import TriggerContext
from tests.automation_event_rig import make_rig


@pytest_asyncio.fixture
async def rig(tmp_path):
    r = await make_rig(tmp_path)
    yield r
    await r.stop()


async def event_and_manual_specs(rig, automation):
    event_card, manual_card = await rig.card(title="event"), await rig.card(title="manual")
    await rig.move(event_card, "em_revisao")
    await rig.settle()
    await rig.runner.enqueue(automation["id"], TriggerContext(source="manual", card_id=manual_card))
    await rig.open_due()
    by_run = {spec.run_id: spec for spec in rig.executor.specs}
    runs = {r["trigger_source"]: r for r in await rig.runs()}
    return by_run[runs["card_event"]["id"]], by_run[runs["manual"]["id"]]


@pytest.mark.asyncio
async def test_approve_all_event_fire_needs_no_extra_field_or_confirmation(rig):
    automation = await rig.automation(
        permission_mode="approve_all", allowed_tools=[], approve_all_confirmed_at=rig.clock() - 60,
    )

    event, manual = await event_and_manual_specs(rig, automation)

    assert event.policy == {"mode": "approve_all", "allowed_tools": []}
    assert event.policy == manual.policy
    assert all(r["status"] == "running" for r in await rig.runs())


@pytest.mark.asyncio
async def test_tool_list_with_bash_event_fire_uses_same_policy_as_run_now(rig):
    automation = await rig.automation(allowed_tools=["Read", "Bash"], model="haiku")

    event, manual = await event_and_manual_specs(rig, automation)

    assert event.policy == {"mode": "tool_list", "allowed_tools": ["Read", "Bash"]}
    assert (event.policy, event.model, event.max_duration_seconds, event.cwd) == (
        manual.policy, manual.model, manual.max_duration_seconds, manual.cwd,
    )
