"""Background shells (card 339): a `local_bash` task is logged as `shell.started` / `shell.ended`, never as a
sub-agent. Shapes from the real CLI (probe of card 339: `task_updated` then `task_notification`)."""
from __future__ import annotations

from app.chat.normalizer import Normalizer

from tests.chat_fakes import assistant_text, task_message

P = "toolu_bash"


def _kinds(events):
    return [e.kind for e in events]


def _shell(n, task_id="b1"):
    return n.feed(task_message("started", task_id, tool_use_id=P, task_type="local_bash", is_backgrounded=True,
                               description="Sleep 20 seconds in background", subagent_type=None))


def test_a_shell_start_and_its_notification_make_one_started_and_one_ended():
    n = Normalizer()

    started = _shell(n)
    ended = n.feed(task_message("notification", "b1", tool_use_id=P, status="completed", summary="exit code 0"))

    assert _kinds(started) == ["shell.started"]
    assert started[0].payload == {"task_id": "b1", "tool_use_id": P, "description": "Sleep 20 seconds in background"}
    assert started[0].persist is not False
    assert _kinds(ended) == ["shell.ended"]
    assert ended[0].payload == {"task_id": "b1", "status": "completed"}


def test_a_killed_shell_that_sends_only_the_update_ends_at_once():
    n = Normalizer()
    _shell(n)

    ended = n.feed(task_message("updated", "b1", status="killed"))

    assert _kinds(ended) == ["shell.ended"] and ended[0].payload["status"] == "stopped"


def test_an_update_then_a_notification_give_a_single_shell_end():
    n = Normalizer()
    _shell(n)

    first = n.feed(task_message("updated", "b1", status="completed"))
    second = n.feed(task_message("notification", "b1", tool_use_id=P, status="completed"))
    third = n.feed(assistant_text("after"))

    assert _kinds(first) == ["shell.ended"]
    assert second == [] and _kinds(third) == ["message.assistant"]


def test_shell_progress_and_unknown_shell_ends_emit_nothing():
    n = Normalizer()
    _shell(n)

    assert n.feed(task_message("progress", "b1", tool_use_id=P)) == []
    assert n.feed(task_message("updated", "b1", status="running")) == []
    assert n.feed(task_message("notification", "never-started", status="completed")) == []


def test_a_shell_never_becomes_a_sub_agent():
    n = Normalizer()

    events = _shell(n) + n.feed(task_message("notification", "b1", tool_use_id=P, status="completed"))

    assert not any(kind.startswith("subagent.") for kind in _kinds(events))
    assert n.state.tasks == {}


def test_closing_ends_every_open_shell_as_stopped():
    n = Normalizer()
    _shell(n, "b1")
    _shell(n, "b2")
    n.feed(task_message("notification", "b2", tool_use_id=P, status="completed"))

    closed = n.close_open_tasks()

    assert [(e.kind, e.payload) for e in closed] == [("shell.ended", {"task_id": "b1", "status": "stopped"})]
    assert n.close_open_tasks() == []
