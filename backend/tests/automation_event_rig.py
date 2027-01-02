"""A rig for the card event tests of phase 2: a real `CardStore`, a real `AutomationStore`, the real runner and
dispatcher wired like `main.py`, fake executors that record the `AttemptSpec`, and one injected clock shared by all.
The 5 s wait of an event never sleeps: a test moves the clock and wakes the runner."""
from __future__ import annotations

import asyncio
from dataclasses import replace
from types import SimpleNamespace

from app.automation.events import EventBus
from app.automation.executors.base import ExecutorRegistry
from app.automation.runner import AutomationRunner, RunnerDeps
from app.automation.store import AutomationStore
from app.automation.triggers import TriggerDispatcher
from app.card_store import CardStore
from tests.test_automation_runner import CAPS, FakeExecutor

PROJECT = "proj"
START = 1_800_000_000.0


class Clock:
    def __init__(self, now: float = START):
        self.now = now

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


class KindExecutor(FakeExecutor):
    """A fake executor of another kind of agent (its capabilities are the ones the real executor declares)."""

    def __init__(self, caps):
        super().__init__()
        self.agent_kind = caps.agent_kind
        self._caps = caps

    def capabilities(self):
        return self._caps


CODEX_CAPS = replace(
    CAPS, agent_kind="codex", panel="terminal", tool_allowlist=False, approve_all=False,
    structured_rate_limit=False, never_waits_for_approval="sandbox", max_duration_required=True, idle_end=True,
)
TERMINAL_CAPS = replace(
    CAPS, agent_kind="terminal", panel="terminal", tool_allowlist=False, approve_all=False, template_mode="env",
    structured_rate_limit=False, never_waits_for_approval="not_guaranteed",
    max_duration_required=True, idle_end=False,
)
# Lot 3.5 (F5): an Antigravity agent, registered under one of the aliases of the `gemini` kind (C23.1).
AGENT_KINDS = {"claude": "claude", "codex": "codex", "bash": "terminal", "agy": "antigravity"}


def automation_values(**overrides) -> dict:
    values = {
        "name": "On review", "product": "board", "trigger_type": "card_event",
        "trigger_config": {"event": "entered_column", "column": "em_revisao"},
        "command": "Review {{card.title}}", "params": [], "agent_id": "claude", "agent_kind": "claude", "model": None,
        "folder_ref": PROJECT, "use_card_folder": True, "permission_mode": "tool_list", "allowed_tools": ["Read"],
        "approve_all_confirmed_at": None, "max_duration_seconds": 3600, "idle_end_seconds": None, "enabled": True,
        "on_finish": {}, "retry_max": 0,
    }
    values.update(overrides)
    return values


class Rig:
    def __init__(self, tmp_path, *, project_exists=None, cards: CardStore | None = None):
        self.tmp_path = tmp_path
        self.clock = Clock()
        self.timers: list[float] = []  # the delays the runner armed
        # `cards`: the CardStore of the real app (its hooks write there); the rig then neither opens nor closes it.
        self._own_cards = cards is None
        self.cards = cards if cards is not None else CardStore(db_path=str(tmp_path / "cards.db"))
        self.store = AutomationStore(db_path=str(tmp_path / "automations.db"), clock=self.clock)
        self.executor = FakeExecutor()
        self.codex = KindExecutor(CODEX_CAPS)
        self.terminal = KindExecutor(TERMINAL_CAPS)
        self.published: list[tuple[str, dict]] = []
        self._project_exists = project_exists or (lambda ref: True)

    async def start(self) -> "Rig":
        if self._own_cards:
            await self.cards.initialize()
        await self.store.initialize()
        registry = ExecutorRegistry()
        for executor in (self.executor, self.codex, self.terminal):
            registry.register(executor)
        events = EventBus()
        events.subscribe(lambda topic, payload: self.published.append((topic, payload)))
        self.deps = RunnerDeps(
            get_card=self.cards.get, list_columns=self.cards.list_columns,
            get_agent=lambda agent_id: SimpleNamespace(id=agent_id, ia=AGENT_KINDS[agent_id]) if agent_id in AGENT_KINDS else None,
            resolve_folder=lambda ref, agent_id: (f"C:/work/{ref}", []),
            same_scope=lambda a, b: a.split("/")[0] == b.split("/")[0],
            project_exists=lambda ref: self._project_exists(ref),
            move_card_if_in=self.cards.move_if_status, count_open_questions=self.cards.count_open_questions,
            questions_state=self.cards.questions_state, list_questions=self.cards.list_questions,
        )
        self.runner = AutomationRunner(
            store=self.store, registry=registry, deps=self.deps, events=events, max_concurrent=3, clock=self.clock,
            schedule=self._schedule, wall_clock=self.clock,
        )
        self.runner.start()
        self.dispatcher = TriggerDispatcher(store=self.store, runner=self.runner, deps=self.deps, clock=self.clock)
        self._unsubscribe = self.cards.add_change_listener(self.dispatcher.on_card_change)
        self.dispatcher.start()
        return self

    def _schedule(self, delay, callback):
        self.timers.append(delay)
        return SimpleNamespace(cancel=lambda: None)

    async def stop(self) -> None:
        self._unsubscribe()
        await self.dispatcher.shutdown()
        await self.runner.shutdown()
        await self.store.close()
        if self._own_cards:
            await self.cards.close()

    # -- helpers ----------------------------------------------------------------------------------------------

    async def automation(self, **overrides) -> dict:
        return await self.store.create_automation(automation_values(**overrides))

    async def card(self, title="Card", status="a_fazer", project=PROJECT, **kwargs) -> int:
        return await self.cards.create(titulo=title, projeto_id=project, status=status, **kwargs)

    async def move(self, card_id: int, status: str, cause: str | None = None) -> None:
        await self.cards.update(card_id, status=status, ultima_atualizacao_por="bruno", cause=cause)

    async def settle(self) -> None:
        """Every card event received so far was admitted (or refused)."""
        await self.dispatcher.drain_for_tests()

    async def runs(self, automation_id: int | None = None, status: str | None = None) -> list[dict]:
        return list(reversed(await self.store.list_runs(status=status, automation_id=automation_id, limit=500)))

    async def open_due(self, seconds: float = 5.0) -> None:
        """Move the clock past the wait of an event and let the pump open what became due."""
        self.clock.advance(seconds)
        self.runner.wake()
        await self.idle()

    async def idle(self) -> None:
        """Let the pump finish its pass (no sleep of a fixed time: until nothing queued is due)."""
        for _ in range(200):
            await asyncio.sleep(0.005)
            if self.runner._wake.is_set():
                continue
            started = {spec.run_id for ex in (self.executor, self.codex, self.terminal) for spec in ex.specs}
            if not set(self.runner._queues) <= started:
                continue  # an attempt is still starting
            if self.runner._clock_monotonic() < self.runner._hold_until:
                return  # an attempt found no room: nothing opens until the test moves the clock
            due = await self.store.next_queued(self.clock())
            if due is None or len(self.runner._queues) >= self.runner.max_concurrent:
                return
        raise AssertionError("the pump never went idle")

    async def finish_all(self, executor=None) -> None:
        """End every open attempt of an executor as succeeded, the ones the pump opens meanwhile included: a run that
        ends gives its place to the next of the queue, sometimes before this looks at it."""
        from app.automation.executors.base import TurnEnded

        executor = executor or self.executor
        for _ in range(200):
            ended = getattr(executor, "ended", 0)
            executor.ended = len(executor.sinks)
            for sink in executor.sinks[ended:executor.ended]:
                sink(TurnEnded("ok"))
            await asyncio.sleep(0.005)
            if not self.runner._queues:
                return
        raise AssertionError("the runs never finished")


async def make_rig(tmp_path, **kwargs) -> Rig:
    return await Rig(tmp_path, **kwargs).start()
