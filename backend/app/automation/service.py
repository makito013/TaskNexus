"""`AutomationService`: what `api.py` calls. The decisions of the API live here: what an automation may be
(validated against the capabilities of its agent), what a run needs, what the editor and the monitor read."""
from __future__ import annotations

import re
import time
from datetime import datetime
from typing import Any, Awaitable, Callable

from . import capabilities as caps_module
from . import catalog, context as run_context, templating
from .errors import REASON_CODES, AutomationError
from .models import (
    SQLITE_INT_MAX, SQLITE_INT_MIN, AutomationInput, EnabledInput, LayoutInput, PreviewRequest, RunRequest,
    TriggerContext, parse,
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
        return {
            "agents": agents,
            "capabilities": {kind: caps_module.serialize(kind) for kind in caps_module.CAPABILITIES},
            "variables": catalog.variables(),
            "tools": catalog.tools(),
            "reason_codes": list(REASON_CODES),
        }

    # -- automations ------------------------------------------------------------------------------------------

    async def list_automations(self) -> list[dict]:
        rows = await self.store.list_automations()
        counts = await self.store.active_run_counts()
        last = await self.store.last_runs()
        return [self._automation_out(row, counts.get(row["id"], 0), last.get(row["id"])) for row in rows]

    async def get_automation(self, automation_id: str) -> dict:
        row = await self._require(automation_id)
        counts = await self.store.active_run_counts()
        last = await self.store.last_runs()
        return self._automation_out(row, counts.get(row["id"], 0), last.get(row["id"]))

    async def create_automation(self, raw: object) -> dict:
        values = await self._validated(parse(AutomationInput, raw), None)
        row = await self.store.create_automation(values)
        return self._automation_out(row, 0, None)

    async def update_automation(self, automation_id: str, raw: object) -> dict:
        previous = await self._require(automation_id)
        values = await self._validated(parse(AutomationInput, raw), previous)
        row = await self.store.update_automation(previous["id"], values)
        counts = await self.store.active_run_counts()
        return self._automation_out(row, counts.get(row["id"], 0), (await self.store.last_runs()).get(row["id"]))

    async def set_enabled(self, automation_id: str, raw: object) -> dict:
        previous = await self._require(automation_id)
        body = parse(EnabledInput, raw)
        row = await self.store.update_automation(previous["id"], {"enabled": body.enabled})
        counts = await self.store.active_run_counts()
        return self._automation_out(row, counts.get(row["id"], 0), (await self.store.last_runs()).get(row["id"]))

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
        if data.trigger_type != "manual":
            raise AutomationError("trigger_unavailable", "only the manual trigger exists in this version", field="trigger_type")
        tools = catalog.validate_allowed_tools(data.allowed_tools)
        if tools and not caps.tool_allowlist:
            raise AutomationError("capability_unsupported", "this agent does not support a tool list", field="allowed_tools")
        if data.permission_mode == "approve_all" and not caps.approve_all:
            raise AutomationError("capability_unsupported", "this agent does not support 'approve all'", field="permission_mode")
        confirmed_at = None
        if data.permission_mode == "approve_all":
            if not data.approve_all_confirmed:
                raise AutomationError("approve_all_not_confirmed", "'approve all' needs the explicit confirmation", field="approve_all_confirmed")
            kept = previous and previous["permission_mode"] == "approve_all" and previous["approve_all_confirmed_at"]
            confirmed_at = previous["approve_all_confirmed_at"] if kept else self._clock()
        elif catalog.lists_a_shell(tools) and not data.shell_confirmed:
            # A shell in the list reaches as far as "approve all" does (security review, finding B).
            raise AutomationError("shell_not_confirmed", "a shell in the tool list needs the explicit confirmation", field="shell_confirmed")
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
        params = [spec.model_dump() for spec in data.params]
        if len({spec["name"] for spec in params}) != len(params):
            raise AutomationError("validation_error", "two parameters have the same name", field="params")
        await self._check_command(data, kind, caps, {spec["name"] for spec in params})
        return {
            "name": data.name, "product": data.product, "trigger_type": data.trigger_type, "command": data.command,
            "params": params, "agent_id": data.agent_id, "agent_kind": kind, "model": model,
            "folder_ref": data.folder_ref, "use_card_folder": data.use_card_folder,
            "permission_mode": data.permission_mode, "allowed_tools": tools, "approve_all_confirmed_at": confirmed_at,
            "max_duration_seconds": max_duration, "idle_end_seconds": idle_end, "enabled": data.enabled,
        }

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

    def _automation_out(self, row: dict, active_runs: int, last_run: dict | None) -> dict:
        return {
            "id": row["id"], "name": row["name"], "product": row["product"], "trigger_type": row["trigger_type"],
            "command": row["command"], "params": row["params"], "agent_id": row["agent_id"],
            "agent_kind": row["agent_kind"], "folder_ref": row["folder_ref"], "use_card_folder": row["use_card_folder"],
            "permission_mode": row["permission_mode"], "allowed_tools": row["allowed_tools"],
            "approve_all_confirmed": row["approve_all_confirmed_at"] is not None,
            "approve_all_confirmed_at": row["approve_all_confirmed_at"], "model": row["model"],
            "max_duration_seconds": row["max_duration_seconds"], "idle_end_seconds": row["idle_end_seconds"],
            "enabled": row["enabled"], "active_runs": active_runs,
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

    def _run_out(self, run: dict, attempts: list[dict]) -> dict:
        snapshot = run["automation_snapshot"]
        title = run["context"].get("values", {}).get("card.title")
        return {
            "id": run["id"], "automation_id": run["automation_id"], "automation_name": run["automation_name"],
            "status": run["status"], "trigger_source": run["trigger_source"], "card_id": run["card_id"],
            "card": {"id": run["card_id"], "title": title[:200] if title else None} if run["card_id"] is not None else None,
            "project_ref": run["project_ref"], "agent_kind": snapshot.get("agent_kind"),
            "permission_mode": snapshot.get("permission_mode"), "attempt_count": run["attempt_count"],
            "warnings": run["warnings"], "failure_kind": run["failure_kind"], "failure_detail": run["failure_detail"],
            "queued_at": run["queued_at"], "started_at": run["started_at"], "ended_at": run["ended_at"],
            "cancel_requested_at": run["cancel_requested_at"],
            "attempts": [self._attempt_out(attempt) for attempt in attempts],
        }

    @staticmethod
    def _attempt_out(attempt: dict) -> dict:
        return {
            "id": attempt["id"], "attempt_no": attempt["attempt_no"], "agent_kind": attempt["agent_kind"],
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
            return {"mode": mode, "text": templating.render_inline(body.command, values, param_types).text, "env": None, "problems": []}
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
