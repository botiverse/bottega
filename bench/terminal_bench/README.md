# Terminal-Bench — bottega next to Claude Code and pi

[Terminal-Bench](https://www.tbench.ai) compares *harnesses*: the agent is
pluggable, the tasks and the grading are not, and Claude Code, Codex, pi and
a few dozen others ship as first-class agents. Its tasks are broader than
coding: sysadmin, forensics, data wrangling, dependency hell, long-horizon
exploration.

Two versions matter. **2.1** (89 tasks, the November 2025 set with 28 fixed)
is the working benchmark: mid-difficulty, with each task's own agent
timeout, where a flash model solves half and harnesses separate. **4.0** (66
tasks, August 2026) is the leaderboard: built to separate frontier models,
with a flat eight-hour agent budget, and at a thirty-minute cap a mid-tier
model solves almost nothing on any harness.

## Requirements

Python 3.12 or later and Harbor, Terminal-Bench's runner. Docker with room for a couple of dozen containers — the tasks are
`linux/amd64`, and on Apple Silicon they run emulated, so a real run wants
an amd64 machine (`ops/user-data.sh` bootstraps one on EC2). Two fetch
scripts fill the offline bundles the adapters upload: `fetch-node.sh` for
the node runtimes, both architectures, and `fetch-agents.sh` for Claude Code
and pi. bottega's live provider catalog (`~/.bottega/catalog`) rides into the
container too, because pi's bundled list is as old as the pinned dependency.

```sh
uv tool install harbor
harbor datasets download terminal-bench/terminal-bench-2-1 --output-dir ~/.cache/harbor-datasets/terminal-bench-2-1
harbor datasets download terminal-bench/terminal-bench@4.0.0 --output-dir ~/.cache/harbor-datasets/terminal-bench
bench/terminal_bench/fetch-node.sh        # once, from the repository root
bench/terminal_bench/fetch-agents.sh
```

A download may land one directory deeper than the runner expects
(`<dataset>/<dataset>/<task>`); move the tasks up.

## Running it

`bench.py` screens tasks, sizes concurrency, runs every arm into its own job
and writes one CSV. Run it with Harbor's own Python.

```sh
python bench.py --dataset terminal-bench/terminal-bench-2-1 --suite suite-2.1-mid.txt \
  --arm 'bottega@r3:context=64000;apps=problem,files,editor,terminal,notes,tasks,journal' \
  --arm pi --arm 'claude-code:disallowed_tools=WebFetch,WebSearch' \
  --model openrouter/deepseek/deepseek-v4.1-flash --csv results/tb21-dev.csv \
  --timeout-x 2 --agent-timeout-x 1 --concurrency 4
```

An arm is `harness@label:key=value;key=value` — the label keeps two
configurations of one harness apart in the jobs and the CSV; keys are the
adapter's kwargs (Harbor's own for pi and Claude Code). `--timeout-x` scales
the graders' time, `--agent-timeout-x` the agents' alone: 2.1 tasks declare
15–60 minutes, 4.0 tasks eight hours. bottega is told its budget per task
(`--deadline`, from `task.toml` times the multiplier) so the screen can show
the time left. Every job gets a `run.json` saying what it was. Arms start 30
seconds apart, because Harbor's task-package cache races when several runs
download the same task at once.

The suites: `suite-2.1-mid.txt` is the thirteen-task development set
(28–94% pass rates in August, enough to separate harnesses at flash level),
`suite-4.0.txt` the 63 GPU-free 4.0 tasks
lightest first. A `#` comments a line, before or after a name.

`ops/tb21-full.sh` runs the whole of 2.1 and `ops/makeup-21.sh` the trials
a run loses to its environment; `ops/watch.py <job-stamp>` is the anomaly
scan to run every few minutes (harness exceptions, graders that could not
reach the network, stuck trials — which it kills — and fetches of benchmark
files); `ops/full_table.py` prints the matrix with harness errors set apart;
`ops/cost.py` prices a job's tokens at `providers.toml`'s rates, which is the
only cost figure that compares — Claude Code prices whatever model it is given
as if it were Claude. The board in `../board` shows all of it live.

## The providers

`providers.toml` is the one place a provider is described: host, base URL, key
variable, whether it serves the Anthropic messages API, whether it validates its
input strictly, the price of a cached input token, and per model the price
and — for a model the harnesses' own catalogs do not know yet — the context
window and output limit. A model OpenRouter spreads over many providers, at
prices up to 3× apart, has a `route` that pins one: bottega gets it as
`BOTTEGA_OPENROUTER_ROUTING`, pi in its `models.json`, and the price is that
provider's. Claude Code cannot send it, and Claude's price is the same on
every route. A model is `provider/model` everywhere
(`openrouter/deepseek/deepseek-v4.1-flash`, `cerebras/qwen-3.8-27b`), and the
first segment decides the rest: the firewall's allow-list, the key each harness
is handed, the endpoint entry generated into bottega's settings and pi's
`models.json` inside the container, the price every trial is billed at, and
whether Claude Code — which speaks only the messages API — is pointed at the
provider or at the proxy. `ops/messages-proxy.sh` runs LiteLLM on the host as
that translator, configured from the same file, and `ops/proxy_hooks.py` takes
out of Claude Code's requests what a strict provider refuses: a system turn
that is not first, and replayed thinking. No arm sends thinking controls; the
model thinks as the provider defaults, the same for every harness. Adding a
provider is adding a table.

A provider's rate limit sets the pace of a run more than the machine does:
`--concurrency bottega@r3=2,pi=3,claude-code=3` takes a number per arm, because
the harnesses differ several-fold in tokens per trial-minute, and
`--sequential` runs the arms one after another so a shared limit does not
throttle whichever asks most.

## The network

The containers reach the model API, the package registries and DNS, and
nothing else (`ops/block-net.sh`, an iptables chain off `DOCKER-USER`;
`ops/unblock-net.sh` lifts it; reapply after a reboot). The reason is
recorded in the audit lines of the runs that had the internet: given it,
pi `curl`ed and Claude Code `WebFetch`ed the Exercism tests behind the Aider
polyglot tasks, and Claude Code searched for and fetched a Terminal-Bench
task's `solution/solve.sh`, then tried a CDN mirror of it when GitHub was
refused. GitHub therefore stays blocked, and `raw.githubusercontent.com` is
pinned to nowhere inside every container; the few graders that clone from
GitHub (`sam-cell-seg`, `fix-ocaml-gc`, `train-fasttext`, `pytorch-model-cli`)
are run separately with it allowed and their agent logs audited. Claude Code
runs with its web tools disabled, since its search does not go through the
container. Registries are allowed by CDN range, not by one lookup's answer —
Debian's mirrors and PyPI's files sit on Fastly, Ubuntu's on Canonical's own
ranges — because apt against a refused address hung a command for ten of a
run's fifteen minutes.

## Grading offline

Terminal-Bench graders install their own tools at grading time: 2.1's
`test.sh` curls uv from astral.sh (which downloads from GitHub) and asks uv
for a Python; Aider's Java graders download a Gradle distribution from GitHub
releases. Cut off, a grader fails silently as "no reward file", which reads
exactly like the agent failing. `grader-cache.yaml` mounts a shared uv cache,
uv and uvx for both architectures (shims that exec `$(uname -m)/uv`) and a
managed Python 3.13, all built by `ops/uv-mounts.sh` under `~/harbor-uv` — by
the same uv the graders pin, because a newer one writes a layout it does not
read; with them on the path the installer's failure is harmless. `bench.py`
refuses to run without the bin directory filled. The board and
`ops/watch.py` count a grader as offline only when its tests never ran.

4.x tasks grade in a separate verifier container, many with rewardkit's
sandboxed runner, which will not start while `/logs` is writable by others
and not sticky — and Harbor 0.25–0.27 leaves it `777`
(harbor-framework/harbor#4469). `trusted_logs.py` is Harbor's verifier with
`chmod +t /logs` first; `bench.py` passes it as `--verifier`, and
`harbor trial regrade --verifier trusted_logs:TrustedLogsVerifier` grades a
trial recorded before it. The host names the agent's container pins live in
`host-pins.yaml`, left out for a task whose main service joins a sidecar's
network (Docker refuses both at once).

## The adapters

`bottega_agent.py` uploads node and this repository as one tarball each —
built once per process, not per trial — and runs `bottega solve` with the
host contract pointed under `/logs/agent`, so the summary and the
trajectory of every step survive the container, including when the trial
times out. The launcher is mode 755, because one image runs the agent as
`nobody`. `offline_agents.py` installs Claude Code and pi from the cached
artifacts, picked by the container's architecture. The apps a run gets are
the local ones with `problem` in place of `chat`: a benchmark is a
conversation with nobody, and the run ends when the agent says `solved`.

## What a run is not

One attempt per task. On 13 tasks that is ±2 tasks of noise; on 88 the
failure sets still differ between runs of the same harness. Compare on the
tasks every arm finished without a harness error, keep the harness errors in
a separate column, and read the per-task matrix before the totals.
