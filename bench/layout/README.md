# The layout benchmark

How the screen reaches the model — in what order the windows are painted,
and whether the whole screen goes every step or only what changed — measured
on screens already recorded, and then live. Built 2026-09-13, when the
context strategy was taken out of `step.ts` into `core/src/context.ts` and
the incremental one added beside the fresh one.

## What is being decided

Two things, both in core:

- **The paint order** (`paintOrder` in `render.ts`): which window goes
  first. Reuse is prefix-only — a cache hands back the longest byte-identical
  prefix — so the order decides how much of a screen the previous step paid
  for. The renderer paints the volatile windows last and the rest least
  recently changed first.
- **The context strategy** (`context.ts`): `fresh` sends the whole screen as
  the one user message every step, cut where its cache breakpoints go; `incremental`
  sends it whole once, then each step one message with only the windows
  that changed, after the model's own answer and its tools' results, which
  are kept — until the person speaks or what is kept reaches the screen
  budget, when the screen goes whole again and the transcript is dropped.
  Nothing is summarized. `incremental` was the default and `fresh` the
  `fresh-screen` feature when this was measured; both were later replaced as
  the default by a record kept across turns with the screen as its compaction
  (`core/src/context.ts`), and `incremental` is gone.

## The replay

`replay.ts` reads every recorded session — the desktop's under
`~/.bottega/projects`, the Terminal-Bench jobs under `../terminal_bench/jobs`
from the one-command-one-window design on — and re-emits each step's
screen from its frame (`frames.jsonl`: every window's block as the model
read it, when it last changed) under each paint order and each strategy.
Damage is what the frames recorded; the blocks are the recorded text, so a
policy is a permutation of bytes the model actually saw, and the cost of
sending them is computed, not bought. What the replay cannot know is how the
model would have behaved on a different screen; the live runs below are for
that.

Costs are in input-token equivalents, the fixed overhead (system prompt and
tool schemas, about 6,700 tokens, cached alike in every mode) left out:

- *auto cache* — a provider with an automatic prefix cache: the reused
  prefix at 0.1, the rest at 1 (DeepSeek, OpenAI, Gemini).
- *marked cache* — breakpoints as `context.ts` places them: reads at 0.1,
  writes at 1.25, the rest at 1 (Anthropic).

```
node replay.ts                    # the whole corpus
node replay.ts --corpus desktop   # a person attached; `bench` for tasks handed over
node replay.ts --sessions         # one table per session
node replay.ts --ceiling 48000    # the incremental mode at one ceiling
```

### Paint order

37 sessions, 933 steps; the `recorded` row is what the sessions themselves
measured under the renderer's real order, the check that the replay
reproduces it (53% against 55%; the status line differs).

| order | reused | auto cache / step | marked cache / step |
| --- | --- | --- | --- |
| spatial (as opened) | 11% | 7,697 | 8,279 |
| **stable** (volatile last, least recently changed first — the renderer's) | **55%** | **4,354** | **6,304** |
| lru (recency alone, no volatile rule) | 53% | 4,481 | 6,610 |
| rate (least often changed first) | 50% | 4,705 | 6,420 |
| hindsight (what changes next goes last) | 55% | 4,333 | 6,277 |

The renderer's order is where ordering ends. Knowing which window changes
next earns nothing over it (and on the desktop corpus less: 50% against
52%, because reordering on what is coming is itself a change the previous
screen did not have); a frequency rule loses five points; recency without
the volatile rule loses two, mostly in the bench jobs (58% against 66%),
where the terminal ties with the journal and lands in front of it. What
remains of a screen after the prefix — 45% of it — is content that changed,
and no order recovers that.

Rerun 2026-10-24 on the corpus as it then stood (268 sessions, 3,276 steps),
after the replay was made to register the turn window — without it the turn
window, which changes every step, was sorted as an ordinary one — and to
skip apps it does not know, which it had stopped being able to read:

| order | reused | auto cache / step | marked cache / step |
| --- | --- | --- | --- |
| recorded | 57% | 3,112 | — |
| spatial | 10% | 5,717 | 6,214 |
| **stable** | **60%** | **2,891** | **3,537** |
| lru | 51% | 3,413 | 6,007 |
| rate | 55% | 3,151 | 5,454 |
| hindsight | 60% | 2,912 | 5,202 |

The marked column places breakpoints as `context.ts` has since the same day:
read at the deepest entry an earlier screen wrote that this one still
agrees with, write where the tail (the windows that paint last) begins.
Under the sticky marks before it, `stable` cost 4,348; the other orders
cost more now because their tail is not where the volatile windows are.
The ranking stands. On that night's Terminal-Bench runs alone (224
sessions), the same screens rebuilt in the order those runs used — damage
stamped after painting, so a changed window moved last a screen late —
reproduces their recorded 58% exactly on 2,096 of 2,110 steps; stamping
first, as the renderer has since, gives 61%.

### Context strategy

Same corpus. The ceiling is where the kept transcript makes the screen go
whole again; `screen budget` is what the code does (the `--context`
setting, honoured in either mode), the fixed ceilings show the sensitivity.

| strategy | tokens / request | reused | auto / step | marked / step | repaints |
| --- | --- | --- | --- | --- | --- |
| fresh, stable | 8,584 | 55% | **4,354** | 6,304 | — |
| incremental, ceiling = screen budget | 27,804 | 85% | 6,575 | 7,629 | 196 |
| incremental, ceiling 32,000 | 14,865 | 71% | 5,393 | 6,478 | 162 |
| incremental, ceiling 64,000 | 23,060 | 87% | 5,020 | 5,774 | 74 |
| incremental, ceiling 128,000 | 34,724 | 92% | 5,873 | 6,540 | 51 |
| incremental, journal at paints only, ceiling 64,000 | 21,085 | 93% | **3,530** | **3,925** | 55 |

The incremental context reuses far more and costs more, at every ceiling,
under either cache. The deltas say why: 64% of what they carry is the
journal window, which changes every step because it records every step —
the transcript, written out again next to the transcript. Left out of the
deltas (painted only when the screen goes whole, since then it is the
memory the dropped transcript leaves), the incremental context is the
cheaper one: 19% under an automatic cache, 38% under marked breakpoints,
at a 64,000 ceiling. On the desktop corpus alone (a person attached, 431
steps, screens of 12,500 tokens) the same holds: 6,683 fresh against 5,446
incremental without the journal in the deltas, and 8,949 with it.

## Live

Two live measurements, both with the incremental context as the feature
turns it on (ceiling = screen budget), both on 2026-09-13, both with the
arms interleaved on one provider. Runs are in `../tasks/.runs/ctx-*` and
`../turns/.data/ctx`.

**The task set** (`../tasks`, five tasks with machine checks,
deepseek-v4.1-flash, thinking low, two samples per arm). `lookup` failed in
every arm the same way — the port is never reported — so the pass rate is
the same everywhere; what moved is the bill.

| arm | pass | steps/run | input tokens/step | cache-read share | $/run |
| --- | --- | --- | --- | --- | --- |
| fresh | 8/10 | 5.6 | 5,981 | 23% | 0.0068 |
| incremental, journal in the deltas | 8/10 | 5.2 | 4,115 | 56% | 0.0040 |
| incremental, `--context 32000` | 8/10 | 5.5 | 3,949 | 59% | 0.0040 |
| incremental, journal at paints only (the code as it stands) | 8/10 | 5.3 | 3,278 | 63% | 0.0034 |

The live bill runs the other way from the replay's, and the difference is
the fixed overhead the replay leaves out: on these tasks a screen is 900 to
2,000 tokens against 6,700 of system prompt and tool schemas, and the
provider's cache hit that prefix far more often behind an append-only
transcript (56–63% of input read from cache) than behind a rewritten
screen (23%). DeepSeek's cache is per node and both arms plus the turn
benchmark shared the provider all night, so how much of that is the shape
of the request and how much is routing cannot be told from these runs;
the fresh arm's hits came in two sizes (1,792 and 6,656 tokens) and
neither is where the two arms' prompts diverge.

**The turn benchmark** (`../turns`, 42 scenarios, deepseek-v4.1-flash,
qwen3.8-flash, gemini-3.8-flash, one sample per cell, Fable-judged). The
scripted history is built first; the model's first step is the same whole
screen under both arms, and only what follows differs.

| model | fresh | incremental |
| --- | --- | --- |
| deepseek-v4.1-flash | 79% | 88% |
| gemini-3.8-flash | 74% | 74% |
| qwen3.8-flash | 71% | 60% |
| all (126) | 75% | 74% |

Equal overall, and the per-model differences are inside what 42 runs
resolve (the turn README puts a model's resolution at about fifteen points
at 70 runs). What the failures show, not the rate: under the incremental
context qwen and gemini call `close` more (23 and 11 calls against 14 and
1) and run to the cap more often (8 and 3 runs against 4 and 1) — a model
that can see its own last steps keeps tidying. Model cost per run:
deepseek 0.0022 against 0.0042, gemini 0.0154 against 0.0173, qwen the
same.

## What to do with it

- **Leave the paint order alone.** The renderer's order is at the bound
  ordering can reach on this corpus.
- **Keep the incremental context a feature, and keep the journal out of
  its deltas.** It costs less live on short tasks, where the request is
  mostly overhead the provider's cache serves better behind a transcript;
  offline, on long sessions with big screens, it costs more unless the
  journal stays out of the deltas, and then 19–38% less. It changes
  behaviour for the worse on qwen and not at all on the rest, on one
  sample. Not the default.
- **Where the fresh screen loses is content churn, and the replay names
  it:** the desktop session `0812-2141` (174 steps, 14,000 tokens a step)
  reused 29% under any order, and the incremental context without the
  journal in its deltas would have cost 30% less there. A session whose
  windows change every step is the case for the transcript; a session
  whose windows hold still is the case for the screen. Which a session is
  could be measured as it runs.
- **The replay's cache model is the ideal one.** Live, the same provider
  read 23% from cache where the replay's model would have read 55%.
  Measuring what a provider's cache actually returns for a rewritten
  screen, alone on the provider, is the experiment the bill depends on.
