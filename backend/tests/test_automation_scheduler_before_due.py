""""N days before the due date" (`before_due`) with the real `CardStore` of the board (contract C16, ADR-AUT-21, 25):
which cards are watched, what a change of the card does before and after the fire, the queue limit with the pending
occurrences, the missed ones and the measure of a pass of 30 cards."""
from __future__ import annotations

import logging
import time

import pytest
import pytest_asyncio

from app.automation import scheduler as scheduler_module
from tests.automation_schedule_rig import SP, local, make_schedule_rig

pytestmark = pytest.mark.asyncio

START = local(SP, 2027, 1, 15, 8, 0)  # a Friday, 08:00 in São Paulo
NINE = local(SP, 2027, 1, 15, 9, 0)  # the fire of a card due 2027-01-16, one day before at 09:00
DAY = 86400.0
HOUR = 3600.0
DUE = "2027-01-16"


def rule(**overrides) -> dict:
    return {"kind": "before_due", "days_before": 1, "at": "09:00", **overrides}


@pytest_asyncio.fixture
async def rig(tmp_path):
    r = await make_schedule_rig(tmp_path, start=START)
    await r.warm_up()
    yield r
    await r.stop()


async def time_runs(rig, automation_id, status=None) -> list[dict]:
    return [run for run in await rig.runs(automation_id, status) if run["trigger_source"] == "schedule"]


async def set_due(rig, card_id: int, prazo: str) -> None:
    await rig.cards.update(card_id, ultima_atualizacao_por="bruno", prazo=prazo)


async def queue_without_opening(rig, at: float) -> None:
    """One pass at `at` and nothing else: what it admits stays `queued` until the test wakes the pump."""
    rig.clock.now = at
    await rig.triggers.run_pass(at)


async def open_queued(rig) -> None:
    rig.runner.wake()
    await rig.idle()


# -- list_due_cards (the read of the board) --------------------------------------------------------------------------


async def test_list_due_cards_keeps_only_live_top_level_cards_with_a_due_date(rig):
    """Carry-over of the phase B review: a subcard and a deleted card never come, nor a card without a due date (NULL)
    or with an empty one; a malformed due date comes (the rule counts it apart)."""
    top = await rig.card("Top", prazo=DUE)
    await rig.cards.create("Sub", parent_id=top, prazo=DUE)
    deleted = await rig.card("Deleted", prazo=DUE)
    await rig.cards.soft_delete(deleted)
    await rig.card("No due date")
    empty = await rig.card("Empty", prazo=DUE)
    await rig.cards._conn.execute("UPDATE cards SET prazo = '' WHERE id = ?", (empty,))
    await rig.cards._conn.commit()
    malformed = await rig.card("Malformed", prazo="2026-13-45")

    listed = await rig.cards.list_due_cards()

    assert [card["id"] for card in listed] == [top, malformed]
    assert listed[0] == {"id": top, "projeto_id": "proj", "status": "a_fazer", "prazo": DUE, "titulo": "Top"}


# -- CA22: the cards a rule watches ----------------------------------------------------------------------------------


async def test_candidates_rule_on_mixed_board(rig):
    watched = await rig.card("Watched", prazo=DUE)
    in_progress = await rig.card("In progress", status="em_andamento", prazo=DUE)
    await rig.card("Other workspace", project="other", prazo=DUE)
    parent = await rig.card("Parent without due date")
    await rig.cards.create("Subcard", parent_id=parent, prazo=DUE)
    await rig.card("No due date")
    await rig.card("Malformed", prazo="2026-13-45")
    await rig.card("Done", status="feito", prazo=DUE)
    await rig.card("Out of the filter", status="em_revisao", prazo=DUE)
    deleted = await rig.card("Deleted", prazo=DUE)
    await rig.cards.soft_delete(deleted)
    automation = await rig.schedule(rule(columns=["a_fazer", "em_andamento"]))

    await rig.tick(START + 60)
    assert (await rig.automation_row(automation["id"]))["next_fire_at"] == NINE
    await rig.tick(NINE + 1)

    runs = await time_runs(rig, automation["id"])
    assert sorted(run["card_id"] for run in runs) == sorted([watched, in_progress])
    assert {run["trigger_detail"]["due_date"] for run in runs} == {DUE}
    assert {run["dedupe_key"] for run in runs} == {
        f"schedule:{automation['id']}:c{watched}:{DUE}", f"schedule:{automation['id']}:c{in_progress}:{DUE}",
    }


# -- CA23: the due date changes before the fire ----------------------------------------------------------------------


async def test_due_date_change_updates_next_fire_at_without_rows(rig):
    card = await rig.card("Card", prazo=DUE)
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)
    assert (await rig.automation_row(automation["id"]))["next_fire_at"] == NINE

    await set_due(rig, card, "2027-01-20")
    await rig.tick(START + 75)

    assert (await rig.automation_row(automation["id"]))["next_fire_at"] == NINE + 4 * DAY
    assert await rig.runs(automation["id"]) == []


async def test_due_date_moved_before_fire_moves_occurrence(rig):
    card = await rig.card("Card", prazo=DUE)
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)
    await set_due(rig, card, "2027-01-17")

    await rig.tick(NINE + 1)
    assert await rig.runs(automation["id"]) == []
    await rig.tick(NINE + DAY - 10)
    await rig.tick(NINE + DAY + 1)

    runs = await time_runs(rig, automation["id"])
    assert [(run["card_id"], run["trigger_detail"]["due_date"]) for run in runs] == [(card, "2027-01-17")]


async def test_due_date_removed_cancels(rig):
    card = await rig.card("Card", prazo=DUE)
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)
    await set_due(rig, card, "")

    await rig.tick(NINE + 1)

    assert await rig.runs(automation["id"]) == []
    assert (await rig.automation_row(automation["id"]))["next_fire_at"] is None


async def test_due_date_moved_into_past_fires_nothing_and_no_missed_row(rig):
    card = await rig.card("Card", prazo=DUE)
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)
    await set_due(rig, card, "2027-01-15")  # its fire (2027-01-14 09:00) is already behind the watermark

    await rig.tick(NINE + 1)
    await rig.tick(NINE + DAY + 1)

    assert await rig.runs(automation["id"]) == []


async def test_back_to_already_fired_due_date_does_not_refire(rig):
    card = await rig.card("Card", prazo=DUE)
    automation = await rig.schedule(rule())
    await rig.tick(NINE + 1)
    await rig.finish_all()
    await set_due(rig, card, "2027-01-17")
    await rig.tick(NINE + 30)
    await set_due(rig, card, DUE)

    await rig.tick(NINE + 60)
    await rig.tick(NINE + DAY + 1)

    assert len(await rig.runs(automation["id"])) == 1
    assert (await rig.automation_row(automation["id"]))["next_fire_at"] is None


async def test_new_different_due_date_fires_once(rig):
    card = await rig.card("Card", prazo=DUE)
    automation = await rig.schedule(rule())
    await rig.tick(NINE + 1)
    await rig.finish_all()
    await set_due(rig, card, "2027-01-18")

    await rig.tick(NINE + 2 * DAY - 10)
    await rig.tick(NINE + 2 * DAY + 1)
    await rig.finish_all()
    await rig.tick(NINE + 2 * DAY + 30)

    runs = await time_runs(rig, automation["id"])
    assert [run["trigger_detail"]["due_date"] for run in runs] == [DUE, "2027-01-18"]


# -- CA24, CA25: the card changes after the fire, before the run opens ----------------------------------------------


@pytest.mark.parametrize(("prazo", "reason"), [("2027-01-17", "due_date_changed"), ("", "due_date_removed")])
async def test_queued_run_skipped_due_date_changed_or_removed(rig, prazo, reason):
    card = await rig.card("Card", prazo=DUE)
    automation = await rig.schedule(rule())
    await queue_without_opening(rig, NINE + 1)
    assert [run["status"] for run in await rig.runs(automation["id"])] == ["queued"]

    await set_due(rig, card, prazo)
    await open_queued(rig)

    runs = await time_runs(rig, automation["id"])
    assert [(run["status"], run["failure_kind"]) for run in runs] == [("skipped", reason)]
    assert rig.started() == []


async def test_card_deleted_before_fire_no_row_and_queued_card_gone(rig):
    before = await rig.card("Deleted before", prazo=DUE)
    after = await rig.card("Deleted after", prazo=DUE)
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)
    await rig.cards.soft_delete(before)

    await queue_without_opening(rig, NINE + 1)
    await rig.cards.soft_delete(after)
    await open_queued(rig)

    runs = await time_runs(rig, automation["id"])
    assert [(run["card_id"], run["status"], run["failure_kind"]) for run in runs] == [(after, "skipped", "card_gone")]


@pytest.mark.parametrize(("columns", "to"), [(None, "feito"), (["a_fazer"], "em_revisao")])
async def test_card_to_done_or_out_of_filter_no_row_and_queued_card_left_column(rig, columns, to):
    before = await rig.card("Moved before", prazo=DUE)
    after = await rig.card("Moved after", prazo=DUE)
    automation = await rig.schedule(rule(columns=columns) if columns else rule())
    await rig.tick(START + 60)
    await rig.move(before, to)

    await queue_without_opening(rig, NINE + 1)
    await rig.move(after, to)
    await open_queued(rig)

    runs = await time_runs(rig, automation["id"])
    assert [(run["card_id"], run["status"], run["failure_kind"]) for run in runs] == [
        (after, "skipped", "card_left_column"),
    ]


async def test_card_moved_between_filter_columns_still_fires(rig):
    card = await rig.card("Card", prazo=DUE)
    automation = await rig.schedule(rule(columns=["a_fazer", "em_andamento"]))
    await rig.tick(START + 60)
    await rig.move(card, "em_andamento")

    await rig.tick(NINE + 1)

    assert [(run["card_id"], run["status"]) for run in await time_runs(rig, automation["id"])] == [(card, "running")]


async def test_card_moved_out_of_the_legacy_filter_no_row_and_queued_card_outside_filter(rig):
    # The rig saves a folder, which filters the watched cards by its workspace (C19.5); a queued run whose card left it
    # is `card_outside_filter` since lot 3.5 (it was `card_out_of_scope`).
    before = await rig.card("Moved before", prazo=DUE)
    after = await rig.card("Moved after", prazo=DUE)
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)
    await rig.cards.update(before, ultima_atualizacao_por="bruno", projeto_id="other")

    await queue_without_opening(rig, NINE + 1)
    await rig.cards.update(after, ultima_atualizacao_por="bruno", projeto_id="other")
    await open_queued(rig)

    runs = await time_runs(rig, automation["id"])
    assert [(run["card_id"], run["status"], run["failure_kind"]) for run in runs] == [
        (after, "skipped", "card_outside_filter"),
    ]


# -- CA26: 30 cards on the same date, the queue limit and the pending occurrences -----------------------------------


async def test_thirty_cards_same_due_date_20_queued_10_pending_drain(rig):
    cards = [await rig.card(f"Card {n}", prazo=DUE) for n in range(30)]
    automation = await rig.schedule(rule())

    await queue_without_opening(rig, NINE + 1)
    assert len(await rig.runs(automation["id"], "queued")) == 20
    assert len(await rig.store.pending_of(automation["id"])) == 10

    for _ in range(40):
        await rig.tick(rig.clock() + 15)
        await rig.finish_all()
        if len(await time_runs(rig, automation["id"], "succeeded")) == 30:
            break

    runs = await time_runs(rig, automation["id"])
    assert sorted(run["card_id"] for run in runs) == sorted(cards)  # one run per card, none vanished
    assert {run["status"] for run in runs} == {"succeeded"}
    assert sum(run["trigger_detail"]["pending"] for run in runs) == 10
    assert await rig.store.pending_of(automation["id"]) == []
    assert len(rig.started()) == 30


async def test_pending_survives_restart(rig):
    cards = [await rig.card(f"Card {n}", prazo=DUE) for n in range(23)]
    automation = await rig.schedule(rule())
    await queue_without_opening(rig, NINE + 1)
    assert len(await rig.store.pending_of(automation["id"])) == 3

    rig.clock.now = NINE + 120
    await rig.reboot()
    assert len(await rig.store.pending_of(automation["id"])) == 3
    for _ in range(40):
        await rig.tick(rig.clock() + 15)
        await rig.finish_all()
        if not await rig.store.pending_of(automation["id"]) and not await rig.runs(automation["id"], "queued"):
            break

    runs = await time_runs(rig, automation["id"])
    assert sorted(run["card_id"] for run in runs) == sorted(cards)
    assert sorted(run["card_id"] for run in runs if run["trigger_detail"]["pending"]) == sorted(cards[20:])


async def test_pending_expires_after_24h_as_schedule_missed(rig):
    cards = [await rig.card(f"Card {n}", prazo=DUE) for n in range(21)]
    automation = await rig.schedule(rule())
    await queue_without_opening(rig, NINE + 1)
    assert [row["card_id"] for row in await rig.store.pending_of(automation["id"])] == [cards[20]]

    await queue_without_opening(rig, NINE + DAY + 60)  # the 20 still queued (nothing opened): no room all day

    skipped = await time_runs(rig, automation["id"], "skipped")
    assert [(run["card_id"], run["failure_kind"]) for run in skipped] == [(cards[20], "schedule_missed")]
    assert skipped[0]["trigger_detail"]["pending"] is True  # decision A3
    assert await rig.store.pending_of(automation["id"]) == []


async def test_pending_over_the_limit_becomes_queue_full(rig, monkeypatch):
    monkeypatch.setattr(scheduler_module, "EVENT_QUEUE_MAX", 3)
    monkeypatch.setattr(scheduler_module, "SCHEDULE_PENDING_MAX", 2)
    cards = [await rig.card(f"Card {n}", prazo=DUE) for n in range(7)]
    automation = await rig.schedule(rule())

    await queue_without_opening(rig, NINE + 1)

    assert len(await rig.runs(automation["id"], "queued")) == 3
    assert len(await rig.store.pending_of(automation["id"])) == 2
    skipped = await time_runs(rig, automation["id"], "skipped")
    assert [run["failure_kind"] for run in skipped] == ["queue_full", "queue_full"]
    assert {run["card_id"] for run in skipped} <= set(cards)


async def test_pending_is_admitted_with_the_detail_of_its_occurrence(rig):
    cards = [await rig.card(f"Card {n}", prazo=DUE) for n in range(21)]
    automation = await rig.schedule(rule())
    await queue_without_opening(rig, NINE + 1)
    await open_queued(rig)  # 3 open: the backlog is 17, room for the pending one

    await rig.tick(NINE + 30)

    pending_run = next(run for run in await time_runs(rig, automation["id"]) if run["card_id"] == cards[20])
    detail = pending_run["trigger_detail"]
    assert (detail["pending"], detail["missed"], detail["occurrence_at"], detail["late_seconds"]) == (True, False, NINE, 30)


# -- CA20: missed while the server was down --------------------------------------------------------------------------


async def test_five_cards_missed_6h_five_runs_one_per_card(rig):
    cards = [await rig.card(f"Card {n}", prazo=DUE) for n in range(5)]
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)

    rig.clock.now = NINE + 6 * HOUR
    await rig.reboot()
    await rig.tick()

    runs = await time_runs(rig, automation["id"])
    assert sorted(run["card_id"] for run in runs) == sorted(cards)
    assert all(run["trigger_detail"]["missed"] and run["trigger_detail"]["late_seconds"] == 6 * HOUR for run in runs)


async def test_card_missed_over_24h_is_schedule_missed(rig):
    card = await rig.card("Card", prazo=DUE)
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)

    rig.clock.now = NINE + 25 * HOUR
    await rig.reboot()
    await rig.tick()

    runs = await time_runs(rig, automation["id"])
    assert [(run["card_id"], run["status"], run["failure_kind"]) for run in runs] == [
        (card, "skipped", "schedule_missed"),
    ]
    assert runs[0]["trigger_detail"]["pending"] is False


# -- CA29, CA27, RF12 ------------------------------------------------------------------------------------------------


async def test_active_pair_discards_with_counter(rig):
    card = await rig.card("Card", prazo=DUE)
    automation = await rig.schedule(rule())
    await rig.tick(NINE + 1)  # its run keeps running
    await set_due(rig, card, "2027-01-17")

    await rig.tick(NINE + DAY - 10)
    await rig.tick(NINE + DAY + 1)

    assert len(await rig.runs(automation["id"])) == 1
    row = await rig.automation_row(automation["id"])
    assert row["dedup_discarded_count"] == 1 and row["fire_count"] == 1


async def test_new_due_date_already_passed_on_fresh_enable_does_not_fire(rig):
    await rig.card("Card", prazo=DUE)
    rig.clock.now = NINE + HOUR  # the fire of the card (09:00) already passed when the automation is turned on
    automation = await rig.schedule(rule())

    await rig.tick(NINE + HOUR + 15)
    await rig.tick(NINE + DAY)

    assert await rig.runs(automation["id"]) == []
    assert (await rig.automation_row(automation["id"]))["next_fire_at"] is None


async def test_malformed_due_date_never_breaks_the_pass(rig, caplog):
    await rig.card("Malformed", prazo="2026-13-45")
    await rig.card("Far", prazo="9999-12-31")
    await rig.card("Text", prazo="tomorrow")
    good = await rig.card("Good", prazo=DUE)
    automation = await rig.schedule(rule())

    with caplog.at_level(logging.ERROR):
        await rig.tick(START + 60)
        await rig.tick(NINE + 1)

    assert [run["card_id"] for run in await time_runs(rig, automation["id"])] == [good]
    assert "could not be evaluated" not in caplog.text


async def test_a_deleted_filter_column_stops_the_rule_without_rows(rig):
    """Decision A2: a filter column that no longer exists on the board stops the rule (like a zone problem): no row,
    the watermark stays, and the screen shows the problem (phase B)."""
    await rig.card("Card", prazo=DUE)
    automation = await rig.schedule(rule(columns=["gone_column"]))

    await rig.tick(NINE + 1)

    assert await rig.runs(automation["id"]) == []
    assert (await rig.automation_row(automation["id"]))["schedule_checked_at"] == START


async def test_a_failing_listing_of_the_cards_skips_only_before_due(rig):
    await rig.card("Card", prazo=DUE)
    due = await rig.schedule(rule())
    daily = await rig.schedule({"kind": "daily", "at": "09:00"})

    async def broken():
        raise RuntimeError("database is locked")

    rig.deps.list_due_cards = broken
    await rig.tick(NINE + 1)

    assert await rig.runs(due["id"]) == []
    assert (await rig.automation_row(due["id"]))["schedule_checked_at"] == START
    assert len(await rig.runs(daily["id"])) == 1


# -- QA-C1: only an occurrence that was armed fires -------------------------------------------------------------------


async def test_an_armed_occurrence_whose_write_failed_fires_on_the_next_pass(rig, monkeypatch):
    """The memory of the armed occurrences keeps one the pass failed to write (C56): the next pass tries it again."""
    card = await rig.card("Card", prazo=DUE)
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)  # armed: its fire (09:00) is ahead
    original = rig.store.apply_schedule_pass
    failures = []

    async def failing_once(*args, **kwargs):
        if not failures:
            failures.append(1)
            raise RuntimeError("database is locked")
        return await original(*args, **kwargs)

    monkeypatch.setattr(rig.store, "apply_schedule_pass", failing_once)
    await queue_without_opening(rig, NINE + 1)
    assert failures and await rig.runs(automation["id"]) == []

    await queue_without_opening(rig, NINE + 16)

    assert [run["card_id"] for run in await time_runs(rig, automation["id"])] == [card]


async def test_armed_before_a_shutdown_still_fires_after_the_boot(rig):
    """The first pass of a new process has no memory: what lies after the watermark was armed before the shutdown
    (the cards cannot change while the server is down), so the missed occurrence fires (CA20)."""
    card = await rig.card("Card", prazo=DUE)
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)

    rig.clock.now = NINE + 2 * HOUR
    await rig.reboot()
    await rig.tick()

    runs = await time_runs(rig, automation["id"])
    assert [(run["card_id"], run["trigger_detail"]["missed"]) for run in runs] == [(card, True)]


async def test_a_card_back_in_the_filter_after_its_fire_instant_does_not_fire(rig):
    """The same rule for a card that returns to a filter column (or leaves "done") after its fire: never armed."""
    card = await rig.card("Card", status="em_revisao", prazo=DUE)
    automation = await rig.schedule(rule(columns=["a_fazer"]))
    await rig.tick(START + 60)

    rig.clock.now = NINE + 30 * 60
    await rig.move(card, "a_fazer")
    await rig.tick()

    assert await rig.runs(automation["id"]) == []


async def test_a_suspend_gap_still_fires_an_armed_occurrence_as_missed(rig):
    card = await rig.card("Card", prazo=DUE)
    automation = await rig.schedule(rule())
    await rig.tick(NINE - 60)

    await rig.tick(NINE + 3 * HOUR)  # no pass for three hours (a suspended machine), the same process

    runs = await time_runs(rig, automation["id"])
    assert [(run["card_id"], run["trigger_detail"]["missed"]) for run in runs] == [(card, True)]


# -- RNF04 and the measure --------------------------------------------------------------------------------------------


async def test_scheduler_logs_carry_no_card_text(rig, caplog):
    marker = "UNIQUE-MARKER-7f3a"
    for n in range(3):
        await rig.card(f"{marker} title {n}", prazo=DUE)
    await rig.card(f"{marker} pending", prazo="2027-01-17")
    automation = await rig.schedule(rule())

    with caplog.at_level(logging.DEBUG):
        await rig.tick(START + 60)
        await rig.tick(NINE + 1)
        await rig.finish_all()

    assert len(await rig.runs(automation["id"])) == 3
    # The app's own log lines (aiosqlite's DEBUG lines echo SQL parameters and are not the app's log).
    ours = "\n".join(record.getMessage() for record in caplog.records if record.name.startswith("app."))
    assert "time pass at" in ours and marker not in ours


async def test_pass_of_30_before_due_cards_measured(rig, capsys):
    for n in range(30):
        await rig.card(f"Card {n}", prazo=DUE)
    automation = await rig.schedule(rule())
    await rig.tick(START + 60)

    rig.clock.now = NINE + 1
    began = time.perf_counter()
    await rig.triggers.run_pass(rig.clock())
    elapsed = time.perf_counter() - began

    with capsys.disabled():
        print(f"\n[measure] run_pass of 30 before_due cards: {elapsed:.3f} s")
    assert len(await rig.runs(automation["id"])) == 20 and len(await rig.store.pending_of(automation["id"])) == 10
    assert elapsed < 5.0
