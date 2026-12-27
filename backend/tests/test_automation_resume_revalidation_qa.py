"""QA edges of the resume rule: done column for `moved`/`created` runs, a run fired on a done column, a resumed skip
read back from the card list, grouped skips staying on their own card, and `ver_card` showing the skipped runs."""
from __future__ import annotations

import time
import uuid

import pytest

from tests.automation_event_rig import make_rig
from tests.test_automation_resume_revalidation import (
    CREATED_IN, ENTERED, MOVED, event_run, fail_first_attempt, move_and_settle, resume, rig,  # noqa: F401  (fixture)
)
from tests.test_cards_automation_runs_endpoint import insert_run
from tests.test_hooks_cards import _insert_card_direct, _register_session, client  # noqa: F401  (fixture)


@pytest.mark.asyncio
@pytest.mark.parametrize("config", [MOVED, CREATED_IN], ids=["moved", "created"])
async def test_a_resumed_moved_or_created_run_is_skipped_on_a_done_card(rig, config):
    card, run = await event_run(rig, config)
    waiting = await fail_first_attempt(rig, run)
    await move_and_settle(rig, card, "feito")

    skipped = await resume(rig, waiting)

    assert (skipped["status"], skipped["failure_kind"], skipped["attempt_count"]) == ("skipped", "card_done", 1)


@pytest.mark.asyncio
async def test_a_run_created_in_the_done_column_resumes_there(rig):
    _card, run = await event_run(rig, {"event": "created", "column": "feito"}, to="feito")
    waiting = await fail_first_attempt(rig, run)

    assert (await resume(rig, waiting))["status"] == "running"


@pytest.mark.asyncio
async def test_a_run_fired_in_the_done_column_resumes_after_the_card_leaves_it(rig):
    card, run = await event_run(rig, {"event": "entered_column", "column": "feito"}, to="feito")
    waiting = await fail_first_attempt(rig, run)
    await move_and_settle(rig, card, "em_andamento")

    assert (await resume(rig, waiting))["status"] == "running"


@pytest.mark.asyncio
async def test_a_resumed_skip_keeps_its_attempt_and_shows_in_the_card_runs(rig):
    card, run = await event_run(rig, ENTERED)
    waiting = await fail_first_attempt(rig, run)
    await move_and_settle(rig, card, "feito")
    await resume(rig, waiting)

    [listed] = await rig.store.list_card_runs(card, 10)

    assert (listed["id"], listed["status"], listed["attempt_count"]) == (run["id"], "skipped", 1)
    assert await rig.store.count_card_runs(card) == 1


@pytest.mark.asyncio
async def test_grouped_skips_stay_on_their_own_card(tmp_path):
    rig = await make_rig(tmp_path)
    try:
        automation = await rig.automation()
        first, second = await rig.card(), await rig.card()
        values = {
            "automation_id": automation["id"], "automation_name": automation["name"], "trigger_source": "card_event",
            "failure_kind": "automation_rate_limited", "project_ref": "proj", "automation_snapshot": {},
            "context": {},
        }
        for card in (first, first, second):
            await rig.store.insert_skipped({**values, "id": uuid.uuid4().hex, "card_id": card}, group_window_start=rig.clock.now - 3600)

        [of_first] = await rig.store.list_card_runs(first, 10)
        [of_second] = await rig.store.list_card_runs(second, 10)

        assert (of_first["repeat_count"], of_second["repeat_count"]) == (1, 0)
    finally:
        await rig.stop()


def test_ver_card_brings_the_skipped_runs_with_their_reason(client, tmp_path):
    db = str(tmp_path / "sessions.db")
    card_id = _insert_card_direct(db, titulo="Puladas", projeto_id="meu-projeto")
    now = time.time()
    for index in range(11):
        insert_run(db, card_id, created_at=now - 100 - index)
    skipped = insert_run(db, card_id, status="skipped", created_at=now - 1, failure_kind="card_done",
                         attempt_count=1)
    claude_id = _register_session(client, "meu-projeto::claude::qa-resume")

    card = client.post("/api/hooks/cards/get", json={"claude_session_id": claude_id, "card_id": card_id}).json()["card"]

    runs = card["automation_runs"]
    assert (runs["total"], len(runs["runs"])) == (12, 10)
    first = runs["runs"][0]
    assert (first["id"], first["status"], first["failure_kind"], first["attempt_count"]) == (
        skipped, "skipped", "card_done", 1)
