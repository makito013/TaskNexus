"""Lot 3.5 F4 (CA4.3, CA4.9): the chain limits hold when the agent itself moves the card through `mover_card`.

`test_hooks_cards_actor.py` proves the first link (the real move hook writes `ultima_atualizacao_por =
automation:<run_id>` and the run as the cause, from the server's session -> run association). This file proves the
second: the card write that hook makes (same stamp, same cause) feeds the real dispatcher and runner, and the existing
rules stop the loop - depth 3 (`chain_depth_exceeded`), 3 fires per hour per automation+card (`chain_rate_limited`), the
own event (rule 2) and, for moves with no cause at all (REST, a script, a terminal), 20 fires per hour per automation
(`automation_rate_limited`). Real `CardStore` and `AutomationStore`, fake executors, an injected clock."""
from __future__ import annotations

import uuid

import pytest
import pytest_asyncio

from tests.automation_event_rig import make_rig

INTO_X = {"event": "entered_column", "column": "em_revisao"}
INTO_Y = {"event": "entered_column", "column": "em_andamento"}


@pytest_asyncio.fixture
async def rig(tmp_path):
    r = await make_rig(tmp_path)
    yield r
    await r.stop()


async def agent_move(rig, card_id: int, status: str, run_id: str) -> None:
    """The card write `POST /api/hooks/cards/move` makes from the chat of an active run (contract C22)."""
    await rig.cards.update(card_id, status=status, ultima_atualizacao_por=f"automation:{run_id}", cause=run_id)
    await rig.settle()


async def running_run(rig, automation: dict) -> dict:
    """Open what is due and return the run of this automation that is now running."""
    await rig.open_due()
    [run] = await rig.runs(automation["id"], status="running")
    return run


async def finished_parent(rig, automation: dict, card_id: int) -> dict:
    """An ended run of another automation (depth 0), whose agent moved the card (a run is never inserted already
    succeeded; `failed` is as ended as it gets for the chain rules)."""
    return await rig.store.insert_run({
        "id": uuid.uuid4().hex, "automation_id": automation["id"], "automation_name": automation["name"],
        "automation_snapshot": {}, "trigger_source": "manual", "project_ref": "proj", "status": "failed",
        "failure_kind": "turn_failed", "chain_depth": 0, "card_id": card_id,
    })


@pytest.mark.asyncio
async def test_agent_move_chain_stops_at_depth_exceeded(rig):
    """A: entered X, its agent moves the card to Y. B: entered Y, its agent moves it back to X."""
    a = await rig.automation(name="A", trigger_config=INTO_X, allowed_tools=["mcp__escritorio-cards__mover_card"])
    b = await rig.automation(name="B", trigger_config=INTO_Y, allowed_tools=["mcp__escritorio-cards__mover_card"])
    card = await rig.card()
    await rig.move(card, "em_revisao")  # a person (REST): no cause, depth 0
    await rig.settle()

    a0 = await running_run(rig, a)
    await agent_move(rig, card, "em_andamento", a0["id"])
    await rig.finish_all()
    b1 = await running_run(rig, b)
    await agent_move(rig, card, "em_revisao", b1["id"])
    await rig.finish_all()
    a2 = await running_run(rig, a)
    await agent_move(rig, card, "em_andamento", a2["id"])
    await rig.finish_all()

    assert (a0["chain_depth"], a0["parent_run_id"]) == (0, None)
    assert (b1["chain_depth"], b1["parent_run_id"]) == (1, a0["id"])
    assert (a2["chain_depth"], a2["parent_run_id"]) == (2, b1["id"])
    [b3] = [r for r in await rig.runs(b["id"]) if r["id"] != b1["id"]]
    assert (b3["status"], b3["failure_kind"]) == ("skipped", "chain_depth_exceeded")
    assert b3["trigger_detail"]["cause_run_id"] == a2["id"]
    assert len(rig.executor.specs) == 3  # the 4th link never opened a session


@pytest.mark.asyncio
async def test_agent_move_fourth_fire_is_chain_rate_limited(rig):
    """The agent of another automation moves the same card into X four times in an hour."""
    mover = await rig.automation(name="mover", trigger_type="manual", trigger_config={})
    target = await rig.automation(name="target", trigger_config=INTO_X)
    card = await rig.card()

    for _ in range(4):
        parent = await finished_parent(rig, mover, card)
        await agent_move(rig, card, "em_revisao", parent["id"])
        await rig.open_due()
        await rig.finish_all()
        await agent_move(rig, card, "a_fazer", parent["id"])

    runs = await rig.runs(target["id"])
    assert [r["status"] for r in runs] == ["succeeded", "succeeded", "succeeded", "skipped"]
    assert runs[-1]["failure_kind"] == "chain_rate_limited"
    assert all(r["chain_depth"] == 1 for r in runs[:3])
    assert (await rig.store.get_automation(target["id"]))["fire_count"] == 3


@pytest.mark.asyncio
async def test_agent_move_never_fires_its_own_automation(rig):
    """Rule 2: the run's own agent moves the card out of X and back in; the automation does not fire again."""
    a = await rig.automation(name="A", trigger_config=INTO_X)
    card = await rig.card()
    await rig.move(card, "em_revisao")
    await rig.settle()
    a0 = await running_run(rig, a)

    await agent_move(rig, card, "a_fazer", a0["id"])
    await agent_move(rig, card, "em_revisao", a0["id"])

    assert [r["id"] for r in await rig.runs(a["id"])] == [a0["id"]]
    assert rig.dispatcher.own_events == 1
    assert (await rig.store.get_automation(a["id"]))["dedup_discarded_count"] == 0


@pytest.mark.asyncio
async def test_unattributed_moves_hit_automation_hourly_cap(rig):
    """CA4.9: moves with no cause (REST, a script, a terminal: stamp `bruno`) restart the depth at 0, so only the
    hourly cap of the automation holds the loop - the 21st fire in an hour is skipped."""
    automation = await rig.automation(trigger_config=INTO_X)
    for n in range(20):
        card = await rig.card(title=f"c{n}")
        await rig.move(card, "em_revisao")
        await rig.settle()
        await rig.open_due()
        await rig.finish_all()
    last = await rig.card(title="last")
    await rig.move(last, "em_revisao")
    await rig.settle()

    runs = await rig.runs(automation["id"])
    assert all(r["chain_depth"] == 0 and r["parent_run_id"] is None for r in runs)
    assert sum(r["status"] == "succeeded" for r in runs) == 20
    [skipped] = [r for r in runs if r["status"] == "skipped"]
    assert (skipped["card_id"], skipped["failure_kind"]) == (last, "automation_rate_limited")
