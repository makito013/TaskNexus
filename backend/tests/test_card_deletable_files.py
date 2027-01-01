"""Which files of done cards may be erased, and erasing one of them: real SQLite, with the removal as a callback."""
from __future__ import annotations

import sqlite3

import pytest
import pytest_asyncio

from app.card_store import CardStore, DeletableFile, DoneColumnMissingError

# Dates are written by SQL: comparing two readings of the real clock would be flaky.
NOW = 1_000_000.0
CUTOFF = 900_000.0
BEFORE = CUTOFF - 10
AFTER = CUTOFF + 10


@pytest_asyncio.fixture
async def store(tmp_path):
    card_store = CardStore(db_path=str(tmp_path / "cards.db"))
    await card_store.initialize()
    yield card_store
    assert not card_store._conn.in_transaction
    await card_store.close()


async def _sql(store: CardStore, sql: str, *params) -> None:
    await store._conn.execute(sql, params)
    await store._conn.commit()


async def _card(store: CardStore, status: str = "feito", done_at: float = BEFORE, parent_id: int | None = None) -> int:
    owner = {"projeto_id": "acme/site"} if parent_id is None else {"parent_id": parent_id}
    card_id = await store.create("Card", status=status, **owner)
    if status == "feito":
        await _sql(store, "UPDATE cards SET done_at = ? WHERE id = ?", done_at, card_id)
    return card_id


async def _attachment(store: CardStore, card_id: int, created_at: float = BEFORE, size: int = 5) -> int:
    row = await store.add_attachment(card_id, "plano.md", "text/markdown")
    await _sql(
        store, "UPDATE card_attachments SET created_at = ?, size_bytes = ? WHERE id = ?", created_at, size, row["id"]
    )
    return row["id"]


async def _image(store: CardStore, card_id: int, created_at: float = BEFORE) -> int:
    image_id = await store.add_image(card_id, "print.png", "image/png", 9)
    await _sql(store, "UPDATE card_images SET criado_em = ? WHERE id = ?", created_at, image_id)
    return image_id


async def _listed(store: CardStore, cutoff: float = CUTOFF, now: float = NOW) -> list[DeletableFile]:
    return await store.list_deletable_files(cutoff, now)


def _never(file):
    raise AssertionError("the disk must not be touched")


@pytest.mark.asyncio
async def test_lists_attachments_and_images_of_done_cards(store):
    card_id = await _card(store)
    attachment_id = await _attachment(store, card_id)
    image_id = await _image(store, card_id)
    assert await _listed(store) == [
        DeletableFile("attachment", attachment_id, card_id, "plano.md"),
        DeletableFile("image", image_id, card_id, "print.png"),
    ]


@pytest.mark.asyncio
async def test_open_deleted_and_undated_cards_keep_their_files(store):
    for status in ("a_fazer", "em_andamento", "em_revisao"):
        await _attachment(store, await _card(store, status))
    deleted = await _card(store)
    await _attachment(store, deleted)
    await store.soft_delete(deleted)
    undated = await _card(store)
    await _attachment(store, undated)
    await _sql(store, "UPDATE cards SET done_at = NULL WHERE id = ?", undated)
    assert await _listed(store) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("parent_status, child_status, eligible", [
    ("feito", "feito", True),
    ("a_fazer", "feito", False),
    ("feito", "a_fazer", False),
    ("a_fazer", "a_fazer", False),
])
async def test_a_subcard_also_needs_its_parent_done(store, parent_status, child_status, eligible):
    parent = await _card(store, parent_status)
    child = await _card(store, child_status, parent_id=parent)
    await _attachment(store, child)
    assert len(await _listed(store)) == int(eligible)


@pytest.mark.asyncio
async def test_a_subcard_with_a_deleted_or_undated_parent_keeps_its_files(store):
    for change in ("deleted_at = 1", "done_at = NULL"):
        parent = await _card(store)
        await _attachment(store, await _card(store, parent_id=parent))
        assert len(await _listed(store)) == 1
        await _sql(store, f"UPDATE cards SET {change} WHERE id = ?", parent)
        assert await _listed(store) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("card_date, parent_date, file_date, eligible", [
    (CUTOFF, CUTOFF, CUTOFF, True),
    (AFTER, BEFORE, BEFORE, False),
    (BEFORE, AFTER, BEFORE, False),
    (BEFORE, BEFORE, AFTER, False),
])
async def test_the_latest_of_the_dates_counts(store, card_date, parent_date, file_date, eligible):
    parent = await _card(store, done_at=parent_date)
    child = await _card(store, done_at=card_date, parent_id=parent)
    await _attachment(store, child, created_at=file_date)
    await _image(store, child, created_at=file_date)
    assert len(await _listed(store)) == (2 if eligible else 0)


@pytest.mark.asyncio
async def test_a_file_added_to_a_top_level_card_after_it_was_done_counts_from_its_own_date(store):
    card_id = await _card(store)
    await _attachment(store, card_id, created_at=AFTER)
    assert await _listed(store) == []
    assert len(await _listed(store, cutoff=AFTER)) == 1


@pytest.mark.asyncio
async def test_an_attachment_still_being_written_is_left_out(store):
    card_id = await _card(store)
    await _attachment(store, card_id, created_at=NOW - 3599, size=0)
    assert await _listed(store, cutoff=NOW) == []
    # An old cutoff says nothing about the hour: the same row is an empty file one second later.
    assert len(await _listed(store, cutoff=NOW, now=NOW + 1)) == 1


@pytest.mark.asyncio
async def test_a_board_without_done_column_fails_instead_of_listing_nothing(store):
    await _attachment(store, await _card(store))
    [file] = await _listed(store)
    await _sql(store, "UPDATE board_columns SET is_done = 0")
    assert await store.get_done_column() is None
    with pytest.raises(DoneColumnMissingError):
        await _listed(store)
    assert await store.delete_file_if_eligible(file, CUTOFF, NOW, _never) == ("skipped", 0)


@pytest.mark.asyncio
async def test_kinds_with_rows(store):
    assert await store.list_file_kinds() == set()
    await _image(store, await _card(store, "a_fazer"))
    assert await store.list_file_kinds() == {"image"}


@pytest.mark.asyncio
async def test_deleting_erases_only_that_row_and_leaves_the_card_as_it_was(store):
    card_id = await _card(store)
    first, second = await _attachment(store, card_id), await _attachment(store, card_id)
    image_id = await _image(store, card_id)
    before = await store.get(card_id)
    changes, removed = [], []
    store.add_change_listener(changes.append)

    def remove(file):
        removed.append(file)
        return 5

    files = {(f.kind, f.file_id): f for f in await _listed(store)}
    for key in (("attachment", first), ("image", image_id)):
        assert await store.delete_file_if_eligible(files[key], CUTOFF, NOW, remove) == ("deleted", 5)

    assert removed == [files["attachment", first], files["image", image_id]]
    assert [row["id"] for row in await store.list_attachments(card_id)] == [second]
    assert await store._list_images(card_id) == []
    assert await store.get(card_id) == before
    assert changes == []


@pytest.mark.asyncio
async def test_a_card_reopened_after_the_listing_keeps_its_file(store):
    card_id = await _card(store)
    attachment_id = await _attachment(store, card_id)
    [file] = await _listed(store)
    await store.update(card_id, ultima_atualizacao_por="bruno", status="em_andamento")
    assert await store.delete_file_if_eligible(file, CUTOFF, NOW, _never) == ("skipped", 0)
    # Done again: the count restarted, so the old cutoff no longer reaches it.
    await store.update(card_id, ultima_atualizacao_por="bruno", status="feito")
    assert await store.delete_file_if_eligible(file, CUTOFF, NOW, _never) == ("skipped", 0)
    assert await store.get_attachment(attachment_id) is not None


@pytest.mark.asyncio
async def test_a_file_already_removed_by_someone_else_is_skipped(store):
    card_id = await _card(store)
    attachment_id = await _attachment(store, card_id)
    [file] = await _listed(store)
    await store.delete_attachment(card_id, attachment_id)
    assert await store.delete_file_if_eligible(file, CUTOFF, NOW, _never) == ("skipped", 0)


@pytest.mark.asyncio
async def test_a_file_missing_from_the_disk_keeps_its_row(store):
    attachment_id = await _attachment(store, await _card(store))
    [file] = await _listed(store)
    assert await store.delete_file_if_eligible(file, CUTOFF, NOW, lambda f: None) == ("missing", 0)
    assert await store.get_attachment(attachment_id) is not None


@pytest.mark.asyncio
async def test_a_disk_failure_propagates_and_keeps_the_row(store):
    attachment_id = await _attachment(store, await _card(store))
    [file] = await _listed(store)

    def locked(_file):
        raise PermissionError("in use")

    with pytest.raises(PermissionError):
        await store.delete_file_if_eligible(file, CUTOFF, NOW, locked)
    assert await store.get_attachment(attachment_id) is not None
    assert not store._tx_lock.locked()


def _fail(monkeypatch, store, method: str, times: int) -> dict:
    """Makes the DELETE or the commit of the connection fail `times` times."""
    real, calls = getattr(store._conn, method), {"failed": 0}

    def flaky(*args, **kwargs):
        if (method == "commit" or args[0].startswith("DELETE")) and calls["failed"] < times:
            calls["failed"] += 1
            raise sqlite3.OperationalError("database is locked")
        return real(*args, **kwargs)

    monkeypatch.setattr(store._conn, method, flaky)
    return calls


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["execute", "commit"])
async def test_one_database_failure_after_the_removal_is_retried(store, monkeypatch, method):
    attachment_id = await _attachment(store, await _card(store))
    [file] = await _listed(store)
    removals = []
    calls = _fail(monkeypatch, store, method, times=1)

    def remove(removed_file):
        removals.append(removed_file)
        return 5

    assert await store.delete_file_if_eligible(file, CUTOFF, NOW, remove) == ("deleted", 5)
    assert calls["failed"] == 1
    assert len(removals) == 1
    assert await store.get_attachment(attachment_id) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["execute", "commit"])
async def test_a_persistent_database_failure_leaves_nothing_pending(store, monkeypatch, method):
    attachment_id = await _attachment(store, await _card(store))
    [file] = await _listed(store)
    with monkeypatch.context() as patch:
        _fail(patch, store, method, times=2)
        with pytest.raises(sqlite3.OperationalError):
            await store.delete_file_if_eligible(file, CUTOFF, NOW, lambda f: 5)
    assert not store._conn.in_transaction
    # The next write of anyone must not commit a leftover DELETE.
    await store.create("Outro", projeto_id="acme/site")
    assert await store.get_attachment(attachment_id) is not None
