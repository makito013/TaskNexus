"""`ChatExecutor` (claude) against a fake chat service: the policy it hands over, what it makes of the end of a turn
and how it reports a chat that could not open."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.automation.executors.base import (
    AttemptSpec, Closed, Failed, PreflightError, RateLimited, StartError, TurnEnded,
)
from app.automation.executors.chat import ChatExecutor, _Observer
from app.chat.errors import ChatError


def spec(**kw) -> AttemptSpec:
    base = dict(
        attempt_id="a1", run_id="r1", attempt_no=1, agent_id="claude", project_ref="proj", cwd="C:/w", add_dirs=(),
        prompt="do it", script=None, extra_env={}, policy={"mode": "tool_list", "allowed_tools": ["Read", "Grep"]},
        model="haiku", max_duration_seconds=60, idle_end_seconds=None,
    )
    base.update(kw)
    return AttemptSpec(**base)


class FakeService:
    def __init__(self):
        self.created, self.ended, self.detached = [], [], 0
        self.resumed = []
        self.busy = {}
        self.error: Exception | None = None
        self.observer = None
        self.manager = SimpleNamespace(can_reserve=lambda: True)
        self.chat_store = SimpleNamespace(model_enabled=self._model_enabled)
        self.models = {"haiku"}

    async def _model_enabled(self, model):
        return model in self.models

    async def create_unattended(self, **kw):
        if self.error:
            raise self.error
        self.created.append(kw)
        self.observer = kw["observer"]
        return "chat-key"

    async def resume_unattended(self, key, **kw):
        if self.error:
            raise self.error
        self.resumed.append((key, kw))
        self.observer = kw["observer"]
        return key

    async def conversation_busy(self, key):
        return self.busy.get(key, False)

    async def end_unattended(self, key, reason):
        self.ended.append((key, reason))

    def detach_observers(self):
        self.detached += 1


@pytest.fixture
def rig():
    service = FakeService()
    executor = ChatExecutor(chat_service=service, get_agent=lambda agent_id: SimpleNamespace(id=agent_id, env={}))
    return SimpleNamespace(service=service, executor=executor)


@pytest.mark.asyncio
async def test_start_hands_the_snapshot_policy_to_the_chat(rig):
    events = []
    handle = await rig.executor.start(spec(), events.append)

    call = rig.service.created[0]
    assert (call["policy"].mode, call["policy"].allowed_tools, call["policy"].run_id) == ("tool_list", ("Read", "Grep"), "r1")
    assert call["project_ref"] == "proj" and call["model"] == "haiku" and call["first_message"] == "do it"
    assert handle.refs == {"chat_session_key": "chat-key"}


@pytest.mark.asyncio
async def test_cancel_and_close_end_the_run_chat_and_never_interrupt_it(rig):
    handle = await rig.executor.start(spec(), lambda e: None)

    await handle.cancel("user")
    await handle.close()

    assert rig.service.ended == [("chat-key", "user"), ("chat-key", "run_finished")]


@pytest.mark.asyncio
async def test_a_turn_with_denials_is_a_success_with_warnings(rig):
    events = []
    await rig.executor.start(spec(), events.append)
    rig.service.observer.on_settled({"is_error": False, "permission_denials": ["Write", "Bash"]})
    rig.service.observer.on_settled({"is_error": False, "permission_denials": None})

    assert events == [TurnEnded("warnings", denials=("Write", "Bash")), TurnEnded("ok", denials=())]


@pytest.mark.asyncio
async def test_assistant_error_alone_never_fails_the_run(rig):
    events = []
    await rig.executor.start(spec(), events.append)
    rig.service.observer.on_settled({"is_error": False, "api_error_status": None, "assistant_error": "overloaded"})

    assert events == [TurnEnded("ok")]


@pytest.mark.asyncio
@pytest.mark.parametrize("summary,expected_status", [
    ({"is_error": True, "subtype": "error_during_execution"}, None),
    ({"is_error": False, "api_error_status": 500}, 500),
    ({"is_error": True, "api_error_status": 529}, 529),
])
async def test_is_error_or_an_http_status_fails_the_turn(rig, summary, expected_status):
    events = []
    await rig.executor.start(spec(), events.append)
    rig.service.observer.on_settled(summary)

    assert isinstance(events[0], Failed) and events[0].kind == "turn_failed"
    assert events[0].api_error_status == expected_status


@pytest.mark.asyncio
async def test_a_429_is_a_rate_limit_with_the_reset_of_the_live_event(rig):
    events = []
    await rig.executor.start(spec(), events.append)
    rig.service.observer.on_live_event("rate_limit", {"detail": {"rate_limit_info": {"status": "rejected", "resets_at": 1_900_000_000}}})
    rig.service.observer.on_settled({"is_error": True, "api_error_status": 429})

    assert all(isinstance(e, RateLimited) for e in events) and events[0].resets_at == 1_900_000_000


def test_an_allowed_rate_limit_event_and_other_live_events_say_nothing():
    events = []
    observer = _Observer(events.append)
    observer.on_live_event("rate_limit", {"detail": {"rate_limit_info": {"status": "allowed"}}})
    observer.on_live_event("something_else", {})
    observer.on_closed("died")

    assert events == [Closed(exit_code=None)]


@pytest.mark.asyncio
async def test_capacity_is_a_retry_and_other_codes_map_to_run_codes(rig):
    rig.service.error = ChatError("capacity_exceeded", "full")
    with pytest.raises(StartError) as capacity:
        await rig.executor.start(spec(), lambda e: None)
    rig.service.error = ChatError("model_not_allowed", "no")
    with pytest.raises(PreflightError) as model:
        await rig.executor.start(spec(), lambda e: None)
    failure = ChatError("spawn_failed", "boom")
    failure.session_key = "chat-dead"
    rig.service.error = failure
    with pytest.raises(StartError) as spawn:
        await rig.executor.start(spec(), lambda e: None)
    rig.service.error = RuntimeError("weird")
    with pytest.raises(StartError) as weird:
        await rig.executor.start(spec(), lambda e: None)

    assert capacity.value.retry_later and capacity.value.code == "capacity"
    assert model.value.code == "model_not_allowed"
    assert spawn.value.code == "spawn_failed" and spawn.value.session_key == "chat-dead" and not spawn.value.retry_later
    assert weird.value.code == "spawn_failed"


@pytest.mark.asyncio
async def test_preflight_refuses_an_unknown_model_and_an_oversized_prompt(rig):
    with pytest.raises(PreflightError) as model:
        await rig.executor.preflight(spec(model="nope"))
    with pytest.raises(PreflightError) as long:
        await rig.executor.preflight(spec(prompt="x" * 2_000_000))
    await rig.executor.preflight(spec())

    assert model.value.code == "model_not_allowed" and long.value.code == "prompt_too_long"


@pytest.mark.asyncio
async def test_reconcile_and_shutdown(rig):
    await rig.executor.reconcile({"chat_session_key": "old"})
    await rig.executor.reconcile({"chat_session_key": None})
    rig.executor.shutdown()

    assert rig.service.ended == [("old", "server_restart")] and rig.service.detached == 1
    assert rig.executor.has_capacity() is True


@pytest.mark.parametrize("summary, kind", [
    ({"is_error": True, "subtype": "error_during_execution"}, Failed),
    ({"is_error": True, "subtype": "error", "api_error_status": 529}, Failed),
    ({"is_error": True, "api_error_status": 429}, RateLimited),
    ({"is_error": False, "permission_denials": ["Write"]}, TurnEnded),
])
def test_every_event_of_the_custom_turn_carries_generation_1(summary, kind):
    """Review of phase D: after `send` the observer stamps generation 1 on every event, a failure included; stamped
    0, a failed custom turn would be dropped as a leftover of the main turn and end as a timeout instead."""
    events = []
    observer = _Observer(events.append)
    observer.generation = 1

    observer.on_settled(summary)
    observer.on_live_event("rate_limit", {"rate_limit_info": {"status": "rejected", "resetsAt": 1800000000}})
    observer.on_closed("process_exited")

    assert isinstance(events[0], kind)
    assert [event.generation for event in events] == [1] * len(events) and len(events) >= 2


@pytest.mark.asyncio
async def test_the_title_of_the_attempt_names_the_chat(rig):
    await rig.executor.start(spec(title="Fix the login"), lambda e: None)

    assert rig.service.created[0]["title"] == "Fix the login"


# -- card 443: the attempt that goes on in the conversation of an earlier one ------------------------------------

RESUME = {"resume_session_key": "chat-key", "resume_ended_at": 123.0}


@pytest.mark.asyncio
async def test_an_attempt_with_a_conversation_resumes_it_under_the_snapshot_policy(rig):
    handle = await rig.executor.start(spec(**RESUME), lambda e: None)

    [(key, call)] = rig.service.resumed
    assert rig.service.created == [] and key == "chat-key" and handle.refs == {"chat_session_key": "chat-key"}
    assert (call["policy"].mode, call["policy"].allowed_tools, call["policy"].run_id) == ("tool_list", ("Read", "Grep"), "r1")
    assert call["run_id"] == "r1" and call["model"] == "haiku"
    assert call["original_message"] == "do it" and call["last_ended_at"] == 123.0


@pytest.mark.parametrize("code", ["resume_unavailable", "resume_failed", "conversation_busy"])
@pytest.mark.asyncio
async def test_a_conversation_that_cannot_go_on_keeps_its_code_and_never_holds_the_queue(rig, code):
    rig.service.error = ChatError(code, "why")
    with pytest.raises(StartError) as error:
        await rig.executor.start(spec(**RESUME), lambda e: None)

    # `retry_later` would hold the queue of every automation; the chat was left as it must stay.
    assert (error.value.code, error.value.retry_later, error.value.session_key) == (code, False, None)
    assert rig.service.ended == []


@pytest.mark.asyncio
async def test_the_other_refusals_of_a_resume_map_like_the_ones_of_a_new_chat(rig):
    rig.service.error = ChatError("capacity_exceeded", "full")
    with pytest.raises(StartError) as capacity:
        await rig.executor.start(spec(**RESUME), lambda e: None)
    rig.service.error = ChatError("model_not_allowed", "no")
    with pytest.raises(PreflightError) as model:
        await rig.executor.start(spec(**RESUME), lambda e: None)
    rig.service.error = ChatError("process_error", "boom")
    with pytest.raises(StartError) as process:
        await rig.executor.start(spec(**RESUME), lambda e: None)

    assert capacity.value.retry_later and capacity.value.code == "capacity"
    assert model.value.code == "model_not_allowed"
    assert process.value.code == "spawn_failed" and not process.value.retry_later


@pytest.mark.parametrize("resumed,generation,status,worked,kind", [
    (True, 0, 400, False, "resume_rejected"),
    (True, 0, 413, False, "resume_rejected"),
    (True, 0, 400, True, "turn_failed"),  # it did work: a new chat would do it again
    (True, 0, 401, False, "turn_failed"),  # the credential, not the conversation (C11)
    (True, 0, 403, False, "turn_failed"),
    (True, 0, 500, False, "turn_failed"),
    (True, 1, 400, False, "turn_failed"),  # the custom text of "Ao finalizar"
    (False, 0, 400, False, "turn_failed"),
])
def test_only_a_refusal_of_the_resumed_conversation_itself_gives_it_up(resumed, generation, status, worked, kind):
    events = []
    observer = _Observer(events.append, resumed=resumed)
    observer.generation = generation
    observer.on_settled({"is_error": True, "api_error_status": status, "worked": worked})

    assert [event.kind for event in events] == [kind] and events[0].api_error_status == status


def test_a_429_of_a_resumed_turn_is_still_a_limit():
    events = []
    _Observer(events.append, resumed=True).on_settled({"is_error": True, "api_error_status": 429, "worked": False})

    assert isinstance(events[0], RateLimited)


@pytest.mark.asyncio
async def test_the_executor_tells_whether_the_conversation_is_busy(rig):
    rig.service.busy["chat-key"] = True

    assert await rig.executor.conversation_busy("chat-key") is True
    assert await rig.executor.conversation_busy("other") is False
