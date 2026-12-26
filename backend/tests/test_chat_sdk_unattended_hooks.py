"""The SDK options of an automation chat (ADR-AUT-01, B3): exactly one catch-all PreToolUse gate (`matcher=None`,
fails closed), none of the gates of a supervised chat; and the SDK signals the runner reads (assistant
error, API error status, rate limit) reach `EngineMessage`."""
from __future__ import annotations

import asyncio

import pytest

from app.chat.engine import EngineCallbacks, PermissionContext, SpawnFailed, UnattendedPolicy
from app.chat.sdk_engine import AgentSdkEngine, SdkTranslator, permission_result
from tests.test_chat_argv_validation import CALLBACKS, _spec

sdk = pytest.importorskip("claude_agent_sdk")

POLICY = UnattendedPolicy(mode="tool_list", allowed_tools=("Read",), run_id="run-1")


def _options(spec, gate=None):
    callbacks = EngineCallbacks(can_use_tool=CALLBACKS.can_use_tool, on_stop=CALLBACKS.on_stop, unattended_gate=gate)
    return AgentSdkEngine._build_options(sdk, spec, callbacks, lambda line: None)


def _run(matcher, tool_name, tool_input, **extra):
    (hook,) = matcher.hooks
    return asyncio.run(hook({"tool_name": tool_name, "tool_input": tool_input, **extra}, None, None))


def test_an_unattended_spawn_registers_exactly_one_catch_all_gate_that_fails_closed():
    calls = []

    async def gate(tool_name, tool_input, agent_id):
        calls.append((tool_name, tool_input, agent_id))
        return ("deny", "not_in_allowlist") if tool_name == "Bash" else ("allow", None)

    options = _options(_spec(unattended=POLICY), gate)
    (matcher,) = options.hooks["PreToolUse"]

    assert matcher.matcher is None and matcher.on_failure == "block"
    assert set(options.hooks) == {"Stop", "PreToolUse"}  # none of the browser hooks: the one gate denies those tools
    assert options.can_use_tool is not None  # AskUserQuestion/ExitPlanMode only reach the hook with it (phase A)
    denied = _run(matcher, "Bash", {"command": "x"}, agent_id="sub-1")
    assert denied == {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                             "permissionDecisionReason": "not_in_allowlist"}}
    assert _run(matcher, "Read", {"file_path": "C:/work/proj/a.txt"}) == {}  # no opinion, never "allow"
    assert calls == [("Bash", {"command": "x"}, "sub-1"), ("Read", {"file_path": "C:/work/proj/a.txt"}, None)]


def test_a_supervised_spawn_keeps_its_four_gates():
    options = _options(_spec())
    matchers = [m.matcher for m in options.hooks["PreToolUse"]]
    assert matchers == [
        "mcp__claude_ai_.*", "Edit|MultiEdit|NotebookEdit|Write",
        "Bash|CronCreate|DesignSync|EnterWorktree|ExitWorktree|Monitor|PowerShell|ScheduleWakeup|SendMessage",
        "mcp__claude-in-chrome__.*",
    ]
    assert [m.matcher for m in options.hooks["PostToolUse"]] == [
        "mcp__claude-in-chrome__list_connected_browsers", "mcp__claude-in-chrome__select_browser",
    ]
    assert [m.matcher for m in options.hooks["PostToolUseFailure"]] == ["mcp__claude-in-chrome__.*"]


def test_an_unattended_spawn_without_its_gate_never_starts():
    with pytest.raises(SpawnFailed):
        _options(_spec(unattended=POLICY), None)


@pytest.mark.parametrize("mode,cli_mode", [("tool_list", "default"), ("approve_all", "acceptEdits")])
def test_the_cli_mode_of_an_unattended_spawn(mode, cli_mode):
    async def gate(*args):
        return ("allow", None)

    policy = UnattendedPolicy(mode=mode)
    options = _options(_spec(unattended=policy, permission_mode=cli_mode), gate)
    assert options.permission_mode == cli_mode
    assert options.permission_mode not in ("bypassPermissions", "dontAsk", "plan")


@pytest.mark.parametrize("mode", ["plan", "fullAccess"])
def test_an_unattended_spec_refuses_plan_and_full_access(mode):
    from app.chat.engine import ArgvValueError

    with pytest.raises(ArgvValueError):
        _spec(unattended=POLICY, permission_mode=mode).validate()


def test_an_unattended_spec_refuses_browser_access():
    from app.chat.engine import ArgvValueError

    with pytest.raises(ArgvValueError):
        _spec(unattended=POLICY, chrome=True).validate()


def test_a_deny_decision_never_interrupts():
    from app.chat.engine import PermissionDecision
    from app.chat.permissions import unattended_deny_message

    result = permission_result(sdk, PermissionDecision(behavior="deny", message=unattended_deny_message("x")))
    assert result.interrupt is False and result.message.startswith("No user is present")
    assert isinstance(PermissionContext(), PermissionContext)


# -- signals of the SDK -----------------------------------------------------------------------------------------


def test_the_assistant_error_and_the_api_error_status_are_translated():
    translator = SdkTranslator()
    limited, = translator.translate(sdk.AssistantMessage(
        content=[sdk.TextBlock(text="limit")], model="haiku", error="rate_limit"))
    plain, = translator.translate(sdk.AssistantMessage(content=[sdk.TextBlock(text="hi")], model="haiku"))
    result, = translator.translate(sdk.ResultMessage(
        subtype="success", duration_ms=5, duration_api_ms=4, is_error=True, num_turns=1, session_id="s",
        api_error_status=429))

    assert limited.data == {"error": "rate_limit"} and plain.data == {"error": None}
    assert result.data["api_error_status"] == 429


def test_a_rate_limit_event_is_translated_with_its_nested_info():
    info = sdk.RateLimitInfo(status="rejected", resets_at=1765300000, overage_status="rejected")
    out, = SdkTranslator().translate(sdk.RateLimitEvent(rate_limit_info=info, uuid="u", session_id="s"))
    assert out.kind == "rate_limit"
    assert out.data["rate_limit_info"]["status"] == "rejected"
    assert out.data["rate_limit_info"]["resets_at"] == 1765300000
