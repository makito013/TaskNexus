"""Lot 3.5 F4 reservations 2 and 3, closed in F5: the chain limits through the REAL card hook of the app.

`test_automation_chain_by_agent_move.py` writes the agent's move straight into the store; here the move goes through
`POST /api/hooks/cards/move` of the real app (`make_client`): the hook resolves the session -> run association
(`ChatService.active_run_of`, real `ChatStore` rows), stamps the card and hands the cause to the real `CardStore`, whose
change feeds the real dispatcher and runner of the rig (fake executors, injected clock). A change to the hook (stamp,
cause) or to the association turns these tests red.

Reservation 3 (`chat/service.py` `end_unattended`): a write that arrives while the process is being closed still carries
the run (the row still has the policy: the chain goes up, as it must); a write after the policy was cleared carries no
stamp of the run and no cause, so it starts at depth 0 and only the hourly caps hold it: 3 fires per hour per
(automation, card) and 20 per automation. No loop."""
from __future__ import annotations

import uuid

import pytest

from app.models import HookCardMoveRequest
from registry_helpers import make_client, make_tree
from tests.automation_event_rig import Rig

PROJECT = "Pessoal/tn-sandbox"
INTO_X = {"event": "entered_column", "column": "em_revisao"}
INTO_Y = {"event": "entered_column", "column": "em_andamento"}


class App:
    """The real app plus a rig wired to its `CardStore`. Every rig call runs on the app's loop (the portal)."""

    def __init__(self, client, main_mod, rig):
        self.client, self.main, self.rig = client, main_mod, rig

    def call(self, fn, *args, **kwargs):
        async def run():
            return await fn(*args, **kwargs)

        return self.client.portal.call(run)

    def automation(self, **overrides):
        return self.call(self.rig.automation, folder_ref=PROJECT, **overrides)

    def card(self, title="Card", status="a_fazer"):
        response = self.client.post("/api/cards", json={"titulo": title, "projeto_id": PROJECT, "status": status})
        assert response.status_code == 201
        return response.json()["id"]

    def person_move(self, card_id, status):
        assert self.client.patch(f"/api/cards/{card_id}", json={"status": status}).status_code == 200
        self.call(self.rig.settle)

    def chat_of(self, run_id: str | None) -> tuple[str, str]:
        """An automation chat of `run_id` (its row carries the policy while the run is active): (session_key, claude id)."""
        key = f"{PROJECT}::claude::{uuid.uuid4().hex[:8]}"
        claude_id = str(uuid.uuid4())
        self.call(self.main.store.create_if_absent, key, claude_id, "chat")
        self.call(self.main.chat_store.create_chat_session, {
            "session_key": key, "project_ref": PROJECT, "agent_id": "claude", "cwd": "", "origin": "automation",
            "automation_run_id": run_id,
            "unattended_policy": {"mode": "tool_list", "allowed_tools": ["mcp__escritorio-cards__mover_card"], "run_id": run_id},
        })
        return key, claude_id

    def hook_move(self, claude_id, card_id, status):
        """What the `mover_card` tool of the agent posts (the MCP adapter of `escritorio-cards`)."""
        response = self.client.post("/api/hooks/cards/move", json={
            "claude_session_id": claude_id, "card_id": card_id, "novo_status": status})
        assert response.json() == {"success": True}
        self.call(self.rig.settle)

    def running(self, automation):
        async def opened():
            await self.rig.open_due()
            return await self.rig.runs(automation["id"], status="running")

        [run] = self.call(opened)
        return run

    def finish_all(self):
        self.call(self.rig.finish_all)

    def runs(self, automation):
        return self.call(self.rig.runs, automation["id"])

    def stamp(self, card_id):
        return self.call(self.main.card_store.get, card_id)["ultima_atualizacao_por"]


@pytest.fixture
def app(tmp_path):
    root = tmp_path / "root"
    root.mkdir()
    make_tree(root)
    with make_client(tmp_path, root=root) as (client, main_mod):
        (tmp_path / "rig").mkdir()
        rig = Rig(tmp_path / "rig", cards=main_mod.card_store)
        client.portal.call(rig.start)
        try:
            yield App(client, main_mod, rig)
        finally:
            client.portal.call(rig.stop)


def test_agent_move_through_hook_chains_and_stops_at_depth_exceeded(app):
    """A: entered X, its agent moves the card to Y with `mover_card`. B: entered Y, its agent moves it back to X."""
    a = app.automation(name="A", trigger_config=INTO_X, allowed_tools=["mcp__escritorio-cards__mover_card"])
    b = app.automation(name="B", trigger_config=INTO_Y, allowed_tools=["mcp__escritorio-cards__mover_card"])
    card = app.card()
    app.person_move(card, "em_revisao")  # a person (REST): no cause, depth 0

    a0 = app.running(a)
    _, a0_chat = app.chat_of(a0["id"])
    app.hook_move(a0_chat, card, "em_andamento")
    assert app.stamp(card) == f"automation:{a0['id']}"
    app.finish_all()

    b1 = app.running(b)
    _, b1_chat = app.chat_of(b1["id"])
    app.hook_move(b1_chat, card, "em_revisao")
    app.finish_all()

    a2 = app.running(a)
    _, a2_chat = app.chat_of(a2["id"])
    app.hook_move(a2_chat, card, "em_andamento")
    app.finish_all()

    assert (a0["chain_depth"], a0["parent_run_id"]) == (0, None)
    assert (b1["chain_depth"], b1["parent_run_id"]) == (1, a0["id"])
    assert (a2["chain_depth"], a2["parent_run_id"]) == (2, b1["id"])
    [b3] = [r for r in app.runs(b) if r["id"] != b1["id"]]
    assert (b3["status"], b3["failure_kind"]) == ("skipped", "chain_depth_exceeded")
    assert b3["trigger_detail"]["cause_run_id"] == a2["id"]
    assert len(app.rig.executor.specs) == 3


def test_agent_move_through_hook_never_fires_its_own_automation(app):
    a = app.automation(name="A", trigger_config=INTO_X)
    card = app.card()
    app.person_move(card, "em_revisao")
    a0 = app.running(a)
    _, chat = app.chat_of(a0["id"])

    app.hook_move(chat, card, "a_fazer")
    app.hook_move(chat, card, "em_revisao")

    assert [r["id"] for r in app.runs(a)] == [a0["id"]]
    assert app.rig.dispatcher.own_events == 1


def test_write_while_closing_carries_the_run_and_after_clearing_carries_nothing(app):
    """Reservation 3: `end_unattended` closes the process first, then clears the policy. A write that lands during the
    close is the run's (stamp and cause); one after the clearing is an orphan (`agente:<id>`, no cause)."""
    mover = app.automation(name="mover", trigger_type="manual", trigger_config={})
    target = app.automation(name="target", trigger_config=INTO_X)
    in_close, after = app.card(title="in close"), app.card(title="after")
    parent = app.call(app.rig.store.insert_run, {
        "id": uuid.uuid4().hex, "automation_id": mover["id"], "automation_name": "mover", "automation_snapshot": {},
        "trigger_source": "manual", "project_ref": PROJECT, "status": "failed", "failure_kind": "turn_failed",
        "chain_depth": 0,
    })
    key, chat = app.chat_of(parent["id"])
    service = app.main.chat_service
    original_close = service.manager.close

    async def close_with_late_write(session_key, reason):
        # The adapter's last POST, racing the close: the row still has the policy.
        await app.main.hook_cards_move(HookCardMoveRequest(claude_session_id=chat, card_id=in_close, novo_status="em_revisao"))
        await original_close(session_key, reason)

    service.manager.close = close_with_late_write
    try:
        app.call(service.end_unattended, key, "run_ended")
    finally:
        service.manager.close = original_close
    app.call(app.rig.settle)

    assert app.stamp(in_close) == f"automation:{parent['id']}"
    [chained] = app.runs(target)
    assert (chained["card_id"], chained["chain_depth"], chained["parent_run_id"]) == (in_close, 1, parent["id"])
    assert app.call(service.active_run_of, key) is None

    # A process that survived the close writes again: no stamp of the run, no cause, depth 0.
    app.hook_move(chat, after, "em_revisao")
    assert app.stamp(after).startswith("agente:")
    orphan = [r for r in app.runs(target) if r["card_id"] == after]
    assert [(r["chain_depth"], r["parent_run_id"]) for r in orphan] == [(0, None)]


def test_orphan_writes_after_clearing_stay_under_the_pair_cap(app):
    """The orphan chat moves the same card into X again and again: the 4th fire in the hour is `chain_rate_limited`."""
    target = app.automation(name="target", trigger_config=INTO_X)
    card = app.card()
    key, chat = app.chat_of(uuid.uuid4().hex)
    app.call(app.main.chat_service.end_unattended, key, "run_ended")

    for _ in range(4):
        app.hook_move(chat, card, "em_revisao")
        app.call(app.rig.open_due)
        app.finish_all()
        app.hook_move(chat, card, "a_fazer")

    runs = app.runs(target)
    assert [r["status"] for r in runs] == ["succeeded", "succeeded", "succeeded", "skipped"]
    assert runs[-1]["failure_kind"] == "chain_rate_limited"
    assert all(r["chain_depth"] == 0 and r["parent_run_id"] is None for r in runs)


def test_orphan_writes_after_clearing_stay_under_the_automation_cap(app):
    """On a new card each time, the pair cap never trips: the 21st fire in the hour is `automation_rate_limited`."""
    target = app.automation(name="target", trigger_config=INTO_X)
    key, chat = app.chat_of(uuid.uuid4().hex)
    app.call(app.main.chat_service.end_unattended, key, "run_ended")

    cards = [app.card(title=f"c{n}") for n in range(21)]
    for card in cards[:20]:
        app.hook_move(chat, card, "em_revisao")
        app.call(app.rig.open_due)
        app.finish_all()
    app.hook_move(chat, cards[20], "em_revisao")

    runs = app.runs(target)
    assert sum(r["status"] == "succeeded" for r in runs) == 20
    [skipped] = [r for r in runs if r["status"] == "skipped"]
    assert (skipped["card_id"], skipped["failure_kind"]) == (cards[20], "automation_rate_limited")
