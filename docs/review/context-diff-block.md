# Context delta diff specification

Status: implemented (`core/src/context.ts`).

## Purpose

Keep `diffBlock` window-delta folding fast, memory-bounded, and free of 16-bit
counter overflow across append-only, localized-edit, and adversarial window
updates.

## Problem

Under the default `snapshot` context strategy, `renderDelta` calls `diffBlock`
on every changed window at every step. Previously, `diffBlock` allocated a full
`(n + 1) × (m + 1)` `Uint16Array` over the entire old and new line lists without
trimming unchanged edges:

- Append-only windows (`terminal`, `chat`, `journal`, `notes`) paid O(n · m)
  time and memory on every step just to fold an unchanged prefix.
- A 2,000-line window allocated ~8 MB per step and spent ~17 ms computing a
  trivial prefix match; larger buffers scaled quadratically and risked silent
  `Uint16Array` wraparound past 65,535 lines.
- Naively trimming every common suffix changes the old traceback for duplicate
  lines. It can select different occurrences and lose a fold that the full-DP
  implementation produced.

## Required behavior

1. When the pruned DP fits the cell cap, output MUST equal the previous full-DP
   implementation, including duplicate-line fold placement and compression.
2. `diffBlock` MUST trim matching leading lines in O(n + m). It MUST trim a
   trailing line only when that line key is globally unique in both inputs, so
   the old traceback is forced to take it last.
3. Within the remaining changed middle slice, lines absent from the opposite
   side MUST be pruned before table allocation; this is lossless because an
   unmatched line cannot enter any common subsequence.
4. The middle-slice DP table MUST use `Uint32Array` (eliminating 16-bit
   overflow) and MUST NOT exceed `DIFF_BLOCK_MAX_CELLS` (`2_000_000` cells,
   ~8 MB).
5. When the pruned shared middle slice exceeds `DIFF_BLOCK_MAX_CELLS`,
   `diffBlock` MUST still fold the safe prefix and suffix and emit the middle
   lines literally rather than allocating unbounded memory.
6. Output format MUST remain unchanged: runs of two or more kept lines fold into
   `  ⋮ <N> line(s) as last shown`, and the original block is returned when
   folding saves no lines.

## Verification

Unit tests in `core/src/context.test.ts` cover append-only prefix folding,
prefix+suffix folding around middle edits, interior multi-run folding with
literal singletons, duplicate-line traceback stability, disjoint replacements,
and prefix/suffix preservation past `DIFF_BLOCK_MAX_CELLS`.

A public `diffBlock` probe compared 137,496 pairs against the previous full-DP
implementation with zero output mismatches. It also passed a 70,000-line append
and the cell-cap fallback.

Measured nine-sample median latency on 2,000-line windows after the duplicate
line fix (Node v26.0.0):

| Workload | Before | After |
| --- | --- | --- |
| Append 2 lines | 17.92 ms | 1.94 ms |
| 3-line middle edit | 17.53 ms | 1.94 ms |
| Disjoint full replacement | 17.76 ms | 2.07 ms |

## Non-goals

- Changing the folding marker syntax or minimum fold length (`run >= 2`).
- Reconstructing an approximate interior LCS past `DIFF_BLOCK_MAX_CELLS`.
