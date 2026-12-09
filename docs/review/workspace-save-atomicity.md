# Workspace save atomicity specification

Status: implemented (`core/src/workspace.ts`, `bottega/desktop/main/workspaces.js`).

Baseline: `7798d5a981ea8914508bd13c6efe9a80c8e19251`.

## Purpose

Ensure that a failed or interrupted workspace save cannot expose a partially
written `workspace.json`, without breaking desktop rail ordering for never-run
sessions.

## Implemented behavior

- `Workspace.save` serializes `this.data` before touching disk, writes a
  per-attempt sibling temporary file in the session directory, replaces
  `workspace.json` via `renameSync`, and removes the temporary file if either
  step fails before rethrowing.
- `activeAt` in `bottega/desktop/main/workspaces.js` reads the session
  directory's `birthtimeMs` (falling back to `workspace.json`'s mtime when a
  filesystem reports `0`) so atomic inode replacement does not move never-run
  chats; `frames.jsonl` remains the activity timestamp once a step runs.
- `bottega/desktop/test/workspaces.test.mjs` tolerates filesystems reporting
  `birthtimeMs === 0` while still verifying `frames.jsonl` ordering.

## Required behavior

1. A successful `save()` MUST make the complete new `WorkspaceData` visible to
   a subsequent `Workspace.open`.
2. A failed `save()` MUST leave either the complete previous state or the
   complete new state visible at `workspace.json`.
3. A reader MUST NEVER observe a partially written JSON document at the target
   path as a result of a save.
4. The replacement file and target MUST reside in the same directory before an
   atomic rename.
5. Serialization MUST finish before the implementation replaces the target.
6. A failure MUST propagate to the caller. The implementation MUST NOT report
   success after an incomplete save.
7. Existing workspace data, including windows, app state, context records, and
   inbox offsets, MUST survive the round trip without shape changes.

## Verification

### Confirm the baseline risk

1. Inspect `Workspace.save` and verify that its target is `workspace.json`
   itself rather than a temporary file.
2. Inspect `Workspace.open` and verify that invalid JSON escapes as a parse
   error.
3. Compare this path with `shared()` without treating the shared lock as part of
   this specification.

A reviewer MAY additionally use crash injection in a disposable temporary
session. The reviewer MUST NOT run that experiment against a real Bottega home.

### Acceptance tests

Use a temporary store and deterministic failure injection at the persistence
write boundary.

1. Create a workspace, save state A, and reopen it successfully.
2. Change the workspace to state B.
3. Inject a failure after replacement data has been serialized but before the
   atomic replacement completes.
4. Assert that `save()` reports the failure.
5. Open the workspace and assert that it contains complete state A or complete
   state B. Reject invalid JSON and mixed state.
6. Remove the failure injection, save state B again, and assert that reopening
   returns B.
7. Repeat a successful save with nonempty window state, a context record, and
   inbox offsets. Compare the reopened data with the in-memory data.

Do not simulate this contract by truncating `workspace.json` directly. That
would test recovery from existing corruption, which is outside this scope.

Run `pnpm --filter @bottega/core test` and `pnpm -r check`.

## Non-goals

- Concurrent writers updating one session.
- Lock-free multi-process conflict resolution.
- Recovery from a file already corrupted before the process started.
- Power-loss durability guarantees or a specific `fsync` policy.
- Atomicity for `frames.jsonl`, `inbox.jsonl`, `usage.jsonl`, or traces.
- A backup retention policy.

## Review evidence

A reviewer MUST separate atomic visibility from durability and concurrency.
Evidence for one does not establish the others. A valid fix can use a temporary
file and atomic rename without adding a workspace lock.
