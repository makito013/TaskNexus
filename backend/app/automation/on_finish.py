"""The final step of a run, "Ao finalizar" (ADR-AUT-16, RF11-RF13, CA21-CA28).

It runs after the main work is written (`main_outcome`), while the run is still `running` and holds its slot and its
pair, in this order: the attempt is closed, then the card is moved (always to one column, or to one that depends on
whether it has a question without an answer), then the user is notified. A step that fails becomes a warning and never
changes the main state nor starts a retry; a cancel during the step stops the move, and the run still ends with its main
state. A `failed` run (retries used up included) has no final step: the runner moves its card to `move_on_failure` and
calls `notify_only`. A snapshot of an older version may still hold a `custom` step: it is ignored.

Warnings use the codes the screen reads: `on_finish_failed {step, reason}` (step `move` or `notify`),
`move_skipped {reason}` (`card_gone`, `not_in_column`, `column_gone`, `user_cancelled`, `no_card`, `unavailable`) and
`notify_unavailable`. Logs hold ids and codes only (RNF04).
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Awaitable, Callable

from .card_moves import CardMoves, depends_on_questions, failed_step, move_skipped

logger = logging.getLogger(__name__)

SUCCESS_STATUSES = ("succeeded", "succeeded_with_warnings")


def configured_steps(snapshot: dict) -> dict:
    """The `on_finish` of a run's snapshot with only the steps of a success that are on (a snapshot of phase 1 has none).
    `move_on_failure` is not one of them: alone, it gives a successful run no final step."""
    config = snapshot.get("on_finish") or {}
    if not isinstance(config, dict):
        return {}
    steps = {name: config[name] for name in ("notify", "move_to_column") if config.get(name)}
    if depends_on_questions(snapshot):
        steps["move_by_questions"] = config["move_by_questions"]
    return steps


@dataclass
class FinalStepIO:
    """What the runner lends the final step of one attempt."""

    close: Callable[[], Awaitable[None]]  # closes the attempt (once)
    cancel_asked: Callable[[], Awaitable[bool]]  # the user asked to cancel the run (read from the table)


@dataclass
class FinalStepResult:
    warnings: list[dict] = field(default_factory=list)
    state: str = "done"  # `on_finish_state`: done | failed | skipped
    attention_at: float | None = None


class OnFinishStep:
    def __init__(self, *, deps, moves: CardMoves, clock: Callable[[], float]):
        self.deps = deps
        self._moves = moves
        self._clock = clock

    async def run(
        self, run: dict, main_outcome: str, io: FinalStepIO, *, questions_unread: bool = False,
    ) -> FinalStepResult:
        """The final step of a run whose main work succeeded. Never raises (each step turns its own failure into a
        warning); the caller writes the final state with what it returns. `questions_unread`: the run should pause on
        open questions and nobody could tell whether there is one, so its card does not move."""
        steps = configured_steps(run["automation_snapshot"])
        result = FinalStepResult()
        await self._close(run["id"], io)
        cancelled = move_skipped("user_cancelled")
        if questions_unread:
            result.warnings.append(failed_step("move", "step_failed"))
        elif "move_to_column" in steps or "move_by_questions" in steps:
            if await self._cancel_asked(run["id"], io):
                result.warnings.append(cancelled)
            else:
                result.warnings.extend(await self._moves.on_success(run))
        if "notify" in steps:
            # The run ends with its main state even after a cancel of the final step: the notice reports that state.
            await self._notify(run, main_outcome, result)
        if any(warning["code"] == "on_finish_failed" for warning in result.warnings):
            result.state = "failed"
        elif cancelled in result.warnings:
            result.state = "skipped"
        return result

    async def notify_only(self, run: dict, status: str) -> FinalStepResult:
        """The notice of a run that ended `failed` (its retries used up included), when it is configured."""
        result = FinalStepResult()
        if "notify" in configured_steps(run["automation_snapshot"]):
            await self._notify(run, status, result)
        return result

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
