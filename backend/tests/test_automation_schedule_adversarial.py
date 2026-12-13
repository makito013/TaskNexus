"""Adversarial QA of phase 3 / phase A (clock, time zone and pure schedule rules): the corners the unit tests of the
Dev do not reach. Daylight saving time in New York and in Australia/Lord_Howe (a 30 minute shift), `weekly` and
`interval` across the shift, `before_due` limits and malformed due dates, a change of zone, the strict validation of
the config and of the zone name (C61/C62), the missing tz database, and the weakness of the static clock guard.

A confirmed bug is an `xfail(strict=True)` with its reason: it turns into a failure the day somebody fixes it, so the
marker gets removed with the fix."""
from __future__ import annotations

import ast
import random
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import pytest

from app.automation import schedule_rules as rules
from app.automation.clock import AutomationClock, detect_system_zone
from app.automation.errors import AutomationError

NY = ZoneInfo("America/New_York")
LORD_HOWE = ZoneInfo("Australia/Lord_Howe")
LISBON = ZoneInfo("Europe/Lisbon")
SAO_PAULO = ZoneInfo("America/Sao_Paulo")
TOKYO = ZoneInfo("Asia/Tokyo")
AID = 11
BACKEND = Path(__file__).resolve().parents[1]


def utc(*parts) -> float:
    return datetime(*parts, tzinfo=timezone.utc).timestamp()


def cfg(**raw) -> rules.ScheduleConfig:
    return rules.parse_config(raw)


def wall_of(at: float, zone) -> datetime:
    return datetime.fromtimestamp(at, zone).replace(tzinfo=None)


def refusal(raw) -> AutomationError:
    with pytest.raises(AutomationError) as caught:
        rules.parse_config(raw)
    return caught.value


# --- daylight saving time: the 30 minute shift of Lord Howe ------------------------------------------------------------

@pytest.mark.parametrize("hhmm", ["02:00", "02:01", "02:15", "02:29"])
def test_lord_howe_gap_fires_at_the_transition_instant(hhmm):
    # 2026-10-04 02:00 +10:30 jumps to 02:30 +11:00: the hours 02:00-02:29 do not exist.
    at, dst = rules.wall_instant(date(2026, 10, 4), hhmm, LORD_HOWE)

    assert (at, dst) == (utc(2026, 10, 3, 15, 30), "gap")
    assert wall_of(at, LORD_HOWE) == datetime(2026, 10, 4, 2, 30)


def test_lord_howe_hour_right_after_the_gap_is_normal_and_shares_the_instant():
    at, dst = rules.wall_instant(date(2026, 10, 4), "02:30", LORD_HOWE)

    assert (at, dst) == (utc(2026, 10, 3, 15, 30), "normal")
    assert rules.wall_instant(date(2026, 10, 4), "01:59", LORD_HOWE)[1] == "normal"


@pytest.mark.parametrize("hhmm", ["01:30", "01:45", "01:59"])
def test_lord_howe_fold_fires_on_the_first_pass(hhmm):
    # 2026-04-05 02:00 +11:00 falls back to 01:30 +10:30: 01:30-01:59 happens twice.
    at, dst = rules.wall_instant(date(2026, 4, 5), hhmm, LORD_HOWE)

    hours, minutes = map(int, hhmm.split(":"))
    assert dst == "fold"
    assert at == utc(2026, 4, 5, hours, minutes) - 11 * 3600  # first pass: +11:00
    assert datetime.fromtimestamp(at, LORD_HOWE).utcoffset() == timedelta(hours=11)


def test_lord_howe_two_oclock_after_the_fold_is_normal_and_unique():
    assert rules.wall_instant(date(2026, 4, 5), "02:00", LORD_HOWE) == (utc(2026, 4, 4, 15, 30), "normal")
    assert rules.wall_instant(date(2026, 4, 5), "01:29", LORD_HOWE)[1] == "normal"


def _offset_change_days(zone, year=2026) -> set[date]:
    """Local dates around every change of the UTC offset of the zone in the year (found by scanning hourly)."""
    days, previous = set(), None
    at = utc(year, 1, 1) - 86400
    end = utc(year + 1, 1, 1) + 86400
    while at < end:
        offset = datetime.fromtimestamp(at, zone).utcoffset()
        if previous is not None and offset != previous:
            day = datetime.fromtimestamp(at, zone).date()
            days.update({day - timedelta(days=1), day, day + timedelta(days=1)})
        previous = offset
        at += 3600
    return days


WEIRD_ZONES = [
    "America/New_York", "Europe/Lisbon", "Australia/Lord_Howe", "America/Havana", "Asia/Beirut", "America/Santiago",
    "America/Asuncion", "Asia/Tehran", "Asia/Kathmandu", "Antarctica/Troll", "Pacific/Norfolk", "Pacific/Chatham",
    "Pacific/Apia", "Pacific/Kiritimati", "Africa/Casablanca", "Asia/Gaza", "Africa/Cairo", "Asia/Amman",
    "America/St_Johns", "America/Nuuk", "America/Scoresbysund", "Australia/Eucla", "Africa/Cairo", "Europe/Dublin",
    "Australia/Sydney", "Africa/Windhoek", "America/Sao_Paulo", "America/Mexico_City",
]


@pytest.mark.parametrize("name", sorted(set(WEIRD_ZONES)))
def test_every_minute_of_the_days_around_a_shift_fires_at_the_first_instant_not_before_it(name):
    """The universal rule of `wall_instant` (ADR-AUT-20): the result is the first instant whose local wall time is not
    before the requested one, for every minute of the days around each offset change of the zone."""
    zone = ZoneInfo(name)
    days = _offset_change_days(zone)
    for day in sorted(days):
        previous_at = None
        for minute in range(1440):
            hhmm = f"{minute // 60:02d}:{minute % 60:02d}"
            at, dst = rules.wall_instant(day, hhmm, zone)
            wall = datetime.combine(day, datetime.min.time()) + timedelta(minutes=minute)
            assert wall_of(at, zone) >= wall, (name, day, hhmm)
            assert wall_of(at - 1, zone) < wall, (name, day, hhmm, dst)
            if dst == "normal":
                assert wall_of(at, zone) == wall, (name, day, hhmm)
            if previous_at is not None:
                assert at >= previous_at, (name, day, hhmm)
            previous_at = at


def test_wall_kinds_walk_the_whole_year_without_repeating_or_skipping_a_date():
    """A chain of `next_occurrence` over 2026: exactly one occurrence per local date, strictly increasing, in the
    four zones that matter, at hours that fall in a gap, in a fold and in neither."""
    for zone, hhmm in [(NY, "01:30"), (NY, "02:30"), (LORD_HOWE, "02:15"), (LORD_HOWE, "01:45"), (LISBON, "01:30")]:
        daily = cfg(kind="daily", at=hhmm)
        after = datetime(2025, 12, 31, 12, tzinfo=zone).timestamp()
        end = datetime(2027, 1, 1, tzinfo=zone).timestamp()
        seen, keys = [], set()
        while True:
            occurrence = rules.next_occurrence(daily, automation_id=AID, after=after, zone=zone, interval_next=None)
            if occurrence.at > end:
                break
            assert occurrence.at > after
            assert occurrence.key not in keys, (zone, hhmm, occurrence.key)
            keys.add(occurrence.key)
            seen.append(occurrence)
            after = occurrence.at
        assert len(seen) == 365, (zone, hhmm, len(seen))


def test_next_occurrence_after_the_second_pass_of_a_fold_goes_to_the_next_day():
    daily = cfg(kind="daily", at="01:30")
    first_pass = utc(2026, 11, 1, 5, 30)
    second_pass = first_pass + 3600

    nxt = rules.next_occurrence(daily, automation_id=AID, after=second_pass, zone=NY, interval_next=None)
    same = rules.next_occurrence(daily, automation_id=AID, after=first_pass, zone=NY, interval_next=None)

    assert nxt.at == utc(2026, 11, 2, 6, 30) == same.at


def test_next_occurrence_just_before_and_at_a_gap_instant():
    daily = cfg(kind="daily", at="02:30")
    transition = utc(2026, 3, 8, 7, 0)

    before = rules.next_occurrence(daily, automation_id=AID, after=transition - 1, zone=NY, interval_next=None)
    at = rules.next_occurrence(daily, automation_id=AID, after=transition, zone=NY, interval_next=None)

    assert (before.at, before.dst) == (transition, "gap")
    assert (at.at, at.dst) == (utc(2026, 3, 9, 6, 30), "normal")


def test_weekly_on_the_sundays_of_the_ny_shifts_fires_once_per_sunday():
    weekly = cfg(kind="weekly", weekdays=[7], at="02:30")
    start, end = utc(2026, 3, 1, 6), utc(2026, 3, 16, 12)

    found, total = rules.occurrences_in(weekly, automation_id=AID, start=start, end=end, zone=NY, interval_next=None)

    assert total == 3
    assert [occ.at for occ in found] == [utc(2026, 3, 1, 7, 30), utc(2026, 3, 8, 7, 0), utc(2026, 3, 15, 6, 30)]
    assert [occ.dst for occ in found] == ["normal", "gap", "normal"]
    nov = rules.occurrences_in(cfg(kind="weekly", weekdays=[7], at="01:30"), automation_id=AID,
                               start=utc(2026, 10, 31, 12), end=utc(2026, 11, 2, 12), zone=NY, interval_next=None)
    assert [(occ.at, occ.dst) for occ in nov[0]] == [(utc(2026, 11, 1, 5, 30), "fold")] and nov[1] == 1


def test_weekly_all_seven_days_equals_daily():
    daily = cfg(kind="daily", at="02:30")
    weekly = cfg(kind="weekly", weekdays=[1, 2, 3, 4, 5, 6, 7], at="02:30")
    start, end = utc(2026, 1, 1), utc(2027, 1, 1)

    one = rules.occurrences_in(daily, automation_id=AID, start=start, end=end, zone=NY, interval_next=None)
    two = rules.occurrences_in(weekly, automation_id=AID, start=start, end=end, zone=NY, interval_next=None)

    assert [o.at for o in one[0]] == [o.at for o in two[0]] and one[1] == two[1] == 365


def test_window_edges_exclude_the_start_and_include_the_end_at_a_gap_instant():
    daily = cfg(kind="daily", at="02:30")
    transition = utc(2026, 3, 8, 7, 0)

    def total(start, end):
        return rules.occurrences_in(daily, automation_id=AID, start=start, end=end, zone=NY, interval_next=None)[1]

    assert total(transition - 5, transition) == 1
    assert total(transition, transition + 5) == 0
    assert total(transition - 5, transition - 1) == 0


@pytest.mark.parametrize("seed", range(6))
def test_windowed_total_and_kept_match_a_brute_force_with_a_small_limit(seed):
    """`occurrences_in` counts the dates it does not walk by arithmetic: against a day-by-day enumeration, for random
    windows, kinds, weekday sets and limits, in zones with a shift."""
    rng = random.Random(seed)
    zone = [NY, LORD_HOWE, LISBON][seed % 3]
    for _ in range(40):
        kind = rng.choice(["daily", "weekly"])
        hhmm = rng.choice(["00:00", "01:30", "02:15", "02:30", "09:00", "23:59"])
        weekdays = sorted(rng.sample(range(1, 8), rng.randint(1, 7)))
        config = cfg(kind="daily", at=hhmm) if kind == "daily" else cfg(kind="weekly", weekdays=weekdays, at=hhmm)
        start = utc(2026, 1, 1) + rng.randint(0, 330 * 86400) + rng.random()
        end = start + rng.randint(1, 120 * 86400)
        limit = rng.choice([1, 2, 3, 7, 50])
        expected = []
        day = wall_of(start, zone).date() - timedelta(days=2)
        while day <= wall_of(end, zone).date() + timedelta(days=2):
            if kind == "daily" or day.isoweekday() in weekdays:
                at, _dst = rules.wall_instant(day, hhmm, zone)
                if start < at <= end:
                    expected.append(at)
            day += timedelta(days=1)

        found, total = rules.occurrences_in(config, automation_id=AID, start=start, end=end, zone=zone,
                                            interval_next=None, limit=limit)

        assert total == len(expected), (zone, kind, hhmm, weekdays, limit)
        assert [o.at for o in found] == expected[-limit:], (zone, kind, hhmm, weekdays, limit)


# --- interval across daylight saving time ------------------------------------------------------------------------------

def test_interval_with_an_anchor_before_the_shift_keeps_real_minutes_in_ny_and_lord_howe():
    interval = cfg(kind="interval", every_minutes=60)
    for zone, anchor, start, end in [
        (NY, utc(2026, 3, 8, 4, 40), utc(2026, 3, 8, 4), utc(2026, 3, 8, 12)),
        (NY, utc(2026, 11, 1, 4, 40), utc(2026, 11, 1, 4), utc(2026, 11, 1, 12)),
        (LORD_HOWE, utc(2026, 10, 3, 14, 40), utc(2026, 10, 3, 14), utc(2026, 10, 3, 22)),
    ]:
        found, total = rules.occurrences_in(interval, automation_id=AID, start=start, end=end, zone=zone,
                                            interval_next=anchor)

        assert total == len(found) == 8
        assert {b.at - a.at for a, b in zip(found, found[1:])} == {3600.0}
        assert len({o.key for o in found}) == total


def test_interval_local_label_follows_the_zone_but_the_key_does_not():
    interval = cfg(kind="interval", every_minutes=30)
    anchor = utc(2026, 3, 8, 6, 30)  # 01:30 EST, one hour before the jump

    in_ny = rules.next_occurrence(interval, automation_id=AID, after=anchor + 1, zone=NY, interval_next=anchor)
    in_tokyo = rules.next_occurrence(interval, automation_id=AID, after=anchor + 1, zone=TOKYO, interval_next=anchor)
    bare = rules.next_occurrence(interval, automation_id=AID, after=anchor + 1, zone=None, interval_next=anchor)

    assert in_ny.at == in_tokyo.at == bare.at == anchor + 1800
    assert in_ny.key == in_tokyo.key == bare.key
    assert in_ny.local.utcoffset() == timedelta(hours=-4) and in_ny.local.hour == 3  # 02:00-03:00 never shows
    assert datetime.fromtimestamp(anchor + 3600, NY).utcoffset() == timedelta(hours=-4)


def test_interval_after_equal_to_an_occurrence_is_exclusive_and_an_anchor_in_the_future_is_the_first():
    interval = cfg(kind="interval", every_minutes=10)
    anchor = 1_800_000_000.0

    assert rules.next_occurrence(interval, automation_id=AID, after=anchor, zone=None, interval_next=anchor).at == anchor + 600
    assert rules.next_occurrence(interval, automation_id=AID, after=anchor - 1e6, zone=None, interval_next=anchor).at == anchor
    assert rules.next_occurrence(interval, automation_id=AID, after=anchor, zone=None, interval_next=None) is None


def test_interval_far_from_its_anchor_does_not_loop_and_stays_on_the_chain():
    interval = cfg(kind="interval", every_minutes=10080)
    anchor = 1_700_000_000.123

    nxt = rules.next_occurrence(interval, automation_id=AID, after=anchor + 10 * 365 * 86400, zone=NY,
                                interval_next=anchor)

    assert (nxt.at - anchor) % (10080 * 60) == pytest.approx(0, abs=1e-3)
    assert nxt.at > anchor + 10 * 365 * 86400


def test_interval_keys_of_a_ten_minute_chain_are_unique_with_a_fractional_anchor():
    interval = cfg(kind="interval", every_minutes=10)
    found, total = rules.occurrences_in(interval, automation_id=AID, start=1_800_000_000.0, end=1_800_000_000.0 + 86400 * 7,
                                        zone=None, interval_next=1_800_000_000.9)
    assert total == 1008 and len({o.key for o in found}) == 1008


# --- before_due --------------------------------------------------------------------------------------------------------

def due(prazo, **raw):
    config = cfg(kind="before_due", **raw)
    return rules.due_occurrence(config, automation_id=AID, card={"id": 5, "prazo": prazo}, zone=NY)


def test_before_due_zero_days_fires_on_the_due_date_at_nine():
    occurrence = due("2026-06-15", days_before=0)

    assert occurrence.at == utc(2026, 6, 15, 13) and occurrence.key == f"schedule:{AID}:c5:2026-06-15"


def test_before_due_365_days_crosses_a_year_and_a_leap_day():
    assert due("2026-01-01", days_before=365).at == utc(2025, 1, 1, 14)
    assert due("2028-02-29", days_before=365).at == utc(2027, 3, 1, 14)
    assert due("2027-03-01", days_before=1).local.date() == date(2027, 2, 28)


def test_before_due_key_uses_the_due_date_not_the_fire_date():
    assert due("2026-03-10", days_before=2, at="02:30").key == f"schedule:{AID}:c5:2026-03-10"
    assert due("2026-03-10", days_before=2, at="02:30") .dst == "gap"
    assert due("2026-11-03", days_before=2, at="01:30").dst == "fold"


@pytest.mark.parametrize("prazo", [
    None, "", " ", " 2026-01-01", "2026-01-01 ", "2026-01-01\n", "2026-01-01\x00", "2026-01-01T00:00", "2026/01/01",
    "2026-1-01", "2026-02-29", "2026-13-01", "2026-12-32", "0000-01-01", "-2026-01-01", "٢٠٢٦-٠١-٠١", "２０２６-０１-０１",
    20260101, True, 2026.0, ["2026-01-01"], {"d": 1},
])
def test_malformed_due_date_never_fires_and_never_raises(prazo):
    config = cfg(kind="before_due", days_before=1)

    assert rules.due_occurrence(config, automation_id=AID, card={"id": 1, "prazo": prazo}, zone=NY) is None
    assert rules.parse_due_date(prazo) is None


def test_due_occurrence_without_a_prazo_key_or_without_a_zone_is_none():
    config = cfg(kind="before_due", days_before=1)

    assert rules.due_occurrence(config, automation_id=AID, card={"id": 1}, zone=NY) is None
    assert rules.due_occurrence(config, automation_id=AID, card={"id": 1, "prazo": "2026-06-15"}, zone=None) is None


@pytest.mark.parametrize("prazo", ["0001-01-01", "0001-01-02", "1969-12-31", "1970-01-01", "2038-01-19", "2999-12-31",
                                   "3001-01-01", "9998-12-31", "9999-12-31", "9999-06-01"])
@pytest.mark.parametrize("zone_name", ["Asia/Tokyo", "Pacific/Kiritimati", "Pacific/Honolulu", "America/New_York",
                                       "Etc/GMT+12", "Etc/GMT-14"])
@pytest.mark.parametrize("days_before", [0, 365])
def test_extreme_due_dates_never_raise(prazo, zone_name, days_before):
    config = cfg(kind="before_due", days_before=days_before)

    occurrence = rules.due_occurrence(config, automation_id=AID, card={"id": 1, "prazo": prazo}, zone=ZoneInfo(zone_name))

    assert occurrence is None or isinstance(occurrence.at, float)


@pytest.mark.xfail(strict=True, reason="BUG-1: a due date that parses but has no representable instant (9999-12-31) "
                   "is a watched card for before_due_candidates yet due_occurrence returns None: it never fires and "
                   "is not counted in invalid_due_dates, so the preview shows it as healthy.")
def test_a_card_that_cannot_fire_is_counted_as_invalid_or_fires():
    config = cfg(kind="before_due", days_before=0)
    card = {"id": 1, "prazo": "9999-12-31", "projeto_id": "p", "status": "doing"}

    watched = rules.before_due_candidates([card], config, "p", lambda a, b: a == b, None)
    fires = rules.due_occurrence(config, automation_id=AID, card=card, zone=NY) is not None

    assert fires or watched.invalid_due_dates == 1


def test_before_due_candidates_filters_and_counts_invalid_apart():
    config = cfg(kind="before_due", days_before=1, columns=["doing"])
    cards = [
        {"id": 1, "prazo": "2026-06-15", "projeto_id": "p", "status": "doing"},
        {"id": 2, "prazo": "2026-06-15", "projeto_id": "p", "status": "todo"},
        {"id": 3, "prazo": "2026-06-15", "projeto_id": "other", "status": "doing"},
        {"id": 4, "prazo": " 2026-06-15", "projeto_id": "p", "status": "doing"},
        {"id": 5, "prazo": None, "projeto_id": "p", "status": "doing"},
        {"id": 6, "prazo": "2026-06-15", "projeto_id": "p", "status": "done"},
    ]

    found = rules.before_due_candidates(cards, config, "p", lambda a, b: a == b, "done")

    assert [c["id"] for c in found.cards] == [1] and found.invalid_due_dates == 2


def test_before_due_candidates_with_the_done_column_in_the_filter_watches_nothing():
    config = cfg(kind="before_due", days_before=1, columns=["done"])
    cards = [{"id": 1, "prazo": "2026-06-15", "projeto_id": "p", "status": "done"}]

    assert rules.before_due_candidates(cards, config, "p", lambda a, b: True, "done").cards == []


# --- change of zone ----------------------------------------------------------------------------------------------------

def test_changing_the_zone_moves_the_instant_but_keeps_the_wall_keys():
    daily = cfg(kind="daily", at="09:00")
    in_sp = rules.next_occurrence(daily, automation_id=AID, after=utc(2026, 7, 1), zone=SAO_PAULO, interval_next=None)
    in_ny = rules.next_occurrence(daily, automation_id=AID, after=utc(2026, 7, 1), zone=NY, interval_next=None)

    assert in_sp.key == in_ny.key and in_sp.at != in_ny.at
    assert wall_of(in_sp.at, SAO_PAULO) == wall_of(in_ny.at, NY) == datetime(2026, 7, 1, 9, 0)


def test_changing_the_zone_across_the_date_line_never_makes_a_date_fire_twice_for_one_key():
    daily = cfg(kind="daily", at="23:30")
    kiribati, honolulu = ZoneInfo("Pacific/Kiritimati"), ZoneInfo("Pacific/Honolulu")
    start, end = utc(2026, 6, 1), utc(2026, 6, 4)

    keys = lambda zone: [o.key for o in rules.occurrences_in(daily, automation_id=AID, start=start, end=end, zone=zone,
                                                             interval_next=None)[0]]

    assert keys(kiribati)[0] != keys(honolulu)[0] or keys(kiribati) == keys(honolulu)
    assert len(set(keys(kiribati))) == len(keys(kiribati)) and len(set(keys(honolulu))) == len(keys(honolulu))


def test_once_at_the_edges_of_the_allowed_years_in_extreme_zones():
    for zone_name in ["Asia/Tokyo", "Pacific/Kiritimati", "Etc/GMT+12", "Etc/GMT-14", "America/New_York"]:
        zone = ZoneInfo(zone_name)
        low = cfg(kind="once", date="1971-01-01", at="00:00")
        high = cfg(kind="once", date="2999-12-31", at="23:59")
        for config in (low, high):
            occurrence = rules.next_occurrence(config, automation_id=AID, after=0.0, zone=zone, interval_next=None)
            window, total = rules.occurrences_in(config, automation_id=AID, start=0.0, end=40_000_000_000.0, zone=zone,
                                                 interval_next=None)
            assert occurrence is not None and total == 1 and window[0].at == occurrence.at


# --- C61: strict validation of the schedule config --------------------------------------------------------------------

@pytest.mark.parametrize("raw, code, field", [
    ({"kind": "interval", "every_minutes": "30"}, "schedule_invalid", "trigger_config.every_minutes"),
    ({"kind": "interval", "every_minutes": True}, "schedule_invalid", "trigger_config.every_minutes"),
    ({"kind": "interval", "every_minutes": 30.0}, "schedule_invalid", "trigger_config.every_minutes"),
    ({"kind": "interval", "every_minutes": None}, "schedule_invalid", "trigger_config.every_minutes"),
    ({"kind": "interval", "every_minutes": 9}, "schedule_interval_too_short", "trigger_config.every_minutes"),
    ({"kind": "interval", "every_minutes": -1}, "schedule_interval_too_short", "trigger_config.every_minutes"),
    ({"kind": "interval", "every_minutes": 10081}, "schedule_invalid", "trigger_config.every_minutes"),
    ({"kind": "interval", "every_minutes": 10 ** 400}, "schedule_invalid", "trigger_config.every_minutes"),
    ({"kind": "interval", "every_minutes": 10, "skip_missed": "true"}, "schedule_invalid", "trigger_config.skip_missed"),
    ({"kind": "interval", "every_minutes": 10, "skip_missed": 1}, "schedule_invalid", "trigger_config.skip_missed"),
    ({"kind": "daily", "at": " 09:00"}, "schedule_time_invalid", "trigger_config.at"),
    ({"kind": "daily", "at": "09:00 "}, "schedule_time_invalid", "trigger_config.at"),
    ({"kind": "daily", "at": "9:00"}, "schedule_time_invalid", "trigger_config.at"),
    ({"kind": "daily", "at": "24:00"}, "schedule_time_invalid", "trigger_config.at"),
    ({"kind": "daily", "at": "09:60"}, "schedule_time_invalid", "trigger_config.at"),
    ({"kind": "daily", "at": "09:00\n"}, "schedule_time_invalid", "trigger_config.at"),
    ({"kind": "daily", "at": "09:0\x00"}, "schedule_time_invalid", "trigger_config.at"),
    ({"kind": "daily", "at": "０９:００"}, "schedule_time_invalid", "trigger_config.at"),
    ({"kind": "daily", "at": 900}, "schedule_time_invalid", "trigger_config.at"),
    ({"kind": "daily", "at": True}, "schedule_time_invalid", "trigger_config.at"),
    ({"kind": "daily", "at": None}, "schedule_invalid", "trigger_config.at"),
    ({"kind": "daily"}, "schedule_invalid", "trigger_config.at"),
    ({"kind": "daily", "at": "09:00", "date": "2026-01-01"}, "schedule_invalid", "trigger_config.date"),
    ({"kind": "daily", "at": "09:00", "weekdays": [1]}, "schedule_invalid", "trigger_config.weekdays"),
    ({"kind": "daily", "at": "09:00", "bogus": 1}, "schedule_invalid", "trigger_config.bogus"),
    ({"kind": "once", "date": "2026-02-03\n", "at": "09:00"}, "schedule_time_invalid", "trigger_config.date"),
    ({"kind": "once", "date": "2026-2-3", "at": "09:00"}, "schedule_time_invalid", "trigger_config.date"),
    ({"kind": "once", "date": "2026-02-30", "at": "09:00"}, "schedule_time_invalid", "trigger_config.date"),
    ({"kind": "once", "date": "1970-12-31", "at": "09:00"}, "schedule_time_invalid", "trigger_config.date"),
    ({"kind": "once", "date": "3000-01-01", "at": "09:00"}, "schedule_time_invalid", "trigger_config.date"),
    ({"kind": "once", "date": "٢٠٢٦-٠٢-٠٣", "at": "09:00"}, "schedule_time_invalid", "trigger_config.date"),
    ({"kind": "once", "date": 20260203, "at": "09:00"}, "schedule_time_invalid", "trigger_config.date"),
    ({"kind": "once", "at": "09:00"}, "schedule_invalid", "trigger_config.date"),
    ({"kind": "weekly", "at": "09:00", "weekdays": []}, "schedule_invalid", "trigger_config.weekdays"),
    ({"kind": "weekly", "at": "09:00", "weekdays": [1, 1]}, "schedule_invalid", "trigger_config.weekdays"),
    ({"kind": "weekly", "at": "09:00", "weekdays": [0]}, "schedule_invalid", "trigger_config.weekdays"),
    ({"kind": "weekly", "at": "09:00", "weekdays": [8]}, "schedule_invalid", "trigger_config.weekdays"),
    ({"kind": "weekly", "at": "09:00", "weekdays": [True]}, "schedule_invalid", "trigger_config.weekdays"),
    ({"kind": "weekly", "at": "09:00", "weekdays": [True, 2]}, "schedule_invalid", "trigger_config.weekdays"),
    ({"kind": "weekly", "at": "09:00", "weekdays": [1.0]}, "schedule_invalid", "trigger_config.weekdays"),
    ({"kind": "weekly", "at": "09:00", "weekdays": ["1"]}, "schedule_invalid", "trigger_config.weekdays"),
    ({"kind": "weekly", "at": "09:00", "weekdays": [1, 2, 3, 4, 5, 6, 7, 1]}, "schedule_invalid", "trigger_config.weekdays"),
    ({"kind": "weekly", "at": "09:00", "weekdays": "1"}, "schedule_invalid", "trigger_config.weekdays"),
    ({"kind": "before_due", "days_before": -1}, "schedule_invalid", "trigger_config.days_before"),
    ({"kind": "before_due", "days_before": 366}, "schedule_invalid", "trigger_config.days_before"),
    ({"kind": "before_due", "days_before": True}, "schedule_invalid", "trigger_config.days_before"),
    ({"kind": "before_due", "days_before": "2"}, "schedule_invalid", "trigger_config.days_before"),
    ({"kind": "before_due"}, "schedule_invalid", "trigger_config.days_before"),
    ({"kind": "before_due", "days_before": 1, "columns": [""]}, "schedule_invalid", "trigger_config.columns"),
    ({"kind": "before_due", "days_before": 1, "columns": [1]}, "schedule_invalid", "trigger_config.columns"),
    ({"kind": "before_due", "days_before": 1, "columns": ["x" * 81]}, "schedule_invalid", "trigger_config.columns"),
    ({"kind": "before_due", "days_before": 1, "columns": ["x"] * 51}, "schedule_invalid", "trigger_config.columns"),
    ({"kind": "before_due", "days_before": 1, "columns": "doing"}, "schedule_invalid", "trigger_config.columns"),
    ({"kind": "before_due", "days_before": 1, "every_minutes": 10}, "schedule_invalid", "trigger_config.every_minutes"),
    ({"kind": "Daily", "at": "09:00"}, "schedule_invalid", "trigger_config.kind"),
    ({"kind": "daily\x00", "at": "09:00"}, "schedule_invalid", "trigger_config.kind"),
    ({"kind": "", "at": "09:00"}, "schedule_invalid", "trigger_config.kind"),
    ({"kind": 5, "at": "09:00"}, "schedule_invalid", "trigger_config.kind"),
    ({"kind": None}, "schedule_invalid", "trigger_config.kind"),
    ({"kind": "x" * 21}, "schedule_invalid", "trigger_config.kind"),
    ({"at": "09:00"}, "schedule_invalid", "trigger_config.kind"),
    ({}, "schedule_invalid", "trigger_config.kind"),
])
def test_strict_config_refusals_carry_a_named_code_and_the_field(raw, code, field):
    error = refusal(raw)

    assert (error.code, error.field) == (code, field)


@pytest.mark.parametrize("raw", [None, [], "daily", 5, True, ["kind", "daily"], b"{}"])
def test_a_config_that_is_not_an_object_is_a_named_refusal(raw):
    assert refusal(raw).code == "schedule_invalid"


def test_a_config_with_a_non_string_key_is_a_named_refusal_not_a_crash():
    assert refusal({1: 2, "kind": "daily", "at": "09:00"}).code == "schedule_invalid"
    assert refusal({None: 1}).code == "schedule_invalid"


def test_config_accepts_the_exact_limits():
    assert cfg(kind="interval", every_minutes=10).every_minutes == 10
    assert cfg(kind="interval", every_minutes=10080).every_minutes == 10080
    assert cfg(kind="before_due", days_before=0).days_before == 0
    assert cfg(kind="before_due", days_before=365).days_before == 365
    assert cfg(kind="weekly", weekdays=[7, 1, 3], at="23:59").weekdays == [7, 1, 3]
    assert cfg(kind="daily", at="00:00").at == "00:00"
    assert cfg(kind="once", date="1971-01-01", at="00:00") and cfg(kind="once", date="2999-12-31", at="23:59")
    assert cfg(kind="before_due", days_before=1, columns=["x" * 80] * 50)


def test_fuzzed_configs_only_ever_raise_a_named_error():
    rng = random.Random(61)
    junk = [None, True, False, 0, 1, -1, 7, 10, 10 ** 30, 2.5, float("nan"), float("inf"), "", " ", "09:00", "x" * 200,
            "2026-01-01", "\x00", "\n", [], [1], [True], [1, 1], ["a"], {}, {"a": 1}, b"x", (1, 2)]
    names = ["kind", "at", "date", "every_minutes", "weekdays", "days_before", "columns", "skip_missed"]
    kinds = ["once", "interval", "daily", "weekly", "before_due", "nope", None, 3]
    for _ in range(3000):
        raw = {"kind": rng.choice(kinds)}
        for name in rng.sample(names[1:], rng.randint(0, 5)):
            raw[name] = rng.choice(junk)
        try:
            rules.parse_config(raw)
        except AutomationError as error:
            assert error.code in {"schedule_invalid", "schedule_time_invalid", "schedule_interval_too_short"}, raw
            assert error.field and error.field.startswith("trigger_config"), raw


@pytest.mark.xfail(strict=True, reason="BUG-2: the `field` of an unknown key echoes the key as sent, with no limit "
                   "(5000 characters and a newline come back in the 422 body).")
def test_the_field_of_an_unknown_key_is_bounded():
    error = refusal({"kind": "daily", "at": "09:00", ("k" * 5000 + "\n"): 1})

    assert len(error.field) <= 100


# --- C62: the zone name -----------------------------------------------------------------------------------------------

BAD_NAMES = [
    "30", "", " ", "America/Sao_Paulo ", " America/Sao_Paulo", "america/sao_paulo", "AMERICA/SAO_PAULO",
    "America/Sao_Paulo\x00", "\x00", "America\x00/Sao_Paulo", "UTC\n", "../../etc/passwd", "..", ".", "/", "America/",
    "America", "America//Sao_Paulo", "America\\Sao_Paulo", "C:\\Windows", "x" * 300, "Nowhere/City", "\u202eUTC",
    "Z", "posixrules", "localtime", "tzdata.zi", "zone.tab", "iso3166.tab", "America/Sao_Paulo/", "./America/Sao_Paulo",
    "-03:00", "GMT+3", "UTC+3", "+03", "E. South America Standard Time",
]


@pytest.mark.parametrize("name", BAD_NAMES)
def test_a_bad_zone_name_is_refused_and_leaves_the_clock_untouched(name):
    clock = AutomationClock(detect=lambda: ("America/Sao_Paulo", None))
    clock.configure("America/New_York")

    with pytest.raises(AutomationError) as caught:
        clock.configure(name)

    assert (caught.value.code, caught.value.field) == ("timezone_invalid", "name")
    state = clock.zone()
    assert state.name == "America/New_York" and state.source == "configured" and state.status == "ok"


@pytest.mark.parametrize("value", [30, 3.5, True, False, [], ["America/Sao_Paulo"], {}, {"a": 1}, b"UTC", object()])
def test_a_zone_name_that_is_not_a_string_is_refused_not_a_crash(value):
    clock = AutomationClock()

    with pytest.raises(AutomationError) as caught:
        clock.configure(value)

    assert caught.value.code == "timezone_invalid"


@pytest.mark.parametrize("name", ["UTC", "Etc/UTC", "GMT", "America/Sao_Paulo", "Australia/Lord_Howe", "US/Eastern",
                                  "Asia/Kolkata", "Asia/Calcutta", "Pacific/Kiritimati", "Etc/GMT+12", "EST5EDT"])
def test_valid_names_are_accepted_and_local_time_works(name):
    clock = AutomationClock(wall=lambda: 1_790_000_000.0)

    state = clock.configure(name)

    assert state.status == "ok" and state.name == name and clock.local_now().tzinfo is not None
    assert clock.local_now().utcoffset() is not None


def test_a_configure_none_after_a_configured_name_goes_back_to_the_detected_zone():
    clock = AutomationClock(detect=lambda: ("Asia/Tokyo", "Tokyo Standard Time"))
    clock.configure("America/New_York")

    state = clock.configure(None)

    assert (state.name, state.source, state.status) == ("Asia/Tokyo", "detected", "ok")


@pytest.mark.parametrize("name", ["a\x00b", "../../x", "America/Sao_Paulo ", "", "x" * 5000, "Nowhere/City"])
def test_a_stored_garbage_name_at_boot_becomes_unknown_zone_never_an_error(name):
    clock = AutomationClock(wall=lambda: 1_790_000_000.0)

    state = clock.configure(name, strict=False)

    assert (state.status, state.zone, state.source) == ("unknown_zone", None, "configured")
    assert clock.local_now() == datetime.fromtimestamp(1_790_000_000.0)  # naive system time, no exception


def test_a_failing_detection_is_undetected_and_recovers_on_a_stale_refresh():
    calls = []

    def detect():
        calls.append(1)
        if len(calls) == 1:
            raise OSError("registry unavailable")
        return "Asia/Tokyo", "Tokyo Standard Time"

    ticks = [0.0]
    clock = AutomationClock(detect=detect, monotonic=lambda: ticks[0])

    assert clock.zone().status == "undetected"
    ticks[0] = 30.0
    assert clock.refresh().status == "undetected"  # not stale yet
    ticks[0] = 61.0
    assert clock.refresh().name == "Asia/Tokyo"


def test_refresh_survives_a_wall_clock_that_runs_backwards_and_forwards():
    wall = [1_790_000_000.0]
    ticks = [0.0]
    calls = []
    clock = AutomationClock(wall=lambda: wall[0], detect=lambda: (calls.append(1) or "Asia/Tokyo", None),
                            monotonic=lambda: ticks[0])
    clock.zone()
    for jump in (-86400 * 400, 86400 * 400, 0):
        wall[0] += jump
        clock.refresh()

    assert len(calls) == 1  # the age is by the monotonic clock only


def test_local_now_date_is_the_date_in_the_zone_not_in_utc():
    clock = AutomationClock(wall=lambda: utc(2026, 12, 14, 2, 0))  # 23:00 on the 13th in Sao Paulo

    clock.configure("America/Sao_Paulo")
    assert clock.local_now().date() == date(2026, 12, 13)
    clock.configure("Pacific/Kiritimati")
    assert clock.local_now().date() == date(2026, 12, 14) and clock.local_now().hour == 16
    clock.configure("Etc/GMT+12")
    assert clock.local_now().date() == date(2026, 12, 13)


def test_local_across_the_ny_gap_and_fold_is_aware_and_correct():
    clock = AutomationClock()
    clock.configure("America/New_York")

    assert clock.local(utc(2026, 3, 8, 6, 59, 59)).strftime("%H:%M:%S %z") == "01:59:59 -0500"
    assert clock.local(utc(2026, 3, 8, 7, 0)).strftime("%H:%M:%S %z") == "03:00:00 +0000".replace("+0000", "-0400")
    assert clock.local(utc(2026, 11, 1, 5, 30)).strftime("%H:%M %z") == "01:30 -0400"
    assert clock.local(utc(2026, 11, 1, 6, 30)).strftime("%H:%M %z") == "01:30 -0500"


def test_the_offset_mismatch_is_a_warning_and_follows_the_instant():
    clock = AutomationClock(wall=lambda: utc(2026, 7, 1), system_offset=lambda at: -3 * 3600.0)
    state = clock.configure("America/New_York")
    assert state.status == "ok" and state.offset_mismatch is True

    clock = AutomationClock(wall=lambda: utc(2026, 7, 1), system_offset=lambda at: -4 * 3600.0)
    assert clock.configure("America/New_York").offset_mismatch is False
    clock = AutomationClock(wall=lambda: utc(2026, 1, 1), system_offset=lambda at: -4 * 3600.0)
    assert clock.configure("America/New_York").offset_mismatch is True  # the system is on summer time in January


def test_the_real_system_zone_detection_never_raises_and_names_a_loadable_zone_when_it_names_one():
    name, windows_id = detect_system_zone()

    assert name is None or ZoneInfo(name)
    assert windows_id is None or isinstance(windows_id, str)


@pytest.mark.skipif(sys.platform != "win32", reason="reads the Windows registry value TimeZoneKeyName")
@pytest.mark.parametrize("raw, expected", [
    ("E. South America Standard Time", ("America/Sao_Paulo", "E. South America Standard Time")),
    ("E. South America Standard Time\x00garbage", ("America/Sao_Paulo", "E. South America Standard Time")),
    ("  Tokyo Standard Time  ", ("Asia/Tokyo", "Tokyo Standard Time")),
    ("", (None, None)),
    ("\x00", (None, None)),
    ("Made Up Standard Time", (None, "Made Up Standard Time")),
])
def test_windows_registry_value_is_cleaned_before_the_lookup(monkeypatch, raw, expected):
    import winreg

    class FakeKey:
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    monkeypatch.setattr(winreg, "OpenKey", lambda *args, **kwargs: FakeKey())
    monkeypatch.setattr(winreg, "QueryValueEx", lambda key, name: (raw, winreg.REG_SZ))

    assert detect_system_zone() == expected


@pytest.mark.skipif(sys.platform != "win32", reason="reads the Windows registry")
def test_windows_registry_failure_is_none_none(monkeypatch):
    import winreg

    def boom(*args, **kwargs):
        raise PermissionError("denied")

    monkeypatch.setattr(winreg, "OpenKey", boom)

    assert detect_system_zone() == (None, None)


# --- the tz database is missing or partial -----------------------------------------------------------------------------

def _broken_loader(name):
    raise ZoneInfoNotFoundError(name)


def test_without_any_tz_database_nothing_raises_and_interval_still_works():
    clock = AutomationClock(wall=lambda: 1_790_000_000.0, zone_loader=_broken_loader, detect=lambda: ("America/Sao_Paulo", None))

    assert clock.zone().status == "tzdata_missing" and clock.zone().zone is None
    assert clock.now() == 1_790_000_000.0 and clock.local_now() == datetime.fromtimestamp(1_790_000_000.0)
    assert clock.refresh().status == "tzdata_missing"
    assert clock.configure(None).status == "tzdata_missing"
    assert clock.configure("whatever", strict=False).status == "tzdata_missing"
    for name in ("America/Sao_Paulo", "garbage", ""):
        with pytest.raises(AutomationError) as caught:
            clock.configure(name)
        assert caught.value.code == "tzdata_missing"

    interval = cfg(kind="interval", every_minutes=10)
    found, total = rules.occurrences_in(interval, automation_id=AID, start=0.0, end=3600.0, zone=None, interval_next=0.0)
    assert total == 6 and found[0].local == datetime.fromtimestamp(600.0)


def test_without_a_zone_every_wall_kind_has_no_occurrence_and_never_raises():
    for raw in (dict(kind="daily", at="09:00"), dict(kind="weekly", weekdays=[1], at="09:00"),
                dict(kind="once", date="2030-01-01", at="09:00"), dict(kind="before_due", days_before=1)):
        config = cfg(**raw)
        assert rules.next_occurrence(config, automation_id=AID, after=0.0, zone=None, interval_next=None) is None
        assert rules.occurrences_in(config, automation_id=AID, start=0.0, end=9e9, zone=None, interval_next=None) == ([], 0)
    assert rules.due_occurrence(cfg(kind="before_due", days_before=1), automation_id=AID,
                                card={"id": 1, "prazo": "2030-01-01"}, zone=None) is None


def test_a_partial_tz_database_where_only_utc_loads_is_unknown_zone_not_missing():
    def loader(name):
        if name == "Etc/UTC":
            return timezone.utc
        raise ZoneInfoNotFoundError(name)

    clock = AutomationClock(zone_loader=loader, available_zones=lambda: {"America/Sao_Paulo", "Etc/UTC"},
                            detect=lambda: ("America/Sao_Paulo", None))

    assert clock.zone().status == "unknown_zone"
    with pytest.raises(AutomationError) as caught:
        clock.configure("America/Sao_Paulo")
    assert caught.value.code == "timezone_invalid"


@pytest.mark.parametrize("error", [ZoneInfoNotFoundError("x"), ValueError("bad tzif"), OSError("io"), PermissionError("no"),
                                   IsADirectoryError("dir"), UnicodeDecodeError("utf-8", b"\xff", 0, 1, "bad")])
def test_every_loader_failure_that_zoneinfo_documents_is_handled(error):
    def loader(name):
        if name == "Etc/UTC":
            return timezone.utc
        raise error

    clock = AutomationClock(zone_loader=loader, available_zones=lambda: {"Asia/Tokyo"}, detect=lambda: ("Asia/Tokyo", None))

    assert clock.zone().status == "unknown_zone"
    assert clock.configure("Asia/Tokyo", strict=False).status == "unknown_zone"


def test_the_clock_never_loads_utc_from_the_tz_database_for_now_or_interval():
    loads = []

    def loader(name):
        loads.append(name)
        raise ZoneInfoNotFoundError(name)

    clock = AutomationClock(zone_loader=loader, wall=lambda: 5.0)
    assert clock.now() == 5.0
    assert [n for n in loads if n != "Etc/UTC"] == []


# --- the static guard of the single clock ------------------------------------------------------------------------------

def _clock_reads(source: str) -> list[str]:
    """AST version of the guard: calls that read the wall clock, by any spelling the import statements allow."""
    tree = ast.parse(source)
    module_aliases = {"time": {"time"}, "datetime": {"datetime"}}
    func_aliases: dict[str, str] = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for item in node.names:
                if item.name in module_aliases:
                    module_aliases[item.name].add(item.asname or item.name)
        if isinstance(node, ast.ImportFrom) and node.module in ("time", "datetime"):
            for item in node.names:
                func_aliases[item.asname or item.name] = f"{node.module}.{item.name}"
    reads = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        fn = node.func
        name = None
        if isinstance(fn, ast.Attribute):
            parts = []
            cur = fn
            while isinstance(cur, ast.Attribute):
                parts.append(cur.attr)
                cur = cur.value
            if isinstance(cur, ast.Name):
                parts.append(func_aliases.get(cur.id, cur.id))
                name = ".".join(reversed(parts))
        elif isinstance(fn, ast.Name):
            name = func_aliases.get(fn.id)
        if not name:
            continue
        parts = name.split(".")
        if parts[0] == "time" and len(parts) == 2 and parts[1] in {"time", "time_ns", "localtime", "gmtime", "ctime"}:
            reads.append(name)
        elif parts[0] == "datetime" and parts[-1] in {"now", "utcnow", "today"}:
            reads.append(name)
        elif parts[0] == "date" and parts[-1] == "today":
            reads.append(name)
    return reads


def test_no_module_of_the_automation_package_but_the_clock_reads_the_wall_time_by_any_spelling():
    offenders = []
    for path in sorted((BACKEND / "app" / "automation").rglob("*.py")):
        if path.name == "clock.py":
            continue
        reads = _clock_reads(path.read_text(encoding="utf-8"))
        if reads:
            offenders.append(f"{path.relative_to(BACKEND).as_posix()}: {reads}")
    assert not offenders, offenders


def test_the_ast_guard_catches_what_it_is_meant_to_catch():
    assert _clock_reads("import time\nx = time.time()") == ["time.time"]
    assert _clock_reads("import time as t\nx = t.time()") == []  # alias of the module is not followed: documented limit
    assert _clock_reads("from time import time\nx = time()") == ["time.time"]
    assert _clock_reads("import datetime\nx = datetime.datetime.now()") == ["datetime.datetime.now"]
    assert _clock_reads("from datetime import datetime as D\nx = D.utcnow()") == ["datetime.datetime.utcnow"]
    assert _clock_reads("import time\nx = time.monotonic()") == []
    assert _clock_reads("def f(clock=time.time): pass") == []


def _line_guard():
    from test_automation_time_static import DIRECT_TIME_CALL

    return DIRECT_TIME_CALL


@pytest.mark.parametrize("snippet", [
    pytest.param("x = time.time()", id="time.time"),
    pytest.param("x = datetime.now()", id="datetime.now"),
    pytest.param("x = datetime.datetime.now(tz)", id="datetime.datetime.now"),
    pytest.param("x = date.today()", id="date.today"),
    pytest.param("x = time . time ( )", id="spaces", marks=pytest.mark.xfail(
        strict=True, reason="BUG-3: the line guard is a regex over one line: spaces inside the call defeat it.")),
    pytest.param("x = time.time_ns()", id="time_ns", marks=pytest.mark.xfail(
        strict=True, reason="BUG-3: time.time_ns() reads the wall clock and is not in the guard.")),
    pytest.param("x = datetime.utcnow()", id="utcnow", marks=pytest.mark.xfail(
        strict=True, reason="BUG-3: datetime.utcnow() reads the wall clock and is not in the guard.")),
    pytest.param("x = time.localtime()", id="localtime", marks=pytest.mark.xfail(
        strict=True, reason="BUG-3: time.localtime() reads the wall clock and is not in the guard.")),
    pytest.param("from time import time\nx = time()", id="from-import", marks=pytest.mark.xfail(
        strict=True, reason="BUG-3: `from time import time` then `time()` is invisible to the guard.")),
])
def test_the_line_guard_flags_every_spelling_of_a_wall_clock_read(snippet):
    assert _line_guard().search(snippet)


def test_a_gap_that_swallows_midnight_still_gives_one_unique_increasing_occurrence_per_rule_date():
    """America/Nuuk 2026-03-28 22:00 -> 2026-03-29 00:00 is not a gap, but the zone's hour 23:30 and 23:59 land after the
    local midnight on the shift day (the fire date differs from the key date). The chain must still not lose or repeat
    a date."""
    nuuk = ZoneInfo("America/Nuuk")
    for hhmm in ("23:30", "23:59"):
        daily = cfg(kind="daily", at=hhmm)
        after, keys = datetime(2025, 12, 31, 12, tzinfo=nuuk).timestamp(), []
        end = datetime(2027, 1, 1, tzinfo=nuuk).timestamp()
        while True:
            occurrence = rules.next_occurrence(daily, automation_id=AID, after=after, zone=nuuk, interval_next=None)
            if occurrence.at > end:
                break
            assert occurrence.at > after
            keys.append(occurrence.key)
            after = occurrence.at
        assert len(keys) == len(set(keys)) == 366
