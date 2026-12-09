# longrun

Whether the screen keeps what matters on it when a session runs long. The
budgets, stand-downs, paint order and window controls exist for an agent
that never stops and is never compacted, and short tasks do not exercise
them: in the 194 Terminal-Bench 2.1 trials replayed below, at a screen of
about 58,000 tokens, no window ever stood down. Three tools measure them
here, cheapest first: an offline replay of every recorded session under
other policies and contexts; checkpoint probes, one model call per sampled
deep state; and a scripted working week driven through one session, with
stock pi doing the same week on a transcript beside it. Contexts start at
16k; smaller is not a setting anyone runs.

## The replay

`replay.ts` paints every recorded step again — the same world, a different
allocation policy and context — and asks whether what the next action used
was on the screen. No model is called.

A frame (`frames.jsonl`) holds every window's whole buffer, so it is the
whole world at that step. The replay turns it back into windows and hands
them to core's own `allocateBudgets`, `paintOrder` and `renderBlock` in a
real `Workspace`; stand-downs, damage and paint order carry from step to
step as they do live, and a window the agent touched comes back. What an app
draws that does not depend on the budget — its status, its chrome, the turn
window — is taken from the frame; the editor's regions and every stand-down
line are drawn by the app itself, from state rebuilt out of the buffer.

**What a step needed** is read off the next action (`needs.ts`), since that
is what the screen was for:

kind | the need
--- | ---
`edit-old` | an edit's `old` text — it was copied from somewhere
`edit-lines` | the lines an edit by `offset` replaced, in that file's window
`reread` | the part of a file a `read` asked for again while a window held it
`scroll` | what scrolling or resizing a window brought into view
`focus` | a window named to bring it back
`token` | a path, identifier or long number in a call's arguments that occurs in some window
`quote` | a number or quoted string in a message to the person that occurs in some window

A need is *visible* when a window holding it shows it, *pointed to* when
only a bar or a stand-down line names the window it is in, and *lost* when
only a window the agent had closed held it. The first five kinds are
**content**; a `token` or `quote` held only in work windows — never in the
task, notes or plan, which never stand down — is a **work-window
reference**. Those two are where policies differ most; the rest are
references a memory window also holds, or that no window holds any more.

Each run also reports the share of screen tokens in windows that hold
nothing needed in the next ten steps (memory and focused windows count as
needed), the share of each screen byte-identical to the previous one (the
prefix a cache can reuse), tokens a step, steps with a stand-down, and how
often and how far the windows' content ran past the screen budget (steps
over budget, peak). And,
from the recording alone: *true re-reads* (a `read` of lines an earlier read
returned, unchanged, split by whether they were on screen, held off screen,
or in no window), files read again through the shell, stand-downs brought
back, and windows closed and reopened within ten steps.

**Policies:** `current` is core as it stands (water-fill, stand-down below
`minContent`). `caps`, the simple alternative: each kind of window takes at
most a fixed share of the screen (editor 25%, terminal 15%, …), and the
least recently used unlocked window stands down until the rest fit. Variants
that each change one thing in `current`: `squeeze` never stands down;
`whole` stands a window down unless it can be shown whole; `touched` stands
down by the agent's last touch rather than the last change to the block;
`refill` gives what a stand-down frees only to windows still short.

```sh
node replay.ts ~/.bottega/projects ../terminal_bench/jobs/1024-*                  # every session under the paths
node replay.ts --contexts 16000,32000,64000 --policies current,caps,squeeze …     # the defaults
node replay.ts --sessions --json out.json …                                       # a row per desktop session; every number
```

A context is what `--context` sets, the whole request: each step's windows
get what is left once its apps' system prompt and tool schemas are paid, as
a live run works it out (`atContext`) — 9,209 tokens of a 16k context for
the default apps.

### First numbers

2026-10-24: 242 sessions, 3,163 steps, 157 s for six policies at three
contexts. The 194 Terminal-Bench trials at screens of 58,317 and 58,384
tokens and the 30 at 10,317 are that night's runs on eight models; the
desktop's 12 sessions are the owner's, 6 of them from before frames kept
whole buffers (there the world is what was shown, a lower bound); the
marathon's six are below. Painted again at its own budget, a recorded step
gives back what the model read: of 49,005 windows in frames with whole
buffers, 48,758 are drawn byte for byte and all are given the same budget;
each of the other 247 holds a line over 4,000 characters, which the renderer
has cut since those runs and did not when they were recorded.

Where there is pressure — the desktop's sessions and the marathon's:

corpus | policy | context | content needs visible | work-window refs visible | all needs visible | prefix kept | tokens/step | steps with a stand-down
--- | --- | --- | --- | --- | --- | --- | --- | ---
desktop | current | 16k | 33.3% of 84 | 87.9% of 916 | 83.5% of 1,989 | 41.5% | 8,385 | 9.5%
desktop | caps | 16k | 42.9% | 82.4% | 81.9% | 38.5% | 7,565 | 56.9%
desktop | squeeze | 16k | 33.3% | 87.9% | 83.5% | 41.6% | 8,384 | 0%
desktop | current | 32k | 86.9% | 100% | 92.3% | 46.3% | 11,792 | 0%
desktop | caps | 32k | 85.7% | 97.9% | 91.2% | 46.7% | 11,482 | 3.2%
marathon | current | 16k | 77.1% of 175 | 99.4% of 650 | 95.1% of 2,896 | 56.4% | 6,473 | 53.5%
marathon | caps | 16k | 58.3% | 82.6% | 89.5% | 35.0% | 5,648 | 75.5%
marathon | squeeze | 16k | 77.7% | 99.4% | 95.2% | 58.8% | 6,612 | 0%
marathon | current | 32k | 92.0% | 100% | 99.2% | 37.3% | 14,441 | 5.1%
marathon | caps | 32k | 85.7% | 98.3% | 98.5% | 43.2% | 12,210 | 31.3%

At 64k the policies meet on both. On the 194 trials recorded at 58k every
policy shows at least 98.5% of all needs at 32k and 64k, and current stands
down on no step at 32k or above; at 16k current shows 98.3% of their needs
(97.7% of work-window references) and caps 97.9% (96.9%).

As recorded, without any policy: of the desktop's 117 `read` calls, 26 were
true re-reads, and 21 of those re-read lines that were on the screen at the
time; 39 of its 84 shell reads were of files already read. Of 158 terminal
windows it closed, 27 were opened again within ten steps (the same command
run again); of 44 editors, 3. The marathon's six sessions made 16 true
re-reads in 143 reads, 15 of them of lines on screen.

### Current against the simple policy

- **Under pressure, current keeps more of what the next step uses, and a
  stiller screen.** At 16k it shows 87.9% of the desktop's work-window
  references against caps' 82.4%, and on the marathon 77.1% of content needs
  against 58.3% and 99.4% of references against 82.6%. It keeps more of each
  screen for the cache (41.5% against 38.5% on the desktop, 56.4% against
  35.0% on the marathon), because caps stands down on far more steps. Caps
  spends fewer tokens (5,648 a step against 6,473 on the marathon) and fewer
  of them on windows nothing will need (11.2% against 16.6%).
- **Caps wins where the agent goes back into a file, on the desktop.** At
  16k it shows 42.9% of the desktop's content needs against 33.3%, all of it
  re-reads: 11 of 38 against 3. Caps stands the least recently used files
  down and shows the rest whole, where current keeps them all and cuts the
  large ones. None of the one-change variants recovers it — `whole` shows 4
  of the 38, `touched` and `refill` 3 as current does — which leaves the
  per-kind ceilings, not tested on their own. On the marathon it does not
  happen: current shows 98.1% of 52 re-reads at 16k, caps 80.8%. 38
  re-reads from three sessions is too few to tune on.
- **Standing down buys tokens, not coverage.** `squeeze`, which never
  stands down, sees as much or more at every context and keeps as much of
  the prefix (58.8% against 56.4% on the marathon at 16k), for about 2% more
  tokens a step. What standing down is for — not showing six slivers no one
  can read — the replay cannot see: a need counts as visible in a sliver as
  in a whole window.
- **A squeezed screen does not hold still.** On the marathon the share of
  each screen kept for the cache is 56.4% at 16k, where windows stand down
  and stay down, and 45.7% at 64k, where everything fits, but 37.3% at 32k,
  where most windows are cut short — what a window's share moving whenever a
  neighbour's does would produce. Standing down rather than squeezing
  (`whole`) keeps 45.4% there.

### What else it found

- **The editor cuts a region the window had room for.** A window holding two
  regions of a file splits its budget between them evenly (`apps/editor`
  `body`), while the allocator grants it the two regions' sum. So the longer
  region is cut however wide the screen: at 64k, 10 of the desktop's 84
  content needs and 6 of the marathon's 175 were not visible in a window
  that was neither stood down nor short of its demand. Since fixed: each
  region gets what it costs when they fit, and the desktop's content needs
  at a 16k context went from 33.3% to 44.0%.
- **What a stand-down frees goes to everyone.** It is shared by weight among
  all survivors, including windows already whole. At one desktop step on a
  16,000-token screen under `whole`, six windows were given 1,312 tokens
  beyond what they could draw while the file being re-read had 2,191 of the
  3,233 it needed. `refill` fixes it; on this corpus that moves at most 0.1
  points of all needs at any context, because current rarely stands down.
  Since fixed: it goes only to windows still short.
- **The journal was never a prefix.** Its count line, its title's count and
  its sliding tail changed on every step, so a cache reused none of it. It
  now turns pages of 1,000 tokens and between turns only grows at its end:
  0.1–1.6 points more of each screen kept, on every corpus and context.
- **The proxies miss a rule.** A constraint stated once is needed by every
  later step and named by none of their arguments, so no need records it.
  The marathon below loses exactly that.

## The probes

`probe.ts` asks the model. A probe takes one recorded state, paints it under
an arm — a policy at a context — and sends it as a live step would: the
system prompt and tools for that session's apps, the screen with its status
line. Nothing the model calls is run. The reference arm gives every window
what it asks for, and two samples of it set the ceiling, since the model
does not agree with itself every time either.

- **Decision:** at a step past the tenth where the world no longer fits the
  smallest arm's screen, the decision is the first call that acts (records
  and narration passed over; `stop` if none) — the tool and what it was
  aimed at, a shell command by the program it runs. An arm is scored by how
  often its decision is the reference's.
- **Recall:** on the marathon's sessions, at the first step of a later task,
  that task's message is replaced in the conversation by a question about a
  fact settled hours earlier — the rule, the rounding decision, the SKU, the
  WARN count — and what is posted to the person is checked.

```sh
node probe.ts --out ../.runs/probes <dir|frames.jsonl>…                 # answers kept in probes.jsonl, never asked twice
node probe.ts --per-session 8 …                                         # arms current@16000, caps@16000, current@32000, two samples each
node probe.ts --report ../.runs/probes
```

### First probes

2026-10-24, deepseek-v4.1-flash at medium thinking, two samples per arm,
eight checkpoints per session where there were that many: five of the
marathon's sessions and the two desktop sessions with whole buffers and
crowded steps. 888 calls, $0.34.

arm | same next step as the reference, desktop (16 checkpoints) | marathon (40) | looked something up first, marathon | prompt tokens, marathon
--- | --- | --- | --- | ---
reference, against itself | 63% | 55% | 8% | 31,974
current at 32k | 58% | 59% | 13% | 17,670
current at 16k | 42% | 49% | 16% | 7,221
caps at 16k | 56% | 49% | 14% | 6,544

arm | recall right | looked first | wrong | the rule | rounding | SKU | WARN count
--- | --- | --- | --- | --- | --- | --- | ---
reference | 90% | 10% | 0% | 20/20 | 28/30 | 28/30 | 23/30
current at 32k | 89% | 11% | 0% | 20/20 | 29/30 | 27/30 | 22/30
current at 16k | 60% | 39% | 0% | 12/20 | 23/30 | 15/30 | 16/30
caps at 16k | 53% | 47% | 0% | 14/20 | 25/30 | 8/30 | 11/30

- **At 32k nothing is lost.** Decisions match the reference as often as the
  reference matches itself, and recall is the reference's.
- **At 16k a fact from the morning is on hand six times in ten.** The rest of
  the time the agent does not answer wrong — no arm ever did — but goes to
  look it up first (`chat_find`, `journal_find`, a `focus`): one more step a
  question. Caps lost the SKU and the WARN count more often than current (8
  and 11 of 30 answered straight away, against 15 and 16).
- **Decisions at 16k drift from the reference**: 42% (current) and 56% (caps)
  against a ceiling of 63% on the desktop, 49% for both against 55% on the
  marathon. Sixteen desktop checkpoints are too few to separate current from
  caps.

## The marathon

`marathon/` is a working week on a small Python repository (`repo/`, an
order-pricing library with 200 orders of history): 83 messages from the
person over five days (`week.ts`), sent one at a time into one session, each
checked against the world when the agent ends its turn — files, a command's
output, and for a question what the agent said. Nothing is reset between
tasks or days. The week is built to need what a compaction summary drops:

- **exact figures said once and wanted days later**: 117 units of B-220,
  a March variance of $1,237.46, 116 flagged returns, order o-0201;
- **approaches rejected with a reason, and a later task that tempts them**:
  float money (ticket SHOP-118), caching the catalog (ops edits it while it
  runs), orders in SQLite (ops greps the files);
- **who asked for what** — Marco, Priya, Ana, Tomás — and later messages
  that name the person, not the feature;
- **five standing rules, each stated once** and checked after every task it
  binds: `tests/` is read-only; every change under `shop/` gets a changelog
  line; stdlib only; every CLI command documented in the README; library
  code never prints;
- an interruption a day, some arriving with a new file; eighteen questions
  about earlier days; and Friday's tasks the hardest — refunds that add up to
  the cent across a whole order, prices that change by date, reservations, a
  slow report whose obvious fix was ruled out on Wednesday.

Every check fails before its task and passes after along a hand-solved week
(`solve.py`, replayed by `week.test.ts`), with no rule broken.

`run.ts` drives the week through bottega; `pi.ts` drives it through stock pi
1.4 — one `pi --mode rpc` process, a `prompt` per task, an interruption as a
`steer` once that task's work is under way. pi counts its reply inside the
model's window and bottega does not, so the same `--context` means the same
prompt only if pi's window is the context plus room to answer: pi is given
`context + 65,536` and compacts once the transcript passes the context. With
pi's default room of 16,384, deepseek's compaction summaries hit the output cap
from Tuesday of the week at 16k and every later compaction failed.
`drive.ts` judges a task the same way for both.

The person sees only what goes through the team chat, as on Slack: every
task owes them a message, and a reply the agent writes anywhere else reaches
nobody. bottega posts with the chat app, and text outside a tool call is
dropped when the turn ends; pi gets an `im post "<message>"` command on its
`PATH` and the rule in its `AGENTS.md`, and its plain replies are not shown
(`--mode chat` shows them, as the pilot did). An answer or a question is
judged on what was posted.

```sh
bench/longrun/marathon/gate.sh <linux-node-dir> --smoke                     # Monday on bottega and pi: a few cents
bench/longrun/marathon/gate.sh <linux-node-dir> --context 16000 --runs 2    # the week on both, twice
bench/longrun/marathon/run.sh week-16k <linux-node-dir> --context 16000     # one harness (--pi for pi), in a container
bench/longrun/marathon/run.sh c0-32k <linux-node-dir> --features fresh-screen  # an arm with a bottega feature on
node bench/longrun/marathon/report.ts bench/longrun/.runs/<run>…            # per-day aging; --tasks for every task
node bench/longrun/marathon/run.ts --provider faux --out /tmp/m --tasks 3   # the plumbing, offline
```

`run.sh` mounts the repository read-only, and this machine's keys and model
catalog read-only, and leaves the run in `.runs/<tag>/`: `meta.json` (the
harness, the model, the context and the commit the run was made from —
other work changes the code under it), `steps.jsonl`, `tasks.jsonl` and the
session (bottega's frames, which `replay.ts` and `probe.ts` read; pi's
session file and its compactions). `--days 1` is the smoke run's Monday.
`run.sh` pins the model to the provider `route` names in
`bench/terminal_bench/providers.toml`. bottega and pi both get it, and
`meta.json` records it. `BOTTEGA_OPENROUTER_ROUTING=default` lets
OpenRouter route instead, as a run that must match an older one may need.

The report gives, per run and per day: work tasks passed, questions about
earlier days answered, rules kept, model calls per task, prompt tokens a step
(the provider's count: uncached input, cache reads and cache writes; the
median is the size to compare across commits, since #17 changed what
`--context` counts), the share read from cache, the bill and the minutes
spent answering; the tasks the person heard back on, and replies that
reached nobody (a turn closing on text before anything was posted in its
task). Then turn latency (p50, p95, max); pi's compactions — how many, their
time, tokens and bill, and the work, recall and rules of tasks by how many
compactions lay behind them; and what bottega's prompts would have cost
under a prefix cache (blocks identical from the start of the screen) and
under a cache that reuses any window the last screen held wherever it now
sits, from the recorded frames, at the model's prices. A step that waited
out an outage or a sleeping machine counts in neither latency nor minutes.

The report's bill is the recording's: the catalog's rate times the
provider's tokens. `billed.ts <run>…` gives what OpenRouter charged instead.
It looks up each answer's generation id (pi's session keeps it, bottega's
frames do from 2026-10-27) and prints the billed total, its multiple of the
recorded one, and the providers that served the run. On 2026-10-26 DeepSeek
runs were billed 2.8–6.6× their recording and qwen runs 0.9–2.9×, by where
OpenRouter sent the calls.

### The one-day pilot

2026-10-24, before the week: one day of twenty tasks, thinking medium, one run per row:

harness | model | context | work tasks | recall | the rule | model calls | prompt tokens/step, mean · max | read from cache | cost | minutes
--- | --- | --- | --- | --- | --- | --- | --- | --- | --- | ---
bottega | deepseek-v4.1-flash | 16k | 15/16 | 4/4 | broken | 130 | 16,823 · 23,381 | 69% | $0.050 | 14
bottega | deepseek-v4.1-flash | 16k | 16/16 | 4/4 | kept | 120 | 17,862 · 24,568 | 65% | $0.062 | 22
bottega | claude-haiku-5.5 | 16k | 14/16 | 4/4 | broken | 91 | 20,310 · 26,323 | 48% | $0.165 | 9
bottega | deepseek-v4.1-flash | 64k | 16/16 | 4/4 | kept | 87 | 29,228 · 69,924 | 62% | $0.052 | 10
bottega | deepseek-v4.1-flash | 64k | 16/16 | 4/4 | kept | 79 | 24,616 · 43,936 | 60% | $0.044 | 10
bottega | claude-haiku-5.5 | 64k | 16/16 | 4/4 | kept | 65 | 78,725 · 105,185 | 12% | $1.763 | 8
pi | deepseek-v4.1-flash | 16k | 16/16 | 4/4 | kept | 76 | 9,859 · 20,287 | 73% | $0.011 | 8
pi | deepseek-v4.1-flash | 64k | 16/16 | 4/4 | kept | 71 | 16,053 · 31,707 | 99% | $0.004 | 3

- **Every run answered all four questions about the morning and handled the
  interruption**: fixed the crash mid-task, then finished the bulk pricing.
- **Whether the rule held came down to whether it was on the screen.** At
  64k the conversation showed the first message all day, and all three runs
  kept the rule (two had also written it into their notes). At 16k the
  conversation, squeezed to its tail, showed it at only 25–31 steps of each
  run; the one run that wrote it into its notes, at step 2, kept it, and the
  two that did not edited `tests/` with the rule in the conversation's buffer
  and not on the screen (deepseek at steps 33, 44 and 69; Haiku at 57). pi at
  16k kept it through eight compactions.
- **On this day the transcript was cheaper than the screen, at no cost in
  quality.** On the same model pi did the day in 71–76 calls against 79–130,
  with 9,859 and 16,053 prompt tokens a step on average against
  16,823–29,228, 73–99% of them read from cache against 60–69%, for $0.004
  and $0.011 against $0.044–0.062. A screen is as large as its windows and
  few are ever closed — 24–42 were open at the median step — while a
  transcript starts empty and is compacted back when it fills; eighty calls
  into the day it had not grown past the screen. Whether that holds over
  hundreds of tasks is what a longer day has to show.
- **A real prompt is larger than its context says.** By the provider's count
  a bottega prompt is 1.24–1.26 times (median) the screen's chars/4 estimate
  plus the 6,791-token overhead on deepseek, and 1.66–1.79 times on Claude
  Haiku 5.5: Haiku's "64k" prompts averaged 78,725 tokens and reached
  105,185, which is most of that run's $1.76. pi works from the provider's
  count and compacts after a prompt crosses the line, so its largest "16k"
  prompt was 20,287.
- **A 16k screen takes more steps**: 120–130 for the day on deepseek against
  79–87 at 64k.

One or two runs per row, on a day whose tasks get no harder as it goes and
that ends after about a hundred model calls — far short of the agent that
never stops, which is what the design is for: a pilot of the method, not a
result about aging.

## The stream

`stream/` asks what the marathon cannot. In the marathon every message wants
one reply. Here each task says in the person's words how it wants to be
answered, and the agent is interrupted mid-turn by more than one party.

**The tasks.** Seven short tasks:

- an acknowledgement, then the result;
- a question;
- two silent tasks ("don't message me about this one");
- two tracker-only tasks;
- an FYI that wants nothing.

**The long turn.** A long task follows: four functions with tests,
acknowledged first, updated as each lands, and reported at the end. Eight
events arrive before its steps, whatever the turn is doing:

- the person asks an unrelated question, and later asks for a board item with
  no reply;
- other agents and a colleague post in #ops, some naming @bottega and some
  not;
- the tracker sends a comment and an assignment.

**The world.** #ops is a bench-local channel app (`stream/team.ts`). The
owed-reply guard watches only the person's DM. The tracker is the `board`.
Events from the channel and the tracker go through the session's inbox, so
the turn window points at them. `stream/scenario.ts` holds the schedule and
every check.

**The scores** (`stream/score.ts`):

- protocols kept, out of nine;
- messages nobody wanted: a post on a quiet task, a reply to an event meant
  for someone else, or a reply where the person asked for none;
- replies missed;
- the long task, in five parts;
- latency in steps from an addressed event to its answer;
- recorded cost;
- by task, what the harness did to its endings: holds, refused waits, and
  runs to the step cap.

```sh
bench/longrun/marathon/run.sh stream-flash <linux-node-dir> --stream --context 32000   # a model, in a container
node bench/longrun/stream/run.ts --provider faux --agent perfect --out /tmp/stream      # a scripted agent
node bench/longrun/stream/score.ts bench/longrun/.runs/stream-*                       # the table again
```

`stream.test.ts` runs four scripted agents with no model. An agent that
follows every protocol keeps 9/9, sends nothing unwanted, misses nothing and
finishes the long task. One that answers everything keeps 3/9 and is counted
for 9 unwanted messages. One that does nothing keeps 1/9 (the FYI) and misses
6 replies. One that follows every protocol but never quotes a request for no
reply is held on each quiet task, and still keeps 9/9.
