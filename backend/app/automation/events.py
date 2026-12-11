"""The in-memory bus of the automation runs. Phase 1 publishes and has no subscriber of its own: the triggers of
phase 2 (chains, notifications) subscribe here (ADR-AUT-03)."""
from __future__ import annotations

import logging
from typing import Callable

logger = logging.getLogger(__name__)

Listener = Callable[[str, dict], None]


class EventBus:
    def __init__(self) -> None:
        self._listeners: list[Listener] = []

    def subscribe(self, listener: Listener) -> Callable[[], None]:
        """Register a listener of every event; the returned function removes it."""
        self._listeners.append(listener)

        def unsubscribe() -> None:
            if listener in self._listeners:
                self._listeners.remove(listener)

        return unsubscribe

    def publish(self, topic: str, payload: dict) -> None:
        """Call every listener, in order. A listener that fails is logged and never stops the others or the run."""
        for listener in list(self._listeners):
            try:
                listener(topic, payload)
            except Exception:  # noqa: BLE001 - a subscriber never breaks the runner
                logger.exception("automation event %s: a listener failed", topic)
