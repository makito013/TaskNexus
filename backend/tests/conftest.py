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

os.environ["CHAT_ALLOWED_HOSTS"] = "testserver"
os.environ["SESSIONS_DB"] = os.path.join(tempfile.mkdtemp(prefix="tn-tests-"), "sessions.db")
