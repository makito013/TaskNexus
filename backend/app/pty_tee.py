"""`PtyTee`: the output of a headless PTY (an automation's terminal) for any number of readers (ADR-AUT-04, C6).

The tee owns its own ring buffer. A reader gets, in ONE synchronous call, a copy of the ring and a queue registered for
everything published after it: nothing can be published between the copy and the registration, so snapshot + queue is
the output byte for byte, with no gap and no duplicate (the spike measured both with `PTYProcess.snapshot()` + its
queue). Everything runs on the event loop; `publish` never blocks.

A reader whose queue fills up (a panel that stopped reading) is marked `overflowed`: its queue is emptied, it receives
`OVERFLOW_MARKER` and nothing else. It is expected to subscribe again and start from a fresh snapshot.
"""
from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field

RING_BYTES = 65_536
DEFAULT_QUEUE_SIZE = 1024
OVERFLOW_MARKER = b"\r\n\x1b[0m[output skipped: this panel fell behind; reconnect for a fresh snapshot]\r\n"


@dataclass(eq=False)
class TeeSubscription:
    snapshot: bytes
    queue: asyncio.Queue  # bytes, then None when the process ended
    overflowed: bool = False


@dataclass(eq=False)
class PtyTee:
    ring_bytes: int = RING_BYTES
    _ring: bytearray = field(default_factory=bytearray)
    _subscribers: list[TeeSubscription] = field(default_factory=list)
    closed: bool = False
    exit_code: int | None = None
    bytes_total: int = 0
    first_byte_at: float | None = None  # time.monotonic()
    last_byte_at: float | None = None

    def publish(self, data: bytes) -> None:
        if self.closed or not data:
            return
        now = time.monotonic()
        if self.first_byte_at is None:
            self.first_byte_at = now
        self.last_byte_at = now
        self.bytes_total += len(data)
        self._ring.extend(data)
        if len(self._ring) > self.ring_bytes:
            del self._ring[: len(self._ring) - self.ring_bytes]
        for sub in list(self._subscribers):
            try:
                sub.queue.put_nowait(data)
            except asyncio.QueueFull:
                self._overflow(sub)

    def subscribe(self, maxsize: int = DEFAULT_QUEUE_SIZE) -> TeeSubscription:
        """Synchronous on purpose: the copy and the registration happen with no `await` in between."""
        sub = TeeSubscription(snapshot=bytes(self._ring), queue=asyncio.Queue(maxsize=maxsize))
        if self.closed:
            sub.queue.put_nowait(None)
        else:
            self._subscribers.append(sub)
        return sub

    def unsubscribe(self, sub: TeeSubscription) -> None:
        if sub in self._subscribers:
            self._subscribers.remove(sub)

    def tail(self, limit: int) -> bytes:
        return bytes(self._ring[-limit:]) if limit > 0 else b""

    def close(self, exit_code: int | None) -> None:
        """The process ended: every reader gets `None` after what it already has. Idempotent."""
        if self.closed:
            return
        self.closed = True
        self.exit_code = exit_code
        for sub in list(self._subscribers):
            if sub.queue.full():
                self._overflow(sub)  # it subscribes again and gets the snapshot and the end
            else:
                sub.queue.put_nowait(None)
        self._subscribers.clear()

    def _overflow(self, sub: TeeSubscription) -> None:
        self.unsubscribe(sub)
        sub.overflowed = True
        self._drain(sub.queue)
        sub.queue.put_nowait(OVERFLOW_MARKER)

    @staticmethod
    def _drain(queue: asyncio.Queue) -> None:
        while not queue.empty():
            queue.get_nowait()
