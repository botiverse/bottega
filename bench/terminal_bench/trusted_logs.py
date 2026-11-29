"""Harbor's verifier, with `/logs` made sticky before the tests run.

Terminal-Bench 4.x grades many tasks with rewardkit's sandboxed runner, which refuses to start
unless every parent of `/logs/verifier` and `/tests` is root-owned and not writable by others —
or sticky, like `/tmp`. Harbor 0.25–0.27 hands the verifier a `/logs` it has `chmod 777`ed
while uploading the agent's artifacts, so the runner dies before it writes a reward and the
trial is recorded as `RewardFileNotFoundError` (harbor-framework/harbor#4469, fix proposed in
#4510, open on 2026-11-30). On 11-30 that took five of the first eighteen 4.1 trials, both
arms alike, with the agent's work sitting in the artifacts ungraded.

`chmod +t /logs` is the change #4510 makes: a 777 parent becomes 1777, which is what the runner
accepts, and nothing the agent or the tests can see changes otherwise. Used through
`harbor run --verifier trusted_logs:TrustedLogsVerifier` (bench.py adds it) and
`harbor trial regrade --verifier …` for trials graded before it.

A verifier given by import path does not receive `skip_tests_upload` (Harbor's factory passes
it only to the built-in class), so it is worked out here the way the trial works it out: a
separate verifier whose image bundles the tests skips the upload.
"""

from __future__ import annotations

from typing import Any

from harbor.models.task.config import TaskOS
from harbor.models.task.verifier_mode import (
    VerifierEnvironmentMode,
    resolve_step_verifier_mode,
    resolve_task_verifier_mode,
    resolve_verifier_environment_definition,
)
from harbor.models.verifier.result import VerifierResult
from harbor.verifier.verifier import Verifier


class TrustedLogsVerifier(Verifier):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        config = self.task.config
        step = next((s for s in config.steps or [] if s.name == self.step_name), None)
        mode = resolve_step_verifier_mode(config, step) if step else resolve_task_verifier_mode(config)
        if mode == VerifierEnvironmentMode.SEPARATE:
            definition = resolve_verifier_environment_definition(config, self.task.paths, step)
            self._skip_tests_upload = bool(definition and definition.bundled_tests)

    async def verify(self) -> VerifierResult:
        if self.environment.os != TaskOS.WINDOWS:
            await self.environment.exec(command="if [ -d /logs ]; then chmod +t /logs; fi", user="root")
        return await super().verify()
