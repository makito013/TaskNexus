"""The panels of an automatic grid of the Dashboard, computed on every read: pure rules, no database and no clock.

A grid stores its rule (`auto_config`: the origins and since when each is on), the panels the user pinned and the ones
the user took out (`removed_keys`). Everything else that shows is derived here, so a new chat enters the right grid with
nothing written and one taken out stays out."""
from __future__ import annotations

from dataclasses import dataclass, replace

from .models import MAX_LAYOUT_PANELS, MAX_TERMINAL_PANELS
from .store import LayoutPanelLimit, panel_key

ORIGINS = ("automations", "projects")
OVERFLOW_ENDED_SECONDS = 48 * 3600  # an ended run waits in "Sem espaço" this long


@dataclass(frozen=True)
class Item:
    """One run, chat or manual terminal a grid may show."""

    key: str
    kind: str  # of its panel: `chat`, `terminal` (a live xterm) or `process` (the compact card of a manual terminal)
    ref: dict
    created_at: float
    ended_at: float | None = None  # only of an ended run: it is the one that gives its seat up
    origin: str | None = None  # None: shown only when pinned
    workspace_key: str | None = None
    is_open: bool = False  # an active run, a live chat or a live terminal: what turning an origin on brings along


def compute_grid(layout: dict, items: dict[str, Item], now: float) -> tuple[list[str], list[str]]:
    """`(panel_keys, overflow_keys)` of a stored grid."""
    pinned, automatic = _members(layout, items)
    seated = _seated(pinned, automatic)
    waiting = sorted(
        (item for item in (*pinned, *automatic)
         if item.key not in seated and (item.ended_at is None or item.ended_at >= now - OVERFLOW_ENDED_SECONDS)),
        key=_creation,
    )
    return [item.key for item in (*pinned, *automatic) if item.key in seated], [item.key for item in waiting]


def turn_on(
    layout: dict, items: dict[str, Item], origins: dict[str, float | None], workspace_keys: list[str] | None, now: float,
) -> dict:
    """The columns of `layout` once its automatic entry is `origins`: a date restores that one; None keeps the date of an
    origin already on, or turns it on `now`. What a newly turned on origin already has open is pinned, since it was
    created before the date and would never enter by itself. No origin makes the grid manual.

    A pinned ended run gives its seat up to what is seeded, as it does to what enters by itself, but it stays pinned:
    the caps of the stored panels do not count it, and `compute_grid` sends it to the tray."""
    if not origins:
        return {"auto_config": None}
    current = (layout["auto_config"] or {}).get("origins", {})
    config = {
        "origins": {
            origin: since if since is not None else current.get(origin, now) for origin, since in origins.items()
        },
        "workspace_keys": workspace_keys,
    }
    seeded = {origin for origin, since in origins.items() if since is None and origin not in current}
    seeds = _seeds(layout, config, items, seeded)
    return {"auto_config": config, "panels": [*layout["panels"], *seeds]}


def add_panels(layout: dict, items: dict[str, Item], added: list[dict], now: float) -> dict:
    """The columns of `layout` once the person adds `added`, over the caps too. Who is on the screen never leaves it
    for that: when an added panel would take a seat, every seat is pinned first and the new ones wait in "Sem espaço".
    A conversation that no longer exists is not stored: it would show nowhere and still count for the bound."""
    added = [panel for panel in added if "run_id" in panel["ref"] or panel_key(panel) in items]
    stored = {panel_key(panel) for panel in layout["panels"]}
    new = list({panel_key(panel): panel for panel in added if panel_key(panel) not in stored}.values())
    removed = [key for key in layout["removed_keys"] if key not in {panel_key(panel) for panel in added}]
    panels = [*layout["panels"], *new]
    seated, _ = compute_grid(layout, items, now)
    after, _ = compute_grid({**layout, "panels": panels, "removed_keys": removed}, items, now)
    if set(seated) - set(after):
        panels = [*_held(layout, items, seated), *new]
    return {"panels": panels, "removed_keys": removed}


def swap(layout: dict, items: dict[str, Item], incoming: str, outgoing: str, now: float) -> dict | None:
    """The columns of `layout` once `incoming`, which waits for a seat, takes the one of `outgoing`, which goes to the
    tray and is not removed. None when the grid no longer is what the person saw, or when no order of the panels keeps
    the trade (an ended run gives its seat up to anything live). The seats are pinned: the order is what holds them."""
    seated, waiting = compute_grid(layout, items, now)
    if incoming not in waiting or outgoing not in seated:
        return None
    order = [incoming if key == outgoing else key for key in seated]
    held = _held(layout, items, order)
    if sum(panel["kind"] == "terminal" for panel in held[:len(order)]) > MAX_TERMINAL_PANELS:
        raise LayoutPanelLimit("too_many_terminal_panels")
    leaving = _held(layout, items, [outgoing])[0]
    panels = [*(panel for panel in held if panel_key(panel) != outgoing), leaving]
    now_seated, _ = compute_grid({**layout, "panels": panels}, items, now)
    if incoming not in now_seated or outgoing in now_seated:
        return None
    return {"panels": panels}


def without_unseen(layout: dict, items: dict[str, Item], known: set[str], now: float, count: int) -> dict:
    """`layout` without `count` of the pinned panels that show nowhere, neither on the screen nor in "Sem espaço":
    the oldest conversations that no longer exist and runs that ended long ago, and only then the stopped terminals,
    which may still come back. A panel out of `known` was pinned after `items` was read."""
    seated, waiting = compute_grid(layout, items, now)
    seen = {*seated, *waiting}
    unseen = [panel for panel in layout["panels"] if panel_key(panel) not in seen and panel_key(panel) in known]
    unseen.sort(key=lambda panel: panel["kind"] == "process")
    dropped = {panel_key(panel) for panel in unseen[:count]}
    return {**layout, "panels": [panel for panel in layout["panels"] if panel_key(panel) not in dropped]}


def _held(layout: dict, items: dict[str, Item], keys: list[str]) -> list[dict]:
    """`keys` as panels in that order, then the pinned ones that are not among them."""
    stored = {panel_key(panel): panel for panel in layout["panels"]}
    first = [stored.get(key) or {"kind": items[key].kind, "ref": items[key].ref} for key in keys]
    return [*first, *(panel for key, panel in stored.items() if key not in keys)]


def _seeds(layout: dict, config: dict, items: dict[str, Item], origins: set[str]) -> list[dict]:
    """The open items of `origins` as panels, the most recent first, in the free seats. The seat of an ended run is
    free. The ones the origin that was already on fills are not: a chat on the screen never yields to one that
    arrives."""
    kept = {origin: since for origin, since in config["origins"].items() if origin not in origins}
    pinned, automatic = _members({**layout, "auto_config": {**config, "origins": kept}}, items)
    seated = _seated(pinned, automatic)
    kinds = [panel["kind"] for panel in layout["panels"] if _ended_at(panel, items) is None]
    kinds += [item.kind for item in automatic if item.key in seated and item.ended_at is None]
    left_out = _left_out(layout)
    candidates = [
        item for item in items.values()
        if item.is_open and item.origin in origins and item.key not in left_out and _in_workspaces(item, config)
    ]
    seeds = []
    for item in sorted(candidates, key=_creation, reverse=True):
        if _fits(kinds, item.kind):
            kinds.append(item.kind)
            seeds.append({"kind": item.kind, "ref": item.ref})
    return seeds


def _ended_at(panel: dict, items: dict[str, Item]) -> float | None:
    item = items.get(panel_key(panel))
    return item.ended_at if item else None


def _members(layout: dict, items: dict[str, Item]) -> tuple[list[Item], list[Item]]:
    """The pinned items in their stored order and the automatic ones in the order they were created. A pinned
    conversation that no longer exists is left out; a run is history and stays."""
    pinned = []
    for panel in layout["panels"]:
        key = panel_key(panel)
        item = items.get(key)
        if item is not None:
            pinned.append(replace(item, kind=panel["kind"]))
        elif "run_id" in panel["ref"]:
            pinned.append(Item(key, panel["kind"], panel["ref"], created_at=0.0))
    config = layout["auto_config"]
    if not config:
        return pinned, []
    left_out = _left_out(layout)
    automatic = [
        item for item in items.values()
        if item.origin in config["origins"] and item.created_at >= config["origins"][item.origin]
        and item.key not in left_out and _in_workspaces(item, config)
    ]
    return pinned, sorted(automatic, key=_creation)


def _left_out(layout: dict) -> set[str]:
    """What never enters by itself: the removed, and the pinned, which are already in."""
    return {*layout["removed_keys"], *(panel_key(panel) for panel in layout["panels"])}


def _seated(pinned: list[Item], automatic: list[Item]) -> set[str]:
    """Who has a seat. Seats are given in the order nobody should lose them: the pinned, the automatic ones from the
    oldest, and last the ended runs, pinned or not, from the newest ended. So a full grid loses its oldest ended run
    first, then the newest arrival waits, and whoever is on the screen never yields to a newer one."""
    everyone = [*pinned, *automatic]
    ended = sorted((i for i in everyone if i.ended_at is not None), key=lambda i: (i.ended_at, i.key), reverse=True)
    seated, kinds = set(), []
    for item in [*(i for i in everyone if i.ended_at is None), *ended]:
        if _fits(kinds, item.kind):
            kinds.append(item.kind)
            seated.add(item.key)
    return seated


def _fits(kinds: list[str], kind: str) -> bool:
    return len(kinds) < MAX_LAYOUT_PANELS and (kind != "terminal" or kinds.count("terminal") < MAX_TERMINAL_PANELS)


def _in_workspaces(item: Item, config: dict) -> bool:
    keys = config["workspace_keys"]
    return item.origin != "projects" or keys is None or item.workspace_key in keys


def _creation(item: Item) -> tuple[float, str]:
    return item.created_at, item.key
