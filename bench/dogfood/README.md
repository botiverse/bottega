# dogfood

One bottega session kept up in a container for hours, given small real tasks
one after another by a person on this machine, and an account of how it held
up: stability, time and cost against the session's age. The loop is the
desktop's own (`bottega/src/session.ts`): it steps while there is work, idles
when the turn ends, and wakes when the person speaks or its inbox rings.

```sh
bench/dogfood/fetch.sh <node-linux-tarball>                  # once: a Linux Node, the image
node bench/dogfood/df.ts start work --project ~/src/thing     # clone it, start the host
node bench/dogfood/df.ts say work "the CSV export drops the last row; fix it and commit"   # → T1
node bench/dogfood/df.ts wait work                            # until its turn is over
node bench/dogfood/df.ts read work                            # its new posts, and the running totals
node bench/dogfood/df.ts diff work [--full]                   # what it changed in its clone
node bench/dogfood/df.ts accept work T1                       # or: reject work T1 "why"
node bench/dogfood/df.ts rework work T2 "still fails on an empty file"   # the verdict, and round 2
node bench/dogfood/df.ts intervene work "cleared a stale lock file by hand"
node bench/dogfood/df.ts report work                          # stability, tasks, time, cost against age
node bench/dogfood/df.ts stop work
```

`say` gives each task an id (`T1`, `T2`…); `say --task T2` or `rework` sends
more for the same task, as a new round. `say --wait` sends and waits, then
prints what came back. `status`, `logs` and `list` say how a session or all of
them stand. `start` on a stopped session's name resumes it, with its model,
route and cap unless they are given again. `start --feature <name>`, as often
as needed, turns on one of core's features (`core/src/features.ts`) for an
arm: fixed when the session is made, kept in its settings, logged at each host
start and named by `report`. `--app <id>`, as often as needed, adds an
installable app such as `raft`; `--auto-turns <n>` lets the world start that
many turns in a row with nobody speaking, for an agent that lives on its
inbox; `--instructions <file>` gives the session standing instructions, once.

A session is a folder, `.sessions/<name>/`: the project's clone (`project/`,
on a branch `dogfood/<name>` unless `--branch` names another, its remotes
removed), the bottega session under `home/`, and the host's state. What `df`
knows about the session (its source, model, cap, apps, whether it is sealed)
lies beside the folder, in `.sessions/<name>.json`, where the agent does not
read it. `events.jsonl` is the one log, append-only: the host's starts, exits
and crashes (with the cause from its log); every `say`, verdict and
intervention; every post and action; every step, with the session's age, its
task and round, wall time, prompt tokens, cache read, output, recorded cost
and the provider's answer id; provider retries and whether the next step
recovered; cut and empty answers; guard holds; step-cap hits (a run that used
up its steps with its turn still open, whether or not the agent had spoken;
`report` names a task left that way); refused and failed calls; hangs (working
with no step for 10 minutes, past the loop's own 90-second watchdog and a long
test run). The container restarts a host that dies, three times at most, and
the next host logs the crash.

What the agent gets is the desktop's new chat: a 64k context, medium
reasoning, the standard apps and git. The model is DeepSeek v4.1 flash pinned
to `deepinfra/fp8` with no fallback, unless `--model`, `--route` or
`--provider faux` says otherwise (Opus: `--model anthropic/claude-opus-5.5`,
which cannot be pinned on Anthropic's API). No GitHub app (it wants a token)
and no browser (the image has no Chrome); it has curl and the network. The box
has git, pnpm (the mounted node's corepack, what it fetches kept with the
session), python, ripgrep, curl and the Postgres client; each host logs their
versions as it starts, `start` prints them, and `start` builds the image
first, so a restart gets the box as the Dockerfile has it.

`--cap` is dollars billed, $1 by default and $2 for Opus: OpenRouter's own
record of each answer, looked up behind the run (`billed.jsonl`), and until a
record arrives the answer's recorded cost at the session's billed/recorded
ratio. The host stops when that reaches the cap, checked as each step begins.
Claude answers through Anthropic's API, which gives no generation id, and is
billed at list price, so there billed is recorded.

What it can reach: its clone and the host's state, read-write; this
repository, read-only; the network; and the OpenRouter key as the host
process's environment, which core keeps out of the agent's commands. No git
credentials, no GitHub token, no remote to push to.

`start --sealed` closes the box, for an agent that must not find out what
measures it. It sits on a network of its own with no way out but a second
container, the gate (`gate.ts`, `sealing.ts`): the ports of this machine named
with `--reach`, and an HTTP proxy to the public internet that refuses any name
whose address is not public. Of `bench/` it sees only what runs the host
(`dogfood/` and the two files of `longrun/` it uses), and the repository's
`docs/`, `spec/` and history are empty. The agent's commands run as the
account `work`; the host's state and the repository lie under
`/var/lib/bottega`, which only the box's root enters, and core's own tools do
not open it either (`core/src/operator.ts`). The clone commits as `agent` and
keeps no reflog: the one would name the bench, the other today's date.

`host.test.ts` runs the host on the offline provider: tasks, rounds and
verdicts, idle and woken by the person and by the inbox, a crash logged by
the next host, the cap.
