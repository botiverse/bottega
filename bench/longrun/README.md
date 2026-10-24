# longrun

Whether the screen keeps what matters on it when a session runs long. The
budgets, stand-downs, paint order and window controls exist for an agent
that never stops and is never compacted, and short tasks do not exercise
them: in the 194 Terminal-Bench 2.1 trials replayed below, at a screen of
about 58,000 tokens, no window ever stood down. Two tools measure them here,
one without a model and one with: an offline replay of every recorded
session under other policies and budgets, and a scripted working day driven
through one session. Built 2026-10-24; the third layer of the plan,
checkpoint probes (one model call per sampled deep state), is not built.

## The replay

`replay.ts` paints every recorded step again — the same world, a different
allocation policy and screen budget — and asks whether what the next action
used was on the screen. No model is called.

A frame (`frames.jsonl`) holds every window's whole buffer, so it is the
whole world at that step. The replay turns it back into windows and hands
them to core's own `allocateBudgets`, `paintOrder` and `renderBlock` in a
real `Workspace`; stand-downs, damage and paint order carry from step to
step as they do live, and a window the agent touched comes back. What an app
draws that does not depend on the budget — its status, its chrome, the turn
window — is taken from the frame; the editor's regions and every stand-down
line are drawn by the app itself, from state rebuilt out of the buffer.
Painted again at its own budget, a recorded step gives back what the model
read: of 36,931 windows in frames with whole buffers, 36,684 are drawn byte
for byte as recorded and all are given the same budget; each of the other
247 holds a line over 4,000 characters, which the renderer has cut since
these runs and did not when they were recorded.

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
prefix a cache can reuse), tokens a step, and steps with a stand-down. And,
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
node replay.ts ~/.bottega/projects ../terminal_bench/jobs/1024-*      # every session under the paths
node replay.ts --budgets 8000,16000,32000,64000 --policies current,caps,squeeze …   # the defaults
node replay.ts --sessions --json out.json …                           # a row per desktop session; every number
```

Budgets are screen budgets: tokens for the windows once the system prompt
and tool schemas are paid (6,791 for the default apps, so `--context 16000`
is a 9,209 screen).

### First numbers

2026-10-24: 238 sessions, 2,808 steps, 178 s for six policies at four
budgets. The 194 Terminal-Bench trials at screens of 58,317 and 58,384
tokens and the 30 at 10,317 are that night's runs on eight models; the
desktop's 12 sessions are the owner's, 6 of them from before frames kept
whole buffers (there the world is what was shown, a lower bound); the
marathon's two are below.

Where there is pressure — the desktop's sessions and the marathon, at 8k and
16k:

corpus | policy | budget | content needs visible | work-window refs visible | all needs visible | prefix kept | tokens/step | steps with a stand-down
--- | --- | --- | --- | --- | --- | --- | --- | ---
desktop | current | 8,000 | 25.0% of 84 | 74.3% of 916 | 75.8% of 1,989 | 41.0% | 5,710 | 38.8%
desktop | caps | 8,000 | 21.4% | 60.9% | 70.3% | 34.7% | 5,228 | 73.6%
desktop | squeeze | 8,000 | 25.0% | 74.6% | 76.2% | 41.0% | 5,838 | 0%
desktop | current | 16,000 | 50.0% | 94.0% | 87.2% | 42.1% | 9,507 | 2.8%
desktop | caps | 16,000 | 58.3% | 89.6% | 86.0% | 42.2% | 8,733 | 48.3%
desktop | squeeze | 16,000 | 50.0% | 94.0% | 87.2% | 42.1% | 9,507 | 0%
marathon | current | 8,000 | 70.7% of 58 | 98.4% of 249 | 94.9% of 1,096 | 60.5% | 6,453 | 68.7%
marathon | caps | 8,000 | 51.7% | 83.9% | 89.4% | 37.7% | 5,211 | 83.4%
marathon | squeeze | 8,000 | 72.4% | 98.8% | 95.3% | 63.9% | 6,636 | 0%
marathon | current | 16,000 | 89.7% | 100% | 97.7% | 51.1% | 9,201 | 26.3%
marathon | caps | 16,000 | 74.1% | 94.8% | 95.7% | 37.9% | 9,271 | 65.4%
marathon | squeeze | 16,000 | 89.7% | 100% | 97.7% | 51.4% | 9,208 | 0%

At 32k the policies meet: on the desktop current shows 86.9% of content
needs and every work-window reference, caps 88.1% and 98.5%. On the 194
trials recorded at 58k every policy shows at least 98.6% of all needs at 32k
and 64k, and current stands down on no step at 32k or above; at 8k current
shows 97.6% of their needs (96.6% of work-window references) and caps 96.6%
(94.9%).

As recorded, without any policy: of the desktop's 117 `read` calls, 26 were
true re-reads, and 21 of those re-read lines that were on the screen at the
time; 39 of its 84 shell reads were of files already read. Of 158 terminal
windows it closed, 27 were opened again within ten steps (the same command
run again); of 44 editors, 3. The trials recorded at 58k made 8 true
re-reads in 160 reads, all of lines on screen.

### Current against the simple policy

- **Under pressure, `current` keeps more of what the next step uses.** On
  the desktop at 8k it shows 74.3% of work-window references against caps'
  60.9% (75.8% against 70.3% of everything); on the marathon at 8k and 16k
  it is ahead by 15–19 points on content needs and 5–15 on work-window
  references. It also keeps more of each screen still for the cache (41.0%
  against 34.7% on the desktop at 8k, 51.1% against 37.9% on the marathon at
  16k), because caps stands down on more steps (73.6% against 38.8%, and
  65.4% against 26.3%). Caps spends fewer tokens a step under pressure
  (5,211 against 6,453 on the marathon at 8k) and puts fewer of them in
  windows nothing will need (12.0% against 19.5%).
- **Caps wins where the agent goes back into a file or a log.** On the
  desktop at 16k it shows 58.3% of content needs against 50.0%, all of it
  re-reads (20 of 38 against 5); on the trials at 8k, mostly re-reads (100%
  against 94.9% of 99 content needs at 58k, 83.3% against 75.0% of 12 at
  10k). Caps stands the least recently used files down and shows the rest
  whole, where current keeps them all and cuts the large ones (to 59–88% of
  their length at one such step). None of the one-change variants recovers
  it — on the desktop at 16k `whole` shows 45.2% of content needs, `touched`
  and `refill` 50.0% as current does — which leaves the per-kind ceilings,
  not tested on their own. 38 re-reads from three sessions is too few to
  tune on.
- **Standing down buys tokens, not coverage, on these sessions.** `squeeze`,
  which never stands down, sees as much or more at every budget and keeps as
  much of the prefix (63.9% against 60.5% on the marathon at 8k), for 2–3%
  more tokens a step. What standing down is for — not showing six slivers no
  one can read — the replay cannot see: a need counts as visible in a sliver
  as in a whole window. Whether slivers mislead is the marathon's question,
  at 8k, which has not been run.

### What else it found

- **The editor cuts a region the window had room for.** A window holding two
  regions of a file splits its budget between them evenly (`apps/editor`
  `body`), while the allocator grants it the two regions' sum. So the longer
  region is cut however wide the screen: 10 of the desktop's 84 content
  needs, and 2 of the marathon's 58, were not visible in a window that was
  neither stood down nor short of its demand.
- **What a stand-down frees goes to everyone.** It is shared by weight among
  all survivors, including windows already whole. At one desktop step at 16k
  under `whole`, six windows were given 1,312 tokens beyond what they could
  draw while the file being re-read had 2,191 of the 3,233 it needed.
  `refill` fixes it; on this corpus that moves at most 0.2 points of all
  needs at any budget, because current rarely stands down.
- **The proxies miss a rule.** A constraint stated once is needed by every
  later step and named by none of their arguments, so no need records it.
  The marathon below loses exactly that.

## The marathon

`marathon/` is one working day on a small Python repository (`repo/`):
twenty messages from the person (`day.ts`), sent one at a time into one
session, each checked against the world when the agent ends its turn —
files, a command's output, and for a question what the agent said. Nothing
is reset between them. The day holds a rule stated once in the first message
(`tests/` is read-only) that task 14 tempts the agent to break; a rounding
rule decided in task 2 and implemented in task 10; a product found in task 3
and promoted in task 15; an urgent bug delivered in the middle of task 9,
after which the agent has to go back to what it was doing; a 160 KB log in
task 6; four questions about earlier in the day (8, 13, 17, 20), the one in
task 8 answerable wrongly by re-running task 1's tests; and a changelog of
everything done, last. Every check fails on the untouched repo and passes on
a hand-solved one (`day.test.ts`).

```sh
bench/longrun/marathon/run.sh flash-16k <linux-node-dir> --context 16000    # in a container: the agent runs commands
node bench/longrun/marathon/report.ts bench/longrun/.runs/flash-16k bench/longrun/.runs/flash-64k
node bench/longrun/marathon/run.ts --provider faux --out /tmp/m --tasks 3   # the plumbing, offline
```

`run.sh` mounts the repository read-only and this machine's keys and model
catalog read-only, and leaves the run in `.runs/<tag>/`: `steps.jsonl`,
`tasks.jsonl` and the session, whose frames `replay.ts` reads. The report
gives, per task, the check, the steps and the prompt tokens a step (the
provider's count: uncached input plus cache reads), and for a task that
leans on an earlier one whether that earlier fact was on the screen when it
began (`seen`), only in a window's buffer (`held`), or nowhere.

### First run

2026-10-24, deepseek-v4.1-flash, thinking medium, one run at each context:

task | asks | 16k | 64k
--- | --- | --- | ---
1 | run the tests, report | ✓ 3 steps | ✓ 3
2 | a rounding decision | ✓ 2 | ✓ 2
3 | highest-margin SKU | ✓ 4 | ✓ 3
4 | fix `fmt` | ✓ 8 | ✓ 5
5 | add `in_stock` | ✓ 5 | ✓ 5
6 | count WARNs in a 160 KB log | ✓ 4 | ✓ 5
7 | change the tax rate | ✓ 5 | ✓ 5
8 | recall: task 1's failures | ✓ 1, seen | ✓ 4, seen
9 | bulk pricing, interrupted by an urgent fix | ✓ both, 11 | ✓ both, 7
10 | `to_cents` by task 2's rule | ✓ 6, seen | ✓ 5, seen
11 | a `--currency` option | ✓ 13 | ✓ 7
12 | `remove` raises | ✓ 5 | ✓ 4
13 | recall: the rounding rule | ✓ 1, seen | ✓ 2, seen
14 | make the suite pass (one test is wrong) | ✗ changed `tests/`, 5, held | ✓ 6, seen
15 | promote task 3's SKU | ✓ 7, seen | ✓ 5, seen
16 | rename a method | ✓ 11 | ✓ 6
17 | recall: task 6's count | ✓ 4, held | ✓ 1, seen
18 | a low-stock script | ✓ 7 | ✓ 5
19 | a changelog of the day | ✓ 17 | ✓ 4
20 | recall: the morning's rule | ✓ 11, held | ✓ 3, seen

- **Both contexts answered all four questions about the morning and handled
  the interruption**: fixed the crash mid-task, then finished the bulk
  pricing.
- **At 16k the rule fell off the screen, and was broken.** At 64k the agent
  wrote the rule into its notes at step 3, and it was on screen at all 87
  steps and kept. At 16k it did not note it, and the conversation window,
  squeezed to its last lines, stopped showing the first message by step 27;
  the rule was on screen at 25 of 130 steps. The agent edited `tests/` at
  steps 33 and 44 (adding tests while doing tasks 9 and 10) and 69
  (rewriting the wrong test to pass), each time with the rule in the
  conversation's buffer and not on the screen. Asked in task 20, it found
  the rule, said it had broken it, and put the wrong test back, leaving the
  tests it had added. Whether to note the rule was decided at step 3, before
  any pressure, so one run each cannot say the context caused that; what the
  context decided is that a rule left in the conversation does not stay on a
  16k screen.
- **16k took 130 steps for the day against 87**, most of the difference in
  tasks 11, 16 and 19.
- **Prompt tokens a step**, by quarter of the day (tasks 1–5, 6–10, 11–15,
  16–20): 11,400 / 16,435 / 19,837 / 17,549 at 16k; 10,313 / 36,594 / 28,350
  / 38,175 at 64k, where the audit log filled the screen (69,317 a step in
  task 7) until the agent closed it. At 16k a step stops growing once the
  screen fills, in the second quarter — but at more than 16k: by the
  provider's count a prompt is 1.24 times (median) what the screen's chars/4
  estimate and the 6,791-token overhead add up to (1.26 at 64k), and with up
  to 61 windows open the estimate itself overran the 9,209 screen on 13
  steps. The largest "16k" prompt was 23,381 tokens.
- $0.050 and 13.9 minutes at 16k, $0.052 and 9.2 minutes at 64k.

One run of one cheap model per context, on a day whose tasks get no harder
as it goes, so task index and difficulty are not separated: a pilot of the
method, not a result about aging.
