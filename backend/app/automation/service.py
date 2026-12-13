"""`AutomationService`: what `api.py` calls. The decisions of the API live here: what an automation may be
(validated against the capabilities of its agent), what a run needs, what the editor and the monitor read."""
from __future__ import annotations

import re
import time
from datetime import datetime
from typing import Any, Awaitable, Callable

from ..card_events import TRIGGER_FIELDS
from . import capabilities as caps_module
from . import catalog, context as run_context, templating
from .errors import REASON_CODES, WARNING_CODES, AutomationError
from .models import (
    CHAIN_MAX_DEPTH, CHAIN_MAX_FIRES_PER_HOUR, EVENT_DELAY_SECONDS, EVENT_QUEUE_MAX, MAX_ON_FINISH_CUSTOM_CHARS,
    MAX_PARAM_VALUE_CHARS, RETRY_MAX_LIMITS, SQLITE_INT_MAX, SQLITE_INT_MIN, TRIGGER_EVENTS, AutomationInput,
    EnabledInput, LayoutInput, PreviewRequest, RunRequest, SwitchAgentInput, TriggerConfig, TriggerContext, parse,
)
from .runner import AutomationRunner, RunnerDeps
from .store import AutomationStore

MAX_CARD_OPTIONS = 50
DEFAULT_CARD_OPTIONS = 20
MAX_RUNS_PAGE = 200
MONITOR_WINDOW_SECONDS = 48 * 3600
MAX_TERMINAL_COMMAND_CHARS = 8_000
MAX_LAYOUT_PANELS = 12
MAX_TERMINAL_PANELS = 6
# A layout of a project is `project:<workspace key>`, with every key the app can make (the rule of `isSafeWorkspaceKey`
# in the frontend's modules.js): 1..512 characters, no separator, `?`, `#` or control character, never `.` or `..`.
_PROJECT_LAYOUT = re.compile(r"^project:(?!\.{1,2}$)[^/\\?#\x00-\x1f\x7f]{1,512}$")
_PANEL_KINDS_TERMINAL = "terminal"
# What each trigger event asks of `trigger_config` (contract C12): `needs` the editor fills, `required` or optional.
_TRIGGER_NEEDS = {
    "created": ("column", False),
    "moved": (None, False),
    "entered_column": ("column", True),
    "left_column": ("column", True),
    "field_changed": ("field", True),
}
# The final custom step has room for what each kind can take: the codex step is typed into its terminal, cut at
# 4 000 characters (contingency C37); a terminal has no second step at all.
ON_FINISH_CUSTOM_MAX_CHARS = {"claude": MAX_ON_FINISH_CUSTOM_CHARS, "codex": 4_000}
# The characters the codex terminal loses when a step is typed into it (measured by the phase 0 spike): a warning in
# the editor, never a refusal.
CODEX_LOSSY_CHARS_HINT = {
    "range": "outside U+0000-U+00FF",
    "examples": ["—", "–", "“", "”", "‘", "’", "…", "•", "€", "✓", "→"],
}


class AutomationService:
    def __init__(
        self, *, store: AutomationStore, runner: AutomationRunner, deps: RunnerDeps,
        list_agents: Callable[[], list], model_enabled: Callable[[str], Awaitable[bool]],
        commands_for: Callable[[str, str], Awaitable[list[dict]]], search_cards: Callable[[str, int], Awaitable[list[dict]]],
        list_chat_sessions: Callable[[], Awaitable[list[dict]]], scope_of: Callable[[str], str],
        list_pty_processes: Callable[[], Awaitable[list[dict]]] | None = None,
        now_local: Callable[[], datetime] = datetime.now, clock: Callable[[], float] = time.time,
    ):
        self.store = store
        self.runner = runner
        self.deps = deps
        self._list_agents = list_agents
        self._model_enabled = model_enabled
        self._commands_for = commands_for
        self._search_cards = search_cards
        self._list_chat_sessions = list_chat_sessions
        self._scope_of = scope_of
        self._list_pty_processes = list_pty_processes
        self._now_local = now_local
        self._clock = clock

    # -- capabilities -----------------------------------------------------------------------------------------

    def capabilities(self) -> dict:
        agents = []
        for agent in self._list_agents():
            entry = {"id": agent.id, "name": agent.nome, "kind": agent.ia, "available": True}
            executor = self.runner.registry.get(agent.ia)
            reason = "agent_kind_unsupported" if executor is None else _unavailable_reason(executor, agent)
            if reason:
                entry.update(available=False, reason=reason)
            agents.append(entry)
        low, high, default = RETRY_MAX_LIMITS
        return {
            "agents": agents,
            "capabilities": {kind: caps_module.serialize(kind) for kind in caps_module.CAPABILITIES},
            "variables": catalog.variables(),
            "tools": catalog.tools(),
            "reason_codes": list(REASON_CODES),
            "triggers": [
                {"event": "manual", "needs": None, "required": False, "variables": list(catalog.VARIABLES_BY_TRIGGER["manual"])},
                *(
                    {"event": event, "needs": needs, "required": required,
                     "variables": list(catalog.VARIABLES_BY_TRIGGER[event])}
                    for event, (needs, required) in _TRIGGER_NEEDS.items()
                ),
            ],
            "trigger_fields": list(TRIGGER_FIELDS),
            "codex_lossy_chars_hint": CODEX_LOSSY_CHARS_HINT,
            "limits": {
                "retry_max": {"min": low, "max": high, "default": default},
                "chain": {
                    "max_depth": CHAIN_MAX_DEPTH, "max_fires_per_hour": CHAIN_MAX_FIRES_PER_HOUR,
                    "queue_max": EVENT_QUEUE_MAX, "event_delay_seconds": int(EVENT_DELAY_SECONDS),
                },
                "on_finish_custom_max_chars": dict(ON_FINISH_CUSTOM_MAX_CHARS),
                "param_value_max_chars": MAX_PARAM_VALUE_CHARS,
            },
            "warning_codes": list(WARNING_CODES),
        }

    # -- automations ------------------------------------------------------------------------------------------

    async def list_automations(self) -> list[dict]:
        rows = await self.store.list_automations()
        return await self._automations_out(rows)

    async def get_automation(self, automation_id: str) -> dict:
        row = await self._require(automation_id)
        return (await self._automations_out([row]))[0]

    async def create_automation(self, raw: object) -> dict:
        values = await self._validated(parse(AutomationInput, raw), None)
        row = await self.store.create_automation(values)
        return (await self._automations_out([row]))[0]

    async def update_automation(self, automation_id: str, raw: object) -> dict:
        previous = await self._require(automation_id)
        values = await self._validated(parse(AutomationInput, raw), previous)
        row = await self.store.update_automation(previous["id"], values)
        return (await self._automations_out([row]))[0]

    async def set_enabled(self, automation_id: str, raw: object) -> dict:
        previous = await self._require(automation_id)
        body = parse(EnabledInput, raw)
        row = await self.store.update_automation(previous["id"], {"enabled": body.enabled})
        return (await self._automations_out([row]))[0]

    async def _automations_out(self, rows: list[dict]) -> list[dict]:
        active = await self.store.active_run_counts()
        waiting = await self.store.run_counts("waiting_retry")
        last = await self.store.last_runs()
        slugs = {str(column["slug"]) for column in await self.deps.list_columns()}
        return [
            self._automation_out(row, active.get(row["id"], 0), last.get(row["id"]), waiting.get(row["id"], 0), slugs)
            for row in rows
        ]

    async def delete_automation(self, automation_id: str) -> None:
        row = await self._require(automation_id)
        if (await self.store.active_run_counts()).get(row["id"], 0):
            raise AutomationError("automation_has_active_run", "the automation has a run in progress")
        await self.store.delete_automation(row["id"])

    async def _require(self, automation_id: str) -> dict:
        try:
            number = int(automation_id)
        except (TypeError, ValueError):
            number = None
        if number is not None and not SQLITE_INT_MIN <= number <= SQLITE_INT_MAX:
            number = None  # no row can have it, and SQLite would raise instead of answering
        row = await self.store.get_automation(number) if number is not None else None
        if row is None:
            raise AutomationError("automation_not_found", "automation not found")
        return row

    async def _validated(self, data: AutomationInput, previous: dict | None) -> dict:
        """The columns to store, or the refusal that names the field at fault."""
        agent = self.deps.get_agent(data.agent_id)
        if agent is None:
            raise AutomationError("agent_unavailable", "this agent is not registered", field="agent_id")
        if self.runner.registry.get(agent.ia) is None:
            raise AutomationError("agent_kind_unsupported", f"agents of kind '{agent.ia}' are not supported", field="agent_id")
        kind = agent.ia
        caps = caps_module.CAPABILITIES[kind]
        if data.trigger_type == "schedule":
            raise AutomationError("trigger_unavailable", "the schedule trigger does not exist in this version", field="trigger_type")
        tools = catalog.validate_allowed_tools(data.allowed_tools)
        on_finish, trigger_config, retry_max = self._kept_phase2_fields(data, previous)
        caps_module.check_snapshot_for_agent({
            "agent_kind": kind, "allowed_tools": tools, "permission_mode": data.permission_mode,
            "command": data.command, "on_finish": on_finish,
        }, kind)
        confirmed_at = None
        if data.permission_mode == "approve_all":
            if not data.approve_all_confirmed:
                raise AutomationError("approve_all_not_confirmed", "'approve all' needs the explicit confirmation", field="approve_all_confirmed")
            kept = previous and previous["permission_mode"] == "approve_all" and previous["approve_all_confirmed_at"]
            confirmed_at = previous["approve_all_confirmed_at"] if kept else self._clock()
        model = data.model or None
        if model:
            if kind != "claude":
                raise AutomationError("capability_unsupported", "only claude agents take a model", field="model")
            if not await self._model_enabled(model):
                raise AutomationError("model_not_allowed", "this model is not in the catalog", field="model")
        max_duration = self._in_range(data.max_duration_seconds, caps_module.MAX_DURATION_LIMITS[kind], "max_duration_seconds", "max_duration_out_of_range")
        idle_end = None
        if data.idle_end_seconds is not None and not caps.idle_end:
            raise AutomationError("capability_unsupported", "this agent has no inactivity limit", field="idle_end_seconds")
        if caps.idle_end:
            idle_end = self._in_range(data.idle_end_seconds, caps_module.IDLE_END_LIMITS[kind], "idle_end_seconds", "idle_end_out_of_range")
        if not self.deps.project_exists(data.folder_ref):
            raise AutomationError("folder_not_found", "this folder is not registered", field="folder_ref")
        columns = await self.deps.list_columns()
        slugs = {str(column["slug"]) for column in columns}
        stored_trigger = self._trigger_config(data.trigger_type, trigger_config, slugs)
        params = self._params(data, columns)
        if len({spec["name"] for spec in params}) != len(params):
            raise AutomationError("validation_error", "two parameters have the same name", field="params")
        self._check_project_params(params)
        await self._check_command(data, kind, caps, {spec["name"] for spec in params})
        self._check_trigger_variables(data, caps, params, stored_trigger)
        await self._check_on_finish(data, kind, caps, on_finish, slugs)
        low, high, _default = RETRY_MAX_LIMITS
        if not low <= retry_max <= high:
            raise AutomationError("retry_max_out_of_range", f"retry_max must be between {low} and {high}", field="retry_max")
        return {
            "name": data.name, "product": data.product, "trigger_type": data.trigger_type, "command": data.command,
            "params": params, "agent_id": data.agent_id, "agent_kind": kind, "model": model,
            "folder_ref": data.folder_ref, "use_card_folder": data.use_card_folder,
            "permission_mode": data.permission_mode, "allowed_tools": tools, "approve_all_confirmed_at": confirmed_at,
            "max_duration_seconds": max_duration, "idle_end_seconds": idle_end, "enabled": data.enabled,
            "trigger_config": stored_trigger, "on_finish": on_finish, "retry_max": retry_max,
        }

    @staticmethod
    def _kept_phase2_fields(data: AutomationInput, previous: dict | None) -> tuple[dict, TriggerConfig | None, int]:
        """`(on_finish, trigger_config, retry_max)` to validate. On a PUT a field left out of the body keeps what is
        stored (contingency C38): an editor of phase 1 that does not know `retry_max` never re-arms 6 retries on an
        automation the migration set to 0. On a POST the defaults apply."""
        sent = data.model_fields_set
        if previous is not None and "on_finish" not in sent:
            on_finish = dict(previous["on_finish"] or {})
        else:
            on_finish = data.on_finish.model_dump(exclude_defaults=True)
        if previous is not None and "trigger_config" not in sent:
            stored = previous["trigger_config"] or {}
            trigger_config = parse(TriggerConfig, stored) if stored else None
        else:
            trigger_config = data.trigger_config
        retry_max = previous["retry_max"] if previous is not None and "retry_max" not in sent else data.retry_max
        return on_finish, trigger_config, retry_max

    @staticmethod
    def _trigger_config(trigger_type: str, config: TriggerConfig | None, slugs: set[str]) -> dict:
        """The `trigger_config` to store: `{}` for a manual automation (a config sent with it is ignored), only the
        keys its event uses for a `card_event` one."""
        if trigger_type != "card_event":
            return {}
        if config is None:
            raise AutomationError("trigger_config_invalid", "an event automation needs its trigger", field="trigger_config")
        if config.event not in _TRIGGER_NEEDS:
            raise AutomationError("trigger_config_invalid", f"unknown trigger event: {config.event[:40]}", field="trigger_config.event")
        needs, required = _TRIGGER_NEEDS[config.event]
        stored = {"event": config.event}
        if needs == "column":
            if config.column:
                if config.column not in slugs:
                    raise AutomationError("column_not_found", f"column not found: {config.column[:80]}", field="trigger_config.column")
                stored["column"] = config.column
            elif required:
                raise AutomationError("trigger_config_invalid", "this trigger needs a column", field="trigger_config.column")
        if needs == "field":
            if config.field not in TRIGGER_FIELDS:
                raise AutomationError("field_not_allowed", "this field cannot fire an automation", field="trigger_config.field")
            stored["field"] = config.field
        return stored

    @staticmethod
    def _params(data: AutomationInput, columns: list[dict]) -> list[dict]:
        """The parameters to store. A stored value is checked like a typed one (a column must exist and is kept as
        its slug, a project must be registered), so an event run never fails on it."""
        params = []
        for spec in data.params:
            stored = spec.model_dump()
            value = (spec.value or "").strip()
            if not value:
                stored["value"] = None
            elif spec.type == "column":
                slug = run_context.resolve_column(value, columns)
                if slug is None:
                    raise AutomationError("column_not_found", f"column not found: {value[:80]}", field=f"params.{spec.name}")
                stored["value"] = slug
            else:
                stored["value"] = value
            params.append(stored)
        return params

    def _check_project_params(self, params: list[dict]) -> None:
        for spec in params:
            if spec["type"] == "project" and spec["value"] and not self.deps.project_exists(spec["value"]):
                raise AutomationError("project_not_found", f"project not found: {spec['value'][:80]}", field=f"params.{spec['name']}")

    def _check_trigger_variables(self, data: AutomationInput, caps, params: list[dict], trigger: dict) -> None:
        """RF04: a command never uses a variable its trigger leaves empty, and an event automation has a stored value
        for every parameter it uses (nobody is there to type it). A terminal reads its values from `$env:TN_*`, which
        the server cannot see in the script: there every declared parameter counts as used."""
        event = trigger.get("event", "manual")
        offered = set(catalog.VARIABLES_BY_TRIGGER[event])
        used = templating.variables_used(data.command)
        for name in used:
            if name in catalog.FIXED_VARIABLES and name not in offered:
                # The texts of contract C12, word for word.
                detail = (
                    "card.previous_column is only set by move triggers." if name == catalog.PREVIOUS_COLUMN
                    else f"{name} has no value for this trigger."
                )
                raise AutomationError("variable_not_available_for_trigger", detail, field="command")
        if data.trigger_type != "card_event":
            return
        used_params = {name[len(catalog.PARAM_PREFIX):] for name in used if name.startswith(catalog.PARAM_PREFIX)}
        for spec in params:
            if (caps.template_mode == "env" or spec["name"] in used_params) and not spec["value"]:
                raise AutomationError(
                    "param_value_required", "An event automation needs a stored value for every parameter it uses.",
                    field=f"params.{spec['name']}",
                )

    async def _check_on_finish(self, data: AutomationInput, kind: str, caps, on_finish: dict, slugs: set[str]) -> None:
        """`on_finish` (stored now, run in phase D): the destination column exists, the custom step fits the agent
        (contingency C37) and a slash command in it is checked like the main command's."""
        column = on_finish.get("move_to_column")
        if column is not None and column not in slugs:
            raise AutomationError("column_not_found", f"column not found: {column[:80]}", field="on_finish.move_to_column")
        custom = on_finish.get("custom")
        if not custom:
            return
        limit = ON_FINISH_CUSTOM_MAX_CHARS[kind]  # a terminal never gets here (check_snapshot_for_agent)
        if len(custom) > limit:
            raise AutomationError("validation_error", f"the final step is at most {limit} characters for this agent", field="on_finish.custom")
        if caps.slash_commands and custom.lstrip().startswith("/") and not data.use_card_folder:
            try:
                available = await self._commands_for(data.folder_ref, data.agent_id)
            except Exception:  # noqa: BLE001 - a folder that cannot be read is reported when the step runs
                return
            try:
                catalog.check_slash_command(custom, available)
            except AutomationError as exc:
                raise AutomationError(exc.code, exc.message, field="on_finish.custom") from None

    @staticmethod
    def _in_range(value: int | None, limits: tuple[int, int, int], field: str, code: str) -> int:
        low, high, default = limits
        if value is None:
            return default
        if not low <= value <= high:
            raise AutomationError(code, f"{field} must be between {low} and {high} seconds", field=field)
        return value

    async def _check_command(self, data: AutomationInput, kind: str, caps, declared: set[str]) -> None:
        command = data.command
        if caps.template_mode == "env":
            if len(command) > MAX_TERMINAL_COMMAND_CHARS:
                raise AutomationError("validation_error", f"a terminal script is at most {MAX_TERMINAL_COMMAND_CHARS} characters", field="command")
            if "{{" in command:
                raise AutomationError("variable_not_allowed_for_terminal", "variables {{...}} do not work in a terminal: use $env:TN_...", field="command")
            return
        if templating.has_unknown_syntax(command):
            raise AutomationError("variable_unknown", "a {{ in the command is not a valid variable", field="command")
        for name in templating.variables_used(command):
            if not templating.is_known(name, declared):
                raise AutomationError("variable_unknown", f"unknown variable: {name[:60]}", field="command")
        if command.startswith("/") and "{{" in catalog.first_token(command):
            raise AutomationError("variable_not_allowed_in_command_name", "the command name cannot be a variable", field="command")
        if caps.slash_commands and command.startswith("/") and not data.use_card_folder:
            try:
                available = await self._commands_for(data.folder_ref, data.agent_id)
            except Exception:  # noqa: BLE001 - a folder that cannot be read is reported when the run starts
                return
            catalog.check_slash_command(command, available)

    @staticmethod
    def _problems(row: dict, slugs: set[str]) -> list[dict]:
        """What no longer fits the board since the automation was saved (a column deleted): shown by the editor and
        the list, never an HTTP error. A trigger whose column is gone simply stops matching."""
        problems = []
        trigger_column = (row["trigger_config"] or {}).get("column")
        if row["trigger_type"] == "card_event" and trigger_column and trigger_column not in slugs:
            problems.append({"code": "column_not_found", "field": "trigger_config.column"})
        move_to = (row["on_finish"] or {}).get("move_to_column")
        if move_to and move_to not in slugs:
            problems.append({"code": "column_not_found", "field": "on_finish.move_to_column"})
        return problems

    def _automation_out(
        self, row: dict, active_runs: int, last_run: dict | None, waiting_runs: int, slugs: set[str],
    ) -> dict:
        return {
            "id": row["id"], "name": row["name"], "product": row["product"], "trigger_type": row["trigger_type"],
            "command": row["command"], "params": row["params"], "agent_id": row["agent_id"],
            "agent_kind": row["agent_kind"], "folder_ref": row["folder_ref"], "use_card_folder": row["use_card_folder"],
            "permission_mode": row["permission_mode"], "allowed_tools": row["allowed_tools"],
            "approve_all_confirmed": row["approve_all_confirmed_at"] is not None,
            "approve_all_confirmed_at": row["approve_all_confirmed_at"], "model": row["model"],
            "max_duration_seconds": row["max_duration_seconds"], "idle_end_seconds": row["idle_end_seconds"],
            "enabled": row["enabled"], "active_runs": active_runs, "waiting_runs": waiting_runs,
            "trigger_config": row["trigger_config"] or {}, "on_finish": row["on_finish"] or {},
            "retry_max": row["retry_max"], "fire_count": row["fire_count"], "last_fired_at": row["last_fired_at"],
            "dedup_discarded_count": row["dedup_discarded_count"], "problems": self._problems(row, slugs),
            "last_run": {
                "id": last_run["id"], "status": last_run["status"], "started_at": last_run["started_at"],
                "ended_at": last_run["ended_at"], "failure_kind": last_run["failure_kind"],
            } if last_run else None,
            "created_at": row["created_at"], "updated_at": row["updated_at"],
        }

    # -- runs -------------------------------------------------------------------------------------------------

    async def run_now(self, automation_id: str, raw: object) -> dict:
        automation = await self._require(automation_id)
        body = parse(RunRequest, raw if raw is not None else {})
        run = await self.runner.enqueue(
            automation["id"], TriggerContext(source="manual", card_id=body.card_id, params=body.params),
        )
        return self._run_out(run, [])

    async def list_runs(self, status: str | None, automation_id: str | None, limit: str | None, before: str | None) -> dict:
        number = self._number(limit, "limit", default=50, low=1, high=MAX_RUNS_PAGE)
        cutoff = self._number(before, "before", default=None, floor=True) if before else None
        owner = int(await self._owner_id(automation_id)) if automation_id else None
        rows = await self.store.list_runs(status or None, owner, number, cutoff)
        attempts = await self.store.attempts_of_runs([row["id"] for row in rows])
        next_before = rows[-1]["created_at"] if len(rows) == number else None
        return {"runs": [self._run_out(row, attempts[row["id"]]) for row in rows], "next_before": next_before}

    async def _owner_id(self, automation_id: str) -> int:
        try:
            number = int(automation_id)
        except ValueError:
            number = None
        if number is None or not SQLITE_INT_MIN <= number <= SQLITE_INT_MAX:
            raise AutomationError("validation_error", "automation_id must be a number", field="automation_id")
        return number

    @staticmethod
    def _number(raw: str | None, field: str, default, low: float = 0, high: float | None = None, floor: bool = False):
        if raw is None or raw == "":
            return default
        try:
            value = float(raw) if floor else int(raw)
        except ValueError:
            raise AutomationError("validation_error", f"{field} must be a number", field=field) from None
        if not floor and (value < low or (high is not None and value > high)):
            raise AutomationError("validation_error", f"{field} must be between {low} and {high}", field=field)
        return value

    async def get_run(self, run_id: str) -> dict:
        run = await self.store.get_run(run_id)
        if run is None:
            raise AutomationError("run_not_found", "run not found")
        return self._run_out(run, await self.store.attempts_of(run_id))

    async def cancel_run(self, run_id: str) -> dict:
        run = await self.runner.cancel(run_id)
        return {"status": run["status"]}

    async def retry_now(self, run_id: str) -> dict:
        run = await self.runner.retry_now(run_id)
        return self._run_out(run, await self.store.attempts_of(run["id"]))

    async def switch_agent(self, run_id: str, raw: object) -> dict:
        body = parse(SwitchAgentInput, raw)
        run = await self.runner.switch_agent(run_id, body.agent_id)
        return self._run_out(run, await self.store.attempts_of(run["id"]))

    async def ack_run(self, run_id: str) -> None:
        """"Marcar como vista": the mark of attention of the notice of "Ao finalizar" goes (CA28). Idempotent."""
        if await self.store.get_run(run_id) is None:
            raise AutomationError("run_not_found", "run not found")
        await self.store.update_run(run_id, attention_at=None)

    async def agent_options(self, run_id: str) -> dict:
        """Every registered agent and whether the waiting run could move to it (decision T8): the same check as the
        switch, without the preflight, so the screen disables an option with the server's reason."""
        run = await self.store.get_run(run_id)
        if run is None:
            raise AutomationError("run_not_found", "run not found")
        snapshot = run["automation_snapshot"]
        options = []
        for agent in self._list_agents():
            current = agent.id == snapshot.get("agent_id")
            refusal = None if current else self.runner.switch_refusal(snapshot, agent)
            options.append({
                "id": agent.id, "name": agent.nome, "kind": agent.ia, "current": current,
                "compatible": refusal is None,
                "reason": refusal.code if refusal else None, "field": refusal.field if refusal else None,
            })
        return {"agents": options}

    @staticmethod
    def _run_progress(run: dict) -> dict:
        """The phase 2 fields a run shows in the list of runs and in the monitor alike (contract C12). A snapshot
        of phase 1 has no `retry_max`: it never retries (ADR-AUT-17)."""
        return {
            "attempt_count": run["attempt_count"], "retry_max": run["automation_snapshot"].get("retry_max", 0),
            "next_attempt_at": run["next_attempt_at"], "chain_depth": run["chain_depth"],
            "parent_run_id": run["parent_run_id"], "warnings": run["warnings"], "attention_at": run["attention_at"],
            "main_outcome": run["main_outcome"], "on_finish_state": run["on_finish_state"],
        }

    def _run_out(self, run: dict, attempts: list[dict]) -> dict:
        snapshot = run["automation_snapshot"]
        title = run["context"].get("values", {}).get("card.title")
        return {
            "id": run["id"], "automation_id": run["automation_id"], "automation_name": run["automation_name"],
            "status": run["status"], "trigger_source": run["trigger_source"], "card_id": run["card_id"],
            "card": {"id": run["card_id"], "title": title[:200] if title else None} if run["card_id"] is not None else None,
            "project_ref": run["project_ref"], "agent_kind": snapshot.get("agent_kind"),
            "permission_mode": snapshot.get("permission_mode"),
            "failure_kind": run["failure_kind"], "failure_detail": run["failure_detail"],
            "queued_at": run["queued_at"], "started_at": run["started_at"], "ended_at": run["ended_at"],
            "cancel_requested_at": run["cancel_requested_at"],
            # Phase 2 (contract C12).
            **self._run_progress(run),
            "repeat_count": run["repeat_count"], "trigger_detail": run["trigger_detail"] or {},
            "attempts": [self._attempt_out(attempt) for attempt in attempts],
        }

    @staticmethod
    def _attempt_out(attempt: dict) -> dict:
        return {
            "id": attempt["id"], "attempt_no": attempt["attempt_no"], "agent_id": attempt["agent_id"],
            "agent_kind": attempt["agent_kind"],
            "status": attempt["status"], "chat_session_key": attempt["chat_session_key"], "pty_key": attempt["pty_key"],
            "prompt_echo_ok": attempt["prompt_echo_ok"],
            "exit_code": attempt["exit_code"], "error_kind": attempt["error_kind"],
            "error_detail": attempt["error_detail"], "api_error_status": attempt["api_error_status"],
            "resets_at": attempt["resets_at"], "permission_denials": attempt["permission_denials"],
            "started_at": attempt["started_at"], "ended_at": attempt["ended_at"],
        }

    # -- the editor's helpers ---------------------------------------------------------------------------------

    async def card_options(self, q: str | None, limit: str | None) -> list[dict]:
        number = self._number(limit, "limit", default=DEFAULT_CARD_OPTIONS, low=1, high=MAX_CARD_OPTIONS)
        rows = await self._search_cards((q or "").strip(), number)
        return [
            {"id": row["id"], "title": row["titulo"], "column": row["status"], "project_ref": row["projeto_id"]}
            for row in rows
        ]

    async def commands(self, folder_ref: str | None, agent_id: str | None) -> list[dict]:
        if not folder_ref:
            raise AutomationError("validation_error", "folder_ref is required", field="folder_ref")
        if not self.deps.project_exists(folder_ref):
            raise AutomationError("folder_not_found", "this folder is not registered", field="folder_ref")
        try:
            available = await self._commands_for(folder_ref, agent_id or "")
        except Exception:  # noqa: BLE001
            raise AutomationError("folder_unavailable", "the folder cannot be read", field="folder_ref") from None
        return [
            {"name": item["name"], "description": item.get("description", "")}
            for item in available if item["handling"] == "dispatch"
        ]

    async def preview(self, raw: object) -> dict:
        """What the agent would receive, with the card picked (or example values). Never creates a run and never
        logs the text."""
        body = parse(PreviewRequest, raw)
        agent = self.deps.get_agent(body.agent_id)
        if agent is None:
            raise AutomationError("agent_unavailable", "this agent is not registered", field="agent_id")
        executor = self.runner.registry.get(agent.ia)
        if executor is None:
            raise AutomationError("agent_kind_unsupported", f"agents of kind '{agent.ia}' are not supported", field="agent_id")
        card = run_context.EXAMPLE_CARD
        if body.card_id is not None:
            card = await self.deps.get_card(body.card_id)
            if card is None or card.get("deleted_at") is not None:
                raise AutomationError("card_not_found", "card not found", field="card_id")
        used = templating.variables_used(body.command)
        declared = {name[len(catalog.PARAM_PREFIX):] for name in used if name.startswith(catalog.PARAM_PREFIX)} | set(body.params)
        values = run_context.card_values(card)
        values.update({"trigger.date": self._now_local().date().isoformat(), "run.id": "example-run-id"})
        # A real card renders like its run would (A-r1); the example card is fixed text, never a project of the user.
        delimited = run_context.delimited_names(values, [], self.deps.project_exists) if body.card_id is not None else []
        param_types = {name: "text" for name in declared}
        for name, value in body.params.items():
            values[f"{catalog.PARAM_PREFIX}{name}"] = value
        problems = []
        for name in used:
            if not templating.is_known(name, declared):
                problems.append({"code": "variable_unknown", "field": name})
            elif not values.get(name):
                field = f"params.{name[len(catalog.PARAM_PREFIX):]}" if name.startswith(catalog.PARAM_PREFIX) else name
                problems.append({"code": "variable_missing", "field": field})
        mode = executor.capabilities().template_mode
        if problems:
            return {"mode": mode, "text": None, "env": None, "problems": problems}
        try:
            if mode == "env":
                _script, env = templating.render_terminal(body.command, values)
                return {"mode": mode, "text": None, "env": env, "problems": []}
            text = templating.render_inline(body.command, values, param_types, delimited=delimited).text
            return {"mode": mode, "text": text, "env": None, "problems": []}
        except AutomationError as exc:
            return {"mode": mode, "text": None, "env": None, "problems": [{"code": exc.code, "field": exc.field}]}

    # -- monitor ----------------------------------------------------------------------------------------------

    async def activity(self, source: str | None, workspace_key: str | None) -> dict:
        if source == "automations":
            rows = await self._automation_rows()
        elif source == "project":
            if not workspace_key:
                raise AutomationError("source_invalid", "workspace_key is required for source=project", field="workspace_key")
            rows = await self._project_rows(workspace_key)
        else:
            raise AutomationError("source_invalid", "source is 'automations' or 'project'", field="source")
        return {"rows": rows, "generated_at": self._clock()}

    async def _automation_rows(self) -> list[dict]:
        runs = await self.store.recent_and_active_runs(self._clock() - MONITOR_WINDOW_SECONDS)
        attempts = await self.store.attempts_of_runs([run["id"] for run in runs])
        rows = []
        for run in runs:
            latest = attempts[run["id"]][-1] if attempts[run["id"]] else None
            kind = run["automation_snapshot"].get("agent_kind")
            card_id = run["card_id"]
            title = run["automation_name"] + (f" · #{card_id}" if card_id is not None else "")
            refs = {"run_id": run["id"]}
            if latest:
                refs["attempt_id"] = latest["id"]
                if latest["chat_session_key"]:
                    refs["chat_session_key"] = latest["chat_session_key"]
            row = {
                "kind": "run", "id": run["id"], "title": title, "status": run["status"], "origin": "automation",
                "agent_kind": kind, "panel": "chat" if kind == "claude" else "terminal", "refs": refs,
                "card": self._run_out(run, [])["card"], "started_at": run["started_at"], "ended_at": run["ended_at"],
            }
            row.update(
                failure_kind=run["failure_kind"], exit_code=latest["exit_code"] if latest else None,
                max_duration_seconds=run["automation_snapshot"].get("max_duration_seconds"),
            )
            # Phase 2, additive (carry-over of phase E): the waiting, the chain, the warnings and the attention of
            # the run, the same values as `GET /api/automations/runs`.
            row.update(self._run_progress(run))
            if run["status"] == "succeeded_with_warnings":
                row["warning"] = "tools_denied"
            rows.append(row)
        return rows

    async def _project_rows(self, workspace_key: str) -> list[dict]:
        since = self._clock() - MONITOR_WINDOW_SECONDS
        rows = []
        for session in await self._list_chat_sessions():
            if self._scope_of(session["project_ref"]) != workspace_key:
                continue
            if session["live_status"] is None and session["updated_at"] < since:
                continue
            refs = {"chat_session_key": session["session_key"]}
            if session.get("automation_run_id"):
                refs["run_id"] = session["automation_run_id"]
            rows.append({
                "kind": "chat", "id": session["session_key"],
                "title": session.get("display_name") or session["agent_id"],
                "status": session["live_status"] or session["status"],
                "origin": "automation" if session["origin"] == "automation" else "manual",
                "agent_kind": "claude", "panel": "chat", "refs": refs, "card": None,
                "started_at": session["created_at"], "ended_at": None,
            })
        # A chat switched to the terminal keeps its chat row and its PTY reuses the same session key: the session is
        # listed once, as the chat (the pinnable row; its panel only reads the log, it never starts the engine).
        chat_keys = {row["id"] for row in rows}
        rows.extend(row for row in await self._process_rows(workspace_key) if row["id"] not in chat_keys)
        return rows

    async def _process_rows(self, workspace_key: str) -> list[dict]:
        """The live terminals (PTY) a person opened in this project, from memory. They are listed but not pinnable in
        phase 1 (`panel: null`, ADR-AUT-10): they open on their own screen."""
        if self._list_pty_processes is None:
            return []
        rows = []
        for process in await self._list_pty_processes():
            if self._scope_of(process["project_ref"]) != workspace_key:
                continue
            rows.append({
                "kind": "process", "id": process["session_key"],
                "title": process.get("display_name") or process.get("agent_id") or process["session_key"],
                "status": "running", "origin": "manual", "agent_kind": process.get("agent_kind") or "terminal",
                "panel": None, "refs": {"pty_session_key": process["session_key"]}, "card": None,
                "started_at": None, "ended_at": None,
            })
        return rows

    async def get_layout(self, layout_id: str) -> dict:
        source, workspace_key = self._layout_source(layout_id)
        row = await self.store.get_layout(layout_id)
        if row is None:
            row = await self.store.put_layout(layout_id, layout_id, source, workspace_key, [])
        return self._layout_out(row)

    async def put_layout(self, layout_id: str, raw: object) -> dict:
        source, workspace_key = self._layout_source(layout_id)
        body = parse(LayoutInput, raw)
        if len(body.panels) > MAX_LAYOUT_PANELS:
            raise AutomationError("too_many_panels", f"a grid holds at most {MAX_LAYOUT_PANELS} panels", field="panels")
        if sum(panel.kind == _PANEL_KINDS_TERMINAL for panel in body.panels) > MAX_TERMINAL_PANELS:
            raise AutomationError("too_many_terminal_panels", f"a grid holds at most {MAX_TERMINAL_PANELS} terminal panels", field="panels")
        row = await self.store.put_layout(layout_id, layout_id, source, workspace_key, [p.model_dump() for p in body.panels])
        return self._layout_out(row)

    @staticmethod
    def _layout_source(layout_id: str) -> tuple[str, str | None]:
        if layout_id != "automations" and not _PROJECT_LAYOUT.fullmatch(layout_id):
            raise AutomationError("layout_id_invalid", "the layout id is 'automations' or 'project:<workspace>'", field="layout_id")
        return ("automations", None) if layout_id == "automations" else ("project", layout_id.split(":", 1)[1])

    @staticmethod
    def _layout_out(row: dict) -> dict:
        return {
            "id": row["id"], "name": row["name"], "source": row["source"], "workspace_key": row["workspace_key"],
            "panels": row["panels"], "updated_at": row["updated_at"],
        }


def _unavailable_reason(executor, agent) -> str | None:
    """Why this agent cannot run now (a codex agent whose `cmd` is not node.exe + codex.js, a terminal agent that is
    not PowerShell), or None. Executors without the question (claude) are always available."""
    check = getattr(executor, "unavailable_reason", None)
    return check(agent) if check is not None else None
