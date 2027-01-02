"""`AppPaths` must resolve the same files `app.main` uses: a drift would back up, or replace, the wrong database."""
import importlib
import importlib.util
import itertools
import os
import shutil
from pathlib import Path
from unittest.mock import patch

import pytest

from app import paths as paths_mod
from app.paths import AppPaths

NAMES = ("SESSIONS_DB", "BOARD_UPLOADS_ROOT", "BOARD_ATTACHMENTS_ROOT", "FRONTEND_DIST")


def _assert_matches_main(main_mod, paths: AppPaths) -> None:
    assert paths.db == Path(main_mod.SESSIONS_DB).resolve()
    assert paths.board_uploads == Path(main_mod.BOARD_UPLOADS_ROOT).resolve()
    assert paths.board_attachments == Path(main_mod.BOARD_ATTACHMENTS_ROOT).resolve()
    assert paths.frontend_dist == Path(main_mod.FRONTEND_DIST).resolve()


@pytest.mark.parametrize("present", [
    combination for size in range(len(NAMES) + 1) for combination in itertools.combinations(NAMES, size)
], ids=lambda names: "+".join(names) or "none")
def test_paths_match_the_constants_of_main(tmp_path, monkeypatch, present):
    # The stores only open the database in the lifespan, and nothing here boots the app; the import of `app.main`
    # creates the uploads folder, so that creation is the one thing kept away from the real default.
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(os, "makedirs", lambda *args, **kwargs: None)
    monkeypatch.setattr("starlette.staticfiles.StaticFiles.__init__", lambda self, **kwargs: None)
    import app.main as main_mod

    try:
        with patch.dict("os.environ", {name: str(tmp_path / name.lower()) for name in present}):
            for name in set(NAMES) - set(present):
                os.environ.pop(name, None)
            importlib.reload(main_mod)
            _assert_matches_main(main_mod, AppPaths.from_env())
    finally:
        monkeypatch.undo()
        importlib.reload(main_mod)


def test_empty_board_variables_fall_back_to_the_defaults_like_in_main():
    paths = AppPaths.from_env({"BOARD_UPLOADS_ROOT": "", "BOARD_ATTACHMENTS_ROOT": ""})

    backend = Path(paths_mod.__file__).resolve().parents[1]
    assert paths.board_uploads == backend / "board_uploads"
    assert paths.board_attachments == backend / "board_attachments"


def test_relative_database_is_resolved_against_the_working_directory(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)

    paths = AppPaths.from_env({})

    assert paths.db == (tmp_path / "sessions.db").resolve()
    assert paths.data_dir == tmp_path.resolve()
    assert paths.staging == tmp_path.resolve() / "import-staging"
    assert paths.backups == tmp_path.resolve() / "backups"


@pytest.fixture
def copied_clone(tmp_path):
    """A copy of `paths.py` inside a fake repository, so no `.env` is ever written to the real one."""
    repo = tmp_path / "outer" / "repo"
    target = repo / "backend" / "app" / "paths.py"
    target.parent.mkdir(parents=True)
    shutil.copyfile(paths_mod.__file__, target)
    spec = importlib.util.spec_from_file_location("copied_paths", target)
    module = importlib.util.module_from_spec(spec)
    with patch.dict("sys.modules", {"copied_paths": module}):
        spec.loader.exec_module(module)
        yield repo, module


@pytest.mark.parametrize("folder", ["backend/app", "backend", "."])
def test_env_file_of_the_repository_is_found(copied_clone, folder):
    repo, module = copied_clone
    env_file = repo / folder / ".env"
    env_file.write_text("CHAT_MAX_PROCESSES=4\n", encoding="utf-8")

    found = module.AppPaths.from_env({}).config_env

    assert found is not None and found.samefile(env_file)


def test_missing_env_file_is_none(copied_clone):
    _repo, module = copied_clone

    assert module.AppPaths.from_env({}).config_env is None


def test_env_file_above_the_repository_is_not_ours(copied_clone):
    repo, module = copied_clone
    (repo.parent / ".env").write_text("SOMEONE_ELSES_TOKEN=x\n", encoding="utf-8")

    assert module.AppPaths.from_env({}).config_env is None
