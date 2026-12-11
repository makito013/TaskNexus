"""PtyTee (ADR-AUT-04, C6): snapshot + queue is the output byte for byte, a slow reader is cut loose, close ends all."""
import asyncio
import inspect
import random

import pytest

from app.pty_tee import OVERFLOW_MARKER, PtyTee


def _drain(queue: asyncio.Queue) -> list:
    items = []
    while not queue.empty():
        items.append(queue.get_nowait())
    return items


def test_subscribe_is_synchronous_so_nothing_can_slip_between_the_copy_and_the_registration():
    assert not inspect.iscoroutinefunction(PtyTee.subscribe)
    assert not inspect.iscoroutinefunction(PtyTee.publish)


@pytest.mark.asyncio
async def test_a_slow_reader_that_joins_mid_stream_sees_the_output_exactly_once_and_in_order():
    rng = random.Random(1234)
    tee = PtyTee(ring_bytes=65_536)
    produced = bytearray()
    payload = bytes(rng.randrange(256) for _ in range(1_000_000))
    position = 0
    joined_at = 600_000
    sub = None
    received = bytearray()
    while position < len(payload):
        size = rng.randint(1, 8192)
        chunk = payload[position:position + size]
        position += len(chunk)
        tee.publish(chunk)
        produced.extend(chunk)
        if sub is None and position >= joined_at:
            sub = tee.subscribe(maxsize=10_000)
            received.extend(sub.snapshot)
            start_of_snapshot = len(produced) - len(sub.snapshot)
        if sub is not None and rng.random() < 0.3:
            await asyncio.sleep(0)  # the reader is slow: it only drains now and then
            for item in _drain(sub.queue):
                received.extend(item)
    tee.close(0)
    items = _drain(sub.queue)
    assert items[-1] is None
    for item in items[:-1]:
        received.extend(item)
    assert not sub.overflowed
    assert bytes(received) == bytes(produced[start_of_snapshot:])


def test_the_snapshot_is_the_last_ring_bytes_of_the_output():
    tee = PtyTee(ring_bytes=10)
    tee.publish(b"0123456789")
    tee.publish(b"abc")
    assert tee.subscribe().snapshot == b"3456789abc"
    assert tee.tail(4) == b"9abc"
    assert tee.tail(0) == b""


def test_a_reader_whose_queue_fills_up_gets_only_the_marker_and_stops_receiving():
    tee = PtyTee()
    slow = tee.subscribe(maxsize=3)
    fast = tee.subscribe(maxsize=100)
    for index in range(5):
        tee.publish(bytes([65 + index]))
    assert slow.overflowed
    assert _drain(slow.queue) == [OVERFLOW_MARKER]
    tee.publish(b"after")
    assert slow.queue.empty()
    assert _drain(fast.queue) == [b"A", b"B", b"C", b"D", b"E", b"after"]
    fresh = tee.subscribe()
    assert fresh.snapshot == b"ABCDEafter"


def test_close_hands_none_to_every_reader_once_and_a_later_reader_gets_the_snapshot_then_none():
    tee = PtyTee()
    sub = tee.subscribe()
    tee.publish(b"bye")
    tee.close(3)
    tee.close(7)  # idempotent: the first exit code stays
    assert tee.exit_code == 3
    assert _drain(sub.queue) == [b"bye", None]
    tee.publish(b"late")  # nothing after the end
    late = tee.subscribe()
    assert late.snapshot == b"bye"
    assert _drain(late.queue) == [None]


def test_close_with_a_full_queue_marks_the_reader_overflowed_instead_of_raising():
    tee = PtyTee()
    sub = tee.subscribe(maxsize=1)
    tee.publish(b"x")
    tee.close(None)
    assert sub.overflowed
    assert _drain(sub.queue) == [OVERFLOW_MARKER]


def test_unsubscribed_reader_receives_nothing_more():
    tee = PtyTee()
    sub = tee.subscribe()
    tee.unsubscribe(sub)
    tee.unsubscribe(sub)  # twice is fine
    tee.publish(b"x")
    assert sub.queue.empty()


def test_first_and_last_byte_times_track_the_output():
    tee = PtyTee()
    assert tee.first_byte_at is None and tee.last_byte_at is None
    tee.publish(b"")
    assert tee.first_byte_at is None
    tee.publish(b"a")
    first = tee.first_byte_at
    tee.publish(b"b")
    assert tee.first_byte_at == first
    assert tee.last_byte_at >= first
    assert tee.bytes_total == 2
