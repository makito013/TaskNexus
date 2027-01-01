"""The shared connection of ConversationStore never stays stuck in a transaction (card 443).

`sessions.db` is written by several stores, each on its own connection. A write that fails or is cancelled must leave
nothing open: the leftover transaction would pin an old snapshot and every later write would fail at once with
"database is locked" until the backend restarts."""
from __future__ import annotations

import asyncio
import sqlite3

import pytest
import pytest_asyncio

from app.conversation_store import ConversationStore

TIMEOUT = 10


@pytest_asyncio.fixture
async def store(tmp_path):
    s = ConversationStore(db_path=str(tmp_path / "test.db"))
    await s.initialize()
    await s._conn.execute("PRAGMA busy_timeout=50")
    yield s
    await s.close()


@pytest.fixture
def neighbour(store):
    """Another store of the same file: its own connection, in autocommit."""
    conn = sqlite3.connect(store.db_path, isolation_level=None, timeout=0.05)
    yield conn
    conn.close()


def _insert(conn, key: str) -> None:
    conn.execute("INSERT INTO sessions (session_key, claude_session_id) VALUES (?, 'x')", (key,))


def _pause_before(monkeypatch, store, prefix: str, error: Exception | None = None):
    """Hold the first statement starting with `prefix` until `release` is set, then run it (or raise `error`)."""
    reached, release = asyncio.Event(), asyncio.Event()
    real_execute = store._conn.execute

    async def paused(sql, *args):
        reached.set()
        await release.wait()
        if error is not None:
            raise error
        return await real_execute(sql, *args)

    def execute(sql, *args):
        if sql.lstrip().upper().startswith(prefix.upper()):
            return paused(sql, *args)
        return real_execute(sql, *args)

    monkeypatch.setattr(store._conn, "execute", execute)
    return reached, release


@pytest.mark.asyncio
async def test_a_write_refused_by_a_lock_does_not_break_the_following_writes(store, neighbour):
    await store.set("k", "id-1")

    neighbour.execute("BEGIN IMMEDIATE")
    with pytest.raises(sqlite3.OperationalError, match="locked"):
        await store.set("k", "id-2")
    neighbour.execute("ROLLBACK")
    assert await store.get("k") == "id-1"
    _insert(neighbour, "neighbour")

    await store.set("k", "id-3")

    assert await store.get("k") == "id-3"
    assert await store.get("neighbour") == "x"


@pytest.mark.asyncio
async def test_a_cancelled_write_is_undone_and_releases_the_file(store, neighbour, monkeypatch):
    await store.set("k", "id-1")
    await store.mark_was_chat("k")
    # The first DELETE of clear() has run; the second one is still to come.
    reached, _ = _pause_before(monkeypatch, store, "DELETE FROM session_claude_ids")
    task = asyncio.create_task(store.clear("k"))
    await asyncio.wait_for(reached.wait(), TIMEOUT)

    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    monkeypatch.undo()

    assert not store._conn.in_transaction
    _insert(neighbour, "neighbour")
    assert await store.get("k") == "id-1"
    await store.set("k", "id-2")
    assert await store.get("k") == "id-2"


@pytest.mark.asyncio
async def test_a_cancelled_read_does_not_break_the_following_write(store, neighbour):
    for n in range(200):
        await store.set(f"k-{n}", "id")
    task = asyncio.create_task(store.get_all_meta())
    await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    _insert(neighbour, "neighbour")

    await store.set("k-0", "id-2")

    assert await store.get("k-0") == "id-2"


@pytest.mark.asyncio
async def test_a_failed_commit_is_rolled_back(store, neighbour, monkeypatch):
    await store.set("k", "id-1")

    async def failing_commit():
        raise sqlite3.OperationalError("disk I/O error")

    monkeypatch.setattr(store._conn, "commit", failing_commit)
    with pytest.raises(sqlite3.OperationalError, match="disk"):
        await store.set("k", "id-2")
    monkeypatch.undo()

    assert not store._conn.in_transaction
    _insert(neighbour, "neighbour")
    assert await store.get("k") == "id-1"


@pytest.mark.asyncio
async def test_a_clear_that_fails_halfway_removes_nothing(store, monkeypatch):
    await store.create_if_absent("k", "id-1", "chat")
    await store.set_claude_session_id_with_alias("k", "id-2")
    await store.mark_was_chat("k")
    _, release = _pause_before(
        monkeypatch, store, "DELETE FROM session_was_chat", error=sqlite3.OperationalError("boom")
    )
    release.set()

    with pytest.raises(sqlite3.OperationalError, match="boom"):
        await store.clear("k")
    monkeypatch.undo()

    assert await store.get("k") == "id-2"
    assert await store.get_session_key_by_claude_id("id-1") == "k"
    assert await store.was_chat("k") is True


@pytest.mark.asyncio
async def test_a_read_never_sees_the_half_done_write_of_another_task(store, monkeypatch):
    await store.set("k", "id-1")
    reached, release = _pause_before(monkeypatch, store, "DELETE FROM session_claude_ids")
    clearing = asyncio.create_task(store.clear("k"))
    await asyncio.wait_for(reached.wait(), TIMEOUT)

    reading = asyncio.create_task(store.get("k"))
    done, _ = await asyncio.wait({reading}, timeout=0.1)
    assert not done  # it waits for the write instead of reading in the middle of it

    release.set()
    await asyncio.wait_for(clearing, TIMEOUT)
    assert await asyncio.wait_for(reading, TIMEOUT) is None


@pytest.mark.asyncio
async def test_every_operation_can_run_concurrently_without_a_deadlock(store):
    async def use(n: int) -> None:
        key = f"k-{n}"
        await store.set(key, f"{key}-a")
        await store.create_if_absent(key, "ignored", "chat")
        await store.set_engine(key, "chat")
        await store.mark_was_chat(key)
        await store.set_claude_session_id_with_alias(key, f"{key}-b")
        await store.mark_needs_attention(key, "question")
        await store.mark_push_notified(key)
        await store.ack(key)
        await store.rename_if(key, "Automatic")
        await store.rename(key, "Chosen")
        assert await store.get_session_key_by_claude_id(f"{key}-a") == key
        assert await store.get_display_name(key) == "Chosen"
        assert await store.get_engine(key) == "chat"
        assert await store.was_chat(key) is True
        assert key in await store.get_all_meta()
        await store.reset_claude_session_id(key)
        assert await store.get(key) == ""
        await store.clear(key)
        assert await store.get(key) is None

    await asyncio.wait_for(asyncio.gather(*(use(n) for n in range(10))), 60)
