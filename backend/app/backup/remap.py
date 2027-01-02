"""Rewriting the folders inside an imported database: the machine that made the backup had other ones.

A mapping replaces a prefix (`C:\\Users\\ana\\proj` -> `/home/ana/proj`), whole components at a time and across systems.
A path no mapping reaches stays as it is. What is a path comes from `inventory.PATH_COLUMNS`.
"""
from __future__ import annotations

import json
import ntpath
import os
import posixpath
import re
import sqlite3
import sys
from collections import Counter
from dataclasses import dataclass, replace
from pathlib import PureWindowsPath
from typing import Any, Callable, Iterable, Iterator

from app.backup.errors import BackupError
from app.backup.inventory import AGENT_ENV_PATH_PATTERN, PATH_COLUMNS, ColumnRule
from app.backup.snapshot import column_names
from app.folder_validation import (
    MAX_PATH_LENGTH, MESSAGES, FolderPolicy, FolderValidationError, canonical_folder_path, default_policy,
    validate_folder_path,
)

LOCAL_STYLE = "windows" if os.name == "nt" else "posix"
MAX_EXAMPLES = 5
# What a group of paths is made of, by the table the path is in.
_KINDS = {
    "project_folders": "projects", "chat_sessions": "chats", "global_agents": "agents", "app_settings": "settings",
}
# Folders that hold the folders of everyone: grouping everything under one of them would say nothing.
_PROFILE_PARENTS = ("users", "home")


@dataclass(frozen=True)
class ParsedPath:
    style: str  # "windows" | "posix"
    anchor: str  # "C:\\", "\\\\server\\share\\" or "/"
    parts: tuple[str, ...]

    @property
    def key(self) -> tuple[str, ...]:
        """What is compared: Windows ignores case."""
        pieces = (self.anchor, *self.parts)
        return tuple(piece.casefold() for piece in pieces) if self.style == "windows" else pieces

    def __str__(self) -> str:
        return self.anchor + ("\\" if self.style == "windows" else "/").join(self.parts)


def parse_path(text: Any) -> ParsedPath | None:
    """None for what is not an absolute path of either system (a bare command name, a relative path)."""
    if not isinstance(text, str) or "\0" in text:
        return None
    if re.match(r"[A-Za-z]:[\\/]", text) or text.startswith(("\\\\", "\\/")):
        pure = PureWindowsPath(ntpath.normpath(text))
        return ParsedPath("windows", pure.anchor, pure.parts[1:]) if pure.anchor else None
    if text.startswith("/"):
        return ParsedPath("posix", "/", tuple(part for part in posixpath.normpath(text).split("/") if part))
    return None


def is_network_path(text: Any) -> bool:
    """Whether Windows may contact another computer (and identify this account to it) or a device only by looking at
    this path. By the text alone, on every system: a backup goes on to other computers."""
    return isinstance(text, str) and re.match(r"[\\/](?:[\\/]|\?\?[\\/])", text) is not None


@dataclass(frozen=True)
class PathMapping:
    from_prefix: str
    to_prefix: str


@dataclass(frozen=True)
class PathGroup:
    prefix: str
    os_style: str
    items: dict[str, int]  # projects, chats, agents, settings -> how many paths
    examples: tuple[str, ...]
    exists_here: bool


@dataclass(frozen=True)
class RemapResult:
    rewritten: int
    discarded_folders: tuple[str, ...]  # became the same folder as another one of the project


# -- grouping ------------------------------------------------------------------------------------------------------


def group_by_prefix(paths: Iterable[tuple[str, str]]) -> list[PathGroup]:
    """`(kind, path)` pairs, grouped by the longest folder that says something about all of them."""
    parsed = [(kind, path) for kind, text in paths if (path := parse_path(text)) is not None]
    by_anchor: dict[tuple[str, str], list[tuple[str, ParsedPath]]] = {}
    for kind, path in parsed:
        by_anchor.setdefault((path.style, path.key[0]), []).append((kind, path))
    groups = [group for members in by_anchor.values() for group in _split(members)]
    return sorted(groups, key=lambda group: (group.os_style, group.prefix.casefold()))


def _split(members: list[tuple[str, ParsedPath]]) -> Iterator[PathGroup]:
    keys = {path.key for _kind, path in members}
    common = len(os.path.commonprefix([list(key) for key in keys]))
    if len(keys) > 1 and _is_shallow(members[0][1], common - 1):
        below: dict[tuple[str, ...], list[tuple[str, ParsedPath]]] = {}
        for kind, path in members:
            below.setdefault(path.key[:common + 1], []).append((kind, path))
        for group in below.values():
            yield from _split(group)
        return
    first = members[0][1]
    prefix = str(ParsedPath(first.style, first.anchor, first.parts[:common - 1]))
    yield PathGroup(
        prefix=prefix, os_style=first.style, items=dict(Counter(kind for kind, _path in members)),
        examples=tuple(sorted({str(path) for _kind, path in members})[:MAX_EXAMPLES]), exists_here=exists_here(prefix),
    )


def _is_shallow(path: ParsedPath, depth: int) -> bool:
    """A root, the folder of all the profiles, or one whole profile (never a good destination for projects)."""
    return depth == 0 or (path.parts[0].casefold() in _PROFILE_PARENTS and depth <= 2)


def exists_here(text: str) -> bool:
    """Never touches a path of another system nor a network one: the backup is not trusted, and looking at
    `\\\\server\\share` would send the credentials of this account to that server."""
    path = parse_path(text)
    if path is None or path.style != LOCAL_STYLE or path.anchor.startswith("\\\\"):
        return False
    return os.path.exists(str(path))


# -- reading the paths of a database ---------------------------------------------------------------------------------


def collect_paths(conn: sqlite3.Connection) -> Iterator[tuple[str, str]]:
    """Every distinct `(kind, path)` of the database, the variables of the agents included."""
    seen: set[tuple[str, str]] = set()

    def remember(kind: str) -> Callable[[str], None]:
        return lambda text: seen.add((kind, text)) if parse_path(text) is not None else None

    for table, rules in PATH_COLUMNS.items():
        for rule in rules:
            if rule.kind != "canonical":
                for _rowid, value in _values(conn, table, rule.column):
                    _rewrite_column(value, rule, remember(_KINDS[table]))
    for _rowid, value in _values(conn, "global_agents", "env"):
        _rewrite_env(value, remember("agents"))
    return iter(sorted(seen))


def _values(conn: sqlite3.Connection, table: str, column: str) -> list[tuple[int, Any]]:
    if column not in column_names(conn, table):
        return []
    return conn.execute(f'SELECT rowid, "{column}" FROM "{table}" WHERE "{column}" IS NOT NULL').fetchall()


Rewrite = Callable[[str], "str | None"]  # the new path, or None when it does not change


def _rewrite_column(value: Any, rule: ColumnRule, rewrite: Rewrite) -> str | None:
    if rule.kind == "path":
        return rewrite(value)
    items = _json(value, list)
    if not items:
        return None
    last = 1 if rule.first_only else len(items)
    changed = [rewrite(item) if position < last else None for position, item in enumerate(items)]
    if not any(changed):
        return None
    return json.dumps([new or old for new, old in zip(changed, items)])


def _rewrite_env(value: Any, rewrite: Rewrite) -> str | None:
    variables = _json(value, dict) or {}
    changed = {
        name: new for name, old in variables.items()
        if AGENT_ENV_PATH_PATTERN.fullmatch(name) and (new := rewrite(old))
    }
    return json.dumps({**variables, **changed}) if changed else None


def _json(value: Any, expected: type) -> Any:
    try:
        parsed = json.loads(value)
    except (TypeError, ValueError, RecursionError):
        return None  # unreadable: left alone, as the app itself does
    return parsed if isinstance(parsed, expected) else None


# -- mappings --------------------------------------------------------------------------------------------------------


class _Mapper:
    """Applies checked mappings; the longest prefix wins."""

    def __init__(self, mappings: list[tuple[PathMapping, ParsedPath, ParsedPath]]):
        self._mappings = sorted(mappings, key=lambda item: len(item[1].parts), reverse=True)

    def find(self, text: Any) -> tuple[PathMapping, str] | None:
        path = parse_path(text)
        if path is None:
            return None
        for mapping, source, target in self._mappings:
            if path.style == source.style and path.key[:len(source.key)] == source.key:
                if (source.style, source.key) == (target.style, target.key):
                    return mapping, text  # "leave it": it still shields the folder from a shorter prefix
                rest = path.parts[len(source.parts):]
                return mapping, str(replace(target, parts=(*target.parts, *rest)))
        return None

    def __call__(self, text: Any) -> str | None:
        found = self.find(text)
        return None if found is None or found[1] == text else found[1]


def apply_mappings(conn: sqlite3.Connection, mappings: list[PathMapping]) -> RemapResult:
    """Rewrite every path in the transaction of the caller. A mapping that cannot be accepted refuses the call, before
    anything is written, with all the problems in `detail["mappings"]`."""
    checked, problems = _check_mappings(mappings)
    mapper = _Mapper(checked)
    folders = _folder_rows(conn)
    problems += _check_folders(mapper, folders)
    problems += _check_agents(conn, mapper)
    if problems:
        raise BackupError(
            "invalid_mapping", "Uma das pastas não pode ser usada: " + problems[0]["message"],
            {"mappings": problems},
        )
    rewritten, discarded = _write_folders(conn, mapper, folders)
    for table, rules in PATH_COLUMNS.items():
        if table == "project_folders":
            continue
        for rule in rules:
            rewritten += _write_changes(conn, table, rule.column, lambda value: _rewrite_column(value, rule, mapper))
    rewritten += _write_changes(conn, "global_agents", "env", lambda value: _rewrite_env(value, mapper))
    _write_changes(conn, "global_agents", "cmd", lambda value: _map_network_script(value, mapper))
    _forget_network_folders_of_chats(conn)
    return RemapResult(rewritten=rewritten, discarded_folders=tuple(discarded))


def _write_changes(
    conn: sqlite3.Connection, table: str, column: str, change: Callable[[Any], str | None],
) -> int:
    changes = [(new, rowid) for rowid, value in _values(conn, table, column) if (new := change(value)) is not None]
    if not changes:
        return 0  # the table may not even exist: an older version made the backup
    conn.executemany(f'UPDATE "{table}" SET "{column}" = ? WHERE rowid = ?', changes)
    return len(changes)


def _check_agents(conn: sqlite3.Connection, mapper: _Mapper) -> list[dict[str, str]]:
    """The program and the folders of an agent are looked at before the agent is ever used, so one on the network needs
    a mapping to a folder of this computer."""
    refused: set[str] = set()

    def check(text: Any) -> None:
        if is_network_path(text) and mapper(text) is None:
            refused.add(text)

    for _rowid, value in _values(conn, "global_agents", "cmd"):
        for item in (_json(value, list) or [])[:2]:  # the codex agent is `node.exe codex.js`, and both are looked at
            check(item)
    for _rowid, value in _values(conn, "global_agents", "env"):
        _rewrite_env(value, check)
    return [_problem(PathMapping(text, ""), "unc_or_device") for text in sorted(refused)]


def _map_network_script(value: Any, mapper: _Mapper) -> str | None:
    """An argument is not a path to rewrite (`PATH_COLUMNS`), except for the one `_check_agents` asked a mapping for."""
    command = _json(value, list) or []
    if len(command) < 2 or not is_network_path(command[1]) or (script := mapper(command[1])) is None:
        return None
    return json.dumps([command[0], script, *command[2:]])


def _forget_network_folders_of_chats(conn: sqlite3.Connection) -> None:
    """Opening the list of commands of a chat reads its folders. They are only a record of the last start, which finds
    them again from the project, so an empty one is enough (the app writes the same when the project has no folder)."""
    _write_changes(conn, "chat_sessions", "cwd", lambda value: "" if is_network_path(value) else None)

    def without_network(value: Any) -> str | None:
        folders = _json(value, list)
        if folders is None:
            return "[]"  # the app would go through the keys of an object as if they were folders
        kept = [folder for folder in folders if isinstance(folder, str) and not is_network_path(folder)]
        return json.dumps(kept) if len(kept) < len(folders) else None

    _write_changes(conn, "chat_sessions", "add_dirs", without_network)


def _check_mappings(mappings: list[PathMapping]):
    """By the text alone: nothing here looks at the disk, so a network destination is never contacted."""
    checked, problems, seen = [], [], set()
    for mapping in mappings:
        source = parse_path(mapping.from_prefix)
        code = None if source else "invalid_source"
        if source and source.key in seen:
            code = "duplicate_source"
        target = None
        if code is None:
            seen.add(source.key)
            code = _destination_problem(mapping.to_prefix)
            target = parse_path(mapping.to_prefix)
        if code is not None:
            problems.append(_problem(mapping, code))
        else:
            checked.append((mapping, source, target))
    return checked, problems


def _destination_problem(text: str) -> str | None:
    if text == "":
        return "empty"
    if "\0" in text:
        return "nul_char"
    if len(text) > MAX_PATH_LENGTH:
        return "too_long"
    if is_network_path(text):
        return "unc_or_device"
    target = parse_path(text)
    if target is None or target.style != LOCAL_STYLE:
        return "not_absolute"
    return None if target.parts else "drive_root"


_OWN_MESSAGES = {
    "invalid_source": "A pasta de origem não é um caminho absoluto.",
    "duplicate_source": "A mesma pasta de origem foi informada duas vezes.",
}


def _problem(mapping: PathMapping, code: str) -> dict[str, str]:
    return {
        "from_prefix": mapping.from_prefix, "to_prefix": mapping.to_prefix, "code": code,
        "message": _OWN_MESSAGES.get(code) or MESSAGES[code],
    }


# -- project folders -------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class _Folder:
    id: int
    project_id: int
    path: str
    canonical: str
    is_primary: bool
    position: int


def _folder_rows(conn: sqlite3.Connection) -> list[_Folder]:
    return [
        _Folder(row[0], row[1], row[2], row[3], bool(row[4]), row[5])
        for row in conn.execute("SELECT id, project_id, path, canonical_path, is_primary, position FROM project_folders")
    ]


def import_policy() -> FolderPolicy:
    """The rules for a folder typed in the app, without the one about the projects root: it is being imported too. The
    home stands in for it, which the rules refuse anyway."""
    policy = default_policy(os.path.expanduser("~"))
    return replace(policy, projects_root=policy.home)


def _check_folders(mapper: _Mapper, folders: list[_Folder]) -> list[dict[str, str]]:
    """The folder of a project is served over HTTP, so every one that comes in follows the rules of the app, whether a
    mapping reached it or not: the backup could have been forged. A mapping itself may point at a home, because only
    what lands on a project matters. A folder that does not exist here is accepted, and the project shows it as not
    found."""
    policy = import_policy()
    problems: dict[PathMapping, dict[str, str]] = {}
    for folder in folders:
        found = mapper.find(folder.path)
        # No destination in the problem means the user gave no mapping for it, and has to.
        mapping, path = found or (PathMapping(folder.path, ""), folder.path)
        if mapping in problems:
            continue
        if is_network_path(path):  # by its text alone, before anything would contact it
            problems[mapping] = _problem(mapping, "unc_or_device")
            continue
        try:
            validate_folder_path(path, policy)
        except FolderValidationError as exc:
            code = exc.problems[0].code
            if found is None and code == "system_folder" and _is_linux_home(path):
                continue
            if found is None and (code == "not_a_directory" or (code == "not_absolute" and not os.path.exists(path))):
                continue  # of another system: nothing here answers by that name
            if code != "not_found":
                code = "home_root" if code == "projects_root_or_ancestor" else code
                problems[mapping] = _problem(mapping, code)
    return list(problems.values())


def _is_linux_home(path: str) -> bool:
    """macOS keeps an empty `/home` that leads into `/System`, so the projects of a Linux backup look like folders of
    the system there. One that does not exist is just a folder of another computer."""
    return sys.platform == "darwin" and posixpath.normpath(path).startswith("/home/") and not os.path.exists(path)


def _write_folders(conn: sqlite3.Connection, mapper: _Mapper, folders: list[_Folder]) -> tuple[int, list[str]]:
    """Two folders of a project can become one: the main one stays, else the first by position."""
    changed: dict[int, _Folder] = {}
    for folder in folders:
        if (path := mapper(folder.path)) is not None:
            changed[folder.id] = replace(folder, path=path, canonical=canonical_folder_path(path))
    final = sorted(
        (changed.get(folder.id, folder) for folder in folders),
        key=lambda folder: (folder.project_id, not folder.is_primary, folder.position, folder.id),
    )
    taken: set[tuple[int, str]] = set()
    kept, discarded = [], []
    for folder in final:
        key = (folder.project_id, folder.canonical)
        (discarded if key in taken else kept).append(folder)
        taken.add(key)
    conn.executemany("DELETE FROM project_folders WHERE id = ?", [(folder.id,) for folder in discarded])
    updates = [folder for folder in kept if folder.id in changed]
    # In two steps, because a folder may take the place another one is only about to leave.
    conn.executemany(
        "UPDATE project_folders SET canonical_path = ? WHERE id = ?",
        [(f"remap:{folder.id}", folder.id) for folder in updates],
    )
    conn.executemany(
        "UPDATE project_folders SET path = ?, canonical_path = ? WHERE id = ?",
        [(folder.path, folder.canonical, folder.id) for folder in updates],
    )
    return len(changed), [folder.path for folder in discarded]
