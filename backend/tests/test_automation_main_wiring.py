"""The real wiring of the card event dispatcher in `main.py` (carry-over of the phase B review): the listener sits on the
app's own `card_store`, the dispatcher's task lives while the app serves, it starts after the runner's reconciliation
and it stops before the runner. Nothing here is assembled by hand: the app boots as in production (`make_client`)."""
from __future__ import annotations

import pytest

from registry_helpers import make_client, make_tree

PROJECT = "Pessoal/tn-sandbox"


@pytest.fixture
def booted(tmp_path):
    root = tmp_path / "root"
    root.mkdir()
    make_tree(root)
    calls = []

    def before_boot(main_mod):
        """Record the order of the life cycle calls of the real objects, keeping what each one does."""
        runner, dispatcher = main_mod.automation_runner, main_mod.trigger_dispatcher
        original = {
            "reconcile": runner.reconcile_on_boot, "dispatcher.start": dispatcher.start,
            "dispatcher.shutdown": dispatcher.shutdown, "runner.shutdown": runner.shutdown,
        }

        async def reconcile_on_boot():
            calls.append("reconcile")
            return await original["reconcile"]()

        def start():
            calls.append("dispatcher.start")
            original["dispatcher.start"]()

        async def dispatcher_shutdown():
            calls.append("dispatcher.shutdown")
            await original["dispatcher.shutdown"]()

        async def runner_shutdown():
            calls.append("runner.shutdown")
            await original["runner.shutdown"]()

        runner.reconcile_on_boot = reconcile_on_boot
        dispatcher.start = start
        dispatcher.shutdown = dispatcher_shutdown
        runner.shutdown = runner_shutdown

    with make_client(tmp_path, root=root, before_boot=before_boot) as (client, main_mod):
        yield client, main_mod, calls
    # Leaving the context ran the lifespan's shutdown.
    assert calls[-2:] == ["dispatcher.shutdown", "runner.shutdown"]
    assert main_mod.trigger_dispatcher._task is None


def test_the_listener_of_the_dispatcher_is_on_the_app_card_store(booted):
    _client, main_mod, _calls = booted

    assert main_mod.trigger_dispatcher.on_card_change in main_mod.card_store._listeners


def test_the_dispatcher_starts_after_the_reconciliation_and_runs_while_the_app_serves(booted):
    _client, main_mod, calls = booted

    assert calls == ["reconcile", "dispatcher.start"]
    task = main_mod.trigger_dispatcher._task
    assert task is not None and not task.done() and task.get_name() == "automation-triggers"


def test_wall_swap_reaches_every_component(booted):
    """ADR-AUT-27 (T1): every automation component reads the one clock of `main`. Swapping its `wall` (what the
    live proof does before the app starts) moves the time of all of them; a component that kept `time.time` fails."""
    _client, main_mod, _calls = booted
    clock = main_mod.automation_clock
    components = {
        "store": main_mod.automation_store, "runner": main_mod.automation_runner,
        "dispatcher": main_mod.trigger_dispatcher, "service": main_mod.automation_service,
    }
    original = clock.wall
    clock.wall = lambda: 2_000_000_000.0
    try:
        expected_local = clock.local(2_000_000_000.0)
        for name, component in components.items():
            assert component._clock() == 2_000_000_000.0, name
            if name != "store":
                assert component._now_local() == expected_local, name
    finally:
        clock.wall = original


def test_a_card_written_through_the_api_reaches_the_dispatcher(booted):
    client, main_mod, _calls = booted
    seen = []
    dispatcher = main_mod.trigger_dispatcher
    handle = dispatcher._handle

    async def spy(change):
        seen.append((change.kind, change.card_id))
        await handle(change)

    dispatcher._handle = spy
    response = client.post("/api/cards", json={"titulo": "Card", "projeto_id": PROJECT, "status": "a_fazer"})
    card_id = response.json()["id"]
    moved = client.post(f"/api/cards/{card_id}/move", json={"status": "em_revisao"})
    client.portal.call(dispatcher.drain_for_tests)

    assert response.status_code == 201 and moved.status_code == 200
    assert ("created", card_id) in seen and ("moved", card_id) in seen
