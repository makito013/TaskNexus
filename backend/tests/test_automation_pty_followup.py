"""The second turn of a codex run, the custom text of "Ao finalizar" (ADR-AUT-16, contract C11, contingencies C49 and
C50; CA24): typed as one line, then Enter in a second write; the turn has its own generation; only a `notify` of the
pinned thread ends it; the inactivity end counts again from the `send`. The terminal takes no second turn. Real
`PtyExecutor` and host, fake process, injected clock."""
from __future__ import annotations

import asyncio

import pytest

from app.automation.executors.base import CapabilityUnavailable, Closed, Failed, TurnEnded
from app.automation.executors.pty import FOLLOWUP_MAX_CHARS, CodexProfile, PtyExecutor, followup_text
from app.automation.notify_registry import NotifyRegistry, prompt_sha256
from tests.test_automation_pty_executor import (  # noqa: F401 - `world` and `host` are fixtures used below
    _notify_argv, _overrides, executors, host, spec, world,
)
from tests.test_automation_pty_host import FakeProcess


class Clock:
    def __init__(self, now: float = 1000.0):
        self.now = now

    def __call__(self) -> float:
        return self.now


def codex_executor(world, host, *, clock=None, gap=0.0, poll=0.01):
    registry = NotifyRegistry()
    executor = PtyExecutor(
        CodexProfile(notify_registry=registry, build_overrides=_overrides, notify_argv_for=_notify_argv),
        host=host, get_agent=world.agents.get, idle_poll_seconds=poll, monotonic=clock or Clock(),
        submit_gap_seconds=gap,
    )
    return executor, registry


async def started(world, host, *, prompt="do it", idle=60, clock=None, gap=0.0):
    executor, registry = codex_executor(world, host, clock=clock, gap=gap)
    events = []
    handle = await executor.start(spec(world, agent_id="codex", prompt=prompt, idle=idle), events.append)
    token = next(iter(registry._entries))
    return handle, registry, token, events


def end_main_turn(registry, token, prompt="do it", thread="t1"):
    registry.deliver(token, {"thread_id": thread, "input_count": 1, "last_input_sha256": prompt_sha256(prompt)})


@pytest.mark.asyncio
async def test_send_normalizes_newlines_and_controls(world, host):
    handle, registry, token, _events = await started(world, host)
    end_main_turn(registry, token)

    await handle.send("Responda OK, ação concluída.\nSegunda linha\r\nTerceira\rQuarta\t\x07\x1b[2J\x85fim")

    written = FakeProcess.instances[-1].written
    assert written == ["Responda OK, ação concluída. Segunda linha Terceira Quarta[2Jfim".encode("utf-8"), b"\r"]
    await handle.close()


@pytest.mark.asyncio
async def test_send_writes_text_then_enter_in_two_writes_after_a_pause(world, host):
    handle, registry, token, _events = await started(world, host, gap=0.05)
    end_main_turn(registry, token)
    proc = FakeProcess.instances[-1]

    sending = asyncio.ensure_future(handle.send("next"))
    await asyncio.sleep(0.01)
    assert proc.written == [b"next"]  # Enter waits for the pause (contingency C49)
    await sending

    assert proc.written == [b"next", b"\r"]
    await handle.close()


@pytest.mark.asyncio
async def test_send_keeps_latin_accents(world, host):
    handle, registry, token, _events = await started(world, host)
    end_main_turn(registry, token)

    await handle.send("ação, café, über, niño, Ø")

    assert FakeProcess.instances[-1].written[0].decode("utf-8") == "ação, café, über, niño, Ø"
    await handle.close()


def test_followup_text_refuses_instead_of_cutting():
    assert followup_text("x" * FOLLOWUP_MAX_CHARS) == "x" * FOLLOWUP_MAX_CHARS
    with pytest.raises(ValueError):
        followup_text("x" * (FOLLOWUP_MAX_CHARS + 1))
    with pytest.raises(ValueError):
        followup_text("\r\n\x07")


@pytest.mark.asyncio
async def test_send_bumps_generation(world, host):
    handle, registry, token, events = await started(world, host)
    end_main_turn(registry, token)

    first = await handle.send("one")
    end_main_turn(registry, token)
    second = await handle.send("two")
    end_main_turn(registry, token)

    assert (first, second) == (1, 2)
    assert events == [TurnEnded("ok"), TurnEnded("ok", generation=1), TurnEnded("ok", generation=2)]
    await handle.close()


@pytest.mark.asyncio
async def test_stale_no_turn_end_from_main_turn_is_discarded(world, host):
    clock = Clock()
    handle, registry, token, events = await started(world, host, idle=60, clock=clock)
    tee = FakeProcess.instances[-1].tee
    tee.publish(b"tui")
    tee.last_byte_at = clock.now
    end_main_turn(registry, token)

    await handle.send("next")
    clock.now += 61  # silent past the limit, counted from the send
    await asyncio.sleep(0.05)

    # The watcher of the main turn was stopped by the send: the only inactivity end is the second turn's.
    assert events == [TurnEnded("ok"), Failed(kind="no_turn_end", detail="no output for 60 s", generation=1)]
    await handle.close()


@pytest.mark.asyncio
async def test_quiesce_is_idempotent_and_stops_the_inactivity_end(world, host):
    clock = Clock()
    handle, _registry, _token, events = await started(world, host, idle=60, clock=clock)
    FakeProcess.instances[-1].tee.last_byte_at = clock.now

    handle.quiesce()
    handle.quiesce()
    clock.now += 600
    await asyncio.sleep(0.05)

    assert events == []
    await handle.close()


@pytest.mark.asyncio
async def test_title_notify_does_not_end_second_turn(world, host):
    handle, registry, token, events = await started(world, host)
    end_main_turn(registry, token)
    await handle.send("next")

    assert registry.deliver(token, {"title_turn": True, "thread_id": "title", "input_count": 1}) == "title"
    assert events == [TurnEnded("ok")]
    registry.deliver(token, {"thread_id": "t1", "input_count": 2, "last_input_sha256": prompt_sha256("next")})
    assert events == [TurnEnded("ok"), TurnEnded("ok", generation=1)]
    assert handle.final_fields()["codex_thread_id"] == "t1"  # the same thread as the main turn
    await handle.close()


@pytest.mark.asyncio
async def test_other_thread_notify_does_not_end_second_turn(world, host):
    handle, registry, token, events = await started(world, host)
    end_main_turn(registry, token)
    await handle.send("next")

    assert registry.deliver(token, {"thread_id": "t2", "input_count": 1}) == "other_thread"
    assert events == [TurnEnded("ok")]
    await handle.close()


@pytest.mark.asyncio
async def test_idle_watch_rearmed_from_send(world, host):
    clock = Clock()
    handle, registry, token, events = await started(world, host, idle=60, clock=clock)
    tee = FakeProcess.instances[-1].tee
    tee.publish(b"tui")
    tee.last_byte_at = clock.now  # the last byte of the main turn
    end_main_turn(registry, token)
    clock.now += 50
    await handle.send("next")  # no new byte after it: the count starts at the send, not at the last byte

    clock.now += 55
    await asyncio.sleep(0.05)
    assert events == [TurnEnded("ok")]
    clock.now += 6
    await asyncio.sleep(0.05)
    assert events[-1] == Failed(kind="no_turn_end", detail="no output for 60 s", generation=1)
    await handle.close()


@pytest.mark.asyncio
async def test_the_process_ending_during_the_second_turn_is_that_turn_s_end(world, host):
    handle, registry, token, events = await started(world, host)
    end_main_turn(registry, token)
    await handle.send("next")

    FakeProcess.instances[-1].exit(1)
    await asyncio.sleep(0.01)

    assert events[-1] == Closed(exit_code=1, generation=1)
    with pytest.raises(RuntimeError):
        await handle.send("again")  # nothing is typed into a process that is gone


@pytest.mark.asyncio
async def test_terminal_send_raises_capability_unavailable(world, host):
    terminal, _codex, _registry = executors(world, host)
    handle = await terminal.start(spec(world, script="cmd /c pause"), lambda event: None)

    with pytest.raises(CapabilityUnavailable):
        await handle.send("next")

    assert FakeProcess.instances[-1].written == []
    await handle.close()
