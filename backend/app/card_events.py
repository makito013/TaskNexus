"""Card change events (contract C8, ADR-AUT-12).

Pure module: it describes what changed in a card row and knows nothing about who listens. It lives outside the
`automation` package on purpose, because `CardStore` imports it and the store must never depend on automations.
"""
from __future__ import annotations

import time
import uuid
from dataclasses import dataclass, field
from typing import Callable, Literal

CardChangeKind = Literal["created", "moved", "field_changed", "deleted"]

# The fields a `field_changed` trigger can watch. `status` is not here: a column change is its own kind (`moved`).
TRIGGER_FIELDS: tuple[str, ...] = ("titulo", "descricao", "tipo", "prioridade", "prazo", "projeto_id")

# Fields where "" and NULL both mean "no value": `CardStore.update` writes "" as NULL for tipo/prazo/prioridade
# (legacy rows may still hold ""), and the edit dialog re-submits an empty description as "" on a card whose
# description is NULL. A real edit from or to text is still a change.
_EMPTY_MEANS_NONE = frozenset({"descricao", "tipo", "prazo", "prioridade"})


@dataclass(frozen=True)
class CardChange:
    kind: CardChangeKind
    card_id: int
    parent_id: int | None  # a subcard never fires a trigger
    before: dict | None  # raw row before the write (None on `created`)
    after: dict | None  # raw row after the write (None on a physical DELETE)
    from_column: str | None  # `moved`: before.status
    to_column: str | None  # `moved`/`created`: after.status
    changed_fields: tuple[str, ...]  # `field_changed`: the TRIGGER_FIELDS that changed
    actor: str  # the `ultima_atualizacao_por` stored by the write
    cause_run_id: str | None  # the automation run that caused the write, or None
    event_id: str = field(default_factory=lambda: uuid.uuid4().hex)
    occurred_at: float = field(default_factory=time.time)


# Synchronous on purpose: it runs right after the store releases its lock and must only enqueue (no I/O, no await).
ChangeListener = Callable[[CardChange], None]


def _normalized(name: str, value):
    if name in _EMPTY_MEANS_NONE and value == "":
        return None
    return value


def diff_fields(before: dict, after: dict) -> tuple[str, ...]:
    """The TRIGGER_FIELDS whose value differs between two rows, in TRIGGER_FIELDS order."""
    return tuple(
        name for name in TRIGGER_FIELDS
        if _normalized(name, before.get(name)) != _normalized(name, after.get(name))
    )


def _change(kind: CardChangeKind, row: dict, *, before: dict | None, after: dict | None, actor: str,
            cause: str | None, from_column: str | None = None, to_column: str | None = None,
            changed_fields: tuple[str, ...] = ()) -> CardChange:
    return CardChange(
        kind=kind, card_id=row["id"], parent_id=row["parent_id"], before=before, after=after,
        from_column=from_column, to_column=to_column, changed_fields=changed_fields, actor=actor,
        cause_run_id=cause,
    )


def change_for_create(after: dict, *, cause: str | None) -> CardChange:
    return _change("created", after, before=None, after=after, actor=after["ultima_atualizacao_por"],
                   cause=cause, to_column=after["status"])


def change_for_delete(before: dict, after: dict | None, *, cause: str | None) -> CardChange:
    """`after` is the soft-deleted row, or None when the row was physically deleted."""
    actor = (after or before)["ultima_atualizacao_por"]
    return _change("deleted", before, before=before, after=after, actor=actor, cause=cause)


def changes_for_update(before: dict, after: dict, *, actor: str, cause: str | None) -> list[CardChange]:
    """`moved` first when the column changed, then `field_changed` when a trigger field changed; nothing when the
    write changed neither (a form re-submitted as is, a reorder inside the same column)."""
    changes: list[CardChange] = []
    if before["status"] != after["status"]:
        changes.append(_change("moved", after, before=before, after=after, actor=actor, cause=cause,
                               from_column=before["status"], to_column=after["status"]))
    changed = diff_fields(before, after)
    if changed:
        changes.append(_change("field_changed", after, before=before, after=after, actor=actor, cause=cause,
                               changed_fields=changed))
    return changes
