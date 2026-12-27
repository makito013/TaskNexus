"""Test environment shared by the whole suite.

`TestClient` sends `Host: testserver`. The origin guard (`app.request_guard`) accepts no dotless name
besides `localhost` and the machine name, so the suite lists it through the production setting
`CHAT_ALLOWED_HOSTS`, set before any `app` module is imported (child processes inherit it).

`SESSIONS_DB` points at a fresh temporary file for the whole session, before any `app` module is imported
(ADR-AUT-18 (4)): the boot of phase 2 starts agents from the rows it finds, so a test that falls back to the
default relative `sessions.db` (or inherits one from the shell) must never open a real database. Unconditional on
purpose; a test that needs its own database still sets it itself.
"""
import os
import tempfile
from pathlib import Path

import pytest

# A suite started from an agent session inherits its variables, which change what the app does and prints.
for _name in [name for name in os.environ if name.startswith("CLAUDE")]:
    del os.environ[_name]

os.environ["CHAT_ALLOWED_HOSTS"] = "testserver"
os.environ["SESSIONS_DB"] = os.path.join(tempfile.mkdtemp(prefix="tn-tests-"), "sessions.db")


@pytest.fixture(autouse=True)
def _no_real_claude_transcripts(monkeypatch):
    """Automatic chat names (card 413) read the transcripts of the agent: never the ones of this machine. A test that
    needs a profile of its own puts the original function back."""
    empty = Path(tempfile.gettempdir()) / "tn-tests-no-claude-profile"
    monkeypatch.setattr("app.chat.naming.claude_config_dir", lambda agent: empty)
