# Directory listing and dangling link specification

Status: implemented (`apps/files/index.ts`).

Baseline: `7798d5a981ea8914508bd13c6efe9a80c8e19251`.

## Purpose

Allow `ls` to list a directory containing dangling links, link loops, or
unreadable entries without aborting the listing.

## Implemented behavior

`showDir` in `apps/files/index.ts` calls `statSync` first so valid directory
and file symlinks retain their existing presentation. On failure it probes with
`lstatSync`: entries that vanished concurrently (`ENOENT` on both calls) are
omitted, while dangling links, `ELOOP` cycles, and non-disappearance metadata
errors render as non-directory entries with `meta: "?"`. `walkFiles` (`glob`
and `grep`) retains its `lstatSync` no-follow behavior. Tests in
`apps/files/files.test.ts` cover all four failure paths (dangling link,
`ELOOP`, `EACCES`, and vanished `ENOENT`).

## Required behavior

1. A dangling symbolic link MUST NOT prevent `ls` from listing its parent
   directory.
2. The listing MUST include the dangling link's name.
3. Other readable entries MUST still appear and retain their ordering rules.
4. A valid symbolic link to a directory MUST retain its current directory
   presentation.
5. A valid symbolic link to a regular file MUST retain its current file
   presentation.
6. An entry whose metadata cannot be read for another reason SHOULD appear with
   a non-directory, unknown-size representation rather than abort the listing.
7. Recursive `glob` and `grep` MUST retain their current no-follow behavior.

## Verification

### Reproduce on the baseline

Add a test to `apps/files/files.test.ts` using its `fixture`, `call`, and `shown`
helpers.

1. Create an isolated temporary directory with one regular file named
   `notes.md`.
2. Create `broken-link` with `symlinkSync("missing-target", path)`.
3. Call `ls` on the directory.
4. Assert that the baseline note starts with `ls failed:` and mentions
   `broken-link`.

The permanent regression test MUST assert the required listing instead.

### Acceptance tests

- A directory with `notes.md` and `broken-link` returns a successful `ls` note.
- The rendered files window contains both names.
- A link to a real directory still has the existing directory suffix.
- A link to a real file still has the existing file metadata behavior.
- Sorting remains directories first and then locale-aware name order.
- `glob` and `grep` do not follow either valid or dangling links.
- Run `pnpm --filter @bottega/app-files test` and `pnpm -r check`.

## Non-goals

- Following links during recursive search.
- Resolving the dangling target or creating it.
- A new symbolic link display syntax.
- Changes to `BOTTEGA_CLOSED` authorization.
- Handling directory mutation between `readdirSync` and entry inspection beyond
  the per-entry failure behavior stated above.

## Review evidence

A reviewer MUST distinguish `statSync` from `lstatSync` and MUST verify the
public `ls` action. Testing only a standalone helper does not establish that the
rendered files window preserves the other entries.
