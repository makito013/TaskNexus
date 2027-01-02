"""Where the app keeps its data, for code that runs outside of `app.main` (backup CLI, import on boot).

Only the clone is resolved here, with the same defaults `app.main` uses at import; `tests/backup/test_paths_parity.py`
fails when the two drift apart. This reads the environment as it is: a command that does not import `app.main` must call
`load_dotenv()` first, without arguments, as `app.main` does, or it could resolve another database. `config_env` only
says which file a backup may export.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping

from dotenv import find_dotenv

_APP_DIR = Path(os.path.abspath(__file__)).parent
_BACKEND_DIR = _APP_DIR.parent
_REPO_ROOT = _BACKEND_DIR.parent


@dataclass(frozen=True)
class AppPaths:
    db: Path
    board_uploads: Path
    board_attachments: Path
    frontend_dist: Path
    data_dir: Path
    staging: Path
    backups: Path
    config_env: Path | None

    @classmethod
    def from_env(cls, env: Mapping[str, str] = os.environ) -> "AppPaths":
        # `SESSIONS_DB` is relative to the working directory by default, exactly like in `app.main`.
        db = Path(env.get("SESSIONS_DB", "sessions.db")).resolve()
        data_dir = db.parent
        return cls(
            db=db,
            board_uploads=Path(env.get("BOARD_UPLOADS_ROOT") or _BACKEND_DIR / "board_uploads").resolve(),
            board_attachments=Path(env.get("BOARD_ATTACHMENTS_ROOT") or _BACKEND_DIR / "board_attachments").resolve(),
            frontend_dist=Path(env.get("FRONTEND_DIST", str(_REPO_ROOT / "frontend" / "dist"))).resolve(),
            data_dir=data_dir,
            staging=data_dir / _own_name(db, "import-staging"),
            backups=data_dir / "backups",
            config_env=_find_config_env(),
        )

    def own_name(self, name: str) -> str:
        """Two servers may keep their databases in one folder. What belongs to the data of only one of them has the
        name of its database, so that an import confirmed in one is never applied, shown or erased by the other."""
        return _own_name(self.db, name)

    def shares_folders_of_default_db(self) -> bool:
        """A second instance (a copy of the database) left with the card folders of the default database: replacing
        them would take the files away from the other server. The same case `CardFileRetention.is_unsafe_instance`
        refuses, except that a default database that does not exist owns nothing."""
        default_db = (_BACKEND_DIR / "sessions.db").resolve()
        if self.db == default_db or not default_db.is_file() or default_db.stat().st_size == 0:
            return False
        defaults = {(_BACKEND_DIR / name).resolve() for name in ("board_uploads", "board_attachments")}
        return bool(defaults & {self.board_uploads, self.board_attachments})


def _own_name(db: Path, name: str) -> str:
    return name if os.path.normcase(db.name) == "sessions.db" else f"{name}-{db.name}"


def _find_config_env() -> Path | None:
    """The `.env` that `load_dotenv()` finds from `backend/app/` upwards, or None.

    The search of `dotenv` only stops at the root of the disk. A file above the repository belongs to something else,
    so it is never treated as the configuration of this app (it would end up inside a backup)."""
    found = find_dotenv()
    if not found:
        return None
    path = Path(found)
    return path if path.is_relative_to(_REPO_ROOT) else None
