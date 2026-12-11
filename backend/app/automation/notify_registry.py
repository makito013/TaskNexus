"""The `notify` of a codex automation run (ADR-AUT-05, C7): which event is the end of the turn the run sent.

Each attempt gets a random token; the codex `notify` adapter posts it back with a block of identifiers and the SHA-256
of the last input message (never its text). Before a thread is pinned, the end of the real turn is the event whose hash
is the hash of the prompt sent by argv, with a single input message: that pins the `thread_id` and proves the argv
arrived intact (`prompt_echo_ok`). The title turn codex runs on its own never pins. Once pinned, only that thread
counts. A token that matches no attempt changes nothing.
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import secrets
from dataclasses import dataclass
from typing import Callable

logger = logging.getLogger(__name__)


def prompt_sha256(prompt: str) -> str:
    return hashlib.sha256(prompt.encode("utf-8")).hexdigest()


@dataclass(eq=False)
class NotifyEntry:
    token: str
    attempt_id: str
    prompt_sha256: str
    on_turn_end: Callable[[str | None], None]
    thread_id: str | None = None
    turn_seen: bool = False
    prompt_echo_ok: bool | None = None  # None until an event says; False after a mismatch, True once matched


class NotifyRegistry:
    def __init__(self) -> None:
        self._entries: dict[str, NotifyEntry] = {}

    def register(self, attempt_id: str, prompt_hash: str, on_turn_end: Callable[[str | None], None]) -> NotifyEntry:
        entry = NotifyEntry(
            token=secrets.token_urlsafe(32), attempt_id=attempt_id, prompt_sha256=prompt_hash, on_turn_end=on_turn_end,
        )
        self._entries[entry.token] = entry
        return entry

    def unregister(self, entry: NotifyEntry) -> None:
        self._entries.pop(entry.token, None)

    def _find(self, token) -> NotifyEntry | None:
        if not isinstance(token, str) or not token:
            return None
        found = None
        for known, entry in list(self._entries.items()):
            if hmac.compare_digest(known.encode("utf-8"), token.encode("utf-8")):
                found = entry
        return found

    def deliver(self, token, codex) -> str:
        """Classify one `notify`: `unknown_token`, `no_block`, `title`, `turn_end`, `mismatch` or `other_thread`.
        Only `turn_end` reaches the attempt."""
        entry = self._find(token)
        if entry is None:
            return "unknown_token"
        if not isinstance(codex, dict):
            return "no_block"
        if codex.get("title_turn") is True:
            return "title"
        thread_id = codex.get("thread_id") if isinstance(codex.get("thread_id"), str) and codex.get("thread_id") else None
        if not entry.turn_seen:
            digest = codex.get("last_input_sha256")
            if (
                isinstance(digest, str) and hmac.compare_digest(digest, entry.prompt_sha256)
                and codex.get("input_count") == 1
            ):
                entry.turn_seen = True
                entry.thread_id = thread_id
                entry.prompt_echo_ok = True
                entry.on_turn_end(thread_id)
                return "turn_end"
            if entry.prompt_echo_ok is None:
                entry.prompt_echo_ok = False
            logger.warning("automation attempt %s: codex notify does not match the prompt sent (prompt_echo_mismatch)",
                           entry.attempt_id)
            return "mismatch"
        if entry.thread_id is not None and thread_id != entry.thread_id:
            logger.info("automation attempt %s: codex notify of another thread ignored", entry.attempt_id)
            return "other_thread"
        entry.on_turn_end(thread_id)
        return "turn_end"
