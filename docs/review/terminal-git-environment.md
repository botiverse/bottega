# Terminal Git environment specification

Status: implemented (`core/src/exec.ts`, `core/src/app.ts`, `core/src/record.ts`, `apps/terminal/index.ts`).

Baseline: `7798d5a981ea8914508bd13c6efe9a80c8e19251`.

## Purpose

Ensure that ambient Git repository variables do not redirect child commands or
trace metadata away from their intended working directory, using one shared
sanitization boundary.

## Implemented behavior

`childEnv(...args: [] | [account, from?])` in `core/src/exec.ts` is the single
environment sanitization path exported through `@bottega/core/app.ts`:

- Strips harness secrets (`/^BOTTEGA_KEY_|_API_KEY$/`) and all eight Git
  locating variables (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`,
  `GIT_COMMON_DIR`, `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES`,
  `GIT_NAMESPACE`, `GIT_PREFIX`).
- Applies `asAccount` using `runAs()` when called with zero arguments, or the
  explicit `account` argument when supplied.
- `apps/terminal/index.ts` re-exports and delegates directly to core's
  `childEnv`, eliminating duplicate secret and Git filtering.
- `harnessCommit()` in `core/src/record.ts` passes `env: childEnv()` so an
  inherited `GIT_DIR` cannot record an unrelated repository's commit in
  `meta.json`.

## Required behavior

1. A terminal command MUST NOT inherit repository locating variables from the
   Bottega process environment.
2. The filtered set MUST cover every name in `GIT_LOCATING` from
   `core/src/exec.ts`.
3. The terminal MUST keep its existing secret filtering and account switching.
4. Ordinary unrelated environment variables MUST retain their current behavior.
5. A command that explicitly sets a Git variable in its own shell command MAY
   use it. Filtering inherited state MUST NOT prohibit an explicit command such
   as `GIT_DIR=/tmp/other/.git git status`.
6. Generic exec, terminal, and trace recording (`harnessCommit` in
   `core/src/record.ts`) MUST share the single `childEnv` implementation in
   `core/src/exec.ts` so secret, Git-location, and account filters cannot drift.

## Verification

### Reproduce on the baseline

Add a temporary test beside `apps/terminal/terminal.test.ts` using its
`fixture`, `sh`, and `lastTerminal` helpers.

1. Create temporary repositories A and B with `git init`.
2. Create the terminal workspace with B as `workdir`.
3. Set `process.env.GIT_DIR` to A's `.git` directory.
4. Run `sh` with `git rev-parse --absolute-git-dir` and a 10 second timeout.
5. Restore `process.env.GIT_DIR` in `finally`.
6. Read the last terminal window.

The baseline output names A's `.git` directory. The test for required behavior
fails on the baseline.

### Acceptance tests

- With inherited `GIT_DIR` pointing at A and `workdir` set to B,
  `git rev-parse --absolute-git-dir` resolves B's `.git` directory.
- Repeat the test for each name in `GIT_LOCATING`. Assert that `childEnv` omits
  the variable when no account override is active.
- Assert that `PATH`, `HOME`, and one unrelated variable survive when no account
  override changes them.
- Assert that `OPENROUTER_API_KEY` and `BOTTEGA_KEY_SLACK_TOKEN` remain absent.
- Assert that an explicit `GIT_DIR=...` assignment inside the shell command can
  still select A intentionally.
- Assert that `traceMeta` records the harness repository commit even when
  `GIT_DIR` points at another repository.
- Run `pnpm --filter @bottega/core test`, `pnpm --filter @bottega/app-terminal test`, and `pnpm -r check`.

## Non-goals

- A filesystem or shell sandbox.
- Filtering every Git configuration or credential variable.
- Changing the documented ability to run arbitrary shell commands.
- Preventing a command from explicitly selecting another repository.

## Review evidence

A reviewer MUST cite the terminal environment construction, the spawn call, and
the generic exec filter. A runtime confirmation MUST use temporary repositories
and MUST NOT run against the Bottega checkout.
