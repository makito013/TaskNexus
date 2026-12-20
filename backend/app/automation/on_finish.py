"""The final step of a run, "Ao finalizar" (ADR-AUT-16, RF11-RF13, CA21-CA28).

It runs after the main work is written (`main_outcome`), while the run is still `running` and holds its slot and its
pair, in this order: the custom text in the same chat or terminal (a second turn), then the attempt is closed, then the
card is moved (only if it is still in the column it had when the run fired), then the user is notified. A step that
fails becomes a warning and never changes the main state nor starts a retry; a cancel during the step stops the custom
turn and the move, and the run still ends with its main state. A `failed` run (retries used up included) only notifies.

Warnings use the codes the screen reads: `on_finish_failed {step, reason}` (step `custom`, `move` or `notify`),
`move_skipped {reason}` (`card_gone`, `not_in_column`, `column_gone`, `user_cancelled`, `step_failed`, `no_card`,
`unavailable`), `on_finish_tools_denied {tools}` and `notify_unavailable`. Logs hold ids and codes only (RNF04).
"""
from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

from .executors.base import TurnEnded

logger = logging.getLogger(__name__)

SUCCESS_STATUSES = ("succeeded", "succeeded_with_warnings")
_MOVE_RESULTS = {"gone": "card_gone", "not_in_column": "not_in_column", "column_gone": "column_gone"}


def configured_steps(snapshot: dict) -> dict:
    """The `on_finish` of a run's snapshot with only the steps that are on (a snapshot of phase 1 has none)."""
    config = snapshot.get("on_finish") or {}
    if not isinstance(config, dict):
        return {}
    return {name: config[name] for name in ("notify", "move_to_column", "custom") if config.get(name)}


def failed_step(step: str, reason: str) -> dict:
    return {"code": "on_finish_failed", "step": step, "reason": reason}


def move_skipped(reason: str) -> dict:
    return {"code": "move_skipped", "reason": reason}


@dataclass
class FinalStepIO:
    """What the runner lends the final step of one attempt."""

    handle: Any  # the attempt's handle: `send(text) -> generation`, `quiesce()`
    events: asyncio.Queue  # the attempt's queue of executor events (and the runner's cancel marker)
    cancel_marker: object
    # The text as the agent gets it, with the warnings of the step (contract C20: a slash command nobody has); a bare
    # `str` is taken too. Raises when it cannot be sent.
    render_custom: Callable[[str], Awaitable[str | tuple[str, tuple[dict, ...]]]]
    close: Callable[[], Awaitable[None]]  # closes the attempt (once)
    cancel_asked: Callable[[], Awaitable[bool]]  # the user asked to cancel the run (read from the table)


@dataclass
class FinalStepResult:
    warnings: list[dict] = field(default_factory=list)
    state: str = "done"  # `on_finish_state`: done | failed | skipped
    attention_at: float | None = None


class OnFinishStep:
    def __init__(self, *, deps, clock: Callable[[], float]):
        self.deps = deps
        self._clock = clock

    async def run(self, run: dict, main_outcome: str, io: FinalStepIO) -> FinalStepResult:
        """The final step of a run whose main work succeeded. Never raises (each step turns its own failure into a
        warning); the caller writes the final state with what it returns."""
        steps = configured_steps(run["automation_snapshot"])
        result = FinalStepResult()
        verdict = "ok"
        if "custom" in steps:
            verdict = await self._custom(run, steps["custom"], io, result)
        await self._close(run["id"], io)
        if "move_to_column" in steps:
            if verdict == "ok" and await self._cancel_asked(run["id"], io):
                verdict = "cancelled"
            if verdict == "cancelled":
                result.warnings.append(move_skipped("user_cancelled"))
            elif verdict == "failed":
                result.warnings.append(move_skipped("step_failed"))
            else:
                result.warnings.extend(await self._move(run, steps["move_to_column"]))
        if "notify" in steps:
            # The run ends with its main state even after a cancel of the final step: the notice reports that state.
            await self._notify(run, main_outcome, result)
        if any(warning["code"] == "on_finish_failed" for warning in result.warnings):
            result.state = "failed"
        elif verdict == "cancelled":
            result.state = "skipped"
        return result

    async def notify_only(self, run: dict, status: str) -> FinalStepResult:
        """A run that ended `failed` (its retries used up included): only the notice, when it is configured."""
        result = FinalStepResult()
        if "notify" in configured_steps(run["automation_snapshot"]):
            await self._notify(run, status, result)
        return result

    # -- the custom text (a second turn in the same chat or terminal) ----------------------------------------------

    async def _custom(self, run: dict, text: str, io: FinalStepIO, result: FinalStepResult) -> str:
        """`ok`, `failed` or `cancelled`. The budget of the turn is the run's own time limit."""
        run_id = run["id"]
        try:
            rendered = await io.render_custom(text)
            pending: tuple = ()
            if isinstance(rendered, tuple):
                rendered, pending = rendered
        except Exception as exc:  # noqa: BLE001 - a refusal (variable, slash command, size) is a failed step
            logger.info("automation run %s: the custom step cannot be sent (%s)", run_id, getattr(exc, "code", type(exc).__name__))
            result.warnings.append(failed_step("custom", "step_failed"))
            return "failed"
        # What the main turn left in the queue (a late inactivity end, a live event) is not the end of this turn;
        # a cancel among it still counts.
        if self._drain(io) or await self._cancel_asked(run_id, io):
            result.warnings.append(failed_step("custom", "user_cancelled"))
            return "cancelled"
        try:
            generation = await io.handle.send(rendered)
        except Exception as exc:  # noqa: BLE001 - the chat or the terminal is gone, or takes no second turn
            logger.info("automation run %s: sending the custom step failed (%s)", run_id, type(exc).__name__)
            result.warnings.append(failed_step("custom", "step_failed"))
            return "failed"
        # The text reached the agent: its warnings stand now (a step never sent has none of them, only its failure).
        result.warnings.extend(pending)
        event = await self._turn_end(io, generation, run["automation_snapshot"].get("max_duration_seconds"))
        if event is io.cancel_marker:
            result.warnings.append(failed_step("custom", "user_cancelled"))
            return "cancelled"
        if event is None:
            logger.info("automation run %s: the custom step did not end in time", run_id)
            result.warnings.append(failed_step("custom", "timeout"))
            return "failed"
        if not isinstance(event, TurnEnded):
            logger.info("automation run %s: the custom step failed (%s)", run_id, type(event).__name__)
            result.warnings.append(failed_step("custom", "step_failed"))
            return "failed"
        if event.denials:
            result.warnings.append({"code": "on_finish_tools_denied", "tools": list(event.denials)})
        return "ok"

    @staticmethod
    def _drain(io: FinalStepIO) -> bool:
        """Empty the queue; True when a cancel was in it."""
        cancelled = False
        while not io.events.empty():
            if io.events.get_nowait() is io.cancel_marker:
                cancelled = True
        return cancelled

    @staticmethod
    async def _turn_end(io: FinalStepIO, generation: int, budget) -> Any:
        """The first event of this turn (an older generation is a leftover of the main turn), the cancel marker, or
        None when the budget ran out."""
        loop = asyncio.get_running_loop()
        try:
            seconds = float(budget)
        except (TypeError, ValueError):
            seconds = 0.0
        deadline = loop.time() + max(seconds, 0.0)
        while True:
            try:
                event = await asyncio.wait_for(io.events.get(), max(0.0, deadline - loop.time()))
            except asyncio.TimeoutError:
                return None
            if event is io.cancel_marker:
                return event
            if getattr(event, "generation", 0) >= generation:
                return event

    async def _cancel_asked(self, run_id: str, io: FinalStepIO) -> bool:
        try:
            return bool(await io.cancel_asked())
        except Exception:  # noqa: BLE001 - a read that fails never invents a cancel
            logger.warning("automation run %s: could not read whether a cancel was asked", run_id)
            return False

    @staticmethod
    async def _close(run_id: str, io: FinalStepIO) -> None:
        try:
            await io.close()
        except Exception:  # noqa: BLE001 - the runner's close logs its own failures; the step goes on
            logger.exception("automation run %s: closing the attempt before the final step failed", run_id)

    # -- move the card ---------------------------------------------------------------------------------------------

    async def _move(self, run: dict, column: str) -> list[dict]:
        """`move_if_status` with the column the card had when the run fired: a card the agent (or anyone) already
        moved, a deleted card or a deleted destination is skipped with a warning (CA22). The event of this move
        carries the run as its cause, so it never fires the same automation on the same card again (CA27)."""
        run_id = run["id"]
        if self.deps.move_card_if_in is None:
            return [move_skipped("unavailable")]
        expected = ((run.get("context") or {}).get("values") or {}).get("card.column")
        if run["card_id"] is None or not expected:
            return [move_skipped("no_card")]
        try:
            columns = await self.deps.list_columns()
            if column not in {item["slug"] for item in columns}:
                return [move_skipped("column_gone")]
            outcome = await self.deps.move_card_if_in(
                run["card_id"], expected_status=expected, status=column,
                ultima_atualizacao_por=f"automation:{run_id}", cause=run_id,
            )
        except Exception:  # noqa: BLE001
            logger.exception("automation run %s: moving the card failed", run_id)
            return [failed_step("move", "step_failed")]
        if outcome == "moved":
            logger.info("automation run %s moved card %s", run_id, run["card_id"])
            return []
        logger.info("automation run %s: the move of card %s was skipped (%s)", run_id, run["card_id"], outcome)
        return [move_skipped(_MOVE_RESULTS.get(outcome, "step_failed"))]

    # -- notify ------------------------------------------------------------------------------------------------------

    async def _notify(self, run: dict, status: str, result: FinalStepResult) -> None:
        """The "asks for attention" mark of the run (CA28). Card 95: automations never notify the user, so the
        production `notify_run` answers "suppressed" (no push) and the mark is still set, like the quiet hours (the
        user's choice). "sent" is kept for a `notify_run` that does push; with no keys or no subscribed device the run
        gets `notify_unavailable` and no mark."""
        run_id = run["id"]
        if self.deps.notify_run is None:
            result.warnings.append({"code": "notify_unavailable"})
            return
        try:
            verdict = await self.deps.notify_run(run, status)
        except Exception:  # noqa: BLE001
            logger.exception("automation run %s: the notice failed", run_id)
            result.warnings.append(failed_step("notify", "step_failed"))
            return
        if verdict in ("sent", "quiet", "suppressed"):
            result.attention_at = self._clock()
        else:
            result.warnings.append({"code": "notify_unavailable"})
