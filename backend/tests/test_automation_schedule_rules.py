"""The pure rules of time triggers (task A3, contract C15, contingencies C61 and C67): daylight saving time in New
York and Lisbon (Sao Paulo as the control, it has none), one occurrence per local date, interval arithmetic, the
logical keys, the due-date rule and the named refusals of a bad config."""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from app.automation import schedule_rules as rules
from app.automation.errors import AutomationError

NY = ZoneInfo("America/New_York")
LISBON = ZoneInfo("Europe/Lisbon")
SAO_PAULO = ZoneInfo("America/Sao_Paulo")
AID = 7


def utc(*parts) -> float:
    return datetime(*parts, tzinfo=timezone.utc).timestamp()


def local(zone, *parts) -> float:
    return datetime(*parts, tzinfo=zone).timestamp()


def config(**raw) -> rules.ScheduleConfig:
    return rules.parse_config(raw)


def window(cfg, start, end, zone, *, anchor=None, limit=rules.SCHEDULE_OCCURRENCE_LIMIT):
    return rules.occurrences_in(cfg, automation_id=AID, start=start, end=end, zone=zone, interval_next=anchor,
                                limit=limit)


# --- daylight saving time -------------------------------------------------------------------------------------------

def test_gap_fires_at_transition_instant():
    at, dst = rules.wall_instant(date(2026, 3, 8), "02:30", NY)

    assert (at, dst) == (utc(2026, 3, 8, 7, 0), "gap")
    assert datetime.fromtimestamp(at, NY).strftime("%H:%M") == "03:00"


def test_day_after_gap_returns_to_wall_time():
    assert rules.wall_instant(date(2026, 3, 9), "02:30", NY) == (utc(2026, 3, 9, 6, 30), "normal")


def test_fold_fires_on_first_pass():
    assert rules.wall_instant(date(2026, 11, 1), "01:30", NY) == (utc(2026, 11, 1, 5, 30), "fold")


def test_lisbon_gap_and_fold():
    assert rules.wall_instant(date(2026, 3, 29), "01:30", LISBON) == (utc(2026, 3, 29, 1, 0), "gap")
    assert rules.wall_instant(date(2026, 10, 25), "01:30", LISBON) == (utc(2026, 10, 25, 0, 30), "fold")


def test_sao_paulo_has_no_dst():
    assert rules.wall_instant(date(2026, 11, 1), "00:30", SAO_PAULO) == (utc(2026, 11, 1, 3, 30), "normal")


@pytest.mark.parametrize(("zone", "hhmm"), [(NY, "02:30"), (NY, "01:30"), (LISBON, "01:30"), (LISBON, "00:30"),
                                            (SAO_PAULO, "09:00")])
def test_one_occurrence_per_local_date_across_a_year(zone, hhmm):
    occurrences, total = window(config(kind="daily", at=hhmm), local(zone, 2026, 1, 1), local(zone, 2027, 1, 1), zone)

    days = [occurrence.local.date() for occurrence in occurrences]
    assert total == len(occurrences) == 365
    assert len(set(days)) == 365 and days[0] == date(2026, 1, 1) and days[-1] == date(2026, 12, 31)
    assert all(occurrence.key == f"schedule:{AID}:t:{day.isoformat()}T{hhmm}"
               for occurrence, day in zip(occurrences, days))
    assert [o.at for o in occurrences] == sorted(o.at for o in occurrences)


def test_weekly_on_gap_and_fold_days():
    # 2026-03-08 and 2026-11-01 are Sundays (ISO 7).
    gap_rule = config(kind="weekly", weekdays=[7], at="02:30")
    fold_rule = config(kind="weekly", weekdays=[7], at="01:30")

    gap_day, gap_total = window(gap_rule, local(NY, 2026, 3, 8), local(NY, 2026, 3, 9), NY)
    fold_day, fold_total = window(fold_rule, local(NY, 2026, 11, 1), local(NY, 2026, 11, 2), NY)

    assert gap_total == 1 and (gap_day[0].at, gap_day[0].dst) == (utc(2026, 3, 8, 7, 0), "gap")
    assert fold_total == 1 and (fold_day[0].at, fold_day[0].dst) == (utc(2026, 11, 1, 5, 30), "fold")
    _, march_to_november = window(gap_rule, local(NY, 2026, 3, 1), local(NY, 2026, 11, 30), NY)
    assert march_to_november == 40  # every Sunday from Mar 1 to Nov 29, the gap and fold days included once


def test_once_on_nonexistent_hour_fires_once():
    rule = config(kind="once", date="2026-03-08", at="02:30")

    occurrences, total = window(rule, local(NY, 2026, 3, 7), local(NY, 2026, 3, 10), NY)

    assert total == 1 and occurrences[0].at == utc(2026, 3, 8, 7, 0) and occurrences[0].dst == "gap"
    assert rules.next_occurrence(rule, automation_id=AID, after=utc(2026, 3, 8, 7, 0), zone=NY,
                                 interval_next=None) is None


def test_interval_60_crosses_gap_in_real_minutes():
    rule = config(kind="interval", every_minutes=60)
    anchor = utc(2026, 3, 8, 3, 0)  # 22:00 EST, the evening before the gap

    occurrences, total = window(rule, anchor - 1, anchor + 10 * 3600, NY, anchor=anchor)

    assert total == 11
    assert {b.at - a.at for a, b in zip(occurrences, occurrences[1:])} == {3600.0}
    assert [o.local.hour for o in occurrences][3:6] == [1, 3, 4]  # 02:00 does not exist that night


def test_interval_counts_swallowed_by_arithmetic():
    rule = config(kind="interval", every_minutes=15)
    start = utc(2026, 1, 1)
    anchor = start + 900

    occurrences, total = window(rule, start, start + 10 * 3600, None, anchor=anchor)
    latest, same_total = window(rule, start, start + 10 * 3600, None, anchor=anchor, limit=3)
    _, decade = window(config(kind="interval", every_minutes=10), start, start + 3650 * 86400, None,
                       anchor=start + 600)

    assert total == same_total == 40 and len(occurrences) == 40
    assert [o.at for o in latest] == [start + 34200, start + 35100, start + 36000]  # the most recent ones
    assert decade == 525_600  # ten years of a 10-minute interval, counted, not listed


def test_interval_window_excludes_start_and_includes_end():
    rule = config(kind="interval", every_minutes=10)
    anchor = utc(2026, 1, 1)

    occurrences, total = window(rule, anchor, anchor + 1200, None, anchor=anchor)

    assert total == 2 and [o.at for o in occurrences] == [anchor + 600, anchor + 1200]
    assert occurrences[0].key == f"schedule:{AID}:i:{int(anchor + 600)}"


def test_daily_limit_of_2000_reports_total():
    rule = config(kind="daily", at="09:00")
    start, end = local(NY, 2020, 1, 1), local(NY, 2026, 12, 1)

    occurrences, total = window(rule, start, end, NY)

    expected = (date(2026, 11, 30) - date(2020, 1, 1)).days + 1
    assert total == expected and len(occurrences) == 2000
    assert occurrences[-1].key == f"schedule:{AID}:t:2026-11-30T09:00"  # the latest is always kept
    assert occurrences[0].key == f"schedule:{AID}:t:{(date(2026, 11, 30) - timedelta(days=1999)).isoformat()}T09:00"
    _, after_first_fire = window(rule, local(NY, 2020, 1, 1, 10, 0), end, NY)
    assert after_first_fire == expected - 1  # the first local date fired before the window opened


def test_weekly_limit_reports_total():
    rule = config(kind="weekly", weekdays=[1, 3, 5], at="09:00")
    start, end = local(NY, 2026, 1, 1), local(NY, 2026, 12, 31, 23)

    occurrences, total = window(rule, start, end, NY, limit=10)

    full, full_total = window(rule, start, end, NY)
    assert total == full_total == len(full) == 156  # 52 weeks of Mon/Wed/Fri in 2026
    assert [o.key for o in occurrences] == [o.key for o in full[-10:]]


def test_next_occurrence_daily_and_weekly():
    daily = config(kind="daily", at="09:00")
    weekly = config(kind="weekly", weekdays=[1], at="09:00")  # Mondays
    after = local(SAO_PAULO, 2026, 12, 13, 10, 0)  # a Sunday, after 09:00

    nxt = rules.next_occurrence(daily, automation_id=AID, after=after, zone=SAO_PAULO, interval_next=None)
    nxt_week = rules.next_occurrence(weekly, automation_id=AID, after=after, zone=SAO_PAULO, interval_next=None)

    assert nxt.at == local(SAO_PAULO, 2026, 12, 14, 9, 0) and nxt.key == f"schedule:{AID}:t:2026-12-14T09:00"
    assert nxt.local.isoformat() == "2026-12-14T09:00:00-03:00"
    assert nxt_week.at == local(SAO_PAULO, 2026, 12, 14, 9, 0)


def test_next_occurrence_of_interval_follows_the_anchor():
    rule = config(kind="interval", every_minutes=30)
    anchor = utc(2026, 1, 1)

    assert rules.next_occurrence(rule, automation_id=AID, after=anchor - 5, zone=None, interval_next=anchor).at == anchor
    assert rules.next_occurrence(rule, automation_id=AID, after=anchor, zone=None,
                                 interval_next=anchor).at == anchor + 1800
    assert rules.next_occurrence(rule, automation_id=AID, after=anchor, zone=None, interval_next=None) is None


# --- before_due -----------------------------------------------------------------------------------------------------

def test_before_due_on_gap_and_fold_days_and_local_date():
    gap = rules.due_occurrence(config(kind="before_due", days_before=2, at="02:30"), automation_id=AID,
                               card={"id": 5, "prazo": "2026-03-10"}, zone=NY)
    fold = rules.due_occurrence(config(kind="before_due", days_before=0, at="01:30"), automation_id=AID,
                                card={"id": 5, "prazo": "2026-11-01"}, zone=NY)
    late_evening = rules.due_occurrence(config(kind="before_due", days_before=0, at="23:30"), automation_id=AID,
                                        card={"id": 5, "prazo": "2026-12-14"}, zone=SAO_PAULO)

    assert (gap.at, gap.dst) == (utc(2026, 3, 8, 7, 0), "gap")
    assert (fold.at, fold.dst) == (utc(2026, 11, 1, 5, 30), "fold")
    assert late_evening.at == utc(2026, 12, 15, 2, 30) and late_evening.local.date() == date(2026, 12, 14)


def test_before_due_default_at_is_0900():
    occurrence = rules.due_occurrence(config(kind="before_due", days_before=1), automation_id=AID,
                                      card={"id": 132, "prazo": "2026-12-15"}, zone=SAO_PAULO)

    assert occurrence.at == local(SAO_PAULO, 2026, 12, 14, 9, 0)
    assert occurrence.key == f"schedule:{AID}:c132:2026-12-15"


def test_before_due_invalid_due_date_or_no_zone_is_none():
    rule = config(kind="before_due", days_before=365)

    assert rules.due_occurrence(rule, automation_id=AID, card={"id": 1, "prazo": "2026-02-30"}, zone=NY) is None
    assert rules.due_occurrence(rule, automation_id=AID, card={"id": 1, "prazo": "2026-12-15"}, zone=None) is None
    assert rules.due_occurrence(rule, automation_id=AID, card={"id": 1, "prazo": "0001-01-01"}, zone=NY) is None


@pytest.mark.parametrize("raw", ["2026-13-45", "2026-2-3", " 2026-02-03", "2026-02-03 ", "2026-02-03\n", "", None,
                                 "2026-02-30", "٢٠٢٦-٠٢-٠٣", "20260203",
                                 "2026-02-03T00:00"])
def test_parse_due_date_rejects_malformed(raw):
    assert rules.parse_due_date(raw) is None


def test_parse_due_date_accepts_a_real_date():
    assert rules.parse_due_date("2028-02-29") == date(2028, 2, 29)


def test_before_due_candidates_filters_scope_done_and_columns():
    cards = [
        {"id": 1, "projeto_id": "ws/a", "status": "doing", "prazo": "2026-12-20"},
        {"id": 2, "projeto_id": "ws/b", "status": "doing", "prazo": "2026-12-20"},  # other workspace
        {"id": 3, "projeto_id": "ws/a", "status": "done", "prazo": "2026-12-20"},  # done column
        {"id": 4, "projeto_id": "ws/a", "status": "backlog", "prazo": "2026-12-20"},  # outside the filter
        {"id": 5, "projeto_id": "ws/a", "status": "review", "prazo": "20/12/2026"},  # watched, bad due date
        {"id": 6, "projeto_id": "ws/b", "status": "doing", "prazo": "bad"},  # bad, but not watched anyway
    ]
    def same_scope(project, folder):
        return project == folder

    filtered = rules.before_due_candidates(cards, config(kind="before_due", days_before=1, columns=["doing", "review"]),
                                           "ws/a", same_scope, "done")
    unfiltered = rules.before_due_candidates(cards, config(kind="before_due", days_before=1), "ws/a", same_scope, "done")

    assert [card["id"] for card in filtered.cards] == [1] and filtered.invalid_due_dates == 1
    assert [card["id"] for card in unfiltered.cards] == [1, 4] and unfiltered.invalid_due_dates == 1


# --- keys -----------------------------------------------------------------------------------------------------------

def test_keys_follow_contract_c15():
    gap_day = rules.next_occurrence(config(kind="daily", at="02:30"), automation_id=AID,
                                    after=local(NY, 2026, 3, 8, 0, 0), zone=NY, interval_next=None)

    assert gap_day.key == f"schedule:{AID}:t:2026-03-08T02:30"  # the rule's time, not the 03:00 it fired at
    assert rules.interval_key(AID, 1765969200.7) == f"schedule:{AID}:i:1765969200"
    assert rules.due_key(AID, 132, date(2026, 12, 14)) == f"schedule:{AID}:c132:2026-12-14"


def test_wall_key_is_independent_of_zone():
    rule = config(kind="daily", at="09:00")

    in_sao_paulo = rules.next_occurrence(rule, automation_id=AID, after=local(SAO_PAULO, 2026, 12, 14, 0, 0),
                                         zone=SAO_PAULO, interval_next=None)
    in_new_york = rules.next_occurrence(rule, automation_id=AID, after=local(NY, 2026, 12, 14, 0, 0), zone=NY,
                                        interval_next=None)

    assert in_sao_paulo.key == in_new_york.key == f"schedule:{AID}:t:2026-12-14T09:00"
    assert in_sao_paulo.at != in_new_york.at


# --- validation -----------------------------------------------------------------------------------------------------

@pytest.mark.parametrize(("raw", "code", "field"), [
    ({"kind": "daily", "at": "25:00"}, "schedule_time_invalid", "at"),
    ({"kind": "daily", "at": "9:00"}, "schedule_time_invalid", "at"),
    ({"kind": "daily", "at": "09:00\n"}, "schedule_time_invalid", "at"),
    ({"kind": "daily", "at": "٠٩:٠٠"}, "schedule_time_invalid", "at"),
    ({"kind": "daily", "at": 9}, "schedule_time_invalid", "at"),
    ({"kind": "once", "date": "2026-02-30", "at": "09:00"}, "schedule_time_invalid", "date"),
    ({"kind": "once", "date": "2026-2-3", "at": "09:00"}, "schedule_time_invalid", "date"),
    ({"kind": "once", "date": "1969-12-31", "at": "09:00"}, "schedule_time_invalid", "date"),
    ({"kind": "once", "date": "1970-12-31", "at": "09:00"}, "schedule_time_invalid", "date"),
    ({"kind": "once", "date": "0001-01-01", "at": "09:00"}, "schedule_time_invalid", "date"),
    ({"kind": "once", "date": "3000-01-01", "at": "09:00"}, "schedule_time_invalid", "date"),
    ({"kind": "once", "date": "9999-12-31", "at": "09:00"}, "schedule_time_invalid", "date"),
    ({"kind": "weekly", "weekdays": [], "at": "09:00"}, "schedule_invalid", "weekdays"),
    ({"kind": "weekly", "weekdays": [1, 1], "at": "09:00"}, "schedule_invalid", "weekdays"),
    ({"kind": "weekly", "weekdays": [0], "at": "09:00"}, "schedule_invalid", "weekdays"),
    ({"kind": "weekly", "weekdays": [8], "at": "09:00"}, "schedule_invalid", "weekdays"),
    ({"kind": "weekly", "weekdays": [1, 2, 3, 4, 5, 6, 7, 1], "at": "09:00"}, "schedule_invalid", "weekdays"),
    ({"kind": "weekly", "weekdays": [True, 2], "at": "09:00"}, "schedule_invalid", "weekdays"),
    ({"kind": "interval", "every_minutes": 9}, "schedule_interval_too_short", "every_minutes"),
    ({"kind": "interval", "every_minutes": 10081}, "schedule_invalid", "every_minutes"),
    ({"kind": "interval", "every_minutes": "30"}, "schedule_invalid", "every_minutes"),
    ({"kind": "interval", "every_minutes": True}, "schedule_invalid", "every_minutes"),
    ({"kind": "interval", "every_minutes": 30.0}, "schedule_invalid", "every_minutes"),
    ({"kind": "interval", "every_minutes": 30, "skip_missed": "yes"}, "schedule_invalid", "skip_missed"),
    ({"kind": "before_due", "days_before": -1}, "schedule_invalid", "days_before"),
    ({"kind": "before_due", "days_before": 366}, "schedule_invalid", "days_before"),
    ({"kind": "before_due", "days_before": 1, "columns": [""]}, "schedule_invalid", "columns"),
    ({"kind": "before_due", "days_before": 1, "columns": ["x" * 81]}, "schedule_invalid", "columns"),
    ({"kind": "before_due", "days_before": 1, "columns": [f"c{i}" for i in range(51)]}, "schedule_invalid", "columns"),
    ({"kind": "daily", "at": "09:00", "every_minutes": 30}, "schedule_invalid", "every_minutes"),
    ({"kind": "interval", "every_minutes": 30, "at": "09:00"}, "schedule_invalid", "at"),
    ({"kind": "once", "at": "09:00"}, "schedule_invalid", "date"),
    ({"kind": "daily"}, "schedule_invalid", "at"),
    ({"kind": "weekly", "at": "09:00"}, "schedule_invalid", "weekdays"),
    ({"kind": "before_due"}, "schedule_invalid", "days_before"),
    ({"kind": "hourly"}, "schedule_invalid", "kind"),
    ({"kind": 3}, "schedule_invalid", "kind"),
    ({"at": "09:00"}, "schedule_invalid", "kind"),
    ({"kind": "daily", "at": "09:00", "color": "red"}, "schedule_invalid", "color"),
])
def test_validate_config_codes_and_fields(raw, code, field):
    with pytest.raises(AutomationError) as caught:
        rules.parse_config(raw)

    assert (caught.value.code, caught.value.field) == (code, f"trigger_config.{field}")
    assert caught.value.status == 422


@pytest.mark.parametrize("raw", [None, [], "daily", 3])
def test_a_config_that_is_not_an_object_is_refused(raw):
    with pytest.raises(AutomationError) as caught:
        rules.parse_config(raw)

    assert (caught.value.code, caught.value.field) == ("schedule_invalid", "trigger_config")


@pytest.mark.parametrize("raw", [
    {"kind": "once", "date": "2026-12-25", "at": "09:00"},
    {"kind": "interval", "every_minutes": 10},
    {"kind": "interval", "every_minutes": 10080, "skip_missed": True},
    {"kind": "daily", "at": "00:00"},
    {"kind": "weekly", "weekdays": [1, 3, 5], "at": "23:59"},
    {"kind": "before_due", "days_before": 0},
    {"kind": "before_due", "days_before": 365, "at": "09:00", "columns": ["doing", "review"], "skip_missed": True},
])
def test_valid_configs_of_every_kind(raw):
    assert rules.parse_config(raw).kind == raw["kind"]


@pytest.mark.parametrize("day", ["1971-01-01", "2999-12-31"])
@pytest.mark.parametrize("zone", [NY, SAO_PAULO, ZoneInfo("Asia/Tokyo"), ZoneInfo("Pacific/Kiritimati")])
def test_once_at_the_edges_of_the_accepted_years_never_raises(day, zone):
    rule = config(kind="once", date=day, at="23:59")

    occurrence = rules.next_occurrence(rule, automation_id=AID, after=0.0, zone=zone, interval_next=None)
    _, total = window(rule, 0.0, 40_000_000_000.0, zone)

    assert occurrence is not None and total == 1


def test_no_zone_means_wall_kinds_return_none_and_interval_works():
    start = utc(2026, 1, 1)
    for raw in ({"kind": "daily", "at": "09:00"}, {"kind": "weekly", "weekdays": [1], "at": "09:00"},
                {"kind": "once", "date": "2026-01-02", "at": "09:00"}):
        rule = config(**raw)
        assert rules.next_occurrence(rule, automation_id=AID, after=start, zone=None, interval_next=None) is None
        assert window(rule, start, start + 10 * 86400, None) == ([], 0)
    assert rules.due_occurrence(config(kind="before_due", days_before=1), automation_id=AID,
                                card={"id": 1, "prazo": "2026-01-05"}, zone=None) is None

    interval = config(kind="interval", every_minutes=60)
    occurrences, total = window(interval, start, start + 3 * 3600, None, anchor=start + 3600)
    assert total == 3
    # C67: without a zone the local time is the naive system time, never None (it is `trigger.date`).
    assert occurrences[0].local == datetime.fromtimestamp(start + 3600) and occurrences[0].local.tzinfo is None


def test_empty_or_reversed_window_is_empty():
    rule = config(kind="daily", at="09:00")

    assert window(rule, utc(2026, 1, 2), utc(2026, 1, 1), NY) == ([], 0)
    assert window(rule, utc(2026, 1, 2), utc(2026, 1, 2), NY) == ([], 0)


# --- carry-over of the phase A review (phase B) ----------------------------------------------------------------------

@pytest.mark.parametrize("anchor", [1e18, 1e300, float("nan"), float("inf"), float("-inf")])
def test_a_corrupted_interval_anchor_gives_no_occurrence_instead_of_raising(anchor):
    rule = config(kind="interval", every_minutes=10)

    assert rules.next_occurrence(rule, automation_id=AID, after=1e6, zone=NY, interval_next=anchor) is None
    assert window(rule, 1e6, 2e6, NY, anchor=anchor) == ([], 0)


@pytest.mark.parametrize(("prazo", "days_before"), [("9999-12-31", 0), ("3000-01-01", 0), ("1970-12-31", 0), ("1971-01-05", 10)])
def test_a_due_date_without_an_instant_is_counted_invalid_and_never_fires(prazo, days_before):
    rule = config(kind="before_due", days_before=days_before)
    card = {"id": 1, "prazo": prazo, "projeto_id": "p", "status": "doing"}

    found = rules.before_due_candidates([card], rule, "p", lambda a, b: a == b, None)

    assert (found.cards, found.invalid_due_dates) == ([], 1)
    assert rules.due_occurrence(rule, automation_id=AID, card=card, zone=NY) is None


def test_the_edges_of_the_instant_range_are_watched_and_fire():
    rule = config(kind="before_due", days_before=0)
    cards = [{"id": i, "prazo": prazo, "projeto_id": "p", "status": "doing"} for i, prazo in enumerate(("1971-01-01", "2999-12-31"))]

    found = rules.before_due_candidates(cards, rule, "p", lambda a, b: a == b, None)

    assert len(found.cards) == 2 and found.invalid_due_dates == 0
    assert all(rules.due_occurrence(rule, automation_id=AID, card=card, zone=NY) for card in cards)


def test_a_card_without_a_project_is_never_in_scope():
    rule = config(kind="before_due", days_before=0)
    cards = [{"id": 1, "prazo": "2026-12-20", "status": "doing"}, {"id": 2, "prazo": "2026-12-20", "projeto_id": None, "status": "doing"}]

    found = rules.before_due_candidates(cards, rule, "p", lambda a, b: True, None)

    assert (found.cards, found.invalid_due_dates) == ([], 0)


@pytest.mark.parametrize("key", ["k" * 41, "bad key", "a\nb", "ção"])
def test_an_unknown_key_that_is_not_a_short_plain_name_is_not_echoed(key):
    with pytest.raises(AutomationError) as caught:
        rules.parse_config({"kind": "daily", "at": "09:00", key: 1})

    assert (caught.value.code, caught.value.field) == ("schedule_invalid", "trigger_config")
