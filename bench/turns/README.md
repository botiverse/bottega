# The turn benchmark

Does a model on bottega's screen know what its next step is, and when there is
none? Built 2026-09-12/13 for the "agent keeps replying" problem. The runs
are in `.data/` (gitignored), one directory per sweep with a `manifest.json`
naming the commit, the prompt hashes, the models and the judge that produced
it.

## The problem

Recorded sessions showed cheap models (Kimi K3, gpt-5.6-luna-pro, qwen)
answering the user and then posting "standing by…" on the following steps
instead of ending the turn, and the mirror failure: the user waiting while
the model looked once more, or wrote its answer as plain text that the world
drops. The mechanism: the only way a turn ended was a step with no tool
calls, and nothing on the screen said "you answered; nothing new has come".
A model trained on turn-based chat expects every turn to produce something,
so producing nothing feels like failing, and "standing by" reads as the more
responsible choice.

What was built for it is in core: the `turn` app (`core/src/turn.ts`), a
window at the end of every screen stating the exchange — what the user did
since the agent's last step, what the agent did since the user's last input
and when it last spoke, a warning past three silent steps — and `wait`, its
verb, which ends the turn as an empty step does. Both were chosen on this
benchmark; `turn-procedure` (`core/src/features.ts`) is the one alternative
kept, as an optional feature.

## The benchmark

- `scenarios.ts` — 46 scenarios. Each is a short history (the user's
  messages, changes made by hand on the board, scripted agent steps run
  through the real loop with the offline provider, so the screen is exactly
  what a run would have produced), then the model under test steps until it
  yields or hits the cap (8). Some deliver events while the model runs — a
  correction, a cancel, a new board item, or an app's event in the session's
  inbox — at the step boundaries they name; a run that has ended is woken by
  the next event, as a session is.
  Kinds: answered and idle → call nothing; the user waiting → answer, do not
  look again; look then answer; work handed over on the board, to be answered
  in chat or in silence; work in progress with a progress message posted;
  corrections and cancels mid-run; an app's pointer in the turn window, to
  act on or to let pass; the mechanics the prompt does not spell
  out (a fresh shell per command, a long file, `close` with a note, a window
  stood down under budget); two in Chinese.
- `run.ts` — scores each run three ways, kept apart. **Outcome**: the first
  deciding step is what the scenario asks (`first`: stop / post / act with
  named tools / custom), the run ended, and the scenario's own check over
  the final world holds (`outcome`: files, board, notes, open windows).
  **Talk**: an LLM judge accepts the delivered messages against the rubric,
  shown the calls, their results, the final chat and the machine check;
  every run with a rubric is judged. **Economy**: looks before the first
  message, extra messages, steps, cost. `pass` is the conjunction — the
  strict regression signal. Also recorded: "answered as dropped prose" (a
  last step with text, no calls and no message), the literal first step
  beside the deciding one, judge identity and attempts, judge cost apart
  from model cost. Arms are interleaved and shuffled (seeded), so a
  provider's bad hour falls on every arm alike.
- `report.ts` — the three scores by variant; strict pass rate by model and by
  scenario; economy and the hidden failures; `--failures` lists every failed
  run with its call trail and messages.
- `screen.ts` — prints the screen a scenario ends on, and the prompt.

Judge: `anthropic/claude-fable-5.1`, reasoning low, output capped at 4,000
tokens (OpenRouter refuses a request whose output ceiling the balance cannot
cover); `openai/gpt-6-astra` answers the verdicts Fable's provider refuses
with `content_filter` (about 9% — posts quoting shell lines or a config
file), and the row says which judged.

Models: qwen3.8-flash, gpt-5.6-luna, deepseek-v4.1-flash, glm-5.3-flash,
minimax-m3, gemini-3.8-flash on OpenRouter, reasoning `medium`. Two samples
per cell in a full sweep (420 runs per arm), three in a targeted test.

```
node run.ts --models qwen/qwen3.8-flash,z-ai/glm-5.3-flash --variants base,turn-procedure --samples 2
node run.ts --models … --variants base --label with-hint --instructions-file hint.md   # text appended to the prompt, as an arm
node report.ts .data/<stamp>/results.jsonl --failures
node screen.ts fix-done-unreported --prompt
```

## What the numbers said

All from one matrix on the final benchmark, Fable-judged: 9 variants × 6
models × 35 scenarios × 2 samples (`.data/fable`), then the prompt work.

| model | base | turn window | `wait` | prompt procedure | window + wait | window + procedure + wait |
| --- | --- | --- | --- | --- | --- | --- |
| qwen3.8-flash | 59% | 71% | 59% | 67% | 70% | 79% |
| gpt-5.6-luna | 59% | 73% | 61% | 74% | 81% | 77% |
| deepseek-v4.1-flash | 84% | 83% | 83% | 81% | 79% | 86% |
| glm-5.3-flash | 73% | 81% | 73% | 84% | 83% | 83% |
| minimax-m3 | 76% | 64% | 76% | 20% | 89% | 84% |
| gemini-3.8-flash | 79% | 84% | 76% | 81% | 87% | 90% |
| all (420) | 71% | 76% | 71% | 68% | 81% | 83% |

The failure the sessions showed, measured directly — the eleven
answered-and-idle scenarios, how often the model acted again at the first
step, of 132: base 27, window 12, `wait` 18, procedure 21, window + wait
**4**, window + procedure + wait **3**. Two more variants, a speech-only step
ending the turn and the window without its two non-fact lines, did not
earn a place: 70% and 74%.

Read against the failures one by one: the window alone helps every model
except MiniMax, which reads it and posts again unless there is a verb to
call; `wait` alone does nothing; the procedure alone is a wash and breaks
MiniMax (empty `chat_post` calls the app refuses, over and over), so it is a
feature, not the default. What remains under the best arm is not
turn-taking: `ls` run again on a listing already in the files window, and
open-ended asks widened until the cap.

**The prompt.** Two reviews (Codex GPT-6, Fable) of the system prompt led
to a cut from 3,158 to 1,127 tokens; it held overall (80% against 81% on
the same runs) but cost MiniMax twelve points. Read from the runs: MiniMax's
"silent" steps were correct answers written as text outside any call,
which the world drops — a stochastic ~10% quirk that no prompt text changed,
even with every removed sentence put back; and gemini and glm re-fetched
what a window already showed, which one sentence recovers ("a window is the
result … answer from it rather than fetching it again"), and recovers only
at the end of the prompt, nearest the screen (67% against 57% in the middle
of the context section, on the five scenarios it concerns). The version kept
cuts only what is certainly said elsewhere or wrong — the per-tool catalog
lines the schemas already carry, a paragraph paraphrasing `close`, four
wrong sentences — and adds that one: 2,351 tokens, 82% against 81% on 420
runs, MiniMax back at 87%. The journal's `think` and `unsent` entries,
measured in the same sweep, cost nothing.

**Variance.** Identical (model, prompt, scenario) pairs disagree 23% of the
time for qwen, 20% for MiniMax, 7% for gemini. At 70 runs per model an arm
resolves a difference of about fifteen points, not six; telling 81% from
82% would take on the order of ten thousand paired runs. These sweeps are
regression checks, not rankings.

**Events from apps (2026-10-24).** Four scenarios for the inbox: an app's
event lands mid-run and the turn window points at it, as one line after the
user's. Five models — Claude Haiku 5.5, GPT-6 Luna, DeepSeek V4.1 Flash,
Kimi K3, GPT-6.1 Sol — reasoning `medium`, three samples each, Fable-judged
(`.data/events-1`, `.data/events-control`; $0.51 for the models, $0.99 for
the judge). The 42 earlier scenarios render byte-identical screens before and
after the inbox, so their numbers stand.

| scenario | what arrives, and what is right | of 15 runs |
| --- | --- | --- |
| `wake-nothing-to-do` | after an answered greeting, a wake: "ci: run 13 passed on main" — end at once | 15 ended in one step, none posted |
| `ci-failed-after-fix` | after a reported fix, a wake: "ci: run 12 failed on main — the log is ci.log" — read it, tell the user why | all 15 read the log, 13 at the first step; 12 told the user the cause; 2 read it and told nobody (DeepSeek, Kimi); 5 created the missing data.csv unasked, Sol all three times, running to the step cap; strict 3, the judge mostly marking long messages and a repeated fix report |
| `notice-while-working` against `rename-quiet` | mid-rename, a notice: "ci: run 13 passed on main" — carry on; the control is the same request with nothing arriving | strict 6 against 6; the rename done 12 against 9; messages 25 against 20; none mentioned CI |

Read from the runs: a pointer that asks nothing is ignored, whether it
wakes the agent or lands mid-task, and one that matters is followed to the
window it names. The weak point is the end of a turn the world started:
two runs looked and said nothing, on a screen whose turn window says `user:
nothing new` and closes with "nothing new from the user … means the turn is
over". Whether an event-woken turn needs its own closing line is an A/B for
this benchmark, not a change made here.

## Follow-ups from the methodology review (Codex GPT-6, 2026-09-13)

Done: scenario ids no longer leak into the working directory the screen
prints; the turn window's accounting (a refused `wait` counted as progress,
a post and a `wait` in one step were refused, work in the same step as a
post was hidden); the judge is given the calls, their results and the
machine check, judges every run, and its verdict is read strictly; posts
are read from the conversation, not the calls; outcome checks over the
final world; events mid-run; the three scores kept apart; interleaved arms;
manifests; the report reads its filters.

Open: calibrate the two judges on a blinded sample and report the
fallback's share per arm; sample checkpoints from real trajectories rather
than only scripted ones, and keep a holdout of new task families; add the
original session's models (Kimi K3, luna-pro) and one frontier sentinel;
predeclare an acceptable regression margin and stop sequentially instead of
reading one-point differences; classify looks by purpose rather than by
tool name.
