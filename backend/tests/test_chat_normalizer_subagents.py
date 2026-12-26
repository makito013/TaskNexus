"""Sub-agent events (fatia 4, S2/S3): pure, no SDK. Shapes from probe H-C (03b-provas-fase4.md)."""
from __future__ import annotations

import pytest

from app.chat.engine import EngineMessage
from app.chat.normalizer import (
    SUBAGENT_MAX_EVENTS,
    SUBAGENT_SUMMARY_MAX_BYTES,
    SUBAGENT_TOOL_RESULT_MAX_BYTES,
    TOOL_RESULT_MAX_BYTES,
    Normalizer,
    tool_result_event,
)

from tests.chat_fakes import assistant_text, subagent_tool_result, subagent_tool_use, task_message

P = "toolu_parent"
P2 = "toolu_parent_2"


def _kinds(events):
    return [e.kind for e in events]


def _started(n, task_id="a1", parent=P, **data):
    return n.feed(task_message("started", task_id, tool_use_id=parent, **data))


def test_started_progress_and_notification_make_one_started_live_progress_and_one_ended():
    n = Normalizer()

    started = _started(n)
    progress = n.feed(task_message("progress", tool_use_id=P, last_tool_name="Read",
                                   usage={"total_tokens": 5, "tool_uses": 1, "duration_ms": 9}))
    ended = n.feed(task_message("notification", tool_use_id=P, status="completed", summary="two lines",
                                usage={"total_tokens": 7, "tool_uses": 2, "duration_ms": 20}))

    assert _kinds(started) == ["subagent.started"]
    assert started[0].payload == {"parent_tool_use_id": P, "task_id": "a1", "description": "Read two files",
                                  "task_type": "local_agent", "subagent_type": "general-purpose", "background": False}
    assert _kinds(progress) == ["subagent.progress"] and progress[0].persist is False
    assert progress[0].payload["last_tool_name"] == "Read" and progress[0].payload["parent_tool_use_id"] == P
    assert _kinds(ended) == ["subagent.ended"]
    assert ended[0].payload == {"parent_tool_use_id": P, "task_id": "a1", "status": "completed",
                                "summary": "two lines", "usage": {"total_tokens": 7, "tool_uses": 2, "duration_ms": 20},
                                "dropped": 0}


def test_the_update_that_comes_first_waits_for_the_notification_so_the_summary_is_kept():
    n = Normalizer()
    _started(n)

    assert n.feed(task_message("updated", status="completed")) == []
    ended = n.feed(task_message("notification", tool_use_id=P, status="completed", summary="the summary"))

    assert _kinds(ended) == ["subagent.ended"] and ended[0].payload["summary"] == "the summary"


def test_an_update_with_no_notification_ends_the_task_at_the_next_message_with_killed_read_as_stopped():
    n = Normalizer()
    _started(n)
    n.feed(task_message("updated", status="killed"))

    events = n.feed(assistant_text("next words"))

    assert _kinds(events) == ["subagent.ended", "message.assistant"]
    assert events[0].payload["status"] == "stopped" and events[0].payload["summary"] == ""


def test_the_pending_end_is_released_when_the_process_goes_away():
    n = Normalizer()
    _started(n)
    n.feed(task_message("updated", status="failed"))

    released = n.release_pending_ends()

    assert _kinds(released) == ["subagent.ended"] and released[0].payload["status"] == "failed"
    assert n.release_pending_ends() == []


def test_a_notification_first_then_an_update_gives_a_single_end():
    n = Normalizer()
    _started(n)

    first = n.feed(task_message("notification", tool_use_id=P, status="completed", summary="s"))
    second = n.feed(task_message("updated", status="completed"))
    third = n.feed(assistant_text("after"))

    assert _kinds(first) == ["subagent.ended"]
    assert second == [] and _kinds(third) == ["message.assistant"]


def test_a_non_terminal_update_changes_nothing():
    n = Normalizer()
    _started(n)

    assert n.feed(task_message("updated", status="running")) == []
    assert n.release_pending_ends() == []


def test_tasks_that_are_not_sub_agents_are_ignored_from_start_to_end():
    n = Normalizer()

    assert _started(n, task_id="b1", task_type="local_monitor") == []
    assert n.feed(task_message("progress", "b1", tool_use_id=P)) == []
    assert n.feed(task_message("notification", "b1", tool_use_id=P, status="completed")) == []


def test_an_end_of_a_task_this_process_never_saw_start_is_dropped():
    n = Normalizer()

    assert n.feed(task_message("updated", "zz", status="completed")) == []
    assert n.feed(task_message("notification", "zz", tool_use_id=P, status="completed")) == []
    assert n.release_pending_ends() == []


def test_the_background_flag_reaches_the_started_event():
    n = Normalizer()

    started = _started(n, is_backgrounded=True)

    assert started[0].payload["background"] is True


def test_the_summary_is_cut_at_two_kilobytes_without_breaking_a_character():
    n = Normalizer()
    _started(n)

    ended = n.feed(task_message("notification", tool_use_id=P, status="completed", summary="x" + "é" * 3000))

    # One 1-byte character first puts the limit in the middle of an "é": a plain byte cut would split it.
    summary = ended[0].payload["summary"]
    assert len(summary.encode("utf-8")) == SUBAGENT_SUMMARY_MAX_BYTES - 1
    assert summary[0] == "x" and set(summary[1:]) == {"é"}


def test_sub_agent_tool_calls_and_results_carry_the_parent_and_its_words_stay_out():
    n = Normalizer()

    call = n.feed(subagent_tool_use(P, "t1"))
    words = n.feed(EngineMessage(kind="assistant", message_id="m", model="haiku", parent_tool_use_id=P,
                                 blocks=[{"type": "text", "text": "thinking aloud"}]))
    delta = n.feed(EngineMessage(kind="text_delta", message_id="m", text="x", parent_tool_use_id=P))
    prompt = n.feed(EngineMessage(kind="user_text", text="<local-command-stdout>x</local-command-stdout>",
                                  parent_tool_use_id=P))
    result = n.feed(subagent_tool_result(P, "t1", content="file text"))

    assert _kinds(call) == ["message.assistant"]
    assert call[0].payload["parent_tool_use_id"] == P and [b["type"] for b in call[0].payload["blocks"]] == ["tool_use"]
    assert words == [] and delta == [] and prompt == []
    assert _kinds(result) == ["tool.result"] and result[0].payload["parent_tool_use_id"] == P


def test_a_sub_agent_tool_result_is_cut_at_sixteen_kilobytes():
    n = Normalizer()
    n.feed(subagent_tool_use(P, "t1"))

    result, = n.feed(subagent_tool_result(P, "t1", content="x" * (SUBAGENT_TOOL_RESULT_MAX_BYTES + 10)))

    assert result.payload["truncated"] is True
    assert len(result.payload["content"].encode("utf-8")) == SUBAGENT_TOOL_RESULT_MAX_BYTES


def test_the_main_agent_events_have_no_parent_key_and_the_old_ceiling():
    plain = tool_result_event("t1", False, "x" * (TOOL_RESULT_MAX_BYTES + 1))

    assert "parent_tool_use_id" not in plain.payload
    assert len(plain.payload["content"].encode("utf-8")) == TOOL_RESULT_MAX_BYTES
    assert "parent_tool_use_id" not in Normalizer().feed(assistant_text("hi"))[0].payload


def test_the_ceiling_drops_new_events_announces_once_and_keeps_results_of_kept_tools():
    n = Normalizer()
    _started(n)
    # fill the ceiling with calls whose results are still open
    for i in range(SUBAGENT_MAX_EVENTS):
        assert _kinds(n.feed(subagent_tool_use(P, f"t{i}"))) == ["message.assistant"]

    first_drop = n.feed(subagent_tool_use(P, "late"))
    second_drop = n.feed(subagent_tool_result(P, "late"))
    kept_result = n.feed(subagent_tool_result(P, "t0"))
    ended = n.feed(task_message("notification", tool_use_id=P, status="completed", summary="s"))

    assert _kinds(first_drop) == ["subagent.truncated"] and first_drop[0].persist is True
    assert first_drop[0].payload == {"parent_tool_use_id": P, "dropped": 1}
    assert _kinds(second_drop) == ["subagent.truncated"] and second_drop[0].persist is False
    assert second_drop[0].payload["dropped"] == 2
    assert _kinds(kept_result) == ["tool.result"]
    assert ended[0].payload["dropped"] == 2


def test_two_interleaved_sub_agents_have_separate_counters():
    n = Normalizer()
    _started(n, "a1", P)
    _started(n, "a2", P2)
    for i in range(SUBAGENT_MAX_EVENTS):
        n.feed(subagent_tool_use(P, f"t{i}"))

    other = n.feed(subagent_tool_use(P2, "u1"))
    full = n.feed(subagent_tool_use(P, "over"))

    assert _kinds(other) == ["message.assistant"] and _kinds(full) == ["subagent.truncated"]


def test_a_nested_sub_agent_is_an_entry_of_its_own():
    n = Normalizer()
    _started(n, "a1", P)
    n.feed(subagent_tool_use(P, "inner_agent", name="Agent"))

    nested = _started(n, "a2", "inner_agent")
    call = n.feed(subagent_tool_use("inner_agent", "t9"))

    assert nested[0].payload["parent_tool_use_id"] == "inner_agent"
    assert call[0].payload["parent_tool_use_id"] == "inner_agent"


# -- a sub-agent that is resumed (card 423). On the real CLI the main agent's `SendMessage` starts the same `task_id`
# again with the id of the SendMessage as `tool_use_id`, and its tools keep coming under the original parent.

RESUME = "toolu_send_message"


def _finish(n, task_id="a1", status="completed"):
    return n.feed(task_message("notification", task_id, status=status, summary="done"))


def test_a_task_that_starts_again_after_its_end_is_a_new_run_under_the_original_parent():
    n = Normalizer()
    _started(n)
    _finish(n)

    again = _started(n, parent=RESUME, is_backgrounded=True)
    progress = n.feed(task_message("progress", tool_use_id=RESUME, last_tool_name="Read"))
    ended = _finish(n, status="failed")

    assert _kinds(again) == ["subagent.started"]
    assert again[0].payload["parent_tool_use_id"] == P and again[0].payload["task_id"] == "a1"
    assert again[0].payload["background"] is True and n.state.tasks["a1"].background is True
    assert [e.payload["parent_tool_use_id"] for e in progress] == [P]
    assert _kinds(ended) == ["subagent.ended"]
    assert ended[0].payload["parent_tool_use_id"] == P and ended[0].payload["status"] == "failed"
    assert _finish(n) == []


def test_a_task_given_up_that_starts_again_is_running_again_and_can_be_given_up_again():
    n = Normalizer()
    _started(n, is_backgrounded=True)
    n.give_up_task("a1")

    again = _started(n, parent=RESUME, is_backgrounded=True)
    given_up = n.give_up_task("a1")

    assert _kinds(again) == ["subagent.started"] and again[0].payload["parent_tool_use_id"] == P
    assert given_up is not None and given_up.payload["status"] == "unresponsive"


def test_a_resumed_task_is_resolved_without_a_tool_use_id():
    n = Normalizer()
    _started(n)
    _finish(n)

    again = _started(n, parent=None)

    assert [e.payload["parent_tool_use_id"] for e in again] == [P]


def test_a_restart_that_does_not_say_whether_it_is_in_the_background_keeps_the_original_value():
    n = Normalizer()
    _started(n, is_backgrounded=True)
    _finish(n)

    again = _started(n, parent=RESUME, is_backgrounded=None)

    assert again[0].payload["background"] is True and n.state.tasks["a1"].background is True


def test_a_repeated_start_of_a_task_still_open_is_ignored():
    n = Normalizer()
    _started(n)

    assert _started(n, parent=RESUME, is_backgrounded=True) == []
    assert n.state.tasks["a1"].parent_tool_use_id == P and n.state.tasks["a1"].background is False


def test_an_end_still_waiting_for_its_notification_goes_out_before_the_new_start():
    n = Normalizer()
    _started(n)
    n.feed(task_message("updated", status="completed"))

    assert _kinds(_started(n, parent=RESUME)) == ["subagent.ended", "subagent.started"]


def test_a_new_process_takes_the_original_parent_from_the_seeded_map():
    n = Normalizer()
    n.state.original_parents = {"a1": P}

    started = _started(n, parent=RESUME)
    ended = _finish(n)
    other = _started(n, "a2", P2)

    assert started[0].payload["parent_tool_use_id"] == P and ended[0].payload["parent_tool_use_id"] == P
    assert other[0].payload["parent_tool_use_id"] == P2


def test_closing_the_process_stops_a_resumed_task_that_is_still_running():
    n = Normalizer()
    _started(n)
    _finish(n)
    _started(n, parent=RESUME)

    assert [(e.kind, e.payload["parent_tool_use_id"], e.payload["status"]) for e in n.close_open_tasks()] == [
        ("subagent.ended", P, "stopped")]


@pytest.mark.parametrize("terminal_message_first", [False, True])
def test_a_foreground_task_of_an_interrupted_turn_can_start_again(terminal_message_first):
    n = Normalizer()
    _started(n)
    n.feed(EngineMessage(kind="result", data={"is_error": True, "subtype": "error_during_execution"}))
    if terminal_message_first:
        assert _kinds(_finish(n)) == ["subagent.ended"]

    again = _started(n, parent=RESUME)

    assert [(e.kind, e.payload["parent_tool_use_id"]) for e in again] == [("subagent.started", P)]
    assert _started(n, parent=RESUME) == []


def test_a_turn_that_ends_in_error_does_not_reopen_a_background_task():
    n = Normalizer()
    _started(n, is_backgrounded=True)
    n.feed(EngineMessage(kind="result", data={"is_error": True}))

    assert _started(n, parent=RESUME, is_backgrounded=True) == []
