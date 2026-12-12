"""The values of the variables of one run, from the card, the trigger and the typed parameters. Everything that can
be refused is refused here, before any run exists or any chat opens (CA08, CA10)."""
from __future__ import annotations

from datetime import datetime
from typing import Callable

from . import catalog, templating
from .errors import AutomationError

# What the preview shows when no card is picked: fixed values, never a real card.
EXAMPLE_CARD = {
    "id": 0, "titulo": "Example card title", "descricao": "Example card description.", "status": "a_fazer",
    "tipo": "historia", "prioridade": "media", "prazo": "2030-01-31", "projeto_id": "example-project",
}


def card_values(card: dict) -> dict[str, str]:
    """The `card.*` variables the card has a value for (an empty one is missing, not an empty string)."""
    raw = {
        "card.id": card.get("id"), "card.title": card.get("titulo"), "card.description": card.get("descricao"),
        "card.column": card.get("status"), "card.type": card.get("tipo"), "card.priority": card.get("prioridade"),
        "card.due_date": card.get("prazo"), "card.project": card.get("projeto_id"),
    }
    return {name: str(value) for name, value in raw.items() if value not in (None, "")}


def resolve_column(value: str, columns: list[dict]) -> str | None:
    """The slug of the column a person named (by label or by slug, ignoring case), else None."""
    wanted = value.strip().lower()
    for column in columns:
        if wanted in (str(column["slug"]).lower(), str(column["label"]).strip().lower()):
            return column["slug"]
    return None


def stored_param_values(params_spec: list[dict]) -> dict[str, str]:
    """The values stored on the automation's parameters (an event run uses them; "Run now" starts from them)."""
    return {spec["name"]: spec["value"] for spec in params_spec if spec.get("value")}


def delimited_names(
    values: dict[str, str], columns: list[dict], project_exists: Callable[[str], bool],
) -> list[str]:
    """The controlled variables whose value has the right format but names nothing that exists: they enter the prompt
    as delimited data, like text a person typed. `card.previous_column` must be an existing column (RF04);
    `card.project` must be a registered project (finding A-r1 of the phase 1 security review). Answered when the run
    is queued and stored with it, so the render that runs again when the attempt starts stays pure."""
    names = []
    previous = values.get(catalog.PREVIOUS_COLUMN)
    if previous is not None and previous not in {str(column["slug"]) for column in columns}:
        names.append(catalog.PREVIOUS_COLUMN)
    project = values.get("card.project")
    if project is not None and not project_exists(project):
        names.append("card.project")
    return names


def build_values(
    *, command: str, params_spec: list[dict], params_input: dict, card: dict | None, columns: list[dict],
    run_id: str, now: datetime, project_exists: Callable[[str], bool], previous_column: str | None = None,
) -> tuple[dict[str, str], dict[str, str]]:
    """`(values, param_types)` for a run. `values` holds every variable that has one; `param_types` maps each
    declared parameter to its type (the render needs it to tell text from a vocabulary). A parameter not typed in
    `params_input` takes the value stored on the automation; `previous_column` is the column a moved card came from."""
    declared = {spec["name"]: spec for spec in params_spec}
    param_types = {name: spec["type"] for name, spec in declared.items()}
    used = templating.variables_used(command)
    for name in used:
        if not templating.is_known(name, set(declared)):
            raise AutomationError("variable_unknown", f"unknown variable: {name[:60]}", field="command")
    if card is None and any(name in catalog.CARD_VARIABLES for name in used):
        raise AutomationError("card_required", "this command uses data from a card: pick a card", field="card_id")

    values: dict[str, str] = {"trigger.date": now.date().isoformat(), "run.id": run_id}
    if card is not None:
        values.update(card_values(card))
        if previous_column:
            values[catalog.PREVIOUS_COLUMN] = str(previous_column)
    typed = {name: raw for name, raw in params_input.items() if str(raw).strip()}
    for name, raw in {**stored_param_values(params_spec), **typed}.items():
        spec = declared.get(name)
        if spec is None:
            raise AutomationError("validation_error", f"unknown parameter: {name[:60]}", field=f"params.{name[:60]}")
        text = str(raw).strip()
        if not text:
            continue
        if spec["type"] == "column":
            slug = resolve_column(text, columns)
            if slug is None:
                raise AutomationError("column_not_found", f"column not found: {text[:80]}", field=f"params.{name}")
            text = slug
        elif spec["type"] == "project" and not project_exists(text):
            raise AutomationError("project_not_found", f"project not found: {text[:80]}", field=f"params.{name}")
        values[f"{catalog.PARAM_PREFIX}{name}"] = text
    for name in used:
        if not values.get(name):
            field = f"params.{name[len(catalog.PARAM_PREFIX):]}" if name.startswith(catalog.PARAM_PREFIX) else name
            raise AutomationError("variable_missing", f"{{{{{name}}}}} has no value", field=field)
    return values, param_types
