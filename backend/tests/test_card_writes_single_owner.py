"""ADR-AUT-12: `CardStore` is the only writer of `cards`. A write anywhere else would bypass the change funnel
and no automation would ever see it."""
from __future__ import annotations

import re
from pathlib import Path

APP_DIR = Path(__file__).resolve().parents[1] / "app"
CARD_WRITE = re.compile(r"(UPDATE|INSERT INTO|DELETE FROM)\s+cards\b", re.IGNORECASE)


def _writers() -> dict[str, int]:
    found: dict[str, int] = {}
    for path in sorted(APP_DIR.rglob("*.py")):
        count = len(CARD_WRITE.findall(path.read_text(encoding="utf-8")))
        if count:
            found[path.relative_to(APP_DIR).as_posix()] = count
    return found


def test_only_card_store_writes_cards():
    writers = _writers()
    assert writers.get("card_store.py", 0) > 0, "the pattern no longer matches the real writer"
    assert set(writers) == {"card_store.py"}, f"writes to `cards` outside card_store.py: {writers}"
