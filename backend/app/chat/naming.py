"""Automatic names of conversations (card 413): a short clip of the first request and the title the claude CLI writes
in its own transcript.

The `ai-title` line of a transcript is not a public format: anything unexpected in it reads as "no title", and the
clip stays as the name.
"""
from __future__ import annotations

import json
import os
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path

from .agents import expanded_env
from .engine import is_valid_session_id

CLIP_MAX = 40
AI_TITLE_MAX = 60
CARD_TITLE_MAX = 120

_HEAD_BYTES = 2 * 1024 * 1024
_TAIL_BYTES = 64 * 1024

_COMMAND_ARGS_RE = re.compile(r"<command-args>(.*?)</command-args>", re.DOTALL)
_DROPPED_BLOCK_RE = re.compile(
    r"<(command-message|command-name|system-reminder|local-command-[\w-]+)\b[^>]*>.*?</\1>", re.DOTALL
)
_TAG_RE = re.compile(r"</?[A-Za-z][\w:.-]*(?:\s[^<>]*)?/?>")
# A `/name` followed by a space or the end: a path like `/home/x/a.py` is not one.
_LEADING_COMMAND_RE = re.compile(r"^/[A-Za-z0-9][\w.:-]*(?=\s|$)")
_LEADING_MARKUP_RE = re.compile(r"^[#*>\-`\s]+")
_BIDI_CONTROLS = frozenset("\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069")


@dataclass(frozen=True)
class TranscriptNames:
    ai_title: str | None = None
    user_texts: tuple[str, ...] = ()


def _flatten(text: str) -> str:
    """One line without control or bidi characters. Line breaks and tabs become spaces; other controls vanish."""
    kept = (
        char for char in text
        if char.isspace() or (char not in _BIDI_CONTROLS and unicodedata.category(char) not in ("Cc", "Cs"))
    )
    return " ".join("".join(kept).split())


def _truncate(text: str, limit: int) -> str:
    """At most `limit` characters, ellipsis included, without splitting a word when there is a space to cut at."""
    if len(text) <= limit:
        return text
    cut = text[: limit - 1]
    if not text[limit - 1].isspace() and " " in cut:
        cut = cut.rsplit(" ", 1)[0]
    return cut.rstrip() + "…"


def clean_title(text: str, limit: int) -> str | None:
    """A title somebody else wrote (the CLI, a card): only made safe for one line and cut."""
    flat = _flatten(text)
    return _truncate(flat, limit) if flat else None


def _clip(text: str) -> tuple[str | None, bool]:
    """`(name, whether the text started with a command)`."""
    arguments = _COMMAND_ARGS_RE.search(text)
    from_command = arguments is not None or "<command-name>" in text
    if arguments is not None:
        text = arguments.group(1)
    text = _TAG_RE.sub(" ", _DROPPED_BLOCK_RE.sub(" ", text)).strip()
    command = _LEADING_COMMAND_RE.match(text)
    if command is not None:
        from_command = True
        text = text[command.end():]
    text = _LEADING_MARKUP_RE.sub("", _flatten(text))
    if not any(char.isalnum() for char in text):
        return None, from_command
    return _truncate(text, CLIP_MAX), from_command


def clip_name(text: str) -> str | None:
    """A short name out of a request, without its `/command`; None when nothing readable is left."""
    return _clip(text)[0]


def first_name(texts) -> tuple[str, bool] | None:
    """The name of the first text that yields one, and whether that text started with a command."""
    for text in texts:
        name, from_command = _clip(text)
        if name is not None:
            return name, from_command
    return None


def claude_config_dir(agent) -> Path:
    """Where the CLI of this agent keeps its transcripts."""
    configured = expanded_env(agent).get("CLAUDE_CONFIG_DIR") or os.environ.get("CLAUDE_CONFIG_DIR") or "~/.claude"
    return Path(os.path.expanduser(configured))


def read_transcript(session_id: str | None, config_dir: Path) -> TranscriptNames:
    """Title and user texts of one conversation. Blocking (call it in a thread). A missing or unreadable file reads
    as empty."""
    if not is_valid_session_id(session_id):
        return TranscriptNames()
    try:
        found = sorted(Path(config_dir).glob(f"projects/*/{session_id}.jsonl"), key=lambda p: p.stat().st_mtime)
        if not found:
            return TranscriptNames()
        with found[-1].open("rb") as handle:
            head = handle.read(_HEAD_BYTES)
            title, texts = _parse(head, session_id)
            size = handle.seek(0, os.SEEK_END)
            if title is None and size > len(head):
                handle.seek(max(len(head), size - _TAIL_BYTES))
                title = _parse(handle.read(_TAIL_BYTES), session_id)[0]
    except OSError:
        return TranscriptNames()
    return TranscriptNames(title, tuple(texts))


def _parse(chunk: bytes, session_id: str) -> tuple[str | None, list[str]]:
    title: str | None = None
    texts: list[str] = []
    for line in chunk.split(b"\n"):
        try:
            entry = json.loads(line.decode("utf-8", "replace"))
        except (ValueError, RecursionError):
            continue  # cut by the chunk limit, still being written, or not JSON
        if not isinstance(entry, dict):
            continue
        if entry.get("type") == "ai-title":
            if entry.get("sessionId") == session_id and isinstance(entry.get("aiTitle"), str):
                title = entry["aiTitle"]  # the latest one wins
        elif entry.get("type") == "user" and not any(
            entry.get(flag) for flag in ("isMeta", "isSidechain", "isCompactSummary")
        ):
            texts.extend(_user_texts(entry.get("message")))
    return title, texts


def _user_texts(message) -> list[str]:
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, str):
        blocks = [content]
    elif isinstance(content, list):
        blocks = [
            block.get("text") for block in content
            if isinstance(block, dict) and block.get("type") == "text"
        ]
    else:
        return []
    return [text for text in blocks if isinstance(text, str) and not text.startswith("[Request interrupted")]
