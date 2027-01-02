"""The real wiring of the card event dispatcher in `main.py` (carry-over of the phase B review): the listener sits on the
app's own `card_store`, the dispatcher's task lives while the app serves, it starts after the runner's reconciliation
and it stops before the runner. Nothing here is assembled by hand: the app boots as in production (`make_client`)."""
from __future__ import annotations

import asyncio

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
            "start_after_boot": runner.start_after_boot,
            "dispatcher.shutdown": dispatcher.shutdown, "runner.shutdown": runner.shutdown,
        }

        async def reconcile_on_boot():
            calls.append("reconcile")
            return await original["reconcile"]()

        async def start_after_boot():
            assert runner._pump_task is None  # no run opens before the dispatcher listens
            calls.append("start_after_boot")
            await original["start_after_boot"]()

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
        runner.start_after_boot = start_after_boot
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
    """The owed moves and the pump come last: an event that comes before the dispatcher listens is dropped."""
    _client, main_mod, calls = booted

    assert calls == ["reconcile", "dispatcher.start", "start_after_boot"]
    assert main_mod.automation_runner._pump_task is not None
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


# -- phase 3: the time triggers in the lifespan (decision T12, CA07) --------------------------------------------------


def _tree(tmp_path):
    root = tmp_path / "root"
    root.mkdir()
    make_tree(root)
    return root


def test_the_time_triggers_share_the_clock_and_the_card_listener_wakes_the_runner(booted):
    _client, main_mod, _calls = booted

    assert main_mod.automation_runner.time_triggers is main_mod.time_triggers
    assert main_mod.time_triggers._clock is main_mod.automation_clock
    assert main_mod._wake_scheduler_on_card_change in main_mod.card_store._listeners
    original = main_mod.automation_clock.wall
    main_mod.automation_clock.wall = lambda: 2_000_000_000.0
    try:
        assert main_mod.time_triggers._clock.now() == 2_000_000_000.0
    finally:
        main_mod.automation_clock.wall = original


def test_lifespan_configures_zone_before_reconcile(tmp_path):
    order = []

    def before_boot(main_mod):
        clock, runner = main_mod.automation_clock, main_mod.automation_runner
        configure, reconcile, run_pass = clock.configure, runner.reconcile_on_boot, main_mod.time_triggers.run_pass

        def spy_configure(name, *, strict=True):
            order.append(("configure", strict))
            return configure(name, strict=strict)

        async def spy_reconcile():
            order.append("reconcile")
            return await reconcile()

        async def spy_run_pass(now):
            order.append("pass")
            return await run_pass(now)

        clock.configure = spy_configure
        runner.reconcile_on_boot = spy_reconcile
        main_mod.time_triggers.run_pass = spy_run_pass

    with make_client(tmp_path, root=_tree(tmp_path), before_boot=before_boot):
        pass

    assert order[:2] == [("configure", False), "reconcile"]
    assert "pass" not in order[:2]


def test_boot_prints_zone_line_after_db_line(tmp_path, capsys):
    with make_client(tmp_path, root=_tree(tmp_path)):
        pass

    lines = [line for line in capsys.readouterr().out.splitlines() if line.startswith("==> ")]
    db = next(i for i, line in enumerate(lines) if line.startswith("==> Automações: banco"))
    zone = next(i for i, line in enumerate(lines) if line.startswith("==> Automações: fuso"))
    ready = next(i for i, line in enumerate(lines) if line.startswith("==> Backend pronto"))
    assert db < zone < ready
    assert lines[zone].endswith("0 agendadas; 0 com problema")


def test_invalid_stored_zone_does_not_break_boot(tmp_path, capsys):
    from app.automation.store import AutomationStore

    async def store_a_broken_zone():
        store = AutomationStore(db_path=str(tmp_path / "sessions.db"))
        await store.initialize()
        await store.put_setting("timezone", "Mars/Olympus_Mons")
        await store.close()

    asyncio.run(store_a_broken_zone())

    with make_client(tmp_path, root=_tree(tmp_path)) as (client, main_mod):
        state = main_mod.automation_clock.zone()
        info = client.get("/api/automations/schedule-info")

    assert (state.status, state.name, state.source) == ("unknown_zone", "Mars/Olympus_Mons", "configured")
    assert info.status_code == 200
    out = capsys.readouterr().out
    assert "==> Automações: fuso Mars/Olympus_Mons (configurado); aviso: fuso desconhecido" in out
    assert "==> Backend pronto" in out


def test_scheduler_stops_with_runner_shutdown(tmp_path):
    passes = []

    def before_boot(main_mod):
        run_pass = main_mod.time_triggers.run_pass

        async def spy_run_pass(now):
            passes.append(now)
            return await run_pass(now)

        main_mod.time_triggers.run_pass = spy_run_pass

    with make_client(tmp_path, root=_tree(tmp_path), before_boot=before_boot) as (_client, main_mod):
        runner = main_mod.automation_runner
        assert runner._pump_task is not None and not runner._pump_task.done()

    seen = len(passes)
    assert runner._pump_task is None and runner._stopping
    asyncio.run(runner._run_time_pass())  # what the pump would do on a late wake-up: nothing once stopping
    assert len(passes) == seen


def test_the_registry_has_one_executor_per_kind_and_the_agy_uses_the_shared_pty_host(booted):
    """Lot 3.5 (F5, ADR-AUT-35): the agy is registered like codex and the terminal, on the same PTY host, and an agent of
    `ia` gemini, antigravity or agy finds it (C23.1)."""
    from app.automation.executors.pty import AgyProfile, PtyExecutor

    _client, main_mod, _calls = booted
    registry = main_mod.automation_registry

    assert sorted(registry.kinds()) == ["claude", "codex", "gemini", "terminal"]
    agy = registry.get("gemini")
    assert isinstance(agy, PtyExecutor) and isinstance(agy.profile, AgyProfile)
    assert agy._host is main_mod.automation_pty_host and agy._host is registry.get("terminal")._host
    assert all(registry.get(ia) is agy for ia in ("antigravity", "agy", "Antigravity"))


def test_the_chat_retention_runs_after_the_reconciliation_and_stops_first(tmp_path, capsys):
    """Card 415: the boot pass of the retention is awaited after the runner's reconciliation (the chats of the
    interrupted runs already ended) and before "Backend pronto"; its periodic task lives while the app serves and stops
    before the dispatcher and the runner. An empty database prints only the summary line, in dry-run."""
    order = []

    def before_boot(main_mod):
        runner, retention, dispatcher = main_mod.automation_runner, main_mod.chat_retention, main_mod.trigger_dispatcher
        reconcile, boot_pass = runner.reconcile_on_boot, retention.run_boot_pass
        retention_shutdown, dispatcher_shutdown = retention.shutdown, dispatcher.shutdown

        async def spy_reconcile():
            order.append("reconcile")
            return await reconcile()

        async def spy_boot_pass():
            order.append("retention.boot_pass")
            return await boot_pass()

        async def spy_retention_shutdown():
            order.append("retention.shutdown")
            await retention_shutdown()

        async def spy_dispatcher_shutdown():
            order.append("dispatcher.shutdown")
            await dispatcher_shutdown()

        runner.reconcile_on_boot = spy_reconcile
        retention.run_boot_pass = spy_boot_pass
        retention.shutdown = spy_retention_shutdown
        dispatcher.shutdown = spy_dispatcher_shutdown

    no_switch = {"CHAT_RETENTION_DRY_RUN_ONLY": ""}  # whatever the developer's shell carries
    with make_client(tmp_path, root=_tree(tmp_path), before_boot=before_boot, env_extra=no_switch) as (_client, main_mod):
        task = main_mod.chat_retention._task
        assert task is not None and not task.done()
        assert main_mod.chat_retention.armed is True

    assert order == ["reconcile", "retention.boot_pass", "retention.shutdown", "dispatcher.shutdown"]
    assert main_mod.chat_retention._task is None
    lines = [line for line in capsys.readouterr().out.splitlines() if line.startswith("==> ")]
    retention_lines = [i for i, line in enumerate(lines) if "Retenção de chats de automação" in line]
    ready = next(i for i, line in enumerate(lines) if line.startswith("==> Backend pronto"))
    assert len(retention_lines) == 1 and retention_lines[0] < ready
    assert "modo=dry-run ocultados=0 candidatos=0 apagados=0" in lines[retention_lines[0]]
    assert not any("seria apagado" in line for line in lines)


def test_the_switch_keeps_the_chat_retention_in_dry_run(tmp_path):
    with make_client(tmp_path, root=_tree(tmp_path), env_extra={"CHAT_RETENTION_DRY_RUN_ONLY": "1"}) as (_c, main_mod):
        assert main_mod.chat_retention.armed is False
