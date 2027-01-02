"""The notice of "Ao finalizar" (decision T9, CA28). Card 95: automations never notify the user, so the step sends
no push at all (verdict "suppressed") and still sets the run's own mark of attention, which the `ack` clears; and no
push of attention for the end of a turn of an automation chat (CA19 of phase 1). Real app."""
from __future__ import annotations

from functools import partial
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.automation.on_finish import OnFinishStep
from tests.test_automation_api import create, make_card, run, wait_status
from tests.test_chat_endpoints import env, wait_until  # noqa: F401  (fixture)
from tests.test_chat_service_unattended import _call, _create

SECRET_TITLE = "Secret card title 4c1d"


def subscriptions(env, monkeypatch, items):
    """The real push store of the app (its teardown still closes it) with `items` as its devices."""

    async def list_all():
        return items

    monkeypatch.setattr(env.main.push_store, "list_all", list_all)


@pytest.fixture
def pushes(env, monkeypatch):
    """One subscribed device, quiet hours off, and every push captured instead of sent."""
    sent = []

    async def send_push_to_all(payload, *, store, vapid_keys):
        sent.append(payload)

    subscriptions(env, monkeypatch, [{"endpoint": "https://push.example/1"}])
    monkeypatch.setattr(env.main, "send_push_to_all", send_push_to_all)
    monkeypatch.setattr(env.main, "_vapid_keys", SimpleNamespace(public_key="k", private_key="p"))
    monkeypatch.setattr(env.main, "is_within_quiet_hours", lambda **kwargs: False)
    return sent


def _notify(env, run_row, status="succeeded"):
    return env.client.portal.call(partial(env.main._automation_notify_run, run_row, status))


def test_notify_sends_no_push(env, pushes):
    verdict = _notify(env, {"id": "run-7", "automation_name": "Revisar ao entrar", "context": {
        "values": {"card.title": SECRET_TITLE, "card.description": SECRET_TITLE}}})

    assert verdict == "suppressed"
    assert pushes == []


def test_notify_marks_attention_at_without_a_push(env, pushes):
    card = make_card(env, SECRET_TITLE)
    started = run(env, create(env, command="go {{card.id}}", on_finish={"notify": True})["id"], card_id=card).json()

    final = wait_status(env, started["id"], "succeeded")

    assert final["attention_at"] is not None and final["warnings"] == [] and final["on_finish_state"] == "done"
    assert pushes == []


def test_ack_clears_attention(env, pushes):
    started = run(env, create(env, command="go", on_finish={"notify": True})["id"]).json()
    assert wait_status(env, started["id"], "succeeded")["attention_at"] is not None

    response = env.client.post(f"/api/automations/runs/{started['id']}/ack")
    again = env.client.post(f"/api/automations/runs/{started['id']}/ack")

    assert response.status_code == 204 and again.status_code == 204
    final = env.client.get(f"/api/automations/runs/{started['id']}").json()
    assert final["attention_at"] is None and final["status"] == "succeeded"


def test_no_subscription_changes_nothing_for_an_automation(env, pushes, monkeypatch):
    subscriptions(env, monkeypatch, [])
    assert _notify(env, {"id": "run-n", "automation_name": "A"}) == "suppressed"

    started = run(env, create(env, command="go", on_finish={"notify": True})["id"]).json()
    final = wait_status(env, started["id"], "succeeded")

    assert pushes == [] and final["attention_at"] is not None and final["warnings"] == []


@pytest.mark.asyncio
async def test_a_notice_that_answers_unavailable_still_warns():
    async def unavailable(run, status):
        return "unavailable"

    step = OnFinishStep(deps=SimpleNamespace(notify_run=unavailable), moves=None, clock=lambda: 5.0)
    result = await step.notify_only({"id": "r", "automation_snapshot": {"on_finish": {"notify": True}}}, "failed")

    assert result.warnings == [{"code": "notify_unavailable"}] and result.attention_at is None


@pytest.mark.asyncio
async def test_a_notice_that_raises_is_a_failed_step_never_an_error():
    async def broken(run, status):
        raise RuntimeError("push service down")

    step = OnFinishStep(deps=SimpleNamespace(notify_run=broken), moves=None, clock=lambda: 5.0)
    result = await step.notify_only({"id": "r", "automation_snapshot": {"on_finish": {"notify": True}}}, "failed")

    assert result.warnings == [{"code": "on_finish_failed", "step": "notify", "reason": "step_failed"}]
    assert result.attention_at is None


def test_the_session_push_keeps_its_own_rules(env, pushes, monkeypatch):
    """The push of the end of a chat turn still marks the session before it sends, and the quiet hours still discard
    it without the mark (the extraction of `_dispatch_push` changed nothing there)."""
    marked = []

    async def mark(key):
        marked.append(key)

    monkeypatch.setattr(env.main.store, "mark_push_notified", mark)
    assert env.client.portal.call(env.main._dispatch_push_for_session, "proj::claude") is True
    wait_until(lambda: pushes)
    assert marked == ["proj::claude"] and pushes[0]["data"] == {"session_key": "proj::claude"}

    monkeypatch.setattr(env.main, "is_within_quiet_hours", lambda **kwargs: True)
    assert env.client.portal.call(env.main._dispatch_push_for_session, "proj::claude") is False
    assert marked == ["proj::claude"]


def test_the_session_push_carries_its_kind(env, pushes):
    assert env.client.portal.call(env.main._dispatch_push_for_session, "proj::claude", "question") is True
    wait_until(lambda: pushes)
    assert pushes[0]["title"] == "claude aguarda sua resposta"


def test_notifications_turned_off_close_the_gate(env, pushes):
    """Card 95: the master switch off means no push at all; the quiet hours stay a separate setting."""
    assert env.client.put("/api/settings/notifications", json={"notifications_enabled": False}).status_code == 200

    assert env.client.portal.call(env.main._push_gate) == "unavailable"
    assert env.client.portal.call(env.main._dispatch_push_for_session, "proj::claude") is False
    assert pushes == []

    env.client.put("/api/settings/notifications", json={"notifications_enabled": True})
    assert env.client.portal.call(env.main._push_gate) == "open"


def test_chat_turn_end_in_automation_still_sends_no_attention_push(env):
    """CA28 / CA19 of phase 1: the end of a turn of an automation chat, the second turn included, marks nothing."""
    service = env.main.chat_service
    service.mark_needs_attention = AsyncMock()
    service.dispatch_push = AsyncMock()
    key, observer = _create(env)
    wait_until(lambda: observer.settled)
    env.client.portal.call(partial(service.manager.get(key).submit, "followup", text="the next turn"))
    wait_until(lambda: len(observer.settled) == 2)
    _call(env, service.on_stop, key, {})

    assert service.mark_needs_attention.await_count == 0 and service.dispatch_push.await_count == 0
