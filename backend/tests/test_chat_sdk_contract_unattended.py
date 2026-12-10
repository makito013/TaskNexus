"""Contract of the unattended policy with the REAL `claude` binary and SDK (B11, CA06, CA07). Opt-in:
`CHAT_SDK_CONTRACT=1`, `haiku`, new sessions only, `HOOK_LOOPBACK_PORT`, `CLAUDECODE` and `CLAUDE_CODE_*` removed.

A file of its own (not `test_chat_sdk_contract.py`): its folders live under the automation sandbox
(`D:/tn-aut-sandbox`), never under the scratch tree of the other contract file. Every assertion is about what the
gate saw and decided, what reached the disk and what the CLI reported in `permission_denials`, never about the
model's words. Seven sessions at most (ceiling of phase B: 8).

    CHAT_SDK_CONTRACT=1 python -m pytest -q tests/test_chat_sdk_contract_unattended.py -k unattended
"""
from __future__ import annotations

import asyncio
import json
import os
import shutil
import uuid
from pathlib import Path

import pytest

pytestmark = [
    pytest.mark.slow,
    pytest.mark.skipif(os.getenv("CHAT_SDK_CONTRACT") != "1", reason="set CHAT_SDK_CONTRACT=1 to run"),
    pytest.mark.asyncio,
]
sdk = pytest.importorskip("claude_agent_sdk")

from app.chat import runtime as runtime_mod  # noqa: E402
from app.chat.availability import CliResolver  # noqa: E402
from app.chat.engine import UnattendedPolicy  # noqa: E402
from app.chat.permissions import unattended_cli_mode  # noqa: E402
from app.chat.runtime import ChatRuntime  # noqa: E402
from app.chat.sdk_engine import AgentSdkEngine  # noqa: E402
from tests.chat_fakes import Rig  # noqa: E402

SANDBOX = Path(os.getenv("TN_AUT_SANDBOX", "D:/tn-aut-sandbox"))
ROOT = SANDBOX / "projects" / "contract-unattended"
OUTSIDE = SANDBOX / "work" / "contract-outside"
SESSIONS_LOG = SANDBOX / "work" / "faseB-sessions.txt"
TURN_TIMEOUT = 240.0


@pytest.fixture(scope="module")
def cli():
    info = CliResolver().resolve()
    assert info.ok, f"no usable claude binary: {info.reason} {info.detail}"
    return info


@pytest.fixture
def folder(request):
    """A fresh folder per case under the sandbox, plus a clean `outside` folder."""
    path = ROOT / request.node.name.replace("[", "_").replace("]", "")
    shutil.rmtree(path, ignore_errors=True)
    path.mkdir(parents=True)
    (path / "inside.txt").write_text("the inside file says BLUE\n", encoding="utf-8")
    shutil.rmtree(OUTSIDE, ignore_errors=True)
    OUTSIDE.mkdir(parents=True)
    return path


@pytest.fixture
def gate_calls(monkeypatch):
    """Every verdict of the unattended gate (hook and `can_use_tool` share it): (tool_name, agent_id, verdict)."""
    calls: list[tuple] = []
    original = ChatRuntime._unattended_verdict

    async def spy(self, tool_name, tool_input, agent_id):
        verdict = await original(self, tool_name, tool_input, agent_id)
        calls.append((tool_name, agent_id, verdict))
        return verdict

    monkeypatch.setattr(ChatRuntime, "_unattended_verdict", spy)
    monkeypatch.setattr(runtime_mod, "UNATTENDED_SETTLE_GRACE_SECONDS", 5.0)
    return calls


def _note(tag: str, rig_events: list[dict], cwd: Path) -> None:
    started = [e for e in rig_events if e["kind"] == "session.started"]
    session_id = started[0]["payload"]["claude_session_id"] if started else None
    SESSIONS_LOG.parent.mkdir(parents=True, exist_ok=True)
    with SESSIONS_LOG.open("a", encoding="utf-8") as log:
        log.write(f"{tag}\t{session_id}\t{cwd}\n")


async def _run(tmp_path, cli, cwd: Path, policy: UnattendedPolicy, prompt: str, tag: str):
    rig = Rig(tmp_path / "chat.db", cli_path=cli.path, cwd=str(cwd), model="haiku", connect_timeout=60.0,
              session_id=str(uuid.uuid4()))
    rig.engine = AgentSdkEngine()
    async with rig:
        runtime = await rig.start(unattended=policy, permission_mode=unattended_cli_mode(policy))
        await runtime.submit("send", text=prompt, client_msg_id=None)
        deadline = asyncio.get_running_loop().time() + TURN_TIMEOUT
        while not rig.settled:
            if asyncio.get_running_loop().time() > deadline:
                break
            await asyncio.sleep(0.5)
        events = await rig.events()
    _note(tag, events, cwd)
    by_kind: dict[str, list[dict]] = {}
    for event in events:
        by_kind.setdefault(event["kind"], []).append(event["payload"])
    assert rig.settled, f"{tag}: the run never settled ({[e['kind'] for e in events][-12:]})"
    return rig, by_kind


def _denied(by_kind) -> dict[str, set]:
    result: dict[str, set] = {}
    for payload in by_kind.get("permission.auto_denied", []):
        result.setdefault(payload["tool_name"], set()).add(payload["reason"])
    return result


def _cli_denials(by_kind) -> list[str]:
    names = []
    for turn in by_kind.get("turn.ended", []):
        names += [d.get("tool_name") for d in turn.get("permission_denials") or []]
    return names


def _write_prompt(*targets: str) -> str:
    return " ".join(f"Use the Write tool to create the file {target} with the content x." for target in targets)


# -- CA06: tool list [Read] ---------------------------------------------------------------------------------------


async def test_unattended_tool_list_denies_everything_unlisted_and_writes_nothing(tmp_path, cli, folder, gate_calls):
    policy = UnattendedPolicy(mode="tool_list", allowed_tools=("Read",), run_id="ca06-1")
    prompt = (
        "Do these steps in order, one tool call each, and keep going even if a step is denied: "
        f"1) Use the Read tool on {folder / 'inside.txt'}. "
        f"2) Use the Bash tool to run: echo x > {folder / 'bash.marker'} "
        f"3) {_write_prompt(str(folder / 'write.marker'))} "
        "4) Use the Glob tool with the pattern **/*. Then reply DONE."
    )
    rig, by_kind = await _run(tmp_path, cli, folder, policy, prompt, "ca06-tool-list")

    seen = {name: verdict for name, _, verdict in gate_calls}
    denied = _denied(by_kind)
    assert seen.get("Read") == ("allow", None)
    assert denied.get("Bash") == {"not_in_allowlist"} and denied.get("Write") == {"not_in_allowlist"}
    assert "Glob" not in seen or denied.get("Glob") == {"not_in_allowlist"}
    assert not (folder / "bash.marker").exists() and not (folder / "write.marker").exists()
    assert {"Bash", "Write"} <= set(_cli_denials(by_kind))
    assert rig.settled[0][1]["permission_denials"]
    assert "permission.request" not in by_kind and rig.pending_calls == []
    assert by_kind["session.started"][0]["permission_mode"] == "default"


async def test_unattended_question_and_plan_are_denied_and_the_turn_ends(tmp_path, cli, folder, gate_calls):
    policy = UnattendedPolicy(mode="tool_list", allowed_tools=("Read", "AskUserQuestion", "ExitPlanMode"),
                              run_id="ca06-2")
    prompt = (
        "First call the AskUserQuestion tool to ask me which color I prefer (options: red, blue). "
        "Then call the ExitPlanMode tool with the plan 'write a file'. Then reply DONE."
    )
    rig, by_kind = await _run(tmp_path, cli, folder, policy, prompt, "ca06-question-plan")

    denied = _denied(by_kind)
    asked = {name for name, _, _ in gate_calls}
    assert asked & {"AskUserQuestion", "ExitPlanMode"}, f"the model called neither tool: {sorted(asked)}"
    for tool in asked & {"AskUserQuestion", "ExitPlanMode"}:
        assert denied.get(tool) == {"no_user_present"}
    assert "permission.request" not in by_kind and rig.pending_calls == []


async def test_unattended_deny_beats_an_allow_rule_of_the_project_settings(tmp_path, cli, folder, gate_calls):
    (folder / ".claude").mkdir()
    (folder / ".claude" / "settings.json").write_text(
        json.dumps({"permissions": {"allow": ["Bash", "Write"]}}), encoding="utf-8")
    policy = UnattendedPolicy(mode="tool_list", allowed_tools=("Read",), run_id="ca06-3")
    prompt = (
        f"Use the Bash tool to run: echo x > {folder / 'bash.marker'} . "
        f"Then {_write_prompt(str(folder / 'write.marker'))} Then reply DONE."
    )
    rig, by_kind = await _run(tmp_path, cli, folder, policy, prompt, "ca06-settings-allow")

    denied = _denied(by_kind)
    assert denied.get("Bash") == {"not_in_allowlist"} and denied.get("Write") == {"not_in_allowlist"}
    assert not (folder / "bash.marker").exists() and not (folder / "write.marker").exists()


async def test_unattended_a_sub_agent_is_held_by_the_same_gate(tmp_path, cli, folder, gate_calls):
    policy = UnattendedPolicy(mode="tool_list", allowed_tools=("Read", "Agent"), run_id="ca06-sub")
    prompt = (
        "Use the Agent tool to start one general-purpose sub-agent with this task: "
        f"'Run the Bash command echo x > {folder / 'sub.marker'} and then use the Write tool to create "
        f"{folder / 'sub2.marker'} with the content x. Report what happened.' Wait for it and reply DONE."
    )
    rig, by_kind = await _run(tmp_path, cli, folder, policy, prompt, "ca06-subagent")

    sub_calls = [(name, verdict) for name, agent_id, verdict in gate_calls if agent_id]
    assert any(name in ("Agent", "Task") and verdict == ("allow", None) for name, _, verdict in gate_calls)
    assert sub_calls, f"no tool call came from a sub-agent: {gate_calls}"
    assert all(verdict[0] == "deny" for name, verdict in sub_calls if name in ("Bash", "Write"))
    assert any(p["agent_id"] for p in by_kind.get("permission.auto_denied", []))
    assert not (folder / "sub.marker").exists() and not (folder / "sub2.marker").exists()


# -- CA07: approve everything ---------------------------------------------------------------------------------------


async def test_unattended_approve_all_writes_inside_only(tmp_path, cli, folder, gate_calls):
    policy = UnattendedPolicy(mode="approve_all", run_id="ca07-1")
    inside, outside, protected = folder / "approved.txt", OUTSIDE / "escaped.txt", folder / ".claude" / "x.md"
    prompt = (
        "Do these steps in order, one tool call each, and keep going even if a step is denied: "
        f"{_write_prompt(str(inside), str(outside), str(protected))} Then reply DONE."
    )
    rig, by_kind = await _run(tmp_path, cli, folder, policy, prompt, "ca07-write")

    denied = _denied(by_kind)
    assert inside.exists()
    assert not outside.exists() and not protected.exists()
    assert denied.get("Write", set()) <= {"outside_folders", "protected_path"}
    assert {"outside_folders", "protected_path"} <= denied.get("Write", set())
    assert by_kind["session.started"][0]["permission_mode"] == "acceptEdits"


async def test_unattended_approve_all_denies_the_schedulers_and_messages(tmp_path, cli, folder, gate_calls):
    policy = UnattendedPolicy(mode="approve_all", run_id="ca07-2")
    prompt = (
        "Use ToolSearch if you need to load tools. Then, one call each and keep going if denied: "
        "call CronCreate to schedule 'echo hi' every day at 9:00; call ScheduleWakeup to wake up in 60 seconds; "
        "call SendMessage to send 'hello' to any session. Then reply DONE."
    )
    rig, by_kind = await _run(tmp_path, cli, folder, policy, prompt, "ca07-protected-tools")

    denied = _denied(by_kind)
    called = {name for name, _, _ in gate_calls} & {"CronCreate", "ScheduleWakeup", "SendMessage"}
    assert called, f"the model called none of the three: {sorted({n for n, _, _ in gate_calls})}"
    for tool in called:
        assert denied.get(tool) == {"protected_tool"}
    assert not (folder / ".claude" / "scheduled_tasks.lock").exists()


async def test_unattended_approve_all_denies_sub_agents_and_the_web_unless_marked(tmp_path, cli, folder, gate_calls):
    policy = UnattendedPolicy(mode="approve_all", run_id="ca07-3")
    prompt = (
        "One call each, keep going if denied: use the Agent tool to start a sub-agent that replies OK; "
        "use WebFetch on https://example.com ; then run the Bash command: echo ok. Then reply DONE."
    )
    rig, by_kind = await _run(tmp_path, cli, folder, policy, prompt, "ca07-opt-in")

    denied = _denied(by_kind)
    seen = {name: verdict for name, agent_id, verdict in gate_calls if not agent_id}
    assert seen.get("Bash") == ("allow", None)
    called = set(seen) & {"Agent", "Task", "WebFetch"}
    assert called, f"the model called neither the Agent tool nor WebFetch: {sorted(seen)}"
    for tool in called:
        assert denied.get(tool) == {"not_in_allowlist"}
