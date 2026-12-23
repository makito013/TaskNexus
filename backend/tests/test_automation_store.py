"""AutomationStore: the CRUD, the states of a run, the atomic duplicate guard of the (automation, card) pair (CA18)
and the writes next to the other stores of the same file."""
from __future__ import annotations

import asyncio
import json
import sqlite3
import time
import uuid
from pathlib import Path

import pytest
import pytest_asyncio

from app.automation.models import RUN_STATUSES, RUN_VIEWS
from app.automation.store import ActivePairError, AutomationStore
from app.chat.store import ChatStore

AUTOMATION = {
    "name": "Review", "product": "board", "trigger_type": "manual", "command": "/review {{card.id}}",
    "params": [{"name": "dest", "type": "column", "label": "Destination"}], "agent_id": "claude",
    "agent_kind": "claude", "model": None, "folder_ref": "proj", "use_card_folder": True,
    "permission_mode": "tool_list", "allowed_tools": ["Read"], "approve_all_confirmed_at": None,
    "max_duration_seconds": 7200, "idle_end_seconds": None, "enabled": True,
}


def run_row(automation_id: int, card_id: int | None, **extra) -> dict:
    return {
        "id": uuid.uuid4().hex, "automation_id": automation_id, "automation_name": "Review",
        "automation_snapshot": {"agent_kind": "claude"}, "trigger_source": "manual", "card_id": card_id,
        "project_ref": "proj", "context": {"values": {}}, **extra,
    }


@pytest_asyncio.fixture
async def store(tmp_path):
    s = AutomationStore(db_path=str(tmp_path / "a.db"))
    await s.initialize()
    yield s
    await s.close()


@pytest_asyncio.fixture
async def automation(store):
    return await store.create_automation(AUTOMATION)


@pytest.mark.asyncio
async def test_an_automation_round_trips_with_json_and_boolean_fields(store):
    created = await store.create_automation(AUTOMATION)

    assert created["id"] == 1 and created["params"] == AUTOMATION["params"] and created["allowed_tools"] == ["Read"]
    assert created["use_card_folder"] is True and created["enabled"] is True and created["deleted_at"] is None
    assert created["trigger_config"] == {} and created["on_finish"] == {} and created["retry_max"] == 6
    assert created["created_at"] == created["updated_at"] and created["fire_count"] == 0
    updated = await store.update_automation(1, {"name": "Renamed", "enabled": False, "allowed_tools": ["Read", "Grep"]})
    assert (updated["name"], updated["enabled"], updated["allowed_tools"]) == ("Renamed", False, ["Read", "Grep"])
    assert updated["updated_at"] >= created["updated_at"] and updated["command"] == created["command"]
    assert [a["id"] for a in await store.list_automations()] == [1]


@pytest.mark.asyncio
async def test_delete_removes_an_automation_that_never_ran_and_only_hides_one_with_history(store, automation):
    other = await store.create_automation(AUTOMATION)
    await store.insert_run(run_row(other["id"], 1))

    assert await store.delete_automation(automation["id"]) is True
    assert await store.delete_automation(other["id"]) is True
    assert await store.delete_automation(999) is False
    assert await store.get_automation(automation["id"], include_deleted=True) is None
    hidden = await store.get_automation(other["id"], include_deleted=True)
    assert hidden["deleted_at"] is not None and hidden["enabled"] is False
    assert await store.get_automation(other["id"]) is None and await store.list_automations() == []
    assert (await store.get_run(await _only_run_id(store, other["id"])))["automation_name"] == "Review"


async def _only_run_id(store, automation_id):
    return (await store.list_runs(automation_id=automation_id))[0]["id"]


@pytest.mark.asyncio
async def test_a_second_active_run_of_the_same_pair_violates_the_index(store, automation):
    await store.insert_run(run_row(automation["id"], 7))

    with pytest.raises(ActivePairError):
        await store.insert_run(run_row(automation["id"], 7))
    assert len(await store.list_runs()) == 1


@pytest.mark.asyncio
async def test_two_concurrent_inserts_of_one_pair_give_one_row_and_one_error(store, automation):
    results = await asyncio.gather(
        *(store.insert_run(run_row(automation["id"], 8)) for _ in range(5)), return_exceptions=True,
    )

    assert sum(isinstance(r, ActivePairError) for r in results) == 4
    assert sum(isinstance(r, dict) for r in results) == 1
    assert len(await store.list_runs()) == 1


@pytest.mark.asyncio
async def test_the_pair_is_free_again_once_the_run_is_terminal_and_other_pairs_never_collide(store, automation):
    first = await store.insert_run(run_row(automation["id"], 9))
    other_automation = await store.create_automation(AUTOMATION)

    await store.insert_run(run_row(automation["id"], 10))  # another card
    await store.insert_run(run_row(other_automation["id"], 9))  # another automation
    await store.update_run(first["id"], status="failed", failure_kind="timeout", ended_at=time.time())
    again = await store.insert_run(run_row(automation["id"], 9))

    assert again["status"] == "queued"
    for _ in range(3):  # no card at all never collides
        await store.insert_run(run_row(automation["id"], None))
    assert (await store.active_run_of_pair(automation["id"], 9))["id"] == again["id"]


@pytest.mark.asyncio
async def test_update_run_is_guarded_by_the_state_it_expects(store, automation):
    run = await store.insert_run(run_row(automation["id"], 1))

    assert await store.update_run(run["id"], only_if=("running",), status="failed") is False
    assert await store.update_run(run["id"], only_if=("queued",), status="running", attempt_count=1) is True
    assert await store.update_run(run["id"], only_if=("queued",), status="cancelled") is False
    row = await store.get_run(run["id"])
    assert (row["status"], row["attempt_count"]) == ("running", 1)
    with pytest.raises(ValueError):
        await store.update_run(run["id"], automation_id=2)


@pytest.mark.asyncio
async def test_the_queue_is_first_in_first_out_and_attempts_are_numbered_and_unique(store, automation):
    runs = []
    for card in (1, 2, 3):
        runs.append(await store.insert_run(run_row(automation["id"], card)))
        await asyncio.sleep(0.01)

    assert (await store.next_queued())["id"] == runs[0]["id"]
    await store.update_run(runs[0]["id"], status="running")
    assert (await store.next_queued())["id"] == runs[1]["id"]
    assert [r["id"] for r in await store.runs_with_status("queued")] == [runs[1]["id"], runs[2]["id"]]
    first = await store.insert_attempt(runs[0]["id"], 1, "claude", "claude")
    await store.insert_attempt(runs[0]["id"], 2, "claude", "claude")
    with pytest.raises(sqlite3.IntegrityError):
        await store.insert_attempt(runs[0]["id"], 2, "claude", "claude")
    await store.update_attempt(first["id"], status="succeeded", permission_denials=["Write"], chat_session_key="k")
    attempts = (await store.attempts_of_runs([runs[0]["id"], runs[1]["id"]]))
    assert [a["attempt_no"] for a in attempts[runs[0]["id"]]] == [1, 2] and attempts[runs[1]["id"]] == []
    assert attempts[runs[0]["id"]][0]["permission_denials"] == ["Write"]
    with pytest.raises(ValueError):
        await store.update_attempt(first["id"], run_id="other")


@pytest.mark.asyncio
async def test_counts_last_runs_and_the_activity_window(store, automation):
    done = await store.insert_run(run_row(automation["id"], 1))
    await store.update_run(done["id"], status="succeeded", ended_at=time.time() - 3 * 86400)
    live = await store.insert_run(run_row(automation["id"], 2))
    recent = await store.insert_run(run_row(automation["id"], 3))
    await store.update_run(recent["id"], status="failed", ended_at=time.time())

    assert await store.active_run_counts() == {automation["id"]: 1}
    assert (await store.last_runs())[automation["id"]]["id"] == recent["id"]
    window = {r["id"] for r in await store.recent_and_active_runs(time.time() - 86400)}
    assert window == {live["id"], recent["id"]}  # the old terminal one is out, the live one is in


@pytest.mark.asyncio
async def test_layouts_are_upserted_by_id(store):
    first = await store.replace_layout_panels("automations", [])
    again = await store.replace_layout_panels("automations", [{"kind": "chat", "ref": {}}])

    assert first["panels"] == [] and again["panels"] == [{"kind": "chat", "ref": {}}]
    assert (first["name"], first["revision"], again["revision"]) == ("Grade 1", 1, 2)
    assert (await store.get_layout("project:.w1"))["revision"] == 0  # phase 4: virtual, never stored by a read


@pytest.mark.asyncio
async def test_writes_next_to_the_chat_store_never_fail_with_database_is_locked(tmp_path):
    """Both stores write to one file all the time (the chat logs events while the runner moves states): the writes
    wait for each other and the reads never leave a snapshot open between two awaits."""
    db = str(tmp_path / "shared.db")
    chat, automations = ChatStore(db_path=db), AutomationStore(db_path=db)
    await chat.initialize()
    await automations.initialize()
    await chat.create_chat_session({"session_key": "k", "project_ref": "p", "agent_id": "a", "cwd": "c"})
    automation = await automations.create_automation(AUTOMATION)

    async def chat_writer():
        for number in range(60):
            await chat.append_event("k", "message.user", {"n": number})

    async def runner_writer(index: int):
        for number in range(15):
            run = await automations.insert_run(run_row(automation["id"], index * 100 + number))
            await automations.update_run(run["id"], only_if=("queued",), status="running")
            await automations.list_runs()
            await automations.update_run(run["id"], status="succeeded", ended_at=time.time())

    try:
        await asyncio.gather(chat_writer(), *(runner_writer(i) for i in range(4)))
        assert len(await automations.list_runs(limit=200)) == 60
        assert (await chat.get_chat_session("k"))["last_seq"] == 60
    finally:
        await chat.close()
        await automations.close()


# -- phase 2: the windows of the limits and the promotion (carry-over of the phase B review, ADR-AUT-15) ------------


class _Clock:
    def __init__(self, now: float):
        self.now = now

    def __call__(self) -> float:
        return self.now


@pytest_asyncio.fixture
async def clocked(tmp_path):
    clock = _Clock(1_800_000_000.0)
    s = AutomationStore(db_path=str(tmp_path / "w.db"), clock=clock)
    await s.initialize()
    automation = await s.create_automation(AUTOMATION)
    yield s, clock, automation
    await s.close()


def _event_row(automation_id, card_id, **extra):
    return run_row(automation_id, card_id, trigger_source="card_event", **extra)


@pytest.mark.asyncio
async def test_insert_skipped_groups_from_the_first_instant_of_the_window_and_not_before(clocked):
    store, clock, automation = clocked
    first = await store.insert_skipped(
        _event_row(automation["id"], 1, failure_kind="chain_rate_limited"), group_window_start=clock.now - 3600,
    )
    created = first["created_at"]

    clock.now = created + 3600  # the window [now - 3600, now] starts exactly at the first row: it still groups
    grouped = await store.insert_skipped(
        _event_row(automation["id"], 1, failure_kind="chain_rate_limited"), group_window_start=clock.now - 3600,
    )
    clock.now = created + 3600 + 0.001  # one instant later the first row is out of the window: a new row
    fresh = await store.insert_skipped(
        _event_row(automation["id"], 1, failure_kind="chain_rate_limited"), group_window_start=clock.now - 3600,
    )

    assert grouped["id"] == first["id"] and grouped["repeat_count"] == 1
    assert fresh["id"] != first["id"] and fresh["repeat_count"] == 0


@pytest.mark.asyncio
async def test_count_event_fires_counts_a_fire_at_the_start_of_the_window_and_not_one_before(clocked):
    store, clock, automation = clocked
    at_edge = clock.now
    await store.insert_run(_event_row(automation["id"], 1, status="failed", failure_kind="nonzero_exit"))
    clock.now += 10
    await store.insert_run(_event_row(automation["id"], 1, status="failed", failure_kind="nonzero_exit"))
    await store.insert_skipped(_event_row(automation["id"], 1, failure_kind="queue_full"), group_window_start=0)

    assert await store.count_event_fires(automation["id"], 1, since=at_edge) == 2  # inclusive start
    assert await store.count_event_fires(automation["id"], 1, since=at_edge + 0.001) == 1
    assert await store.count_event_fires(automation["id"], 1, since=clock.now + 0.001) == 0
    assert await store.count_event_fires(automation["id"], 2, since=0) == 0  # another card


@pytest.mark.asyncio
async def test_promote_due_retries_moves_only_the_due_ones_with_their_due_time_as_queue_time(clocked):
    store, clock, automation = clocked
    due, edge, later = (run_row(automation["id"], n) for n in (1, 2, 3))
    for row, wait in ((due, -30), (edge, 0), (later, 0.5)):
        await store.insert_run(row)
        await store.update_run(row["id"], status="waiting_retry", next_attempt_at=clock.now + wait)

    promoted = await store.promote_due_retries(clock.now)

    rows = {row["id"]: await store.get_run(row["id"]) for row in (due, edge, later)}
    assert promoted == 2
    assert rows[due["id"]]["status"] == rows[edge["id"]]["status"] == "queued"
    assert rows[due["id"]]["queued_at"] == clock.now - 30 and rows[edge["id"]]["queued_at"] == clock.now
    assert rows[later["id"]]["status"] == "waiting_retry"
    assert (await store.next_queued(clock.now))["id"] == due["id"]  # the one due first goes first
    assert await store.promote_due_retries(clock.now) == 0


@pytest.mark.asyncio
async def test_cardless_runs_are_numbered_by_the_order_they_started(store, automation):
    other = await store.create_automation({**AUTOMATION, "name": "Other"})

    async def add(automation_id, card_id=None, started_at=None):
        run = await store.insert_run(run_row(automation_id, card_id))
        if started_at is not None:
            await store.update_run(run["id"], started_at=started_at, status="succeeded")
        else:
            await store.update_run(run["id"], status="skipped")
        return run["id"]

    first = await add(automation["id"], started_at=10.0)
    skipped = await add(automation["id"])
    await add(automation["id"], card_id=7, started_at=11.0)
    await add(other["id"], started_at=12.0)
    tied = await add(automation["id"], started_at=20.0)
    second_tied = await add(automation["id"], started_at=20.0)

    assert [await store.cardless_run_number(run_id) for run_id in (first, tied, second_tied)] == [1, 2, 3]
    assert await store.cardless_run_number(skipped) == 0


# -- card 414: the tabs of the list of runs and the triage -----------------------------------------------------------

# The one table of cases of the predicate; `runStates.test.js` reads the same file for its mirror (`viewOf`).
VIEW_CASES = Path(__file__).resolve().parents[2] / "frontend/src/layouts/v3/modules/automations/runViewCases.json"


async def add_run(store, automation_id, **fields) -> str:
    """A run in any state: `insert_run` only takes the states a run is born in."""
    row = run_row(automation_id, None)
    await store.insert_run(row)
    await store.update_run(row["id"], **{"status": "succeeded", "ended_at": 100.0, **fields})
    return row["id"]


async def views_of(store, run_id) -> list[str]:
    return [view for view in RUN_VIEWS if run_id in {run["id"] for run in await store.list_runs(view=view, limit=200)}]


async def ids_by_page(store, limit, **filters) -> list[str]:
    """Every id of a list, page by page, following the composite cursor."""
    ids, before, before_id = [], None, None
    while page := await store.list_runs(limit=limit, before=before, before_id=before_id, **filters):
        ids += [run["id"] for run in page]
        before, before_id = page[-1].get("sort_at", page[-1]["created_at"]), page[-1]["id"]
    return ids


@pytest.mark.asyncio
async def test_every_case_of_the_shared_table_is_in_exactly_its_view(store, automation):
    if not VIEW_CASES.exists():
        pytest.skip(f"the shared table of cases is not here: {VIEW_CASES}")
    cases = json.loads(VIEW_CASES.read_text(encoding="utf-8"))
    ids = [
        await add_run(store, automation["id"], **{name: case[name] for name in ("status", "triage", "attention_at", "triaged_at")})
        for case in cases
    ]
    found = {view: {run["id"] for run in await store.list_runs(view=view, limit=200)} for view in RUN_VIEWS}

    actual = {case["name"]: [view for view in RUN_VIEWS if run_id in found[view]] for case, run_id in zip(cases, ids)}
    assert actual == {case["name"]: [case["view"]] for case in cases}
    assert {case["status"] for case in cases} == set(RUN_STATUSES)


@pytest.mark.asyncio
@pytest.mark.parametrize("status", RUN_STATUSES)
async def test_the_views_split_the_runs_whatever_the_triage_and_the_notice(store, automation, status):
    for triage in (None, "done", "error"):
        for attention_at in (None, 5.0):
            run_id = await add_run(store, automation["id"], status=status, triage=triage, attention_at=attention_at)
            assert len(await views_of(store, run_id)) == 1, (status, triage, attention_at)


@pytest.mark.asyncio
@pytest.mark.parametrize("view,fields", [
    ("attention", {"status": "succeeded_with_warnings"}), ("errors", {"status": "failed"}), ("done", {}),
])
async def test_the_cursor_of_a_history_view_loses_and_repeats_nothing_on_a_tie(store, automation, view, fields):
    ids = {await add_run(store, automation["id"], ended_at=ended_at, **fields) for ended_at in (0.1 + 0.2, *[200.5] * 3, 300.0)}

    paged = await ids_by_page(store, 2, view=view)

    assert len(paged) == 5 and set(paged) == ids
    assert paged == [run["id"] for run in await store.list_runs(view=view)]


@pytest.mark.asyncio
@pytest.mark.parametrize("view", ["active", None])
async def test_the_cursor_by_creation_loses_nothing_on_a_tie(tmp_path, view):
    store = AutomationStore(db_path=str(tmp_path / "tie.db"), clock=lambda: 1000.25)  # every run at the same instant
    await store.initialize()
    automation = await store.create_automation(AUTOMATION)
    ids = {await add_run(store, automation["id"], status="queued") for _ in range(5)}

    paged = await ids_by_page(store, 2, view=view)
    strict = await store.list_runs(view=view, before=1000.25)
    await store.close()

    assert len(paged) == 5 and set(paged) == ids
    assert strict == []  # without the id the cut stays strict, as before card 414


@pytest.mark.asyncio
async def test_a_view_filters_by_automation_and_a_triaged_run_comes_first(store, automation):
    other = await store.create_automation(AUTOMATION)
    waiting = await add_run(store, automation["id"], status="succeeded_with_warnings", ended_at=1.0)
    newer = await add_run(store, automation["id"], ended_at=500.0)
    foreign = await add_run(store, other["id"], ended_at=600.0)

    assert [run["id"] for run in await store.list_runs(view="done")] == [foreign, newer]
    await store.set_triage(waiting, "done")

    assert [run["id"] for run in await store.list_runs(view="done", automation_id=automation["id"])] == [waiting, newer]


@pytest.mark.asyncio
async def test_set_triage_is_idempotent_and_changes_the_outcome(tmp_path):
    now = [1000.0]
    store = AutomationStore(db_path=str(tmp_path / "clock.db"), clock=lambda: now[0])
    await store.initialize()
    automation = await store.create_automation(AUTOMATION)
    run_id = await add_run(store, automation["id"], status="succeeded_with_warnings")
    seen = []
    for at, outcome in ((1010.0, "done"), (1020.0, "done"), (1030.0, "error")):
        now[0] = at
        run = await asyncio.wait_for(store.set_triage(run_id, outcome), 2)
        seen.append((run["triage"], run["triaged_at"], run["updated_at"]))
    for at in (1040.0, 1050.0):
        now[0] = at
        run = await asyncio.wait_for(store.clear_triage(run_id), 2)
        seen.append((run["triage"], run["triaged_at"], run["updated_at"]))
    await store.close()

    assert seen == [
        ("done", 1010.0, 1010.0), ("done", 1010.0, 1010.0), ("error", 1030.0, 1030.0),
        (None, None, 1040.0), (None, None, 1040.0),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["queued", "running", "waiting_retry", "skipped"])
async def test_an_active_or_skipped_run_is_never_triaged(store, automation, status):
    run_id = await add_run(store, automation["id"], status=status)
    before = await store.get_run(run_id)

    assert await store.set_triage(run_id, "done") == before
    assert await store.set_triage("ghost", "done") is None and await store.clear_triage("ghost") is None


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["succeeded", "succeeded_with_warnings", "failed", "interrupted", "cancelled"])
async def test_undoing_the_triage_gives_a_run_with_a_notice_back_to_attention(store, automation, status):
    run_id = await add_run(store, automation["id"], status=status, attention_at=5.0)
    assert await views_of(store, run_id) == ["attention"]

    assert (await store.set_triage(run_id, "error"))["attention_at"] == 5.0
    assert await views_of(store, run_id) == ["errors"]
    assert (await store.clear_triage(run_id))["attention_at"] == 5.0
    assert await views_of(store, run_id) == ["attention"]


@pytest.mark.asyncio
async def test_count_attention_stops_one_above_the_cap(store, automation):
    for _ in range(4):
        await add_run(store, automation["id"], status="succeeded_with_warnings")
    await add_run(store, automation["id"], status="failed")

    assert await store.count_attention(10) == 4
    assert await store.count_attention(3) == 4 and await store.count_attention(2) == 3
