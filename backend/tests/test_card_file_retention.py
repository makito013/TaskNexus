"""The retention service over real SQLite and real files in `tmp_path`; only its clock and the failures are simulated."""
from __future__ import annotations

import asyncio
import os
import time

import pytest
import pytest_asyncio

from app import card_attachment_files
from app.card_file_retention import DAY_SECONDS, BoardFilesError, CardFileRetention
from app.card_store import CardStore
from app.settings_store import SettingsStore


class Env:
    """Stores, folders and a service whose clock starts at the real time and moves only when told."""

    def __init__(self, tmp_path):
        self.tmp_path = tmp_path
        self.attachments = tmp_path / "attachments"
        self.uploads = tmp_path / "uploads"
        self.attachments.mkdir()
        self.uploads.mkdir()
        self.now = time.time() + 10  # past every date the setup writes
        self.lines: list[str] = []
        self.cards = CardStore(db_path=str(tmp_path / "test.db"))
        self.settings = SettingsStore(db_path=str(tmp_path / "test.db"))
        self.service = self.build()

    def build(self, **overrides) -> CardFileRetention:
        return CardFileRetention(**{
            "card_store": self.cards, "settings_store": self.settings,
            "attachments_root": lambda: str(self.attachments), "uploads_root": lambda: str(self.uploads),
            "default_db_path": str(self.tmp_path / "real" / "sessions.db"),
            "default_attachments_root": str(self.tmp_path / "real" / "board_attachments"),
            "default_uploads_root": str(self.tmp_path / "real" / "board_uploads"),
            "clock": lambda: self.now, "out": self.lines.append, **overrides,
        })

    async def card(self, status: str = "feito") -> int:
        return await self.cards.create("Título secreto", projeto_id="acme/site", status=status)

    async def attachment(self, card_id: int, size: int = 10, on_disk: bool = True):
        row = await self.cards.add_attachment(card_id, "nome-secreto.md", "text/markdown")
        await self.cards.set_attachment_size(row["id"], size)
        path = self.attachments / str(card_id) / str(row["id"]) / "nome-secreto.md"
        if on_disk:
            path.parent.mkdir(parents=True)
            path.write_bytes(b"x" * size)
        return path

    async def image(self, card_id: int, size: int = 7):
        await self.cards.add_image(card_id, "print.png", "image/png", size)
        path = self.uploads / str(card_id) / "print.png"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x" * size)
        return path

    async def rows(self, card_id: int) -> int:
        return len(await self.cards.list_attachments(card_id)) + len(await self.cards._list_images(card_id))


@pytest_asyncio.fixture
async def env(tmp_path):
    environment = Env(tmp_path)
    await environment.cards.initialize()
    await environment.settings.initialize()
    yield environment
    await environment.service.shutdown()
    await environment.cards.close()
    await environment.settings.close()


# -- usage and manual purge -------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_total_counts_everything_and_deletable_matches_the_purge(env):
    done = await env.card()
    attachment, image = await env.attachment(done), await env.image(done)
    open_file = await env.attachment(await env.card("a_fazer"), size=100)
    deleted_card = await env.card()
    deleted_card_file = await env.attachment(deleted_card, size=1000)
    await env.cards.soft_delete(deleted_card)
    (env.attachments / "orphan.bin").write_bytes(b"x" * 10_000)

    usage = await env.service.usage()
    assert usage == {
        "as_of": env.now, "done_column": {"slug": "feito", "label": "Feito"},
        "total": {"files": 5, "bytes": 11_117}, "deletable": {"files": 2, "bytes": 17},
    }

    result = await env.service.purge(usage["as_of"])
    assert result == {"deleted_files": 2, "freed_bytes": 17, "failed_files": 0, "skipped_files": 0}
    assert not attachment.exists() and not image.exists()
    assert not (env.attachments / str(done)).exists()
    assert not (env.uploads / str(done)).exists()
    assert open_file.exists() and deleted_card_file.exists()
    assert await env.rows(done) == 0

    after = await env.service.usage()
    assert after["total"] == {"files": 3, "bytes": 11_100}
    assert after["deletable"] == {"files": 0, "bytes": 0}


@pytest.mark.asyncio
async def test_purge_leaves_what_became_eligible_after_the_numbers_were_read(env):
    path = await env.attachment(await env.card())
    # The numbers were read before the card was done; a date in the future is brought back to now.
    assert (await env.service.purge(env.now - 1000))["deleted_files"] == 0
    assert path.exists()
    assert (await env.service.purge(env.now + 10 * DAY_SECONDS))["deleted_files"] == 1


@pytest.mark.asyncio
async def test_without_a_done_column_the_total_is_known_and_nothing_is_erased(env):
    path = await env.attachment(await env.card())
    await env.settings.update_board(1)
    await env.cards._conn.execute("UPDATE board_columns SET is_done = 0")
    await env.cards._conn.commit()

    usage = await env.service.usage()
    assert usage["total"] == {"files": 1, "bytes": 10}
    assert usage["done_column"] is None and usage["deletable"] is None

    env.now += 2 * DAY_SECONDS
    for operation in (env.service.purge(env.now), env.service.run_pass(),
                      env.service.save_retention_days(5, confirm_expired=True)):
        with pytest.raises(BoardFilesError) as error:
            await operation
        assert error.value.code == "done_column_missing"
    assert path.exists()
    assert await env.service.save_retention_days(0, confirm_expired=False) == {"done_files_retention_days": 0}


@pytest.mark.asyncio
async def test_a_file_missing_from_the_disk_is_only_logged(env):
    card_id = await env.card()
    await env.attachment(card_id, on_disk=False)
    present = await env.attachment(card_id)

    usage = await env.service.usage()
    assert usage["deletable"] == {"files": 1, "bytes": 10}
    assert await env.service.purge(usage["as_of"]) == {
        "deleted_files": 1, "freed_bytes": 10, "failed_files": 0, "skipped_files": 0,
    }
    assert not present.exists()
    assert await env.rows(card_id) == 1
    assert "ausentes=1" in env.lines[-1]


@pytest.mark.asyncio
async def test_an_absent_folder_with_rows_fails_and_erases_nothing(env):
    card_id = await env.card()
    await env.attachment(card_id, on_disk=False)
    image = await env.image(card_id)
    await env.settings.update_board(1)
    env.attachments.rmdir()
    env.now += 2 * DAY_SECONDS

    for operation in (env.service.usage(), env.service.purge(env.now), env.service.run_pass(),
                      env.service.save_retention_days(1, confirm_expired=True)):
        with pytest.raises(BoardFilesError) as error:
            await operation
        assert error.value.code == "files_unavailable"
    assert image.exists()
    assert await env.rows(card_id) == 2


@pytest.mark.asyncio
async def test_an_absent_folder_without_rows_counts_as_empty(env):
    env.attachments.rmdir()
    env.uploads.rmdir()
    assert (await env.service.usage())["total"] == {"files": 0, "bytes": 0}


@pytest.mark.asyncio
async def test_a_reading_failure_never_becomes_zero(env, monkeypatch):
    def denied(_root):
        raise PermissionError("denied")

    monkeypatch.setattr(card_attachment_files, "measure_folder", denied)
    with pytest.raises(BoardFilesError) as error:
        await env.service.usage()
    assert error.value.code == "files_unavailable"


@pytest.mark.asyncio
async def test_one_failure_does_not_stop_the_others_and_can_be_retried(env, monkeypatch):
    card_id = await env.card()
    paths = [await env.attachment(card_id) for _ in range(3)]
    real_unlink = os.unlink

    def unlink(path, *args, **kwargs):
        if os.path.normcase(str(path)) == os.path.normcase(os.path.realpath(paths[1])):
            raise PermissionError("in use")
        return real_unlink(path, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(card_attachment_files.os, "unlink", unlink)
        result = await env.service.purge(env.now)
    assert result == {"deleted_files": 2, "freed_bytes": 20, "failed_files": 1, "skipped_files": 0}
    assert [path.exists() for path in paths] == [False, True, False]
    assert await env.rows(card_id) == 1

    assert (await env.service.purge(env.now))["deleted_files"] == 1
    assert not paths[1].exists()


@pytest.mark.asyncio
async def test_a_card_reopened_in_the_middle_keeps_its_remaining_files(env, monkeypatch):
    first, second = await env.card(), await env.card()
    erased, kept = await env.attachment(first), await env.attachment(second)
    real = env.cards.delete_file_if_eligible

    async def reopen_after(*args):
        result = await real(*args)
        await env.cards.update(second, ultima_atualizacao_por="bruno", status="em_andamento")
        return result

    monkeypatch.setattr(env.cards, "delete_file_if_eligible", reopen_after)
    assert await env.service.purge(env.now) == {
        "deleted_files": 1, "freed_bytes": 10, "failed_files": 0, "skipped_files": 1,
    }
    assert not erased.exists() and kept.exists()


@pytest.mark.asyncio
async def test_a_cancelled_request_does_not_interrupt_the_purge(env, monkeypatch):
    card_id = await env.card()
    for _ in range(3):
        await env.attachment(card_id)
    started = asyncio.Event()
    real = env.cards.delete_file_if_eligible

    async def signal(*args):
        started.set()
        return await real(*args)

    monkeypatch.setattr(env.cards, "delete_file_if_eligible", signal)
    request = asyncio.create_task(env.service.purge(env.now))
    await started.wait()
    request.cancel()
    with pytest.raises(asyncio.CancelledError):
        await request
    await env.service.shutdown()  # never started, so it only waits for the run
    assert await env.rows(card_id) == 0


# -- periodic pass ----------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_period_zero_erases_nothing(env):
    path = await env.attachment(await env.card())
    env.now += 5000 * DAY_SECONDS
    assert await env.service.run_pass() is None
    assert path.exists()
    assert env.lines == []


@pytest.mark.asyncio
async def test_the_pass_erases_only_what_is_past_the_period(env):
    path = await env.attachment(await env.card())
    await env.settings.update_board(30)
    env.now += 29 * DAY_SECONDS
    assert (await env.service.run_pass())["deleted_files"] == 0
    assert path.exists()
    env.now += DAY_SECONDS
    assert (await env.service.run_pass())["deleted_files"] == 1
    assert not path.exists()


@pytest.mark.asyncio
async def test_the_log_has_counts_and_no_names(env):
    await env.attachment(await env.card())
    await env.settings.update_board(1)
    env.now += 2 * DAY_SECONDS
    await env.service.run_pass()
    await env.attachment(await env.card())
    await env.service.purge(env.now)
    assert env.lines == [
        "==> Limpeza de arquivos de cards: origem=automática apagados=1 bytes=10 falhas=0 ausentes=0",
        "==> Limpeza de arquivos de cards: origem=manual apagados=1 bytes=10 falhas=0 ausentes=0",
    ]


@pytest.mark.asyncio
async def test_saving_zero_in_the_middle_of_a_pass_keeps_the_remaining_files(env, monkeypatch):
    card_id = await env.card()
    paths = [await env.attachment(card_id) for _ in range(3)]
    await env.settings.update_board(1)
    env.now += 2 * DAY_SECONDS
    real = env.cards.delete_file_if_eligible
    saving = []

    async def save_meanwhile(*args):
        if not saving:
            saving.append(asyncio.create_task(env.service.save_retention_days(0, confirm_expired=False)))
            await asyncio.sleep(0)
            assert not saving[0].done()  # it waits for this file, and only for this one
        return await real(*args)

    monkeypatch.setattr(env.cards, "delete_file_if_eligible", save_meanwhile)
    assert (await env.service.run_pass())["deleted_files"] == 1
    assert await saving[0] == {"done_files_retention_days": 0}
    assert [path.exists() for path in paths] == [False, True, True]


@pytest.mark.asyncio
async def test_a_failure_reading_the_period_erases_nothing_and_never_escapes(env, monkeypatch):
    path = await env.attachment(await env.card())
    await env.settings.update_board(1)
    env.now += 2 * DAY_SECONDS

    async def broken():
        raise RuntimeError("C:/secret/path")

    monkeypatch.setattr(env.settings, "get_board", broken)
    await env.service._safe_pass()
    assert path.exists()
    assert env.lines == ["==> AVISO: limpeza de arquivos de cards falhou (RuntimeError)"]


async def _wait_until(condition) -> None:
    async def poll():
        while not condition():
            await asyncio.sleep(0.01)

    await asyncio.wait_for(poll(), timeout=5)


@pytest.mark.asyncio
async def test_start_runs_a_first_pass_and_repeats_until_the_shutdown(env):
    first = await env.attachment(await env.card())
    await env.settings.update_board(1)
    env.now += 2 * DAY_SECONDS
    env.service.start(interval=0.02)
    await _wait_until(lambda: not first.exists())
    second = await env.attachment(await env.card())
    await _wait_until(lambda: not second.exists())
    await env.service.shutdown()
    third = await env.attachment(await env.card())
    await asyncio.sleep(0.1)
    assert third.exists()


@pytest.mark.asyncio
async def test_the_shutdown_finishes_the_current_file_and_leaves_the_rest(env, monkeypatch):
    card_id = await env.card()
    paths = [await env.attachment(card_id) for _ in range(3)]
    await env.settings.update_board(1)
    env.now += 2 * DAY_SECONDS
    real, stopping = env.cards.delete_file_if_eligible, []

    async def stop_meanwhile(*args):
        stopping.append(asyncio.create_task(env.service.shutdown()))
        await asyncio.sleep(0)
        return await real(*args)

    monkeypatch.setattr(env.cards, "delete_file_if_eligible", stop_meanwhile)
    env.service.start()
    await _wait_until(lambda: stopping)
    await stopping[0]
    assert [path.exists() for path in paths] == [False, True, True]
    assert await env.rows(card_id) == 2


@pytest.mark.asyncio
async def test_the_button_and_the_pass_never_run_together(env, monkeypatch):
    card_id = await env.card()
    for _ in range(4):
        await env.attachment(card_id)
    await env.settings.update_board(1)
    env.now += 2 * DAY_SECONDS
    active, overlaps = [], []
    real = env.service._erase

    async def tracked(*args, **kwargs):
        overlaps.append(bool(active))
        active.append(1)
        try:
            return await real(*args, **kwargs)
        finally:
            active.pop()

    monkeypatch.setattr(env.service, "_erase", tracked)
    manual, automatic = await asyncio.gather(env.service.purge(env.now), env.service.run_pass())
    assert overlaps == [False, False]
    assert manual["deleted_files"] + automatic["deleted_files"] == 4
    assert manual["failed_files"] + automatic["failed_files"] == 0


# -- saving the period ------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_period_that_already_expired_files_needs_the_confirmation(env):
    await env.attachment(await env.card())
    env.now += 10 * DAY_SECONDS
    assert await env.service.save_retention_days(20, confirm_expired=False) == {"done_files_retention_days": 20}

    with pytest.raises(BoardFilesError) as error:
        await env.service.save_retention_days(5, confirm_expired=False)
    assert error.value.code == "confirmation_required"
    assert error.value.extra == {"files": 1, "bytes": 10}
    assert await env.settings.get_board() == {"done_files_retention_days": 20}

    assert await env.service.save_retention_days(5, confirm_expired=True) == {"done_files_retention_days": 5}
    # Raising the period asks too while something is already past it.
    with pytest.raises(BoardFilesError):
        await env.service.save_retention_days(8, confirm_expired=False)


# -- instance guard ---------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("shared", ["attachments", "uploads"])
@pytest.mark.parametrize("spelling", ["same", "indirect"])
async def test_another_database_with_a_default_folder_erases_nothing(env, shared, spelling):
    path = await env.attachment(await env.card())
    await env.settings.update_board(1)
    env.now += 2 * DAY_SECONDS
    folder = getattr(env, shared)
    default = str(folder) if spelling == "same" else os.path.join(str(folder), "..", folder.name)
    service = env.build(**{f"default_{shared}_root": default})

    assert service.is_unsafe_instance()
    for operation in (service.purge(env.now), service.run_pass()):
        with pytest.raises(BoardFilesError) as error:
            await operation
        assert error.value.code == "unsafe_instance"
    await service._safe_pass()
    assert env.lines == ["==> AVISO: limpeza de arquivos de cards não executada: unsafe_instance"]
    assert path.exists()


@pytest.mark.asyncio
async def test_the_default_database_with_the_default_folders_works(env):
    await env.attachment(await env.card())
    service = env.build(
        default_db_path=os.path.join(str(env.tmp_path), ".", "test.db"),
        default_attachments_root=str(env.attachments), default_uploads_root=str(env.uploads),
    )
    assert not service.is_unsafe_instance()
    assert (await service.purge(env.now))["deleted_files"] == 1
