"""The SDK-bound half of the chat engine: the argv the real SDK builds, and its messages
translated into `EngineMessage`. Skipped where the package is not installed (the
`venv-nosdk` run); the pure validators are in `test_chat_argv_validation.py`."""
from __future__ import annotations

import asyncio

import pytest

from app.chat import engine as engine_module
from app.chat.engine import ArgvValueError, ChatSpec, EngineCallbacks
from app.chat.sdk_engine import AgentSdkEngine, SdkTranslator
from tests.test_chat_argv_validation import CALLBACKS, EVIL, GOOD_UUID, _spec

sdk = pytest.importorskip("claude_agent_sdk")


def _argv(spec: ChatSpec) -> list[str]:
    """The exact command line the SDK would run for `spec`. Validates first, like `spawn`."""
    from claude_agent_sdk._internal.transport.subprocess_cli import SubprocessCLITransport

    spec.validate()
    options = AgentSdkEngine._build_options(sdk, spec, CALLBACKS, lambda line: None)
    transport = SubprocessCLITransport(prompt=None, options=options)
    transport._cli_path = spec.cli_path
    return transport._build_command()


@pytest.mark.parametrize("evil", EVIL[:5])
@pytest.mark.parametrize("field", ["resume", "session_id", "model", "add_dirs"])
def test_no_invalid_value_reaches_the_argv_the_sdk_builds(field, evil):
    spec = _spec(session_id=None if field == "resume" else GOOD_UUID)
    setattr(spec, field, [evil] if field == "add_dirs" else evil)

    with pytest.raises(ArgvValueError):
        _argv(spec)


def _has_option(argv: list[str], flag: str) -> bool:
    return any(token == flag or token.startswith(flag + "=") for token in argv)


def test_control_without_the_validator_the_sdk_still_carries_the_raw_value_to_the_cli():
    """Why the validator exists: the very same value, handed to the SDK directly, IS in argv.

    Since the GHSA-h4mw-j7qp-8mwm fix the SDK binds it to its flag (`--resume=<value>`), so it no
    longer reads as an option of its own; the validator stays as the product's own guard and
    refuses anything that is not a UUID before a process is started."""
    evil = "--mcp-config=C:/evil/mcp.json"
    options = AgentSdkEngine._build_options(sdk, _spec(session_id=None), CALLBACKS, lambda line: None)
    options.resume = evil
    from claude_agent_sdk._internal.transport.subprocess_cli import SubprocessCLITransport

    transport = SubprocessCLITransport(prompt=None, options=options)
    transport._cli_path = "C:/bin/claude.exe"
    argv = transport._build_command()

    assert f"--resume={evil}" in argv
    assert evil not in argv


def test_a_valid_spec_builds_the_expected_argv_and_nothing_else():
    argv = _argv(_spec(model="haiku", add_dirs=["C:/work/b"], permission_mode="plan"))

    assert argv[0] == "C:/bin/claude.exe"
    assert f"--session-id={GOOD_UUID}" in argv
    assert argv[argv.index("--model") + 1] == "haiku"
    assert argv[argv.index("--permission-mode") + 1] == "plan"
    assert argv[argv.index("--add-dir") + 1] == "C:/work/b"
    assert not _has_option(argv, "--resume") and not _has_option(argv, "--strict-mcp-config")
    assert "--setting-sources=user,project,local" in argv


def test_resume_is_validated_as_a_uuid_on_its_way_to_the_cli():
    argv = _argv(_spec(session_id=None, resume=GOOD_UUID))

    assert f"--resume={GOOD_UUID}" in argv and not _has_option(argv, "--session-id")


def test_an_agent_prompt_that_starts_with_a_dash_cannot_read_as_an_option():
    argv = _argv(_spec(system_prompt_append="--mcp-config=evil is just text"))

    appended = argv[argv.index("--append-system-prompt") + 1]
    assert not appended.startswith("-") and "--mcp-config=evil is just text" in appended


def test_the_empty_allowlist_mechanism_and_the_strict_net_land_where_proved_in_the_g0():
    argv = _argv(_spec(strict_mcp=True))

    assert "--strict-mcp-config" in argv
    settings = argv[argv.index("--settings") + 1]
    assert "disableClaudeAiConnectors" in settings
    options = AgentSdkEngine._build_options(sdk, _spec(), CALLBACKS, lambda line: None)
    assert options.env["ENABLE_CLAUDEAI_MCP_SERVERS"] == "0"
    assert options.system_prompt == {"type": "preset", "preset": "claude_code"}
    assert options.setting_sources == ["user", "project", "local"]


def test_one_message_larger_than_the_sdk_default_1mb_buffer_does_not_kill_the_reader():
    """A tool result with an image or a long file is a single JSON line of several MB; at the
    SDK's 1 MB default the reader dies with "JSON message exceeded maximum buffer size"."""
    from app.chat.sdk_engine import MAX_MESSAGE_BYTES

    options = AgentSdkEngine._build_options(sdk, _spec(), CALLBACKS, lambda line: None)

    assert options.max_buffer_size == MAX_MESSAGE_BYTES
    assert MAX_MESSAGE_BYTES >= 32 * 1024 * 1024


def _hook_options(spec=None, **callback_kwargs):
    callbacks = EngineCallbacks(can_use_tool=CALLBACKS.can_use_tool, on_stop=CALLBACKS.on_stop, **callback_kwargs)
    return AgentSdkEngine._build_options(sdk, spec or _spec(), callbacks, lambda line: None)


def _run_hook(options, matcher: str, tool_name: str, tool_input, **extra) -> dict:
    (entry,) = [m for m in options.hooks["PreToolUse"] if m.matcher == matcher]
    (hook,) = entry.hooks
    return asyncio.run(hook({"tool_name": tool_name, "tool_input": tool_input, **extra}, None, None))


def test_the_options_register_the_pretooluse_hooks_for_connectors_edits_and_shells():
    """The hooks are registered on the options the SDK receives (no binary needed). The matchers
    are compared with literals, so changing the constants in `sdk_engine` cannot pass unnoticed."""
    options = _hook_options(connector_gate=lambda tool_name: "deny")

    matchers = {m.matcher: m for m in options.hooks["PreToolUse"]}
    assert set(matchers) == {"mcp__claude_ai_.*", "Edit|MultiEdit|NotebookEdit|Write", "Bash|CronCreate|DesignSync|EnterWorktree|ExitWorktree|Monitor|PowerShell|ScheduleWakeup|SendMessage", "mcp__claude-in-chrome__.*"}
    assert "Stop" in options.hooks
    connector = _run_hook(options, "mcp__claude_ai_.*", "mcp__claude_ai_Drive__read", {})
    assert connector["hookSpecificOutput"]["permissionDecision"] == "deny"


def test_the_gates_of_the_product_fail_closed_and_the_connector_gate_keeps_its_default():
    """A gate that raises or times out must block the tool, never let it through. The CLI must
    honour that: `connect()` refuses a CLI that does not (see `test_chat_sdk_contract`)."""
    options = _hook_options()

    on_failure = {m.matcher: m.on_failure for m in options.hooks["PreToolUse"]}
    assert on_failure["Edit|MultiEdit|NotebookEdit|Write"] == "block"
    assert on_failure["Bash|CronCreate|DesignSync|EnterWorktree|ExitWorktree|Monitor|PowerShell|ScheduleWakeup|SendMessage"] == "block"
    assert on_failure["mcp__claude-in-chrome__.*"] == "block"
    assert on_failure["mcp__claude_ai_.*"] is None


def test_there_is_one_edit_gate_that_covers_every_editing_tool_and_names_the_reason():
    """Matchers of the same event run in parallel, so a second gate over the same tools would
    race the first one on which reason the card shows."""
    from app.chat import permissions

    options = _hook_options()
    edit = [m for m in options.hooks["PreToolUse"] if set(m.matcher.split("|")) & permissions.EDIT_GATED_TOOLS]

    assert len(edit) == 1 and set(edit[0].matcher.split("|")) == permissions.EDIT_GATED_TOOLS
    gate = "Edit|MultiEdit|NotebookEdit|Write"
    outside = _run_hook(options, gate, "Edit", {"file_path": "C:/elsewhere/x.txt"})
    protected = _run_hook(options, gate, "Write", {"file_path": "C:/work/proj/.claude/settings.local.json"})
    notebook = _run_hook(options, gate, "NotebookEdit", {"notebook_path": "C:/work/proj/.git/x.ipynb"})

    assert outside["hookSpecificOutput"]["permissionDecision"] == "ask"
    assert outside["hookSpecificOutput"]["permissionDecisionReason"] == "outside_folders"
    assert protected["hookSpecificOutput"]["permissionDecision"] == "ask"
    assert protected["hookSpecificOutput"]["permissionDecisionReason"] == "protected_path"
    assert notebook["hookSpecificOutput"]["permissionDecisionReason"] == "protected_path"
    assert _run_hook(options, gate, "Edit", {"file_path": "C:/work/proj/x.txt"}) == {}
    assert _run_hook(options, gate, "NotebookEdit", {"notebook_path": "C:/work/proj/n.ipynb"}) == {}


def test_the_edit_gate_covers_the_extra_folders_of_the_conversation():
    options = _hook_options(_spec(add_dirs=["C:/work/extra"]))
    gate = "Edit|MultiEdit|NotebookEdit|Write"

    protected = _run_hook(options, gate, "Write", {"file_path": "C:/work/extra/.claude/agents/a.md"})
    outside = _run_hook(options, gate, "Write", {"file_path": "C:/work/other/a.md"})

    assert protected["hookSpecificOutput"]["permissionDecisionReason"] == "protected_path"
    assert outside["hookSpecificOutput"]["permissionDecisionReason"] == "outside_folders"
    assert _run_hook(options, gate, "Write", {"file_path": "C:/work/extra/notes.md"}) == {}


def test_the_edit_gate_hook_does_not_resolve_paths_on_the_event_loop(monkeypatch):
    import threading

    from app.chat import permissions

    threads = []
    real = permissions._canonical

    def canonical(path):
        threads.append(threading.get_ident())
        return real(path)

    monkeypatch.setattr(permissions, "_canonical", canonical)
    options = _hook_options()
    (entry,) = [m for m in options.hooks["PreToolUse"] if m.matcher == "Edit|MultiEdit|NotebookEdit|Write"]

    async def run():
        await entry.hooks[0]({"tool_name": "Write", "tool_input": {"file_path": "C:/work/proj/a.txt"}}, None, None)
        return threading.get_ident()

    loop_thread = asyncio.run(run())

    assert threads and loop_thread not in threads


def test_a_hook_that_has_no_opinion_answers_an_empty_dict_never_none():
    """With `on_failure="block"` a callback that returns None blocks the tool."""
    options = _hook_options()

    for matcher, tool, tool_input in (
        ("Edit|MultiEdit|NotebookEdit|Write", "Edit", {"file_path": "C:/work/proj/x.txt"}),
        ("Bash|CronCreate|DesignSync|EnterWorktree|ExitWorktree|Monitor|PowerShell|ScheduleWakeup|SendMessage", "Bash", {"command": "ls"}),
    ):
        assert _run_hook(options, matcher, tool, tool_input) == {}


MODE_GATE = "Bash|CronCreate|DesignSync|EnterWorktree|ExitWorktree|Monitor|PowerShell|ScheduleWakeup|SendMessage"


@pytest.mark.parametrize("tool", ["Bash", "Monitor", "PowerShell"])
def test_the_shells_ask_on_every_call_in_the_accept_edits_mode_only(tool):
    modes = {"mode": "acceptEdits"}
    options = _hook_options(current_permission_mode=lambda: modes["mode"])

    asked = _run_hook(options, MODE_GATE, tool, {"command": "touch f.txt"})
    assert asked["hookSpecificOutput"]["permissionDecision"] == "ask"
    assert asked["hookSpecificOutput"]["permissionDecisionReason"] == "shell_in_accept_edits"
    assert _run_hook(options, MODE_GATE, tool, {"command": "ls"})["hookSpecificOutput"]["permissionDecision"] == "ask"
    for mode in ("default", "plan"):
        modes["mode"] = mode
        assert _run_hook(options, MODE_GATE, tool, {"command": "touch f.txt"}) == {}


@pytest.mark.parametrize("tool", ["EnterWorktree", "ExitWorktree", "CronCreate", "ScheduleWakeup", "SendMessage", "DesignSync"])
@pytest.mark.parametrize("mode", ["default", "acceptEdits", "plan"])
def test_the_tools_that_write_under_git_and_claude_on_their_own_ask_in_every_mode(tool, mode):
    options = _hook_options(current_permission_mode=lambda: mode)

    asked = _run_hook(options, MODE_GATE, tool, {"name": "x"}, permission_mode=mode)

    assert asked["hookSpecificOutput"]["permissionDecision"] == "ask"
    assert asked["hookSpecificOutput"]["permissionDecisionReason"] == "protected_tool"


def test_the_mode_gate_takes_the_stricter_of_the_runtime_mode_and_the_one_the_cli_reports():
    in_default = _hook_options(current_permission_mode=lambda: "default")
    in_accept = _hook_options(current_permission_mode=lambda: "acceptEdits")
    command = {"command": "touch f.txt"}

    assert _run_hook(in_default, MODE_GATE, "Bash", command, permission_mode="acceptEdits")["hookSpecificOutput"]["permissionDecision"] == "ask"
    assert _run_hook(in_accept, MODE_GATE, "Bash", command, permission_mode="default")["hookSpecificOutput"]["permissionDecision"] == "ask"
    assert _run_hook(in_default, MODE_GATE, "Bash", command, permission_mode="default") == {}
    assert _run_hook(_hook_options(), MODE_GATE, "Bash", command) == {}  # engine default: "default"


# -- "allow everything" (card 316) ----------------------------------------------------------------------------

EDIT_GATE = "Edit|MultiEdit|NotebookEdit|Write"


@pytest.mark.parametrize("tool", ["Bash", "Monitor", "PowerShell"])
def test_in_full_access_the_mode_gate_lets_every_shell_through_even_with_the_cli_in_accept_edits(tool):
    options = _hook_options(current_permission_mode=lambda: "fullAccess")

    for command in ("touch f.txt", "ls", "rm -rf build"):
        assert _run_hook(options, MODE_GATE, tool, {"command": command}, permission_mode="acceptEdits") == {}


@pytest.mark.parametrize("tool", ["EnterWorktree", "ExitWorktree", "CronCreate", "ScheduleWakeup", "SendMessage", "DesignSync"])
def test_in_full_access_the_mode_gate_lets_the_tools_that_write_under_git_and_claude_through(tool):
    options = _hook_options(current_permission_mode=lambda: "fullAccess")

    assert _run_hook(options, MODE_GATE, tool, {"name": "x"}, permission_mode="acceptEdits") == {}


@pytest.mark.parametrize("tool,tool_input", [
    ("Edit", {"file_path": "C:/elsewhere/x.txt"}),
    ("Write", {"file_path": "C:/work/proj/.claude/settings.json"}),
    ("Write", {"file_path": "C:/work/proj/.git/config"}),
    ("Edit", {"file_path": "C:/work/proj/.mcp.json"}),
    ("MultiEdit", {"file_path": "C:/work/proj/.claude/agents/a.md"}),
    ("NotebookEdit", {"notebook_path": "C:/elsewhere/n.ipynb"}),
    ("Write", {"file_path": "relative.txt"}),
])
def test_in_full_access_the_edit_gate_lets_edits_anywhere_through(tool, tool_input):
    options = _hook_options(current_permission_mode=lambda: "fullAccess")

    assert _run_hook(options, EDIT_GATE, tool, tool_input, permission_mode="acceptEdits") == {}


def test_leaving_full_access_turns_the_gates_back_on_at_once():
    modes = {"mode": "fullAccess"}
    options = _hook_options(current_permission_mode=lambda: modes["mode"])
    shell = {"command": "ls"}
    protected = {"file_path": "C:/work/proj/.git/config"}

    assert _run_hook(options, MODE_GATE, "Bash", shell, permission_mode="acceptEdits") == {}
    assert _run_hook(options, EDIT_GATE, "Write", protected, permission_mode="acceptEdits") == {}
    modes["mode"] = "acceptEdits"  # the CLI stays in acceptEdits: only the product's gate changed
    assert _run_hook(options, MODE_GATE, "Bash", shell, permission_mode="acceptEdits")["hookSpecificOutput"]["permissionDecisionReason"] == "shell_in_accept_edits"
    assert _run_hook(options, EDIT_GATE, "Write", protected, permission_mode="acceptEdits")["hookSpecificOutput"]["permissionDecisionReason"] == "protected_path"
    assert _run_hook(options, MODE_GATE, "SendMessage", {"to": "x"}, permission_mode="acceptEdits")["hookSpecificOutput"]["permissionDecisionReason"] == "protected_tool"


def test_a_conversation_in_full_access_spawns_the_cli_in_accept_edits():
    argv = _argv(_spec(permission_mode="fullAccess"))

    assert argv[argv.index("--permission-mode") + 1] == "acceptEdits"
    assert not any(token in ("fullAccess", "bypassPermissions", "dontAsk") for token in argv)
    assert not _has_option(argv, "--dangerously-skip-permissions")


@pytest.mark.parametrize("mode,cli_mode", [
    ("default", "default"), ("acceptEdits", "acceptEdits"), ("plan", "plan"), ("fullAccess", "acceptEdits"),
])
def test_a_switch_reaches_the_cli_as_the_mode_the_cli_runs_in(mode, cli_mode):
    from app.chat.sdk_engine import SdkProcess

    class Client:
        def __init__(self):
            self.sent: list[str] = []

        async def set_permission_mode(self, value):
            self.sent.append(value)

    client = Client()
    asyncio.run(SdkProcess(client).set_permission_mode(mode))

    assert client.sent == [cli_mode]


@pytest.mark.parametrize("mode", ["bypassPermissions", "dontAsk", "auto"])
def test_a_mode_outside_the_product_never_reaches_the_cli_on_a_switch(mode):
    from app.chat.sdk_engine import SdkProcess

    class Client:
        def __init__(self):
            self.sent: list[str] = []

        async def set_permission_mode(self, value):
            self.sent.append(value)

    client = Client()
    with pytest.raises(ValueError):
        asyncio.run(SdkProcess(client).set_permission_mode(mode))

    assert client.sent == []


def test_can_use_tool_hands_over_who_asked_why_and_which_path():
    seen = []

    async def can_use_tool(tool_name, tool_input, context):
        seen.append(context)
        return engine_module.PermissionDecision(behavior="deny", message="no")

    callbacks = EngineCallbacks(can_use_tool=can_use_tool, on_stop=CALLBACKS.on_stop)
    options = AgentSdkEngine._build_options(sdk, _spec(), callbacks, lambda line: None)
    context = sdk.ToolPermissionContext(signal=None, suggestions=[], tool_use_id="toolu_1", agent_id="agent-7",
                                        blocked_path="C:/x/.claude/settings.json", decision_reason="protected_path")

    result = asyncio.run(options.can_use_tool("Write", {"file_path": "C:/x/.claude/settings.json"}, context))

    assert isinstance(result, sdk.PermissionResultDeny)
    assert (seen[0].tool_use_id, seen[0].agent_id, seen[0].decision_reason, seen[0].blocked_path) == (
        "toolu_1", "agent-7", "protected_path", "C:/x/.claude/settings.json")
    old = sdk.ToolPermissionContext(signal=None, suggestions=[], tool_use_id="toolu_2")
    asyncio.run(options.can_use_tool("Write", {}, old))
    assert (seen[1].agent_id, seen[1].decision_reason, seen[1].blocked_path) == (None, None, None)


def test_the_product_never_toggles_mcp_servers():
    """`toggle_mcp_server` persists into the user's ~/.claude.json (G0.2-C)."""
    import ast
    import pathlib

    app_dir = pathlib.Path(__file__).resolve().parents[1] / "app"
    offenders = []
    for path in app_dir.rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            name = getattr(node, "attr", None) or getattr(node, "id", None)
            if name == "toggle_mcp_server":
                offenders.append(str(path))
    assert offenders == []
    assert not hasattr(engine_module.ChatProcess, "toggle_mcp_server")


def test_cancelling_a_spawn_does_not_leak(monkeypatch):
    """A cancelled connect disconnects the half-open client."""
    calls = []

    class SlowClient:
        def __init__(self, options): pass
        async def connect(self): await asyncio.Event().wait()
        async def disconnect(self): calls.append("disconnect")

    monkeypatch.setattr(sdk, "ClaudeSDKClient", SlowClient)

    async def scenario():
        task = asyncio.ensure_future(AgentSdkEngine().spawn(_spec(), CALLBACKS))
        await asyncio.sleep(0.05)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(scenario())
    assert calls == ["disconnect"]


# -- SDK messages -> EngineMessage -----------------------------------------------------------------------------


def _translate(message):
    return SdkTranslator().translate(message)


def test_init_system_message():
    message = sdk.SystemMessage(subtype="init", data={
        "session_id": GOOD_UUID, "model": "claude-haiku-5-5", "permissionMode": "default", "cwd": "C:/w",
        "tools": ["Read"], "mcp_servers": [{"name": "m", "status": "connected"}],
        "slash_commands": ["clear"], "apiKeySource": "none", "claude_code_version": "2.1.317",
        "additional_directories": ["C:/b"],
    })

    init, = _translate(message)

    assert (init.kind, init.session_id, init.model) == ("init", GOOD_UUID, "claude-haiku-5-5")
    assert init.data["api_key_source"] == "none" and init.data["permission_mode"] == "default"
    assert init.data["additional_directories"] == ["C:/b"] and init.data["tools"] == ["Read"]


def test_other_system_messages_are_system_other():
    out, = _translate(sdk.SystemMessage(subtype="hook_started", data={"x": 1}))

    assert (out.kind, out.subtype) == ("system_other", "hook_started")


def test_assistant_message_blocks_including_thinking():
    message = sdk.AssistantMessage(content=[
        sdk.ThinkingBlock(thinking="", signature="s"), sdk.TextBlock(text="hi"),
        sdk.ToolUseBlock(id="t1", name="Read", input={"file_path": "a"}),
    ], model="haiku", message_id="msg_1")

    out, = _translate(message)

    assert out.kind == "assistant" and out.message_id == "msg_1"
    assert [b["type"] for b in out.blocks] == ["thinking", "text", "tool_use"]
    assert out.blocks[2] == {"type": "tool_use", "id": "t1", "name": "Read", "input": {"file_path": "a"}}


def test_user_message_with_tool_results_and_with_plain_text():
    results, = _translate(sdk.UserMessage(content=[
        sdk.ToolResultBlock(tool_use_id="t1", content="out", is_error=True)]))
    plain, = _translate(sdk.UserMessage(content="hello"))

    assert results.kind == "user_tool_result"
    assert results.results == [{"tool_use_id": "t1", "is_error": True, "content": "out"}]
    assert (plain.kind, plain.text) == ("user_text", "hello")


def test_result_message():
    out, = _translate(sdk.ResultMessage(
        subtype="success", duration_ms=5, duration_api_ms=4, is_error=False, num_turns=2, session_id="s",
        stop_reason="end_turn", total_cost_usd=0.25, permission_denials=[{"tool_name": "Write"}],
    ))

    assert out.kind == "result" and out.data["cost_usd"] == 0.25 and out.data["num_turns"] == 2
    assert out.data["terminal_reason"] == "end_turn" and out.data["permission_denials"] == [{"tool_name": "Write"}]


def test_stream_events_give_text_deltas_tied_to_the_message_id():
    translator = SdkTranslator()
    start = sdk.StreamEvent(uuid="u", session_id="s", event={"type": "message_start", "message": {"id": "msg_9"}})
    delta = sdk.StreamEvent(uuid="u", session_id="s", event={
        "type": "content_block_delta", "delta": {"type": "text_delta", "text": "he"}})
    other = sdk.StreamEvent(uuid="u", session_id="s", event={"type": "content_block_start"})

    assert translator.translate(start) == []
    out, = translator.translate(delta)
    assert (out.kind, out.message_id, out.text) == ("text_delta", "msg_9", "he")
    assert translator.translate(other) == []


def _message_start(message_id, parent=None):
    return sdk.StreamEvent(uuid="u", session_id="s", parent_tool_use_id=parent,
                           event={"type": "message_start", "message": {"id": message_id}})


def _text_delta(text):
    return sdk.StreamEvent(uuid="u", session_id="s", event={
        "type": "content_block_delta", "delta": {"type": "text_delta", "text": text}})


def test_the_stream_id_survives_the_assistant_message_sent_for_each_content_block():
    translator = SdkTranslator()
    translator.translate(_message_start("msg_1"))
    translator.translate(sdk.AssistantMessage(
        content=[sdk.ThinkingBlock(thinking="", signature="s")], model="haiku", message_id="msg_1"))

    out, = translator.translate(_text_delta("he"))

    assert out.message_id == "msg_1"


def test_a_sub_agent_streaming_in_between_does_not_change_the_id_of_the_main_message():
    translator = SdkTranslator()
    translator.translate(_message_start("msg_main"))
    translator.translate(_message_start("msg_sub", parent="toolu_a"))
    translator.translate(sdk.AssistantMessage(
        content=[sdk.TextBlock(text="sub")], model="haiku", message_id="msg_sub", parent_tool_use_id="toolu_a"))

    out, = translator.translate(_text_delta("he"))

    assert out.message_id == "msg_main"


def test_unknown_message_types_are_reported_as_system_other():
    class Mystery: pass

    out, = _translate(Mystery())

    assert (out.kind, out.subtype) == ("system_other", "Mystery")


def test_messages_carry_the_tool_use_that_spawned_their_author_so_the_runtime_can_tell_a_sub_agent_apart():
    translator = SdkTranslator()
    translator.translate(sdk.StreamEvent(uuid="u", session_id="s", event={"type": "message_start", "message": {"id": "msg_9"}}))
    delta = sdk.StreamEvent(uuid="u", session_id="s", parent_tool_use_id="toolu_a", event={
        "type": "content_block_delta", "delta": {"type": "text_delta", "text": "he"}})
    assistant = sdk.AssistantMessage(content=[sdk.TextBlock(text="hi")], model="haiku", parent_tool_use_id="toolu_a")
    result = sdk.UserMessage(content=[sdk.ToolResultBlock(tool_use_id="t1", content="out")], parent_tool_use_id="toolu_a")
    text = sdk.UserMessage(content="hello", parent_tool_use_id="toolu_a")

    assert translator.translate(delta)[0].parent_tool_use_id == "toolu_a"
    assert translator.translate(assistant)[0].parent_tool_use_id == "toolu_a"
    assert translator.translate(result)[0].parent_tool_use_id == "toolu_a"
    assert translator.translate(text)[0].parent_tool_use_id == "toolu_a"


def test_a_message_of_the_main_agent_has_no_parent_tool_use():
    assistant = sdk.AssistantMessage(content=[sdk.TextBlock(text="hi")], model="haiku")
    delta = sdk.StreamEvent(uuid="u", session_id="s", event={
        "type": "content_block_delta", "delta": {"type": "text_delta", "text": "he"}})

    assert _translate(assistant)[0].parent_tool_use_id is None
    assert _translate(delta)[0].parent_tool_use_id is None
    assert _translate(sdk.UserMessage(content="x"))[0].parent_tool_use_id is None


# -- task lifecycle (sub-agents), shapes seen on the real CLI in probe H-C ------------------------------------


def _task_started(**extra):
    data = {"subtype": "task_started", "task_id": "a1", "tool_use_id": "toolu_p", "task_type": "local_agent",
            "description": "Read two files", "is_backgrounded": False, "spawn_depth": 1, "prompt": "secret prompt"}
    data.update(extra)
    return sdk.TaskStartedMessage(subtype="task_started", data=data, task_id="a1", description="Read two files",
                                  uuid="u", session_id="s", tool_use_id="toolu_p", task_type="local_agent")


def test_task_started_becomes_a_task_message_with_the_spawning_tool_use_and_the_background_flag():
    out, = _translate(_task_started())
    background, = _translate(_task_started(is_backgrounded=True))

    assert out.kind == "task"
    assert out.data["event"] == "started" and out.data["task_id"] == "a1" and out.data["tool_use_id"] == "toolu_p"
    assert out.data["task_type"] == "local_agent" and out.data["description"] == "Read two files"
    assert out.data["is_backgrounded"] is False and background.data["is_backgrounded"] is True
    assert out.data["subagent_type"] is None and _translate(_task_started(subagent_type="Explore"))[0].data["subagent_type"] == "Explore"
    assert "secret prompt" not in repr(out)


def test_a_task_started_that_does_not_say_whether_it_is_in_the_background_says_neither():
    out, = _translate(_task_started(is_backgrounded=None))

    assert out.data["is_backgrounded"] is None


def test_task_progress_carries_the_last_tool_and_the_usage():
    message = sdk.TaskProgressMessage(
        subtype="task_progress", data={}, task_id="a1", description="Reading a.txt", uuid="u", session_id="s",
        usage={"total_tokens": 10, "tool_uses": 1, "duration_ms": 5}, tool_use_id="toolu_p", last_tool_name="Read")

    out, = _translate(message)

    assert (out.kind, out.data["event"], out.data["last_tool_name"]) == ("task", "progress", "Read")
    assert out.data["usage"] == {"total_tokens": 10, "tool_uses": 1, "duration_ms": 5}


def test_task_notification_keeps_status_summary_and_usage_but_never_the_local_output_file():
    message = sdk.TaskNotificationMessage(
        subtype="task_notification", data={}, task_id="a1", status="completed", uuid="u", session_id="s",
        output_file="C:/Users/someone/AppData/Local/Temp/task.output", summary="done",
        tool_use_id="toolu_p", usage={"total_tokens": 3, "tool_uses": 2, "duration_ms": 9})

    out, = _translate(message)

    assert (out.data["event"], out.data["status"], out.data["summary"]) == ("notification", "completed", "done")
    assert out.data["usage"]["tool_uses"] == 2
    assert "AppData" not in repr(out) and "output_file" not in out.data


def test_task_updated_has_no_tool_use_and_takes_the_status_from_the_patch():
    message = sdk.TaskUpdatedMessage(subtype="task_updated", data={}, task_id="a1",
                                     patch={"status": "killed", "end_time": 1}, status=None)

    out, = _translate(message)

    assert (out.kind, out.data["event"], out.data["status"], out.data["tool_use_id"]) == ("task", "updated", "killed", None)


def test_a_plain_system_message_is_still_system_other_next_to_the_task_handlers():
    out, = _translate(sdk.SystemMessage(subtype="background_tasks_changed", data={"tasks": []}))

    assert (out.kind, out.subtype) == ("system_other", "background_tasks_changed")


# -- browser access (card 349) --------------------------------------------------------------------------------

BROWSER_GATE = "mcp__claude-in-chrome__.*"
LIST_TOOL = "mcp__claude-in-chrome__list_connected_browsers"
SELECT_TOOL = "mcp__claude-in-chrome__select_browser"
READ_PAGE = "mcp__claude-in-chrome__read_page"


def _run_event_hook(options, event: str, matcher: str, **input_data) -> dict:
    (entry,) = [m for m in options.hooks[event] if m.matcher == matcher]
    (hook,) = entry.hooks
    return asyncio.run(hook(input_data, None, None))


def test_the_browser_gate_denies_until_the_runtime_provides_its_verdict():
    answer = _run_hook(_hook_options(), BROWSER_GATE, READ_PAGE, {})

    assert answer["hookSpecificOutput"]["permissionDecision"] == "deny"


@pytest.mark.parametrize("verdict,expected", [
    (("pass", None), None), (("ask", "browser_action"), "ask"), (("deny", "list first"), "deny"),
    (("allow", None), "deny"), ((None, None), "deny"), (("", None), "deny"),
])
def test_the_browser_gate_lets_through_only_an_exact_pass_and_never_says_allow(verdict, expected):
    seen = []
    options = _hook_options(browser_gate=lambda *args: seen.append(args) or verdict)

    answer = _run_hook(options, BROWSER_GATE, READ_PAGE, {"tabId": 1}, agent_id="sub-1", permission_mode="plan",
                       tool_use_id="toolu_9")

    assert seen == [(READ_PAGE, {"tabId": 1}, "sub-1", "plan", "toolu_9")]
    if expected is None:
        assert answer == {}
    else:
        assert answer["hookSpecificOutput"]["permissionDecision"] == expected
        assert answer["hookSpecificOutput"]["permissionDecisionReason"]
        if verdict[1]:
            assert answer["hookSpecificOutput"]["permissionDecisionReason"] == verdict[1]


def test_a_browser_gate_that_raises_never_answers_no_opinion():
    """The failure reaches the SDK, and `on_failure="block"` makes it a refusal of the tool."""
    def broken(*args):
        raise RuntimeError("boom")

    options = _hook_options(browser_gate=broken)
    (entry,) = [m for m in options.hooks["PreToolUse"] if m.matcher == BROWSER_GATE]

    assert entry.on_failure == "block"
    with pytest.raises(RuntimeError):
        _run_hook(options, BROWSER_GATE, READ_PAGE, {})


def test_the_answer_of_a_listing_reaches_the_runtime_raw_and_its_text_goes_to_the_model():
    seen, blocks = [], [{"type": "text", "text": "[]"}]
    options = _hook_options(browser_result=lambda *args: seen.append(args) or "ask the user first")

    answer = _run_event_hook(options, "PostToolUse", LIST_TOOL, tool_name=LIST_TOOL, tool_input={}, tool_response=blocks)

    assert seen == [(LIST_TOOL, {}, blocks)] and seen[0][2] is blocks
    assert answer == {"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": "ask the user first"}}


def test_a_selection_answer_with_nothing_to_add_is_an_empty_dict():
    seen = []
    options = _hook_options(browser_result=lambda *args: seen.append(args))
    tool_input = {"deviceId": "device-0001"}

    answer = _run_event_hook(options, "PostToolUse", SELECT_TOOL, tool_name=SELECT_TOOL, tool_input=tool_input,
                             tool_response="x")

    assert answer == {} and seen == [(SELECT_TOOL, tool_input, "x")]


def test_a_failure_of_any_browser_tool_reaches_the_runtime():
    seen = []
    options = _hook_options(browser_failure=seen.append)

    answer = _run_event_hook(options, "PostToolUseFailure", BROWSER_GATE, tool_name=READ_PAGE, tool_input={}, error="x")

    assert answer == {} and seen == [READ_PAGE]


@pytest.mark.parametrize("strict", [False, True])
@pytest.mark.parametrize("backend,agent", [("1", {}), (None, {"CLAUDE_CODE_ENABLE_CFC": "1"}), ("", {})])
def test_without_browser_access_the_variable_that_loads_it_is_answered_with_no_chrome(monkeypatch, backend, agent, strict):
    monkeypatch.delenv("CLAUDE_CODE_ENABLE_CFC", raising=False)
    if backend is not None:
        monkeypatch.setenv("CLAUDE_CODE_ENABLE_CFC", backend)

    argv = _argv(_spec(env=agent, strict_mcp=strict))

    assert "--no-chrome" in argv and "--chrome" not in argv
    assert ("--strict-mcp-config" in argv) is strict


def test_without_browser_access_nor_that_variable_no_browser_flag_is_passed(monkeypatch):
    monkeypatch.delenv("CLAUDE_CODE_ENABLE_CFC", raising=False)

    argv = _argv(_spec())

    assert "--no-chrome" not in argv and "--chrome" not in argv


@pytest.mark.parametrize("strict", [False, True])
def test_browser_access_is_one_flag_next_to_the_strict_net_whatever_the_variable_says(monkeypatch, strict):
    monkeypatch.setenv("CLAUDE_CODE_ENABLE_CFC", "1")

    argv = _argv(_spec(chrome=True, strict_mcp=strict))

    assert argv.count("--chrome") == 1 and "--no-chrome" not in argv
    assert ("--strict-mcp-config" in argv) is strict


def test_a_refused_resume_is_recognised_wherever_it_shows_in_the_error_output():
    """The start is not tried again for it, so other lines of the CLI must not hide it."""
    from app.chat.sdk_engine import RESUME_REFUSED_MARK

    stderr = [f"{RESUME_REFUSED_MARK} with session ID: x", "noise " * 100]
    error = AgentSdkEngine._connect_error(sdk, _spec(session_id=None, resume=GOOD_UUID), RuntimeError("x"), stderr)

    assert isinstance(error, engine_module.ResumeFailed) and RESUME_REFUSED_MARK in error.detail
