"""The final step of a run, "Ao finalizar" (ADR-AUT-16; CA21, CA22, CA25, CA26, CA27): the matrix of steps per kind of
agent, the move that skips with a reason, a failed step that keeps the main state and never retries, the pair held
until the end, what runs for a failed or cancelled run, and a cancel during the step. The card and automation stores,
the runner and the dispatcher are real; the executors are fakes that take a second turn (`send`)."""
from __future__ import annotations

import asyncio
import dataclasses
import logging

import pytest
import pytest_asyncio

from app.automation import runner as runner_module
from app.automation.capabilities import CAPABILITIES, check_snapshot_for_agent
from app.automation.errors import AutomationError
from app.automation.executors.base import CapabilityUnavailable, Closed, Failed, TurnEnded
from app.automation.models import TriggerContext
from app.chat.errors import ChatCommandError
from tests.automation_event_rig import Rig
from tests.test_automation_runner import FakeExecutor, FakeHandle

AGENT_OF = {"claude": "claude", "codex": "codex", "terminal": "bash", "gemini": "agy"}
# Lot 3.5 (F5): the agy runs only with "Aprovar tudo" (C23.3); its agent is registered as `antigravity` (C23.1).
KIND_FIELDS = {"gemini": {"permission_mode": "approve_all", "allowed_tools": [], "approve_all_confirmed_at": 1.0}}


class FollowupHandle(FakeHandle):
    """A handle that takes a second turn like the real ones: `send` returns the new generation of the turn."""

    def __init__(self, key: str, takes_followup: bool):
        super().__init__(key)
        self.takes_followup = takes_followup
        self.sent: list[str] = []
        self.generation = 0
        self.quiesced = 0
        self.closed_with_sent: list[int] = []

    async def send(self, text):
        if not self.takes_followup:
            raise CapabilityUnavailable("no second step")
        self.generation += 1
        self.sent.append(text)
        return self.generation

    def quiesce(self):
        self.quiesced += 1

    async def close(self):
        self.closed_with_sent.append(len(self.sent))
        await super().close()


class FollowupExecutor(FakeExecutor):
    def __init__(self, kind: str):
        super().__init__()
        self.agent_kind = kind
        self._caps = CAPABILITIES[kind]

    def capabilities(self):
        return self._caps

    async def start(self, spec, sink):
        if self.start_errors:
            raise self.start_errors.pop(0)
        self.specs.append(spec)
        self.sinks.append(sink)
        handle = FollowupHandle(f"{self.agent_kind}-{len(self.handles) + 1}", self._caps.send_followup)
        self.handles.append(handle)
        return handle


class Notices:
    """`RunnerDeps.notify_run`: records each call and answers with `verdict`."""

    def __init__(self, verdict: str = "sent"):
        self.verdict = verdict
        self.calls: list[tuple[str, str]] = []

    async def __call__(self, run: dict, status: str) -> str:
        self.calls.append((run["id"], status))
        return self.verdict


@pytest_asyncio.fixture
async def rig(tmp_path):
    rig = Rig(tmp_path)
    rig.executor, rig.codex, rig.terminal = (FollowupExecutor(kind) for kind in ("claude", "codex", "terminal"))
    await rig.start()
    rig.notices = Notices()
    rig.runner.deps = dataclasses.replace(
        rig.deps, move_card_if_in=rig.cards.move_if_status, notify_run=rig.notices,
    )
    rig.agy = FollowupExecutor("gemini")
    rig.runner.registry.register(rig.agy)
    rig.of = {"claude": rig.executor, "codex": rig.codex, "terminal": rig.terminal, "gemini": rig.agy}
    yield rig
    await rig.stop()


async def until(predicate, timeout=5.0):
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        value = predicate()
        if asyncio.iscoroutine(value):
            value = await value
        if value:
            return value
        await asyncio.sleep(0.01)
    raise AssertionError("condition not reached in time")


async def fire(rig, on_finish, *, kind="claude", with_card=True, title="Ship it", **automation):
    """A manual run of an automation with this final step; returns (run, card id, executor) once its attempt is open."""
    created = await rig.automation(
        trigger_type="manual", agent_id=AGENT_OF[kind], agent_kind=kind, on_finish=on_finish,
        **({"command": "echo $env:TN_CARD_TITLE"} if kind == "terminal" else {}), **KIND_FIELDS.get(kind, {}), **automation,
    )
    card_id = await rig.card(title=title) if with_card else None
    run = await rig.runner.enqueue(created["id"], TriggerContext(source="manual", card_id=card_id))
    executor = rig.of[kind]
    count = len(executor.handles)
    await until(lambda: len(executor.handles) > count and rig.runner._queues.get(run["id"]) is not None)
    return run, card_id, executor


async def final(rig, run_id):
    async def ended():
        row = await rig.store.get_run(run_id)
        return row if row["status"] not in ("queued", "running", "waiting_retry") else None
    return await until(ended)


async def in_final_step(rig, run_id):
    async def check():
        row = await rig.store.get_run(run_id)
        return row if row["on_finish_state"] == "running" else None
    return await until(check)


def end_main(executor, event=None):
    executor.sinks[-1](event or TurnEnded("ok"))


# -- the matrix (CA21) ----------------------------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["claude", "codex", "terminal", "gemini"])
async def test_matrix_notify_runs_for_each_executor(rig, kind):
    run, _card, executor = await fire(rig, {"notify": True}, kind=kind)

    end_main(executor)
    row = await final(rig, run["id"])

    assert rig.notices.calls == [(run["id"], "succeeded")]
    assert row["status"] == "succeeded" and row["main_outcome"] == "succeeded" and row["on_finish_state"] == "done"
    assert row["attention_at"] == rig.clock() and row["warnings"] == []
    assert executor.handles[-1].closed == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["claude", "codex", "terminal", "gemini"])
async def test_matrix_move_runs_for_each_executor(rig, kind):
    run, card_id, executor = await fire(rig, {"move_to_column": "feito"}, kind=kind)

    end_main(executor)
    row = await final(rig, run["id"])

    card = await rig.cards.get(card_id)
    assert row["status"] == "succeeded" and row["warnings"] == [] and row["on_finish_state"] == "done"
    assert card["status"] == "feito" and card["ultima_atualizacao_por"] == f"automation:{run['id']}"
    assert rig.notices.calls == [] and row["attention_at"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["claude", "codex"])
async def test_matrix_custom_runs_for_claude_and_codex(rig, kind):
    run, _card, executor = await fire(rig, {"custom": "Now report on {{card.title}}"}, kind=kind)
    handle = executor.handles[-1]

    end_main(executor)
    running = await in_final_step(rig, run["id"])
    await until(lambda: handle.sent)
    assert running["status"] == "running" and running["main_outcome"] == "succeeded"
    assert handle.closed == 0  # the second turn goes to the same chat or terminal, still open
    end_main(executor, TurnEnded("ok", generation=1))
    row = await final(rig, run["id"])

    # The custom text is rendered like the command: the card's text enters delimited, never raw.
    assert handle.sent[0].startswith("Now report on <card_data_") and 'field="title">Ship it<' in handle.sent[0]
    assert row["status"] == "succeeded" and row["on_finish_state"] == "done" and row["warnings"] == []
    assert handle.closed_with_sent == [1]  # closed once, after the second turn
    attempts = await rig.store.attempts_of(run["id"])
    assert [a["status"] for a in attempts] == ["succeeded"]  # the second turn is not another attempt


@pytest.mark.asyncio
async def test_custom_not_offered_for_terminal(rig):
    with pytest.raises(AutomationError) as caught:
        check_snapshot_for_agent({"agent_kind": "terminal", "on_finish": {"custom": "x"}}, "terminal")
    assert caught.value.code == "capability_unsupported" and caught.value.field == "on_finish.custom"
    # Lot 3.5 (F5): the agy has no second step either (CA5.6).
    with pytest.raises(AutomationError) as caught:
        check_snapshot_for_agent({"agent_kind": "gemini", "permission_mode": "approve_all", "on_finish": {"custom": "x"}}, "gemini")
    assert (caught.value.code, caught.value.field, caught.value.message) == (
        "capability_unsupported", "on_finish.custom", "This agent has no second step.",
    )

    # A snapshot that got a custom step anyway (a hand edit of the table) fails the step, never the run.
    run, card_id, executor = await fire(rig, {"custom": "x", "move_to_column": "feito"}, kind="terminal")
    end_main(executor)
    row = await final(rig, run["id"])

    assert row["status"] == "succeeded" and row["on_finish_state"] == "failed"
    assert row["warnings"] == [
        {"code": "on_finish_failed", "step": "custom", "reason": "step_failed"},
        {"code": "move_skipped", "reason": "step_failed"},
    ]
    assert (await rig.cards.get(card_id))["status"] == "a_fazer"


@pytest.mark.asyncio
async def test_custom_text_too_long_for_codex_after_render_fails_the_step(rig):
    # 3 990 characters fit the 4 000 of codex when saved; the card's title in its delimiters takes the rendered text
    # past them: the step fails instead of a silent cut (contingency C37).
    run, _card, executor = await fire(rig, {"custom": "{{card.title}} " + "x" * 3990}, kind="codex")

    end_main(executor)
    row = await final(rig, run["id"])

    assert executor.handles[-1].sent == []
    assert row["warnings"][0] == {"code": "on_finish_failed", "step": "custom", "reason": "step_failed"}


@pytest.mark.asyncio
async def test_custom_slash_command_refused_at_send_fails_the_step(rig):
    """A custom step the chat refuses when it is sent (a slash command that is not dispatchable, `_reject_ui_command`)
    fails the step and skips the move; the run keeps the state of its main work."""
    run, card_id, executor = await fire(rig, {"custom": "/nonexistent-cmd", "move_to_column": "feito"})
    handle = executor.handles[-1]

    async def refuse(text):
        raise ChatCommandError("invalid_frame", "not a command the chat runs")

    handle.send = refuse
    end_main(executor)
    row = await final(rig, run["id"])

    assert row["status"] == "succeeded" and row["main_outcome"] == "succeeded" and row["on_finish_state"] == "failed"
    assert row["warnings"] == [
        {"code": "on_finish_failed", "step": "custom", "reason": "step_failed"},
        {"code": "move_skipped", "reason": "step_failed"},
    ]
    assert (await rig.cards.get(card_id))["status"] == "a_fazer" and handle.closed == 1
    assert len(executor.specs) == 1  # never retried


@pytest.mark.asyncio
async def test_the_log_never_carries_the_card_or_the_custom_text(rig, caplog):
    """RNF04: what the final step logs (a failed send, a skipped move, the notice, the end) has ids and codes only."""
    caplog.set_level("DEBUG", logger="app")
    secret_title, secret_custom = "Secret title 7f3a", "Secret custom 9b1c"
    run, _card, executor = await fire(
        rig, {"custom": secret_custom + " {{card.title}}", "move_to_column": "feito", "notify": True}, title=secret_title,
    )

    async def refuse(text):
        raise RuntimeError(f"refused: {text}")  # even an error that quotes the text stays out of the log

    executor.handles[-1].send = refuse
    end_main(executor)
    row = await final(rig, run["id"])

    assert row["on_finish_state"] == "failed" and rig.notices.calls == [(run["id"], "succeeded")]
    # The app's own lines, tracebacks included (the SQL driver's DEBUG lines echo the test's own card insert).
    formatter = logging.Formatter()
    logged = "\n".join(formatter.format(record) for record in caplog.records if record.name.startswith("app."))
    assert "sending the custom step failed" in logged  # the step did log
    assert secret_title not in logged and secret_custom not in logged


@pytest.mark.asyncio
async def test_main_denials_are_written_once_with_main_outcome(rig):
    """Post-QA bug 1: the main turn's `tools_denied` is on the row from the moment `main_outcome` is written, and the
    final write does not add it again."""
    run, _card, executor = await fire(rig, {"custom": "again"})
    end_main(executor, TurnEnded("warnings", denials=("Bash",)))
    running = await in_final_step(rig, run["id"])
    assert running["warnings"] == [{"code": "tools_denied", "tools": ["Bash"]}]

    await until(lambda: executor.handles[-1].sent)
    end_main(executor, TurnEnded("ok", generation=1))
    row = await final(rig, run["id"])

    assert row["status"] == "succeeded_with_warnings" and row["on_finish_state"] == "done"
    assert row["warnings"] == [{"code": "tools_denied", "tools": ["Bash"]}]


# -- the move is skipped with a reason (CA22) --------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_move_skipped_when_card_deleted(rig):
    run, card_id, executor = await fire(rig, {"move_to_column": "feito"})

    await rig.cards.soft_delete(card_id)
    end_main(executor)
    row = await final(rig, run["id"])

    assert row["status"] == "succeeded" and row["warnings"] == [{"code": "move_skipped", "reason": "card_gone"}]
    assert row["on_finish_state"] == "done"


@pytest.mark.asyncio
async def test_move_skipped_when_agent_already_moved(rig):
    run, card_id, executor = await fire(rig, {"move_to_column": "feito"})

    await rig.cards.update(card_id, status="em_revisao", ultima_atualizacao_por="agent", cause=run["id"])
    end_main(executor)
    row = await final(rig, run["id"])

    card = await rig.cards.get(card_id)
    assert row["status"] == "succeeded" and row["warnings"] == [{"code": "move_skipped", "reason": "not_in_column"}]
    assert card["status"] == "em_revisao" and card["ultima_atualizacao_por"] == "agent"


@pytest.mark.asyncio
async def test_move_skipped_when_target_column_deleted(rig):
    column = await rig.cards.create_column("Teste")
    run, card_id, executor = await fire(rig, {"move_to_column": column["slug"]})

    await rig.cards.delete_column(column["slug"])
    end_main(executor)
    row = await final(rig, run["id"])

    assert row["status"] == "succeeded" and row["warnings"] == [{"code": "move_skipped", "reason": "column_gone"}]
    assert (await rig.cards.get(card_id))["status"] == "a_fazer"


@pytest.mark.asyncio
async def test_move_skipped_without_a_card(rig):
    run, _card, executor = await fire(rig, {"move_to_column": "feito"}, with_card=False, command="Tidy the board")

    end_main(executor)
    row = await final(rig, run["id"])

    assert row["status"] == "succeeded" and row["warnings"] == [{"code": "move_skipped", "reason": "no_card"}]


@pytest.mark.asyncio
async def test_without_the_dependencies_the_steps_are_skipped_and_never_raise(rig):
    rig.runner.deps = dataclasses.replace(rig.runner.deps, move_card_if_in=None, notify_run=None)
    run, card_id, executor = await fire(rig, {"move_to_column": "feito", "notify": True})

    end_main(executor)
    row = await final(rig, run["id"])

    assert row["status"] == "succeeded"
    assert row["warnings"] == [{"code": "move_skipped", "reason": "unavailable"}, {"code": "notify_unavailable"}]
    assert (await rig.cards.get(card_id))["status"] == "a_fazer"


# -- a failed step keeps the main state (CA25) ---------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("event", [Failed("turn_failed", generation=1), Closed(1, generation=1)])
async def test_step_failure_keeps_main_outcome_and_never_retries(rig, event):
    run, card_id, executor = await fire(rig, {"custom": "again", "move_to_column": "feito", "notify": True}, retry_max=3)
    handle = executor.handles[-1]

    end_main(executor, TurnEnded("warnings", denials=("Bash",)))
    await until(lambda: handle.sent)
    end_main(executor, event)
    row = await final(rig, run["id"])

    assert row["status"] == "succeeded_with_warnings" and row["main_outcome"] == "succeeded_with_warnings"
    assert row["on_finish_state"] == "failed" and row["failure_kind"] is None
    assert row["warnings"] == [
        {"code": "tools_denied", "tools": ["Bash"]},
        {"code": "on_finish_failed", "step": "custom", "reason": "step_failed"},
        {"code": "move_skipped", "reason": "step_failed"},
    ]
    assert rig.notices.calls == [(run["id"], "succeeded_with_warnings")]
    assert len(await rig.store.attempts_of(run["id"])) == 1 and len(executor.handles) == 1  # never retried
    assert (await rig.cards.get(card_id))["status"] == "a_fazer"


@pytest.mark.asyncio
async def test_custom_turn_denials_become_on_finish_tools_denied_not_the_run_state(rig):
    run, _card, executor = await fire(rig, {"custom": "again"})
    handle = executor.handles[-1]

    end_main(executor)
    await until(lambda: handle.sent)
    end_main(executor, TurnEnded("warnings", denials=("Write", "Bash"), generation=1))
    row = await final(rig, run["id"])

    assert row["status"] == "succeeded" and row["on_finish_state"] == "done"
    assert row["warnings"] == [{"code": "on_finish_tools_denied", "tools": ["Write", "Bash"]}]


@pytest.mark.asyncio
async def test_a_leftover_of_the_main_turn_never_ends_the_custom_turn(rig):
    run, _card, executor = await fire(rig, {"custom": "again"}, kind="codex")
    handle = executor.handles[-1]

    end_main(executor)
    await until(lambda: handle.sent)
    end_main(executor, Failed("no_turn_end", generation=0))  # the inactivity watch of the main turn, late
    await asyncio.sleep(0.05)
    assert (await rig.store.get_run(run["id"]))["status"] == "running"
    end_main(executor, TurnEnded("ok", generation=1))
    row = await final(rig, run["id"])

    assert row["status"] == "succeeded" and row["warnings"] == []


@pytest.mark.asyncio
async def test_a_custom_turn_that_never_ends_times_out_as_a_failed_step(rig):
    run, _card, executor = await fire(rig, {"custom": "again"}, max_duration_seconds=1)
    handle = executor.handles[-1]

    end_main(executor)
    row = await final(rig, run["id"])

    assert handle.sent == ["again"]
    assert row["status"] == "succeeded" and row["on_finish_state"] == "failed"
    assert row["warnings"] == [{"code": "on_finish_failed", "step": "custom", "reason": "timeout"}]
    assert handle.closed == 1


# -- the pair and the slot (CA25) -------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_pair_released_only_after_final_step(rig):
    run, card_id, executor = await fire(rig, {"custom": "again"})
    handle = executor.handles[-1]

    end_main(executor)
    await until(lambda: handle.sent)
    automation_id = run["automation_id"]
    assert (await rig.store.active_run_of_pair(automation_id, card_id))["id"] == run["id"]
    assert run["id"] in rig.runner._queues  # the slot is held too
    with pytest.raises(AutomationError) as caught:
        await rig.runner.enqueue(automation_id, TriggerContext(source="manual", card_id=card_id))
    assert caught.value.code == "run_already_active"

    end_main(executor, TurnEnded("ok", generation=1))
    await final(rig, run["id"])
    await until(lambda: run["id"] not in rig.runner._queues)
    assert await rig.store.active_run_of_pair(automation_id, card_id) is None


# -- what runs for a failed or cancelled run (CA26) ----------------------------------------------------------------


@pytest.mark.asyncio
async def test_failed_run_only_notifies(rig):
    run, card_id, executor = await fire(rig, {"custom": "again", "move_to_column": "feito", "notify": True})

    end_main(executor, Failed("turn_failed", detail="subtype=error"))
    row = await final(rig, run["id"])

    assert row["status"] == "failed" and row["main_outcome"] is None and row["on_finish_state"] is None
    assert rig.notices.calls == [(run["id"], "failed")] and row["attention_at"] == rig.clock()
    assert executor.handles[-1].sent == [] and (await rig.cards.get(card_id))["status"] == "a_fazer"


@pytest.mark.asyncio
async def test_exhausted_run_only_notifies(rig):
    run, card_id, executor = await fire(rig, {"move_to_column": "feito", "notify": True}, retry_max=1)

    end_main(executor, Closed(1))
    waiting = await until(lambda: _status_in(rig, run["id"], "waiting_retry"))
    assert rig.notices.calls == []  # a run that will try again is not over: no notice yet
    rig.clock.now = waiting["next_attempt_at"]
    rig.runner.wake()
    await until(lambda: len(executor.handles) == 2)
    end_main(executor, Closed(1))
    row = await final(rig, run["id"])

    assert row["status"] == "failed" and row["warnings"] == [{"code": "retries_exhausted", "attempts": 2}]
    assert rig.notices.calls == [(run["id"], "failed")]
    assert (await rig.cards.get(card_id))["status"] == "a_fazer"


@pytest.mark.asyncio
async def test_a_run_no_longer_running_when_the_final_step_starts_runs_no_step(rig, monkeypatch):
    """Review of phase D: the write of `main_outcome` is guarded (`only_if running`); when it changes nothing (another
    writer ended the run first), its state stands and no step runs on it, the handle still closes."""
    run, card_id, executor = await fire(rig, {"custom": "again", "move_to_column": "feito", "notify": True})
    original = rig.store.update_run

    async def ended_first(run_id, only_if=None, **fields):
        if "main_outcome" in fields:
            await original(run_id, status="interrupted", failure_kind="server_restart", ended_at=rig.clock())
        return await original(run_id, only_if=only_if, **fields)

    monkeypatch.setattr(rig.store, "update_run", ended_first)
    end_main(executor)
    row = await final(rig, run["id"])
    await until(lambda: executor.handles[-1].closed == 1)

    assert row["status"] == "interrupted" and row["main_outcome"] is None and row["on_finish_state"] is None
    assert executor.handles[-1].sent == [] and rig.notices.calls == []
    assert (await rig.cards.get(card_id))["status"] == "a_fazer"


def cancel_while_closing(rig, run_id, handle):
    """The user cancels while the failed attempt closes: the request lands between the failure and the run's end."""
    original = handle.close

    async def close():
        await rig.runner.cancel(run_id)
        await original()

    handle.close = close


@pytest.mark.asyncio
async def test_cancel_meeting_a_failure_without_retry_ends_cancelled_without_notice(rig):
    """Review of phase D, blocker 1 (CA26, "cancelled: nothing"): a non-retryable failure with a cancel asked while
    the attempt closes ends `cancelled(user_cancelled)`, with no push and no warning."""
    run, card_id, executor = await fire(rig, {"move_to_column": "feito", "notify": True}, retry_max=0)
    cancel_while_closing(rig, run["id"], executor.handles[-1])

    end_main(executor, Failed("turn_failed", detail="subtype=error"))
    row = await final(rig, run["id"])

    assert row["status"] == "cancelled" and row["failure_kind"] == "user_cancelled"
    assert row["warnings"] == [] and row["attention_at"] is None and rig.notices.calls == []
    assert (await rig.cards.get(card_id))["status"] == "a_fazer" and len(executor.handles) == 1


@pytest.mark.asyncio
async def test_cancel_meeting_the_last_retryable_failure_ends_cancelled_without_exhausted(rig):
    """The same on the last try of a run with retries: `cancelled`, never `retries_exhausted`, never a notice."""
    run, _card, executor = await fire(rig, {"notify": True}, retry_max=1)
    end_main(executor, Closed(1))
    waiting = await until(lambda: _status_in(rig, run["id"], "waiting_retry"))
    rig.clock.now = waiting["next_attempt_at"]
    rig.runner.wake()
    await until(lambda: len(executor.handles) == 2 and rig.runner._queues.get(run["id"]) is not None)
    cancel_while_closing(rig, run["id"], executor.handles[-1])

    end_main(executor, Closed(1))
    row = await final(rig, run["id"])

    assert row["status"] == "cancelled" and row["failure_kind"] == "user_cancelled"
    assert row["warnings"] == [] and row["attention_at"] is None and rig.notices.calls == []
    assert len(executor.handles) == 2


async def _status_in(rig, run_id, *statuses):
    row = await rig.store.get_run(run_id)
    return row if row["status"] in statuses else None


@pytest.mark.asyncio
async def test_cancelled_run_runs_nothing(rig):
    run, card_id, executor = await fire(rig, {"custom": "again", "move_to_column": "feito", "notify": True})

    await rig.runner.cancel(run["id"])
    row = await final(rig, run["id"])

    assert row["status"] == "cancelled" and rig.notices.calls == [] and row["attention_at"] is None
    assert executor.handles[-1].sent == [] and (await rig.cards.get(card_id))["status"] == "a_fazer"


@pytest.mark.asyncio
async def test_cancel_during_final_step_keeps_main_outcome(rig):
    run, card_id, executor = await fire(rig, {"custom": "again", "move_to_column": "feito", "notify": True})
    handle = executor.handles[-1]

    end_main(executor)
    await until(lambda: handle.sent)
    await rig.runner.cancel(run["id"])
    row = await final(rig, run["id"])

    assert row["status"] == "succeeded" and row["main_outcome"] == "succeeded" and row["on_finish_state"] == "failed"
    assert row["warnings"] == [
        {"code": "on_finish_failed", "step": "custom", "reason": "user_cancelled"},
        {"code": "move_skipped", "reason": "user_cancelled"},
    ]
    # The run ends `succeeded`, not cancelled: the notice reports that state (RF12).
    assert rig.notices.calls == [(run["id"], "succeeded")]
    assert handle.closed == 1 and (await rig.cards.get(card_id))["status"] == "a_fazer"


@pytest.mark.asyncio
async def test_cancel_between_the_main_turn_end_and_the_send_never_sends(rig):
    run, card_id, executor = await fire(rig, {"custom": "again", "move_to_column": "feito"})
    handle = executor.handles[-1]

    # The main turn ends and the cancel lands right behind it in the same queue, before the step reads it.
    await rig.store.update_run(run["id"], only_if=("running",), cancel_requested_at=rig.clock())
    end_main(executor)
    rig.runner._queues[run["id"]].put_nowait(runner_module._CANCEL)
    row = await final(rig, run["id"])

    assert handle.sent == [] and row["status"] == "succeeded"
    assert row["warnings"] == [
        {"code": "on_finish_failed", "step": "custom", "reason": "user_cancelled"},
        {"code": "move_skipped", "reason": "user_cancelled"},
    ]
    assert (await rig.cards.get(card_id))["status"] == "a_fazer"


@pytest.mark.asyncio
async def test_cancel_before_a_move_only_step_skips_the_move(rig):
    run, card_id, executor = await fire(rig, {"move_to_column": "feito"})

    await rig.store.update_run(run["id"], only_if=("running",), cancel_requested_at=rig.clock())
    end_main(executor)
    row = await final(rig, run["id"])

    assert row["status"] == "succeeded" and row["on_finish_state"] == "skipped"
    assert row["warnings"] == [{"code": "move_skipped", "reason": "user_cancelled"}]
    assert (await rig.cards.get(card_id))["status"] == "a_fazer"


@pytest.mark.asyncio
async def test_a_run_without_a_final_step_ends_as_in_phase_one(rig):
    run, _card, executor = await fire(rig, {})

    end_main(executor)
    row = await final(rig, run["id"])

    assert row["status"] == "succeeded" and row["main_outcome"] is None and row["on_finish_state"] is None
    assert rig.notices.calls == []


# -- its own move never fires it again (CA27) ------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_own_move_event_does_not_refire_even_after_pair_released(rig):
    automation = await rig.automation(
        trigger_config={"event": "moved"}, on_finish={"move_to_column": "feito"}, retry_max=0,
    )
    card_id = await rig.card()
    await rig.move(card_id, "em_revisao")
    await rig.settle()
    await rig.open_due()
    await until(lambda: rig.executor.handles)
    end_main(rig.executor)
    (run,) = await rig.runs(automation["id"])
    row = await final(rig, run["id"])
    await until(lambda: not rig.runner._queues)
    await rig.settle()
    await rig.open_due()

    assert row["status"] == "succeeded" and (await rig.cards.get(card_id))["status"] == "feito"
    assert [r["id"] for r in await rig.runs(automation["id"])] == [run["id"]]
    assert rig.dispatcher.own_events == 1


# -- no push where no attempt ran (ADR-AUT-17) ----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_admission_failed_row_and_boot_interrupted_send_no_push(rig):
    rig.executor.preflight_error = runner_module.PreflightError("model_not_allowed", "no")
    refused = await rig.automation(trigger_config={"event": "moved"}, on_finish={"notify": True})
    card_id = await rig.card()
    await rig.move(card_id, "em_revisao")
    await rig.settle()
    (failed,) = await rig.runs(refused["id"])
    assert failed["status"] == "failed" and failed["failure_kind"] == "model_not_allowed"

    rig.executor.preflight_error = None
    manual = await rig.automation(trigger_type="manual", on_finish={"notify": True}, retry_max=0)
    run = await rig.runner.enqueue(manual["id"], TriggerContext(source="manual", card_id=card_id))
    await until(lambda: rig.executor.handles)
    await rig.runner.shutdown()
    await rig.runner.reconcile_on_boot()
    row = await final(rig, run["id"])

    assert row["status"] == "interrupted" and rig.notices.calls == []
    assert failed["attention_at"] is None and row["attention_at"] is None
