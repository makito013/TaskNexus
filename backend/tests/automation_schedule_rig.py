"""A rig for the time triggers of phase 3: the card event rig (real `CardStore`, real `AutomationStore`, the real runner,
fake executors that record the `AttemptSpec`) plus one `AutomationClock` over its fake wall, and the real
`TimeTriggers` wired into the runner as `main.py` does. Nothing sleeps for real time: a test moves the clock, runs a
pass and lets the pump drain."""
from __future__ import annotations

import asyncio
from datetime import datetime
from zoneinfo import ZoneInfo

from app.automation import schedule_rules
from app.automation.clock import AutomationClock
from app.automation.executors.base import TurnEnded
from app.automation.scheduler import TimeTriggers
from tests.automation_event_rig import AGENT_KINDS, PROJECT, Rig, automation_values

SP = ZoneInfo("America/Sao_Paulo")
NY = ZoneInfo("America/New_York")
TERMINAL_COMMAND = "Write-Output $env:TN_TRIGGER_DATE"


def local(zone, *parts) -> float:
    return datetime(*parts, tzinfo=zone).timestamp()


class ScheduleRig(Rig):
    def __init__(self, tmp_path, *, zone: str = "America/Sao_Paulo", start: float | None = None, **kwargs):
        super().__init__(tmp_path, **kwargs)
        if start is not None:
            self.clock.now = start
        self.detected = zone
        self.zone_clock = AutomationClock(wall=self.clock, detect=lambda: (self.detected, None))

    async def start(self) -> "ScheduleRig":
        await super().start()
        self.deps.list_due_cards = self.cards.list_due_cards
        self.runner._now_local = self.zone_clock.local_now
        self.triggers = self._new_triggers()
        self.runner.time_triggers = self.triggers
        return self

    def _new_triggers(self) -> TimeTriggers:
        return TimeTriggers(
            store=self.store, runner_enqueue=self.runner.enqueue_schedule, deps=self.deps, clock=self.zone_clock,
            events=self.runner.events,
        )

    async def reboot(self) -> None:
        """A server restart: the runner (and its pump) stops, a new runner and a new `TimeTriggers` start on the same
        database, with the memory of the passes empty (contingency C65). The executors are the same fakes."""
        from app.automation.runner import AutomationRunner

        await self.runner.shutdown()
        self.runner = AutomationRunner(
            store=self.store, registry=self.runner.registry, deps=self.deps, events=self.runner.events,
            max_concurrent=self.runner.max_concurrent, clock=self.clock, now_local=self.zone_clock.local_now,
            schedule=self._schedule,
        )
        self.dispatcher.runner = self.runner
        self.triggers = self._new_triggers()
        self.runner.time_triggers = self.triggers
        await self.runner.reconcile_on_boot()
        await self.runner.start_after_boot()  # the order of the lifespan: reconcile, then the owed moves and the pump

    # -- helpers ----------------------------------------------------------------------------------------------

    async def schedule(self, config: dict, *, agent: str = "bash", command: str = TERMINAL_COMMAND, **overrides) -> dict:
        """A time automation that is on, saved as the service would at `now`: the watermark at now, the zone of a
        wall-clock rule, the anchor of an `interval` one interval ahead (the pass computes the rest)."""
        config = {"skip_missed": False, **config}
        now = self.clock()
        wall = config["kind"] in schedule_rules.WALL_KINDS
        state = {
            "schedule_checked_at": now,
            "schedule_zone": self.zone_clock.zone().name if wall else None,
            "next_fire_at": now + config["every_minutes"] * 60.0 if config["kind"] == "interval" else None,
        }
        values = automation_values(**{
            "name": "Scheduled", "trigger_type": "schedule", "trigger_config": config, "command": command,
            "agent_id": agent, "agent_kind": AGENT_KINDS[agent], "use_card_folder": False,
            "allowed_tools": ["Read"] if AGENT_KINDS[agent] == "claude" else [], **overrides,
        })
        return await self.store.create_automation(values, state)

    async def tick(self, to: float | None = None) -> None:
        """Move the clock (when `to` is given), run one pass at that instant and let the pump open what is due."""
        if to is not None:
            assert to >= self.clock.now, "the rig's clock only goes forward here; set rig.clock.now for a jump back"
            self.clock.now = to
        await self.triggers.run_pass(self.clock())
        self.runner.wake()
        await self.idle()

    async def idle(self) -> None:
        """The pump is idle AND no pass of the time triggers is in flight: a pass the pump started on the last wake-up
        must end before a test moves the clock, or it would end "after" the jump and hide the gap (the memory of the
        passes is the end of the last one)."""
        await super().idle()
        for _ in range(400):
            if not self.triggers._lock.locked():
                break
            await asyncio.sleep(0.005)
        else:
            raise AssertionError("the pass of the time triggers never ended")
        await super().idle()

    async def until_status(self, run_id: str, *statuses: str) -> dict:
        """Wait until the run reaches one of `statuses` (an attempt settles in its own task)."""
        for _ in range(400):
            run = await self.store.get_run(run_id)
            if run["status"] in statuses:
                return run
            await asyncio.sleep(0.005)
        raise AssertionError(f"run {run_id} never reached {statuses}: {run['status']}")

    async def warm_up(self) -> None:
        """An empty first pass (contingency C65): without it the first occurrence of a test would count as one that
        came due before the server started."""
        await self.triggers.run_pass(self.clock())

    async def automation_row(self, automation_id: int) -> dict:
        return await self.store.get_automation(automation_id, include_deleted=True)

    def started(self, executor=None) -> list:
        return list((executor or self.terminal).specs)

    async def finish_all(self, executor=None) -> None:
        await super().finish_all(executor or self.terminal)

    async def finish_with(self, event, executor=None) -> None:
        executor = executor or self.terminal
        ended = getattr(executor, "ended", 0)
        for sink in executor.sinks[ended:]:
            sink(event)
        executor.ended = len(executor.sinks)
        await self.idle()


async def make_schedule_rig(tmp_path, **kwargs) -> ScheduleRig:
    return await ScheduleRig(tmp_path, **kwargs).start()


__all__ = ["NY", "PROJECT", "SP", "ScheduleRig", "TERMINAL_COMMAND", "TurnEnded", "local", "make_schedule_rig"]
