"""Moving the card of a run without the agent (card 465): when its work begins, when it succeeds and when it fails.

Every move goes through `CardStore.move_if_status` from the column the card is expected in, so a card somebody else
moved is never pulled back. The column the automation last left the card in is kept in `automation_runs.card_column`.
Nothing here raises: a move that could not be made is a warning. Logs hold ids and codes only.
"""
from __future__ import annotations

import logging
from typing import Iterator

from .answer_wait import pauses_on_questions

logger = logging.getLogger(__name__)

_MOVE_RESULTS = {"gone": "card_gone", "not_in_column": "not_in_column", "column_gone": "column_gone"}
# Why a move was not made, besides the results above. `_RUN_ENDED` is never shown: whoever ended the run owns its card.
_RUN_ENDED = "run_ended"
_CANCELLED = "user_cancelled"
_FAILED = "step_failed"


def failed_step(step: str, reason: str) -> dict:
    return {"code": "on_finish_failed", "step": step, "reason": reason}


def move_skipped(reason: str) -> dict:
    return {"code": "move_skipped", "reason": reason}


# -- what an automation (or the snapshot of a run) configures ----------------------------------------------------------


def _part(config: dict, name: str) -> dict:
    """A JSON column of the configuration; `{}` when it is absent (an old snapshot) or was edited by hand."""
    value = config.get(name)
    return value if isinstance(value, dict) else {}


def configured_columns(config: dict) -> Iterator[tuple[str, str]]:
    """`(field, column)` of every destination of an automation, with the field as the API names it."""
    on_start, on_finish = _part(config, "on_start"), _part(config, "on_finish")
    by_questions = _part(on_finish, "move_by_questions")
    destinations = (
        ("on_start.move_to_column", on_start.get("move_to_column")),
        ("on_finish.move_to_column", on_finish.get("move_to_column")),
        ("on_finish.move_by_questions.open", by_questions.get("open")),
        ("on_finish.move_by_questions.none", by_questions.get("none")),
        ("on_finish.move_on_failure", on_finish.get("move_on_failure")),
    )
    return ((field, column) for field, column in destinations if column is not None)


def start_column(snapshot: dict) -> str | None:
    return _part(snapshot, "on_start").get("move_to_column") or None


def failure_column(snapshot: dict) -> str | None:
    return _part(snapshot, "on_finish").get("move_on_failure") or None


def depends_on_questions(snapshot: dict) -> bool:
    return any(_part(_part(snapshot, "on_finish"), "move_by_questions").values())


def finish_destination(snapshot: dict, has_open_questions: bool) -> str | None:
    """Where the card of a successful run goes, None = it stays. The one reader of both formats."""
    on_finish = _part(snapshot, "on_finish")
    if depends_on_questions(snapshot):
        return on_finish["move_by_questions"].get("open" if has_open_questions else "none") or None
    return on_finish.get("move_to_column") or None


def has_new_steps(snapshot: dict) -> bool:
    """Whether the run uses what card 465 added. Without it, a run ends exactly as before: no move after a stop of the
    server or an error of the final step."""
    return bool(
        start_column(snapshot) or failure_column(snapshot) or depends_on_questions(snapshot) or pauses_on_questions(snapshot)
    )


def expected_column(run: dict, card: dict | None) -> str | None:
    """The column the card must still be in to be moved. Without a recorded one, a card already in the start column was
    moved there by this run (the server stopped between the move and its record)."""
    if run.get("card_column"):
        return run["card_column"]
    start = start_column(run["automation_snapshot"])
    if start and run["attempt_count"] and card is not None and card["status"] == start:
        return start
    return ((run.get("context") or {}).get("values") or {}).get("card.column")


def resumed_column(run: dict, card: dict) -> str | None:
    """The column to expect the card in after a pause, when somebody moved it meanwhile to where the automation takes
    its cards from: the column of the trigger or the start one. None keeps the expected one, so a card taken anywhere
    else is never pulled back."""
    column = card["status"]
    own = (((run.get("context") or {}).get("values") or {}).get("card.column"), start_column(run["automation_snapshot"]))
    return column if column in own and column != expected_column(run, card) else None


# -- the moves ---------------------------------------------------------------------------------------------------------


class CardMoves:
    def __init__(self, *, deps, store):
        self.deps = deps
        self._store = store

    async def on_start(self, run: dict) -> None:
        """The work of an attempt has begun. Repeated at every attempt, harmless when the card is already there. The
        warning is written at once, and only once for each reason."""
        run_id, column = run["id"], start_column(run["automation_snapshot"])
        if column is None or run["card_id"] is None:
            return
        reason = await self._move(run_id, column, only_if=("running",))
        if reason in (None, _CANCELLED, _RUN_ENDED):
            return
        warning = {"code": "start_move_skipped", "reason": reason}
        try:
            current = await self._store.get_run(run_id)
            if current is not None and warning not in (current["warnings"] or []):
                await self._store.update_run(
                    run_id, only_if=("running",), warnings=[*(current["warnings"] or []), warning],
                )
        except Exception:  # noqa: BLE001 - a warning that is lost never costs the attempt
            logger.exception("automation run %s: could not record that its card was not moved", run_id)

    async def on_success(self, run: dict) -> list[dict]:
        """The main work succeeded: the warnings of the move, for the caller to write with the end of the run."""
        run_id, snapshot = run["id"], run["automation_snapshot"]
        by_questions = depends_on_questions(snapshot)
        if not by_questions and finish_destination(snapshot, False) is None:
            return []
        if run["card_id"] is None:
            return [move_skipped("no_card")]
        if self.deps.move_card_if_in is None or (by_questions and self.deps.count_open_questions is None):
            return [move_skipped("unavailable")]
        try:
            has_open = by_questions and await self.deps.count_open_questions(run["card_id"]) > 0
        except Exception:  # noqa: BLE001 - never guesses: a card with a question would look settled
            logger.exception("automation run %s: could not count the open questions of its card", run_id)
            return [failed_step("move", _FAILED)]
        column = finish_destination(snapshot, has_open)
        return [] if column is None else self._warnings(await self._move(run_id, column))

    async def on_failure(self, run: dict, only_if: tuple[str, ...]) -> list[dict]:
        """The run failed for good (never while it will try again). `only_if`: the states it must still be in, because
        whoever ended it meanwhile owns its card."""
        column = failure_column(run["automation_snapshot"])
        if column is None:
            return []
        if run["card_id"] is None:
            return [move_skipped("no_card")]
        reason = await self._move(run["id"], column, only_if=only_if)
        return [] if reason == _CANCELLED else self._warnings(reason)

    @staticmethod
    def _warnings(reason: str | None) -> list[dict]:
        if reason in (None, _RUN_ENDED):
            return []
        return [failed_step("move", _FAILED) if reason == _FAILED else move_skipped(reason)]

    async def _move(self, run_id: str, column: str, *, only_if: tuple[str, ...] | None = None) -> str | None:
        """Move the card to `column` and record it. None when the card is there, else why it was not moved. The run is
        read again: the caller's row may be older than the last move or than a cancel."""
        try:
            return await self._move_from_expected(run_id, column, only_if)
        except Exception:  # noqa: BLE001
            logger.exception("automation run %s: moving the card failed", run_id)
            return _FAILED

    async def _move_from_expected(self, run_id: str, column: str, only_if: tuple[str, ...] | None) -> str | None:
        if self.deps.move_card_if_in is None:
            return "unavailable"
        if column not in {item["slug"] for item in await self.deps.list_columns()}:
            return "column_gone"
        run = await self._store.get_run(run_id)
        if run is None or (only_if and run["status"] not in only_if):
            return _RUN_ENDED
        if run["cancel_requested_at"]:
            return _CANCELLED
        card_id = run["card_id"]
        expected = expected_column(run, await self.deps.get_card(card_id))
        if not expected:
            return "no_card"
        outcome = await self.deps.move_card_if_in(
            card_id, expected_status=expected, status=column, ultima_atualizacao_por=f"automation:{run_id}", cause=run_id,
        )
        if outcome != "moved" and not (outcome == "not_in_column" and await self._already_there(run, column)):
            logger.info("automation run %s: the move of card %s was skipped (%s)", run_id, card_id, outcome)
            return _MOVE_RESULTS.get(outcome, _FAILED)
        logger.info("automation run %s left card %s in its destination", run_id, card_id)
        await self._record(run, column)
        return None

    async def _already_there(self, run: dict, column: str) -> bool:
        """The card left the expected column for the destination itself: the agent moved it, or the server stopped before
        the move was recorded. A run without the steps of card 465 keeps telling it as a skipped move."""
        if not has_new_steps(run["automation_snapshot"]):
            return False
        card = await self.deps.get_card(run["card_id"])
        return (
            card is not None and card.get("deleted_at") is None and card.get("parent_id") is None
            and card["status"] == column
        )

    async def _record(self, run: dict, column: str) -> None:
        if run.get("card_column") == column:
            return
        try:
            await self._store.update_run(run["id"], card_column=column)
        except Exception:  # noqa: BLE001 - the card did move: `expected_column` and `_already_there` cover the gap
            logger.exception("automation run %s: could not record the column of its card", run["id"])
