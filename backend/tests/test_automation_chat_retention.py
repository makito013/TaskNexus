"""Card 415: `AutomationChatRetention` on real stores in a temporary database. It hides the automation chats whose run
ended, erases (after a logged dry-run and a day of grace) the hidden ones older than 30 days, and never touches a chat
that is alive, owned by the terminal, under a policy, of a run that is not over, continued by a person, among the 20
most recent of its automation, or without a run. The runs and attempts outlive the chats; the log has no content."""
from __future__ import annotations

import asyncio
import contextlib
import sqlite3
import uuid

import pytest
import pytest_asyncio

from app.automation import chat_retention as retention_module
from app.automation.chat_retention import (
    DRY_RUN_SETTING_KEY, KEEP_LATEST_PER_AUTOMATION, AutomationChatRetention,
)
from app.automation.store import AutomationStore
from app.chat.store import ChatStore

DAY = 24 * 3600.0
NOW = 1_800_000_000.0
SECRET_PROMPT = "SECRET-PROMPT-TEXT"
SECRET_NAME = "SECRET-AUTOMATION-NAME"
SECRET_TITLE = "SECRET-CARD-TITLE"
SECRET_DETAIL = "SECRET-FAILURE-DETAIL"


class Clock:
    def __init__(self, at: float = NOW):
        self.at = at

    def __call__(self) -> float:
        return self.at


class Harness:
    """The two real stores on one database file, plus controllable collaborators of the retention."""

    def __init__(self, path, chat_store: ChatStore, automation_store: AutomationStore, clock: Clock):
        self.path, self.chat_store, self.automation_store, self.clock = path, chat_store, automation_store, clock
        self.busy: set[str] = set()
        self.deleted: list[str] = []
        self.inside_lock = None  # async callable(key) run inside the session lock, before the re-check
        self.lines: list[str] = []

    def retention(self, *, armed: bool = True) -> AutomationChatRetention:
        @contextlib.asynccontextmanager
        async def session_lock(key):
            if self.inside_lock is not None:
                await self.inside_lock(key)
            yield

        async def is_session_busy(key):
            return key in self.busy

        async def delete_session(key):
            self.deleted.append(key)
            await self.chat_store.delete_session_data(key)

        return AutomationChatRetention(
            chat_store=self.chat_store, automation_store=self.automation_store, session_lock=session_lock,
            is_session_busy=is_session_busy, delete_session=delete_session, armed=armed, clock=self.clock,
            out=self.lines.append,
        )

    async def run(self, *, automation_id: int = 1, status: str = "succeeded", ended_at: float | None = None) -> str:
        run_id = uuid.uuid4().hex
        await self.automation_store.insert_run({
            "id": run_id, "automation_id": automation_id, "automation_name": SECRET_NAME,
            "automation_snapshot": {"agent_kind": "claude"}, "trigger_source": "manual", "project_ref": "proj",
            "context": {"values": {"card.title": SECRET_TITLE}},
        })
        if status != "queued":
            await self.automation_store.update_run(
                run_id, status=status, ended_at=ended_at, failure_detail=SECRET_DETAIL,
            )
        return run_id

    async def chat(
        self, key: str, *, age_days: float = 40, automation_id: int = 1, status: str = "succeeded",
        hidden: bool = True, run: bool = True, policy: dict | None = None, updated_days: float | None = None,
    ) -> str | None:
        """An automation chat whose run ended `age_days` ago (its last activity too, unless `updated_days`)."""
        ended = NOW - age_days * DAY
        run_id = await self.run(automation_id=automation_id, status=status, ended_at=ended) if run else None
        await self.chat_store.create_chat_session({
            "session_key": key, "project_ref": "proj", "agent_id": "claude", "cwd": "C:/proj", "origin": "automation",
            "automation_run_id": run_id, "unattended_policy": policy, "status": "stopped",
            "created_at": ended - 60, "updated_at": NOW - (updated_days if updated_days is not None else age_days) * DAY,
        })
        self.event(key, 1, ended - 30, "message.user", f'{{"text": "{SECRET_PROMPT}", "origin": "ui"}}')
        if hidden:
            await self.chat_store.mark_hidden([(key, ended)])
        return run_id

    def event(self, key: str, seq: int, ts: float, kind: str, payload: str) -> None:
        self.sql("INSERT INTO chat_events (session_key, seq, ts, kind, payload) VALUES (?, ?, ?, ?, ?)",
                 (key, seq, ts, kind, payload))

    def sql(self, query: str, params=()):
        conn = sqlite3.connect(self.path)
        try:
            with conn:
                return conn.execute(query, params).fetchall()
        finally:
            conn.close()

    def keys(self) -> set[str]:
        return {row[0] for row in self.sql("SELECT session_key FROM chat_sessions")}

    def hidden_at(self, key: str):
        return self.sql("SELECT hidden_at FROM chat_sessions WHERE session_key = ?", (key,))[0][0]

    def marker(self):
        rows = self.sql("SELECT value FROM automation_settings WHERE key = ?", (DRY_RUN_SETTING_KEY,))
        return float(rows[0][0]) if rows else None


@pytest_asyncio.fixture
async def h(tmp_path, monkeypatch):
    # Most tests have one chat per automation, which the "20 most recent" lock would always keep: it is off here and
    # turned back on by the tests of the ranking.
    monkeypatch.setattr(retention_module, "KEEP_LATEST_PER_AUTOMATION", 0)
    path = tmp_path / "sessions.db"
    clock = Clock()
    chat_store = ChatStore(db_path=str(path))
    automation_store = AutomationStore(db_path=str(path), clock=clock)
    await chat_store.initialize()
    await automation_store.initialize()
    yield Harness(path, chat_store, automation_store, clock)
    await chat_store.close()
    await automation_store.close()


async def _armed_pass(h: Harness, retention=None) -> dict:
    """A dry-run now, then a pass a day and an hour later (the grace period over)."""
    retention = retention or h.retention()
    await retention.run_pass()
    h.clock.at += DAY + 3600
    return await retention.run_pass()


# -- the dry-run and the grace period ----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_first_pass_is_a_dry_run_that_lists_and_stores_the_marker(h):
    run_id = await h.chat("proj::claude::old")

    report = await h.retention().run_pass()

    assert report["mode"] == "dry-run" and report["candidates"] == 1 and report["deleted"] == 0
    assert h.keys() == {"proj::claude::old"}
    assert h.marker() == NOW
    assert h.lines[0].startswith("==> Retenção de chats de automação: modo=dry-run")
    assert any("chat=proj::claude::old" in line and f"run={run_id}" in line and "automação=1" in line
               and "idade=40d" in line for line in h.lines[1:])


@pytest.mark.asyncio
async def test_a_pass_inside_the_grace_period_stays_a_dry_run_and_keeps_the_marker(h):
    await h.chat("proj::claude::old")
    retention = h.retention()
    await retention.run_pass()

    h.clock.at += DAY - 60
    report = await retention.run_pass()

    assert report["mode"] == "dry-run" and report["deleted"] == 0
    assert h.marker() == NOW
    assert h.keys() == {"proj::claude::old"}


@pytest.mark.asyncio
async def test_a_pass_after_the_grace_period_erases_the_chat_and_its_events_and_keeps_the_run(h):
    run_id = await h.chat("proj::claude::old")
    h.sql("INSERT INTO automation_run_attempts (id, run_id, attempt_no, agent_id, agent_kind, status, "
          "chat_session_key, started_at) VALUES ('att-1', ?, 1, 'claude', 'claude', 'succeeded', ?, 1.0)",
          (run_id, "proj::claude::old"))

    report = await _armed_pass(h)

    assert report["mode"] == "armed" and report["deleted"] == 1
    assert h.deleted == ["proj::claude::old"]
    assert h.sql("SELECT COUNT(*) FROM chat_events WHERE session_key = 'proj::claude::old'") == [(0,)]
    assert h.sql("SELECT COUNT(*) FROM chat_sessions") == [(0,)]
    assert h.sql("SELECT id, status FROM automation_runs") == [(run_id, "succeeded")]
    assert h.sql("SELECT chat_session_key FROM automation_run_attempts") == [("proj::claude::old",)]
    assert "modo=armado" in h.lines[-1] and "apagados=1" in h.lines[-1]


@pytest.mark.asyncio
async def test_with_the_switch_off_no_pass_ever_erases(h):
    await h.chat("proj::claude::old")
    retention = h.retention(armed=False)

    for _ in range(3):
        report = await retention.run_pass()
        h.clock.at += 2 * DAY

    assert report["mode"] == "dry-run" and h.deleted == [] and h.keys() == {"proj::claude::old"}


@pytest.mark.asyncio
async def test_a_pass_with_nothing_to_erase_writes_no_marker(h):
    await h.chat("proj::claude::new", age_days=2)

    report = await h.retention().run_pass()

    assert report["candidates"] == 0 and h.marker() is None
    assert h.sql("SELECT COUNT(*) FROM automation_settings") == [(0,)]


@pytest.mark.asyncio
async def test_the_marker_survives_a_restart_and_a_new_instance_does_not_start_over(h):
    await h.chat("proj::claude::old")
    await h.retention().run_pass()

    h.clock.at += DAY + 60
    report = await h.retention().run_pass()  # another instance: a restart

    assert report["mode"] == "armed" and report["deleted"] == 1
    assert h.marker() == NOW


@pytest.mark.asyncio
async def test_an_unreadable_marker_arms_nothing_and_is_written_again(h):
    await h.chat("proj::claude::old")
    h.sql("INSERT INTO automation_settings (key, value, updated_at) VALUES (?, 'garbage', 1.0)", (DRY_RUN_SETTING_KEY,))

    report = await h.retention().run_pass()

    assert report["mode"] == "dry-run" and h.deleted == []
    assert h.marker() == NOW


# -- criterion 3: what is never erased ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["queued", "running", "waiting_retry", "waiting_answers"])
async def test_a_chat_of_a_run_that_is_not_over_is_never_erased(h, status):
    await h.chat("proj::claude::active", status=status)

    report = await _armed_pass(h)

    assert h.deleted == [] and report["skipped"]["run_active"] == 1


@pytest.mark.asyncio
async def test_a_chat_with_a_policy_is_never_erased(h):
    await h.chat("proj::claude::policy", policy={"mode": "tool_list", "allowed_tools": [], "run_id": "x"})

    report = await _armed_pass(h)

    assert h.deleted == [] and report["skipped"]["policy_active"] == 1


@pytest.mark.asyncio
async def test_a_live_or_terminal_owned_chat_is_never_erased(h):
    await h.chat("proj::claude::busy")
    h.busy.add("proj::claude::busy")

    report = await _armed_pass(h)

    assert h.deleted == [] and report["skipped"]["busy"] == 1


@pytest.mark.asyncio
async def test_a_chat_a_person_continued_is_never_erased_but_an_import_does_not_count(h):
    await h.chat("proj::claude::person")
    await h.chat("proj::claude::imported")
    ended = NOW - 40 * DAY
    h.event("proj::claude::person", 2, ended + 10, "message.user", '{"text": "hi", "origin": "ui"}')
    h.event("proj::claude::imported", 2, ended + 10, "message.user", '{"text": "old", "origin": "import"}')

    report = await _armed_pass(h)

    assert h.deleted == ["proj::claude::imported"]
    assert report["skipped"]["person_continued"] == 1


@pytest.mark.asyncio
async def test_c1_the_age_counts_from_the_later_of_the_run_end_and_the_last_activity(h):
    await h.chat("proj::claude::recent-activity", age_days=40, updated_days=10)
    await h.chat("proj::claude::recent-run", age_days=28)

    report = await _armed_pass(h)

    assert h.deleted == [] and report["skipped"]["too_new"] == 2


@pytest.mark.asyncio
async def test_a_terminal_run_without_an_end_counts_from_its_creation(h):
    h.clock.at = NOW - 40 * DAY  # the run is created 40 days ago, failed at insertion: no `ended_at`
    run_id = await h.run(status="failed", ended_at=None)
    h.clock.at = NOW
    await h.chat_store.create_chat_session({
        "session_key": "proj::claude::no-end", "project_ref": "proj", "agent_id": "claude", "cwd": "C:/proj",
        "origin": "automation", "automation_run_id": run_id, "created_at": NOW - 40 * DAY,
        "updated_at": NOW - 40 * DAY,
    })
    retention = h.retention()

    first = await retention.run_pass()
    assert first["hidden"] == 1 and h.hidden_at("proj::claude::no-end") == NOW - 40 * DAY
    h.clock.at += DAY + 60
    await retention.run_pass()

    assert h.deleted == ["proj::claude::no-end"]


@pytest.mark.asyncio
async def test_an_orphan_chat_is_reported_and_never_hidden_nor_erased(h):
    await h.chat("proj::claude::no-run-id", run=False, hidden=False)
    await h.chat("proj::claude::gone-run", hidden=True)
    h.sql("DELETE FROM automation_runs")

    report = await _armed_pass(h)

    assert h.deleted == [] and report["skipped"]["orphan"] == 1  # the hidden one is counted; the visible one stays
    assert h.hidden_at("proj::claude::no-run-id") is None
    assert "orphan:1" in h.lines[-1]


@pytest.mark.asyncio
async def test_the_20_most_recent_chats_of_an_automation_are_kept(h, monkeypatch):
    monkeypatch.setattr(retention_module, "KEEP_LATEST_PER_AUTOMATION", KEEP_LATEST_PER_AUTOMATION)
    for index in range(KEEP_LATEST_PER_AUTOMATION + 5):
        await h.chat(f"proj::claude::c{index:02d}", age_days=40 + index)  # c00 is the most recent
    await h.chat("proj::claude::other", automation_id=2, age_days=90)

    report = await _armed_pass(h)

    assert sorted(h.deleted) == sorted([f"proj::claude::c{i:02d}" for i in range(20, 25)])
    assert report["skipped"]["recent_20"] == 21  # 20 of automation 1 and the only one of automation 2


@pytest.mark.asyncio
async def test_the_ranking_counts_visible_chats_too(h, monkeypatch):
    """A chat still visible (a person continued it) holds its place among the 20 of its automation."""
    monkeypatch.setattr(retention_module, "KEEP_LATEST_PER_AUTOMATION", KEEP_LATEST_PER_AUTOMATION)
    for index in range(KEEP_LATEST_PER_AUTOMATION):
        await h.chat(f"proj::claude::v{index:02d}", age_days=31 + index / 10, hidden=False)
        h.event(f"proj::claude::v{index:02d}", 2, NOW - 30 * DAY, "message.user", '{"text": "x", "origin": "ui"}')
    await h.chat("proj::claude::oldest", age_days=60)

    await _armed_pass(h)

    assert h.deleted == ["proj::claude::oldest"]


@pytest.mark.asyncio
async def test_a_pass_erases_at_most_its_limit_and_the_next_one_takes_the_rest(h, monkeypatch):
    monkeypatch.setattr(retention_module, "MAX_DELETIONS_PER_PASS", 2)
    for index in range(3):
        await h.chat(f"proj::claude::k{index}", automation_id=index + 1, age_days=40 + index)
    retention = h.retention()

    first = await _armed_pass(h, retention)
    second = await retention.run_pass()

    assert (first["deleted"], second["deleted"]) == (2, 1)
    assert h.deleted == ["proj::claude::k2", "proj::claude::k1", "proj::claude::k0"]  # oldest first


@pytest.mark.asyncio
async def test_passes_are_idempotent(h):
    await h.chat("proj::claude::old")
    await h.chat("proj::claude::new", age_days=3)
    retention = h.retention()
    await _armed_pass(h, retention)

    reports = [await retention.run_pass() for _ in range(3)]

    assert [report["deleted"] for report in reports] == [0, 0, 0]
    assert reports[0] == reports[1] == reports[2]
    assert h.keys() == {"proj::claude::new"}


@pytest.mark.asyncio
async def test_a_chat_that_changed_after_it_was_selected_is_skipped(h):
    await h.chat("proj::claude::raced")
    retention = h.retention()
    await retention.run_pass()
    h.clock.at += DAY + 60

    async def person_writes(key):
        # New activity between the selection and the lock (an event moves `updated_at`).
        h.sql("UPDATE chat_sessions SET updated_at = ? WHERE session_key = ?", (NOW, key))

    h.inside_lock = person_writes
    report = await retention.run_pass()

    assert h.deleted == [] and report["skipped"]["changed"] == 1


@pytest.mark.asyncio
async def test_a_chat_unhidden_after_it_was_selected_is_skipped(h):
    await h.chat("proj::claude::raced")
    retention = h.retention()
    await retention.run_pass()
    h.clock.at += DAY + 60

    async def person_opens(key):
        await h.chat_store.clear_hidden(key)

    h.inside_lock = person_opens
    report = await retention.run_pass()

    assert h.deleted == [] and report["skipped"]["changed"] == 1


# -- step 1: the legacy is hidden --------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_legacy_is_hidden_at_the_end_of_its_run_without_moving_its_activity(h):
    await h.chat("proj::claude::legacy", age_days=3, hidden=False)
    await h.chat("proj::claude::continued", age_days=3, hidden=False)
    h.event("proj::claude::continued", 2, NOW - 2 * DAY, "message.user", '{"text": "hi", "origin": "ui"}')
    await h.chat("proj::claude::running", status="running", hidden=False)
    before = h.sql("SELECT updated_at FROM chat_sessions WHERE session_key = 'proj::claude::legacy'")

    report = await h.retention(armed=False).run_pass()

    assert report["hidden"] == 1
    assert h.hidden_at("proj::claude::legacy") == NOW - 3 * DAY
    assert h.sql("SELECT updated_at FROM chat_sessions WHERE session_key = 'proj::claude::legacy'") == before
    assert h.hidden_at("proj::claude::continued") is None
    assert h.hidden_at("proj::claude::running") is None
    assert h.deleted == []


@pytest.mark.asyncio
async def test_a_manual_chat_is_never_touched(h):
    await h.chat_store.create_chat_session({
        "session_key": "proj::claude::manual", "project_ref": "proj", "agent_id": "claude", "cwd": "C:/proj",
        "created_at": NOW - 90 * DAY, "updated_at": NOW - 90 * DAY,
    })

    report = await _armed_pass(h)

    assert report["hidden"] == 0 and h.deleted == [] and h.hidden_at("proj::claude::manual") is None


# -- criterion 7: the log and the failures -----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_log_carries_no_content(h):
    await h.chat("proj::claude::old")
    await h.chat("proj::claude::kept", age_days=2)

    await _armed_pass(h, h.retention(armed=False))
    await _armed_pass(h)

    text = "\n".join(h.lines)
    for secret in (SECRET_PROMPT, SECRET_NAME, SECRET_TITLE, SECRET_DETAIL, "C:/proj"):
        assert secret not in text


@pytest.mark.asyncio
async def test_a_failing_pass_is_logged_by_type_only_and_never_raises(h, caplog):
    await h.chat("proj::claude::old")

    async def broken(_origin):
        raise RuntimeError(SECRET_PROMPT)

    h.chat_store.list_retention_rows = broken
    retention = h.retention()

    assert await retention.run_boot_pass() is None
    assert "RuntimeError" in caplog.text and SECRET_PROMPT not in caplog.text


@pytest.mark.asyncio
async def test_start_and_shutdown_run_the_periodic_task(h):
    await h.chat("proj::claude::old")
    retention = h.retention(armed=False)

    retention.start(interval=0.01)
    for _ in range(100):
        if len(h.lines) >= 2:
            break
        await asyncio.sleep(0.01)
    await retention.shutdown()

    assert any(line.startswith("==> Retenção de chats de automação") for line in h.lines)
    assert retention._task is None
