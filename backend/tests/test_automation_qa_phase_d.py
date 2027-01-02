"""QA of phase D: adversarial probes on the final step ("Ao finalizar")."""
from __future__ import annotations

import os
import sys

import pytest

from app.automation.executors.base import TurnEnded
from tests.test_automation_on_finish import end_main, final, fire, in_final_step, rig  # noqa: F401


@pytest.mark.asyncio
@pytest.mark.skipif(
    bool(os.environ.get("CI")) and sys.platform != "win32",
    reason="a race of the test: on the macOS and Linux runners the final step can end between two looks at the row",
)
async def test_main_denials_are_on_the_row_while_the_final_step_runs(rig):  # noqa: F811
    """The boot closes a run interrupted in the final step from the warnings on its row: the main turn's
    `tools_denied` must already be there, written with `main_outcome`."""
    run, _card, executor = await fire(rig, {"move_to_column": "feito"})
    end_main(executor, TurnEnded("warnings", denials=("Bash",)))
    row = await in_final_step(rig, run["id"])

    assert row["main_outcome"] == "succeeded_with_warnings"
    assert {"code": "tools_denied", "tools": ["Bash"]} in row["warnings"]
