"""The version of the app and of its database schema: the single source for both."""
from __future__ import annotations

import re

APP_VERSION = "0.2.0"
# Written to `PRAGMA user_version` on every boot. Increment it with every change of the schema: a backup made by a
# newer schema is refused by an older app.
SCHEMA_VERSION = 1

_SEMVER = re.compile(r"(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})")


def parse_semver(version: str) -> tuple[int, int, int]:
    """`"1.2.3"` as a tuple. Anything else (a `v` prefix, a missing part, a pre-release suffix) is a ValueError."""
    match = _SEMVER.fullmatch(version)
    if match is None:
        raise ValueError(f"not a MAJOR.MINOR.PATCH version: {version!r}")
    major, minor, patch = match.groups()
    return int(major), int(minor), int(patch)


def is_newer(a: str, b: str) -> bool:
    """True when version `a` is strictly newer than `b`."""
    return parse_semver(a) > parse_semver(b)
