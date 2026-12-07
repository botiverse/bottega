# Editor write summary specification

Status: implemented (`apps/editor/index.ts`).

Baseline: `7798d5a981ea8914508bd13c6efe9a80c8e19251`.

## Purpose

Make the `write` result describe whether the file changed, account for line
order and multiplicity, and stay fast with linear auxiliary memory even on
large whole-file rewrites.

## Implemented behavior

`writeFile` compares `before === content` directly before reporting
`(unchanged)`. For changed files, `lineChanges` computes `added` and `removed`:

1. Trims identical leading and trailing lines in O(n + m).
2. Prunes lines absent from the opposite side (lossless: unmatched lines cannot
   enter any common subsequence) and interns shared lines to dense `Int32Array`
   IDs, making disjoint whole-file rewrites O(n + m).
3. Runs linear-space forward Myers edit distance (`myersDistance`, one
   `Int32Array(2 * limit + 1)` with no stored frontiers) up to
   `MAX_EXACT_DIFF = 4096` shared-line edits, yielding exact LCS counts for
   every realistic source edit.
4. Past `MAX_EXACT_DIFF`, falls back to the O(n + m) multiset overlap capped by
   Myers' proven lower bound `D >= MAX_EXACT_DIFF + 1`, so huge adversarial
   permutations finish in tens of milliseconds and never report zero change.

Measured end-to-end `writeFile` latency (Node v24.21.0, including disk I/O):
20,000-line disjoint reindent in `10.02 ms` (`+20000 −20000`, vs `2,407.8 ms`
for the prior quadratic DP); 50,000-line file with 25 scattered edits in
`27.51 ms` (`+25 −25`); 20,000-line full reversal in `68.11 ms`
(`+2049 −2049`).

## Required behavior

1. The result MUST contain `(unchanged)` only when the new content string equals
   the old content string exactly.
2. Any successful write that changes the content MUST NOT report `(unchanged)`.
3. Added and removed line counts MUST account for duplicate lines.
4. Added and removed line counts MUST account for line order.
5. Removing one duplicate from `a\na\nb` to produce `a\nb` MUST report zero
   additions and one removal.
6. Replacing `a\nb` with `b\na` MUST report one addition and one removal.
7. Existing creation, unique-line replacement, and identical rewrite results
   MUST retain their current wording.

## Verification

### Reproduce on the baseline

Extend the existing overwrite test in `apps/standard/ui.test.ts` or add an
adjacent test using the same `fixture` and `act` helpers.

1. Write `a\na\nb` to `duplicates.txt`.
2. Write `a\nb` to the same path.
3. Assert that the second result contains `(unchanged)` on the baseline.
4. Read the file and assert that it contains `a\nb`.

This reproduction records the defect. The permanent regression test MUST use
the required result instead of accepting the baseline result.

### Acceptance tests

Cover these cases through the public `write` action:

| Before | After | Required summary |
| --- | --- | --- |
| `a\na\nb` | `a\nb` | `+0 −1` |
| `a\nb` | `b\na` | `+1 −1` |
| `a\nb` | `a\nb` | `unchanged` |
| `a\nb` | `a\nc` | `+1 −1` |
| absent | `a\nb` | Existing creation wording |

For every changed case, read the file and verify the new content. For the
unchanged case, verify that the result contains `(unchanged)`. Also verify
trailing-newline removal, exact counts on a 5,000-line disjoint rewrite and
scattered edits, and a bounded non-zero result on a 5,000-line reversal past
`MAX_EXACT_DIFF`.

Run `pnpm --filter @bottega/apps test` and `pnpm -r check`.

## Non-goals

- A full patch display.
- A specific diff algorithm.
- Byte-level change counts or encoding detection.
- Changes to `edit` or `replaceLines`.

## Review evidence

A reviewer MUST check both the returned note and the file content. A passing
note assertion without a disk assertion does not verify this contract.
