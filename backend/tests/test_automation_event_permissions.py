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


# -- Lot 3.5 F4 (CA4.2): `mover_card` in "Lista de ferramentas" -----------------------------------------------------

MOVE_TOOL = "mcp__escritorio-cards__mover_card"


def product_servers() -> dict:
    """The servers the app really hands a chat: what `ChatService` puts in `ChatSpec.mcp_servers` (F4 reservation 2:
    never a hand-copied list, so renaming `escritorio-cards` in `main.py` turns these tests red)."""
    import app.main as main_mod

    return main_mod.chat_service.escritorio_mcp_servers("session-1")


def product_verdict(mode: str, allowed: list[str], tool: str, tmp_path) -> tuple[str, str | None]:
    from app.chat import permissions
    from app.chat.engine import ConnectorPolicy, UnattendedPolicy

    policy = UnattendedPolicy(mode=mode, allowed_tools=tuple(allowed), run_id="run-1")
    return permissions.unattended_verdict(
        policy, tool, {"id": "7", "coluna": "em_teste"}, str(tmp_path), [], ConnectorPolicy(allowed=()),
        permissions.product_tool_prefixes(product_servers()),
    )


def test_the_real_server_list_carries_the_move_tool_of_the_hook():
    """The adapter that posts the move is the `escritorio-cards` server of the real list, pointed at the move hook."""
    servers = product_servers()
    assert servers["escritorio-cards"]["env"]["ESCRITORIO_HOOK_MOVE_URL"].endswith("/api/hooks/cards/move")
    assert MOVE_TOOL.startswith("mcp__escritorio-cards__")


@pytest.mark.asyncio
async def test_tool_list_with_mover_card_allows_the_move(rig, tmp_path):
    from app.automation import catalog

    automation = await rig.automation(allowed_tools=catalog.validate_allowed_tools(["Read", MOVE_TOOL]))
    event, _ = await event_and_manual_specs(rig, automation)

    assert event.policy == {"mode": "tool_list", "allowed_tools": ["Read", MOVE_TOOL]}
    assert product_verdict("tool_list", event.policy["allowed_tools"], MOVE_TOOL, tmp_path) == ("allow", None)
    # Only the move: the other card tools stay denied in the same list.
    assert product_verdict("tool_list", event.policy["allowed_tools"], "mcp__escritorio-cards__criar_card",
                           tmp_path)[0] == "deny"


def test_tool_list_without_mover_card_denies(tmp_path):
    from app.chat.permissions import REASON_NOT_IN_ALLOWLIST

    assert product_verdict("tool_list", ["Read", "Bash"], MOVE_TOOL, tmp_path) == ("deny", REASON_NOT_IN_ALLOWLIST)
    assert product_verdict("approve_all", [], MOVE_TOOL, tmp_path) == ("allow", None)  # "Aprovar tudo" already lets it
