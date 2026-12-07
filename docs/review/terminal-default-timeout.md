# Terminal default timeout specification

Status: implemented (`apps/terminal/index.ts`, `core/src/exec.ts`).

Baseline: `7798d5a981ea8914508bd13c6efe9a80c8e19251`.

## Purpose

Apply the run deadline cap to both explicit and default terminal timeouts while
keeping routine receipts deterministic for `stall()` loop detection and guarding
Node timer limits.

## Implemented behavior

- `sh` rejects non-positive or non-finite `timeout_seconds` values before
  spawning a shell.
- `seconds = timeout_seconds ?? DEFAULT_TIMEOUT` (`120`) is resolved before
  applying `most = Math.max(60, Math.floor(left / 3))` whenever
  `ws.data.deadline` is set.
- Both `apps/terminal/index.ts` and `core/src/exec.ts` clamp `setTimeout`
  delays to `2_147_483_647` ms so huge explicit timeouts cannot overflow Node's
  32-bit timer and fire in 1 ms.
- The dynamic cap note (`(timeout capped to <most>s: <N> min left in the run)`)
  is appended only when the caller explicitly requested a larger timeout
  (`timeout_seconds !== undefined`) or when a capped omitted-timeout command
  actually timed out (`timedOut === true`, exit `124`). Omitting the ticking
  countdown on fast default commands preserves exact receipt identity for
  `stall()` in `core/src/render.ts`.

## Required behavior

1. The implementation MUST select the explicit timeout or `DEFAULT_TIMEOUT`
   before applying the deadline cap.
2. When a deadline exists, the effective timer MUST satisfy the same cap
   regardless of whether the caller supplied `timeout_seconds`.
3. Non-positive or non-finite explicit timeouts MUST be rejected, and timer
   delays MUST NOT overflow Node's 32-bit signed integer limit.
4. A smaller explicit timeout MUST remain unchanged; behavior without a
   deadline MUST remain unchanged.
5. The result note MUST report the cap when an explicit timeout is reduced or
   when a capped omitted timeout actually terminates the command.
6. Fast omitted-timeout commands that finish before the cap MUST NOT carry a
   time-varying cap suffix that breaks `stall()` repeat detection.

## Verification

### Reproduce on the baseline

Use the existing helpers in `apps/terminal/terminal.test.ts`.

1. Create a workspace and set
   `ws.data.deadline = { at: Date.now() + 90_000, seconds: 90 }`.
2. Wrap `globalThis.setTimeout` to record delays while preserving normal timer
   behavior.
3. Run `sh(ws, "true")` without a timeout argument.
4. Record a 120000 ms delay on the baseline.
5. Run `sh(ws, "true", 120)`.
6. Record a 60000 ms delay on the baseline.
7. Restore `setTimeout` in `finally`.

The test MUST NOT sleep for either timeout.

### Acceptance tests

- With a 90 second deadline, omitted and explicit 120 second timeouts both
  produce an effective 60 second timer.
- With a 90 second deadline, a fast omitted-timeout command omits the ticking
  cap suffix, while an explicit 120 second timeout or an omitted timeout that
  actually expires at 60 seconds appends the cap explanation.
- Repeated identical failing omitted-timeout commands under a 5-minute deadline
  still reach `stall(ws).repeats === 6` and trigger the repeat guard.
- With no deadline, an omitted timeout remains 120 seconds.
- With a deadline and an explicit timeout below the cap, the explicit value is
  preserved.
- Non-positive explicit timeouts are rejected, and huge timeouts clamp their
  Node timer delay to `2_147_483_647` ms.
- The deadline tests clean up their temporary workspaces and restore all global
  state.
- Run `pnpm --filter @bottega/app-terminal test` and `pnpm -r check`.

## Non-goals

- A new run deadline policy.
- Cancellation of an in-flight tool through `AbortSignal`.
- A policy maximum on explicit timeouts beyond clamping Node's 32-bit timer
  limit when no deadline exists.
- Provider inference timeouts.

## Review evidence

A reviewer MUST trace the default from the verb through `runCommand` and MUST
inspect the actual timer or an injected equivalent. Source inspection alone can
confirm the branch condition, but it cannot satisfy the runtime acceptance
test.
