"""`card_events`: the pure diff behind the card change funnel (contract C8)."""
from __future__ import annotations

from app.card_events import (
    TRIGGER_FIELDS,
    change_for_create,
    change_for_delete,
    changes_for_update,
    diff_fields,
)


def _row(**overrides) -> dict:
    row = {
        "id": 7, "titulo": "Card", "projeto_id": "proj-a", "parent_id": None, "status": "a_fazer",
        "origem": "bruno", "ultima_atualizacao_por": "bruno", "descricao": None, "session_key": None,
        "criado_em": 1.0, "atualizado_em": 1.0, "deleted_at": None, "tipo": None, "prazo": None,
        "board_position": 1.0, "prioridade": None,
    }
    row.update(overrides)
    return row


def test_trigger_fields_are_the_contract_list():
    assert TRIGGER_FIELDS == ("titulo", "descricao", "tipo", "prioridade", "prazo", "projeto_id")


def test_empty_string_and_none_are_equal_for_tipo_prazo_and_prioridade():
    before = _row(tipo=None, prazo="", prioridade=None)
    after = _row(tipo="", prazo=None, prioridade="")
    assert diff_fields(before, after) == ()


def test_empty_description_equals_none_but_clearing_text_is_a_change():
    assert diff_fields(_row(descricao=None), _row(descricao="")) == ()
    assert diff_fields(_row(descricao="text"), _row(descricao="")) == ("descricao",)
    assert diff_fields(_row(titulo="Card"), _row(titulo="")) == ("titulo",)


def test_diff_lists_changed_fields_in_contract_order():
    before = _row()
    after = _row(projeto_id="proj-b", titulo="New", prioridade="alta")
    assert diff_fields(before, after) == ("titulo", "prioridade", "projeto_id")


def test_resubmitted_form_yields_no_change():
    before = _row()
    after = _row(atualizado_em=2.0, ultima_atualizacao_por="agente:claude")
    assert changes_for_update(before, after, actor="bruno", cause=None) == []


def test_reorder_inside_the_same_column_yields_no_change():
    assert changes_for_update(_row(), _row(board_position=0.5), actor="bruno", cause=None) == []


def test_column_and_priority_change_yields_moved_then_field_changed():
    before = _row()
    after = _row(status="feito", prioridade="alta")
    changes = changes_for_update(before, after, actor="agente:claude", cause="run-1")
    assert [c.kind for c in changes] == ["moved", "field_changed"]
    moved, changed = changes
    assert (moved.from_column, moved.to_column, moved.changed_fields) == ("a_fazer", "feito", ())
    assert changed.changed_fields == ("prioridade",)
    assert (changed.from_column, changed.to_column) == (None, None)
    assert all(c.actor == "agente:claude" and c.cause_run_id == "run-1" for c in changes)
    assert all(c.before is before and c.after is after for c in changes)
    assert moved.event_id != changed.event_id


def test_subcard_change_carries_parent_id():
    changes = changes_for_update(_row(parent_id=3), _row(parent_id=3, titulo="x"), actor="bruno", cause=None)
    assert changes[0].parent_id == 3 and changes[0].card_id == 7


def test_created_and_deleted_changes():
    after = _row(status="em_revisao", ultima_atualizacao_por="agente:claude")
    created = change_for_create(after, cause="run-2")
    assert (created.kind, created.before, created.to_column, created.cause_run_id) == (
        "created", None, "em_revisao", "run-2")
    assert created.actor == "agente:claude"

    gone = change_for_delete(after, None, cause=None)
    assert (gone.kind, gone.after, gone.before, gone.from_column, gone.to_column) == (
        "deleted", None, after, None, None)
