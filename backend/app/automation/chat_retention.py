"""Retention of the automation chats (card 415).

At the end of a run its chat leaves the lists (`ChatService.end_unattended` sets `hidden_at`). This module does the
rest, on boot and then every few hours:

1. hides the automation chats that are still visible although their run ended and nobody continued them (the legacy
   of before card 415, or an `end_unattended` that failed);
2. erases, with their events, the hidden automation chats whose run ended more than 30 days ago, never touching a
   chat that is alive, owned by the terminal, still under a policy, of a run that is not over, continued by a person,
   or among the 20 most recent of its automation. The runs and their attempts are never touched: they are the
   history the card keeps (`automation_run_attempts.chat_session_key` is a logical reference with no foreign key).

The first pass that finds something to erase only logs it (dry-run) and stores the instant in `automation_settings`;
deletion is armed only by a pass at least a day later, so the owner has time to read the log, and a restart never
arms it early. `armed=False` keeps every pass a dry-run.

Everything comes in through the constructor: this module opens no database and reads no environment variable. The
log is one `print()` line per pass (production runs uvicorn at `--log-level warning`) plus, in a dry-run, one line
per candidate: session key, run id, automation id and age. Never a name, a title or a word of a conversation.
"""
from __future__ import annotations

import asyncio
import contextlib
import logging
import time
from collections import Counter
from datetime import datetime
from typing import Any, Awaitable, Callable

from .models import ACTIVE_RUN_STATUSES

logger = logging.getLogger(__name__)

AUTOMATION_ORIGIN = "automation"
RETENTION_SECONDS = 30 * 24 * 3600
PASS_INTERVAL_SECONDS = 6 * 3600
KEEP_LATEST_PER_AUTOMATION = 20
MAX_DELETIONS_PER_PASS = 200
LOG_CANDIDATES_CAP = 50
DRY_RUN_SETTING_KEY = "chat_retention.dry_run_at"  # in automation_settings: survives restarts
DRY_RUN_GRACE_SECONDS = 24 * 3600  # deletion is armed only a day after the first dry-run that listed something

# Why a hidden chat was not erased, in the order the checks run (the cheap ones first).
SKIP_REASONS = (
    "orphan", "run_active", "policy_active", "too_new", "recent_20", "busy", "person_continued", "changed",
)


def _run_end(run: dict) -> float:
    """When the run ended; a terminal run that never wrote `ended_at` falls back to its creation."""
    return run["ended_at"] if run.get("ended_at") is not None else run["created_at"]


def _activity(row: dict, run: dict) -> float:
    """C1: the later of the run's end and the chat's last activity."""
    return max(_run_end(run), row["updated_at"] or 0.0)


class AutomationChatRetention:
    def __init__(
        self, *, chat_store, automation_store, session_lock: Callable[[str], Any],
        is_session_busy: Callable[[str], Awaitable[bool]], delete_session: Callable[[str], Awaitable[None]],
        armed: bool = True, clock: Callable[[], float] = time.time, out: Callable[[str], None] | None = None,
    ):
        self._chat_store = chat_store
        self._automation_store = automation_store
        self._session_lock = session_lock
        self._is_session_busy = is_session_busy
        self._delete_session = delete_session
        self.armed = armed
        self._clock = clock
        self._out = out or (lambda line: print(line, flush=True))
        self._pass_lock = asyncio.Lock()
        self._task: asyncio.Task | None = None

    # -- life cycle -------------------------------------------------------------------------------------------------

    async def run_boot_pass(self) -> dict | None:
        """The pass of the boot, awaited before the app accepts connections. Never raises."""
        return await self._safe_pass()

    def start(self, interval: float = PASS_INTERVAL_SECONDS) -> None:
        """One periodic task: it sleeps `interval`, then runs a pass, for as long as the app serves."""
        if self._task is not None:
            return

        async def loop() -> None:
            while True:
                await asyncio.sleep(interval)
                await self._safe_pass()

        self._task = asyncio.get_running_loop().create_task(loop(), name="automation-chat-retention")

    async def shutdown(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

    async def _safe_pass(self) -> dict | None:
        try:
            return await self.run_pass()
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - housekeeping never ends the backend
            # The type only: a message could carry data of a row.
            logger.warning("chat retention: pass failed (%s)", type(exc).__name__)
            return None

    # -- one pass ---------------------------------------------------------------------------------------------------

    async def run_pass(self) -> dict:
        async with self._pass_lock:
            now = self._clock()
            rows = await self._chat_store.list_retention_rows(AUTOMATION_ORIGIN)
            runs = await self._automation_store.runs_by_ids([row["automation_run_id"] for row in rows])
            skipped: Counter[str] = Counter()

            hidden = await self._hide_finished(rows, runs)
            candidates = await self._candidates(rows, runs, now, skipped)

            marker = await self._marker()
            armed_now = self.armed and marker is not None and now - marker >= DRY_RUN_GRACE_SECONDS
            deleted = 0
            if armed_now:
                deleted = await self._delete(candidates, runs, skipped)
            elif marker is None and candidates:
                marker = now
                await self._automation_store.put_setting(DRY_RUN_SETTING_KEY, repr(now))

            report = {
                "mode": "armed" if armed_now else "dry-run", "hidden": hidden, "candidates": len(candidates),
                "deleted": deleted, "skipped": {reason: skipped[reason] for reason in SKIP_REASONS},
                "dry_run_at": marker,
            }
            self._log(report, [] if armed_now else candidates, runs, now)
            return report

    async def _hide_finished(self, rows: list[dict], runs: dict[str, dict]) -> int:
        """Step 1: every visible automation chat that passes the safety checks (no age, no ranking) is hidden, at the
        end of its run, never `now`: `updated_at` is not touched and the 30 days keep counting from the real end."""
        items = []
        for row in rows:
            if row["hidden_at"] is not None:
                continue
            run = runs.get(row["automation_run_id"])
            if await self._unsafe_reason(row, run) is None:
                items.append((row["session_key"], _run_end(run)))
        if not items:
            return 0
        changed = await self._chat_store.mark_hidden(items)
        hidden_at = dict(items)
        for row in rows:
            if row["session_key"] in hidden_at and row["hidden_at"] is None:
                row["hidden_at"] = hidden_at[row["session_key"]]
        return changed

    async def _unsafe_reason(self, row: dict, run: dict | None) -> str | None:
        """Criterion 3 and C1: why this chat may not be hidden or erased, or None."""
        return self._static_reason(row, run) or await self._live_reason(row, run)

    @staticmethod
    def _static_reason(row: dict, run: dict | None) -> str | None:
        """The checks that read nothing more: a run that exists (C1: an orphan is reported, never erased), is over,
        and left no policy on the chat."""
        if not row["automation_run_id"] or run is None:
            return "orphan"
        if run["status"] in ACTIVE_RUN_STATUSES:
            return "run_active"
        if row["unattended_policy"] is not None:
            return "policy_active"
        return None

    async def _live_reason(self, row: dict, run: dict) -> str | None:
        """Nothing alive or terminal-owned for the key, and no person wrote after the run ended."""
        if await self._is_session_busy(row["session_key"]):
            return "busy"
        if await self._chat_store.has_user_message_after(row["session_key"], _run_end(run)):
            return "person_continued"
        return None

    async def _candidates(
        self, rows: list[dict], runs: dict[str, dict], now: float, skipped: Counter,
    ) -> list[dict]:
        """Steps 2 and 3: the hidden chats that may go, oldest activity first."""
        keep = self._latest_per_automation(rows, runs)
        candidates = []
        for row in rows:
            if row["hidden_at"] is None:
                continue
            run = runs.get(row["automation_run_id"])
            reason = await self._candidate_reason(row, run, now, keep)
            if reason is not None:
                skipped[reason] += 1
            else:
                candidates.append(row)
        candidates.sort(key=lambda row: (_activity(row, runs[row["automation_run_id"]]), row["session_key"]))
        return candidates

    async def _candidate_reason(self, row: dict, run: dict | None, now: float, keep: set[str]) -> str | None:
        # The cheap checks first, then the age and the ranking, then the ones that read more.
        reason = self._static_reason(row, run)
        if reason is not None:
            return reason
        if _activity(row, run) + RETENTION_SECONDS > now:
            return "too_new"
        if row["session_key"] in keep:
            return "recent_20"
        return await self._live_reason(row, run)

    @staticmethod
    def _latest_per_automation(rows: list[dict], runs: dict[str, dict]) -> set[str]:
        """C3: the `KEEP_LATEST_PER_AUTOMATION` most recent chats of each automation, hidden or not, never erased."""
        by_automation: dict[int, list[tuple[float, str]]] = {}
        for row in rows:
            run = runs.get(row["automation_run_id"])
            if run is None:
                continue
            by_automation.setdefault(run["automation_id"], []).append((_activity(row, run), row["session_key"]))
        keep: set[str] = set()
        for entries in by_automation.values():
            entries.sort(reverse=True)
            keep.update(key for _activity_at, key in entries[:KEEP_LATEST_PER_AUTOMATION])
        return keep

    async def _marker(self) -> float | None:
        raw = await self._automation_store.get_setting(DRY_RUN_SETTING_KEY)
        if raw is None:
            return None
        try:
            return float(raw)
        except ValueError:
            # An unreadable marker never arms anything: the next pass that lists candidates writes a new one.
            logger.warning("chat retention: the dry-run marker is unreadable; starting over")
            await self._automation_store.put_setting(DRY_RUN_SETTING_KEY, None)
            return None

    async def _delete(self, candidates: list[dict], runs: dict[str, dict], skipped: Counter) -> int:
        """Step 5: one key at a time, under its session lock, each one checked again against the row as it is now. The
        rest of a long list waits for the next pass."""
        deleted = 0
        for row in candidates[:MAX_DELETIONS_PER_PASS]:
            key = row["session_key"]
            async with self._session_lock(key):
                reason = await self._changed_reason(row, runs[row["automation_run_id"]])
                if reason is None:
                    await self._delete_session(key)
                    deleted += 1
                else:
                    skipped[reason] += 1
            await asyncio.sleep(0)
        return deleted

    async def _changed_reason(self, selected: dict, run: dict) -> str | None:
        """Under the lock: the row still exists, is still hidden, has no policy and no new activity since it was
        selected, its run is still over, nothing is alive for it and no person wrote after the run."""
        current = await self._chat_store.get_chat_session(selected["session_key"])
        if current is None:
            return "changed"
        if current.get("hidden_at") is None or current.get("updated_at") != selected["updated_at"]:
            return "changed"
        if current.get("unattended_policy") is not None:
            return "policy_active"
        latest = (await self._automation_store.runs_by_ids([run["id"]])).get(run["id"])
        if latest is None or latest["status"] in ACTIVE_RUN_STATUSES:
            return "run_active"
        return await self._live_reason(selected, latest)

    # -- the log ----------------------------------------------------------------------------------------------------

    def _log(self, report: dict, candidates: list[dict], runs: dict[str, dict], now: float) -> None:
        skipped = ", ".join(f"{reason}:{count}" for reason, count in report["skipped"].items())
        marker = report["dry_run_at"]
        since = datetime.fromtimestamp(marker).isoformat(timespec="seconds") if marker is not None else "nenhum"
        mode = "armado" if report["mode"] == "armed" else "dry-run"
        self._out(
            f"==> Retenção de chats de automação: modo={mode} ocultados={report['hidden']} "
            f"candidatos={report['candidates']} apagados={report['deleted']} pulados={{{skipped}}} "
            f"dry-run desde={since}"
        )
        # Capped: a big legacy never repeats thousands of lines every pass; the header carries the full count.
        if len(candidates) > LOG_CANDIDATES_CAP:
            self._out(f"==>   (mostrando {LOG_CANDIDATES_CAP} de {len(candidates)} candidatos)")
        for row in candidates[:LOG_CANDIDATES_CAP]:
            run = runs[row["automation_run_id"]]
            age_days = (now - _activity(row, run)) / 86400
            self._out(
                f"==>   seria apagado: chat={row['session_key']} run={run['id']} "
                f"automação={run['automation_id']} idade={age_days:.0f}d"
            )
