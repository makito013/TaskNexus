"""The pure decisions of the scheduler (contract C16): what is missed, what an occurrence that came due becomes, and
which card changes wake the scheduler (contingency C68)."""
from __future__ import annotations

import pytest

from app.automation.models import EVENT_QUEUE_MAX, SCHEDULE_PENDING_MAX
from app.automation.scheduler import ADMIT, DISCARD, PENDING, classify, is_missed, wakes_scheduler
from app.card_events import CardChange

NOW = 1_800_000_000.0
HOUR = 3600.0


def verdict(**overrides) -> str:
    values = dict(
        occurrence_at=NOW - 1, now=NOW, missed=False, skip_missed=False, has_card=False, overlap=False,
        pair_active=False, backlog=0, pending_count=0,
    )
    values.update(overrides)
    return classify(**values)


# -- missed ------------------------------------------------------------------------------------------------------


def test_on_time_occurrence_is_queued_not_missed():
    """The normal fire: the previous pass ended 15 s ago and the occurrence came due after it."""
    missed = is_missed(NOW - 0.4, NOW, first_pass_at=NOW - 600, last_pass_end=NOW - 15)

    assert missed is False
    assert verdict(occurrence_at=NOW - 0.4, missed=missed, skip_missed=True) == ADMIT


def test_occurrence_before_first_pass_is_missed():
    """Due before the first pass of this process: the server was down."""
    assert is_missed(NOW - 10, NOW, first_pass_at=NOW, last_pass_end=None) is True
    assert is_missed(NOW, NOW, first_pass_at=NOW, last_pass_end=None) is True  # due exactly at the first pass
    assert is_missed(NOW + 1, NOW + 1, first_pass_at=NOW, last_pass_end=NOW) is False


def test_gap_over_120s_between_passes_marks_missed():
    """A gap longer than 120 s between the end of a pass and the next one (a suspend, a clock jump): what came due
    inside it is missed; what came due before the previous pass ended is not."""
    assert is_missed(NOW - 30, NOW, first_pass_at=NOW - 9000, last_pass_end=NOW - 121) is True
    assert is_missed(NOW - 200, NOW, first_pass_at=NOW - 9000, last_pass_end=NOW - 121) is False
    assert is_missed(NOW - 30, NOW, first_pass_at=NOW - 9000, last_pass_end=NOW - 120) is False  # exactly 120 s


def test_slow_pass_does_not_create_missed():
    """The gap counts from the END of the previous pass: a pass that took 90 s, followed by the 15 s tick, is no gap."""
    pass_started, pass_ended = NOW - 105, NOW - 15
    assert is_missed(NOW - 50, NOW, first_pass_at=pass_started - 9000, last_pass_end=pass_ended) is False


def test_late_over_24h_is_schedule_missed():
    assert verdict(occurrence_at=NOW - 24 * HOUR - 1) == "schedule_missed"
    assert verdict(occurrence_at=NOW - 24 * HOUR) == ADMIT  # exactly 24 h still fires
    # Above 24 h nothing else matters: not the overlap, not the queue.
    assert verdict(occurrence_at=NOW - 25 * HOUR, overlap=True, backlog=EVENT_QUEUE_MAX) == "schedule_missed"


def test_skip_missed_only_affects_missed():
    """CA18: "skip missed" skips a missed occurrence; an on-time one fires whatever the option."""
    assert verdict(missed=True, skip_missed=True) == "schedule_skipped_missed"
    assert verdict(missed=True, skip_missed=False) == ADMIT
    assert verdict(missed=False, skip_missed=True) == ADMIT


def test_pending_is_never_reclassified_as_missed():
    """A pending occurrence is admitted later with `missed=False` by the pass (it was decided when it came due); the
    classification of that call never turns it into a skip, even with "skip missed" on."""
    assert verdict(occurrence_at=NOW - 6 * HOUR, missed=False, skip_missed=True, has_card=True) == ADMIT


# -- the rest of the order ---------------------------------------------------------------------------------------


def test_overlap_skips_only_a_rule_without_a_card():
    assert verdict(overlap=True) == "previous_run_active"
    assert verdict(overlap=True, has_card=True) == ADMIT  # a card run has its pair rule instead


def test_active_pair_discards_a_card_occurrence():
    assert verdict(has_card=True, pair_active=True) == DISCARD
    assert verdict(has_card=True, pair_active=True, backlog=EVENT_QUEUE_MAX) == DISCARD


def test_full_queue_skips_without_card_and_parks_a_card_occurrence():
    assert verdict(backlog=EVENT_QUEUE_MAX) == "queue_full"
    assert verdict(backlog=EVENT_QUEUE_MAX - 1) == ADMIT
    assert verdict(has_card=True, backlog=EVENT_QUEUE_MAX) == PENDING
    assert verdict(has_card=True, backlog=EVENT_QUEUE_MAX, pending_count=SCHEDULE_PENDING_MAX - 1) == PENDING
    assert verdict(has_card=True, backlog=EVENT_QUEUE_MAX, pending_count=SCHEDULE_PENDING_MAX) == "queue_full"


# -- which card changes wake the scheduler (C68) ------------------------------------------------------------------


def change(kind, *, parent_id=None, changed_fields=()) -> CardChange:
    return CardChange(
        kind=kind, card_id=7, parent_id=parent_id, before=None, after=None, from_column=None, to_column=None,
        changed_fields=tuple(changed_fields), actor="bruno", cause_run_id=None,
    )


@pytest.mark.parametrize(("card_change", "wakes"), [
    (change("created"), True),
    (change("deleted"), True),
    (change("moved"), True),
    (change("field_changed", changed_fields=("prazo",)), True),
    (change("field_changed", changed_fields=("titulo", "projeto_id")), True),
    (change("field_changed", changed_fields=("titulo", "descricao")), False),
    (change("field_changed", changed_fields=()), False),
    (change("created", parent_id=3), False),  # a subcard never has a time trigger
    (change("field_changed", parent_id=3, changed_fields=("prazo",)), False),
])
def test_card_listener_wakes_runner_only_for_changes_that_move_a_due_fire(card_change, wakes):
    assert wakes_scheduler(card_change) is wakes
