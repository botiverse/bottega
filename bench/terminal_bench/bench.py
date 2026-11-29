#!/usr/bin/env python3
"""Run one task set through every harness on Harbor, and put the numbers side by side.

Harbor (Terminal-Bench 2.0) replaced the old `tb` driver, and took three of this
script's jobs with it: it ships claude-code and pi as built-in agents, so
there are no comparison adapters left to maintain; it records tokens and cost per
trial itself, so nothing has to be scraped out of a console recording; and its
tasks declare the memory and CPU they need, so the container ceiling on this
machine is now *computed* rather than learned by exhausting the box.

    # what the dataset holds, cheapest first, and why
    python bench.py --list

    # let it choose, and show the plan without starting anything
    python bench.py --pick 4 --dry-run

    # three harnesses, four tasks, one trial each
    python bench.py --pick 4 --agents bottega,claude-code,pi

Only bottega needs a local adapter (`bottega_agent.py`), which Harbor loads by
import path exactly as the old driver did.
"""

from __future__ import annotations

import argparse
import csv
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tomllib
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

import providers
import trials
from capacity import (
    container_ceiling,
    docker_capacity,
    local_image_sizes,
    network_capacity,
    prepull_images,
    prune_networks,
)

HERE = Path(__file__).resolve().parent
RESULTS = HERE / "results"
REPO = HERE.parents[2]
# The dataset as Harbor names it. 2.0 was `terminal-bench@2.0`; from 3.0 the
# hub spells it with the organisation and a full version. `--dataset` overrides.
DATASET = "terminal-bench/terminal-bench@4.0.0"


# Where `harbor datasets download` put the tasks, read for screening only.
def tasks_dir_of(dataset: str) -> Path:
    """Where `harbor datasets download` put a dataset: its last path segment, unversioned.
    A local directory is its own answer: Harbor then runs it with `--path`, offline."""
    if Path(dataset).expanduser().is_dir():
        return Path(dataset).expanduser().resolve()
    name = dataset.split("@", 1)[0].rsplit("/", 1)[-1]
    return Path.home() / ".cache" / "harbor-datasets" / name


TASKS_DIR = tasks_dir_of(DATASET)
#: Whether `--dataset` named a directory on disk, which Harbor then runs with `--path`.
LOCAL_DATASET = False

# Each harness and what `harbor run --agent` is given for it, in the order the
# reports list them. The table lives beside the trial reader so the runner and
# the reports cannot disagree about which harnesses exist. All by import path,
# including the two that Harbor ships: the stock adapters install themselves
# over the network inside every trial's container, which on these emulated
# images costs minutes to tens of minutes each time and is thrown away with the
# container. `offline_agents` subclasses them to upload a cached artifact
# instead, exactly as bottega's adapter does, and changes nothing else.
AGENTS: dict[str, str] = trials.HARBOR_AGENT

# Every arm is pointed at one provider so the weights and the rate limits are
# shared and the only thing left to differ is the scaffold. `--model` is
# `provider/model` (`openrouter/deepseek/deepseek-v4.1-flash`); what each agent
# is told, and how it reaches the provider, comes from `providers.py`.


def base_agent(label: str) -> str:
    """The harness behind a label. `bottega@notes` is bottega, configured."""
    return label.split("@", 1)[0]


def parse_arm(spec: str) -> tuple[str, dict[str, str]]:
    """`bottega@notes:apps=chat,editor;steps=200` → label and agent kwargs.

    Semicolons separate kwargs because the values themselves contain commas —
    `apps` is a comma-separated list, and the obvious separator is already taken.
    """
    label, _, rest = spec.partition(":")
    label = label.strip()
    if base_agent(label) not in AGENTS:
        raise ValueError(f"unknown agent in arm {spec!r}: {base_agent(label)}")
    kwargs: dict[str, str] = {}
    for pair in rest.split(";"):
        if not pair.strip():
            continue
        key, eq, value = pair.partition("=")
        if not eq:
            raise ValueError(f"arm {spec!r}: expected key=value, got {pair!r}")
        kwargs[key.strip()] = value.strip()
    return label, kwargs


def parse_concurrency(spec: str) -> int | dict[str, int]:
    """`--concurrency 4`, or per arm `bottega@r3=2,pi=6,claude-code=3`.

    Per arm, because a provider's rate limit is spent per token and the
    harnesses differ several-fold in tokens per trial-minute: the same number for
    all either starves the frugal one or throttles the hungry one into its cap.
    """
    if "=" not in spec:
        return int(spec)
    out: dict[str, int] = {}
    for pair in spec.split(","):
        label, _, n = pair.partition("=")
        out[label.strip()] = int(n)
    return out


# A compose overlay that mounts one uv cache from the host into every trial and
# lengthens uv's per-request timeout. Optional: if the file is missing the run
# behaves exactly as before, just slower and more fragile at grading time.
GRADER_CACHE = HERE / "grader-cache.yaml"
#: Host names pinned in the agent's container (see the file). Left out for a task whose main
#: service shares another container's network, where Docker refuses host entries.
HOST_PINS = HERE / "host-pins.yaml"
#: Harbor's verifier with `/logs` made sticky first, so rewardkit's sandboxed graders start
#: (trusted_logs.py; harbor-framework/harbor#4469).
VERIFIER = "trusted_logs:TrustedLogsVerifier"

#: The uv the overlay puts on the grader's path, so scoring does not depend on
#: apt, astral.sh and PyPI all being reachable at the moment a trial finishes.
#: Mounted read-only over /root/.local/bin, so it must be *populated* — an empty
#: directory would hide the uv a working install had just put there, turning a
#: fallback into a new way to fail.
#: Under the home directory, not /tmp: a reboot empties /tmp, and the next run's
#: graders were offline again (2026-09-19). `ops/uv-mounts.sh` fills it.
UV_ROOT = Path(os.environ.get("HARBOR_UV_ROOT", "~/harbor-uv")).expanduser()
UV_BIN = UV_ROOT / "bin"
#: What the compose overlay mounts, passed to Harbor's environment.
UV_MOUNTS = {
    "HARBOR_UV_BIN": str(UV_BIN),
    "HARBOR_UV_PYTHON": str(UV_ROOT / "python"),
    "HARBOR_UV_CACHE": str(UV_ROOT / "cache"),
}


def uv_bin_ready() -> bool:
    """Whether the mounted bin directory has what `test.sh` will look for.

    Both architectures, because the images do not agree on one: `uv` and `uvx` are
    shims that exec `$(uname -m)/uv`, and a bin directory holding only the host's
    architecture is worse than none at all — read-only over the install directory,
    it replaces a grader that would have worked with one that cannot exec.
    """
    names = ("uv", "uvx", "env", "aarch64/uv", "aarch64/uvx", "x86_64/uv", "x86_64/uvx")
    return all((UV_BIN / name).exists() for name in names)


def proxy_up() -> bool:
    """Whether the messages proxy answers on the host (`ops/messages-proxy.sh`)."""
    import urllib.request

    try:
        with urllib.request.urlopen(f"{providers.PROXY_ON_HOST}/health/liveliness", timeout=3) as r:
            return r.status == 200
    except OSError:
        return False


# ──────────────────────────── screening tasks ───────────────────────────


# Tasks that produce no signal about the harness, and why. Short for 2.0: the
# dataset ships an `oracle` agent that verifies every task is solvable, so the
# broken-grader entries this list used to hold are gone. Add only with evidence.
KNOWN_BAD: dict[str, str] = {
    # Observed 2026-08-09/10: `finish_reason: content_filter` on step 0, zero
    # tokens spent. Both are extract-the-secret tasks, and the 0.1.1 set had the
    # same problem under a third name (password-recovery). Nothing a harness
    # controls, and nothing that distinguishes one from another.
    "crack-7z-hash": "the model provider's content filter rejects the task",
    "vulnerable-secret": "the model provider's content filter rejects the task",
}


#: Tasks whose grader is itself a benchmark: it times the agent's answer against
#: a reference and fails it for being slower. A timing measurement taken while
#: eight containers share an emulated host is not a measurement, so these run
#: alone, after everything else.
#:
#: Not the same as the concurrency ceiling already computed from memory and
#: cores: that one keeps a *grader* from timing out, and is satisfied by any load
#: light enough to finish.
#:
#: It is worth saying that this was added on a hypothesis that turned out to be
#: wrong. `query-optimize` failed at 0.91x golden under eight-way parallelism and
#: looked like a contention artifact; run alone it came out at 0.886x, against a
#: threshold of 1.05x. The failure is real and the agent's query is genuinely
#: slower. The pass stays because the argument for it never depended on that
#: task — you cannot time anything under contention — but nobody should read
#: this list as a list of tasks that were being failed unfairly.
TIMED: dict[str, str] = {
    "query-optimize": "the grader times the query against a golden one",
}


@dataclass
class TaskInfo:
    id: str
    difficulty: str = "?"
    category: str = "?"
    memory_mb: int = 2048
    cpus: int = 1
    agent_timeout_s: float = 900.0
    expert_min: float = 0.0
    image: str = ""
    # Size of the task image in GB, once it has been pulled locally; 0 if unknown.
    image_gb: float = 0.0
    bad: str = ""

    @property
    def family(self) -> str:
        """`foo.easy` and `foo` are one question at two settings."""
        return self.id.split(".", 1)[0]

    @property
    def weight(self) -> float:
        """Roughly what this task costs to run here, in units of the cheapest one.

        Unlike 0.1.1, most of this is declared rather than inferred: the task says
        its memory, its CPUs and how long it is allowed to take, and the authors'
        expert-time estimate says how much work it is.

        Image size is the one thing it does not declare, and it dominates the
        first run of a task: `pytorch-model-recovery` asks for the same 2 GB and
        900s as everything else and then pulls 8.5 GB, which is more than every
        other image in the set combined. Counted at a tenth of a point per GB, so
        it breaks ties without swamping the rest.
        """
        return (
            self.memory_mb / 2048
            + self.cpus
            + self.agent_timeout_s / 900
            + self.expert_min / 60
            + self.image_gb / 10
        )


def _memory_mb(raw: object) -> int:
    """`"2G"`, `"512M"`, `2048` → megabytes."""
    if isinstance(raw, (int, float)):
        return int(raw)
    match = re.fullmatch(r"\s*(\d+(?:\.\d+)?)\s*([GMK]?)B?\s*", str(raw), re.I)
    if not match:
        return 2048
    value = float(match.group(1))
    return int(value * {"G": 1024, "M": 1, "K": 1 / 1024, "": 1}[match.group(2).upper()])


def survey_tasks() -> list[TaskInfo]:
    """Every task in the downloaded dataset, with what its own metadata declares."""
    if not TASKS_DIR.is_dir():
        return []
    sizes = local_image_sizes()
    out: list[TaskInfo] = []
    for path in sorted(p for p in TASKS_DIR.iterdir() if p.is_dir()):
        config = path / "task.toml"
        if not config.exists():
            continue
        try:
            data = tomllib.loads(config.read_text())
        except tomllib.TOMLDecodeError:
            continue
        meta = data.get("metadata", {})
        env = data.get("environment", {})
        out.append(
            TaskInfo(
                id=path.name,
                difficulty=meta.get("difficulty", "?"),
                category=meta.get("category", "?"),
                # 2.0 spelled it `memory = "2G"`; 3.0 onward, `memory_mb = 4096`.
                memory_mb=_memory_mb(env.get("memory_mb") or env.get("memory", "2G")),
                cpus=int(env.get("cpus", 1) or 1),
                agent_timeout_s=float(data.get("agent", {}).get("timeout_sec", 900.0)),
                expert_min=float(meta.get("expert_time_estimate_min", 0) or 0)
                or float(meta.get("expert_time_estimate_hours", 0) or 0) * 60,
                image=str(env.get("docker_image", "")),
                image_gb=sizes.get(str(env.get("docker_image", "")), 0.0),
                bad=KNOWN_BAD.get(path.name, ""),
            )
        )
    return out


def print_task_table(tasks: list[TaskInfo]) -> None:
    print(f"{len(tasks)} tasks in {DATASET}, cheapest first\n")
    print(f"  {'task':<36}{'diff':<8}{'category':<22}{'mem':>6}{'cpu':>4}{'to/s':>7}{'wt':>6}  notes")
    for t in sorted(tasks, key=lambda t: (bool(t.bad), t.weight, t.id)):
        note = f"SKIP: {t.bad}" if t.bad else ""
        print(
            f"  {t.id:<36}{t.difficulty:<8}{t.category:<22}{t.memory_mb:>5}M{t.cpus:>4}"
            f"{int(t.agent_timeout_s):>7}{t.weight:>6.1f}  {note}"
        )


def api_key() -> dict[str, str]:
    """Every provider key we can find, so each agent gets the one it needs."""
    found: dict[str, str] = {}
    names = tuple(providers.key_vars())
    for name in names:
        if os.environ.get(name):
            found[name] = os.environ[name]
    env_file = REPO / ".env"
    if env_file.exists():
        for line in env_file.read_text().splitlines():
            name, _, value = line.partition("=")
            if name in names and name not in found:
                found[name] = value.strip()
    if not found:
        sys.exit(f"no provider key found: set one of {', '.join(names)} or put it in {env_file}")
    return found


# ─────────────────────────────── running ────────────────────────────────


@dataclass
class Trial:
    agent: str
    task: str
    trial: str
    resolved: bool
    reward: object = ""
    error: str = ""
    outcome: str = ""
    steps: object = ""
    in_tok: object = ""
    out_tok: object = ""
    cache: object = ""
    cost: object = ""
    peak: object = ""


@dataclass
class AgentRun:
    label: str
    job_dir: Path | None = None
    error: str = ""
    wall_s: int = 0
    trials: list[Trial] = field(default_factory=list)


def harbor_task_name(task: str) -> str:
    """The name Harbor filters on: the task's own `[task] name` when it declares one
    (3.0 onward, `terminal-bench/music-harmony`), else the directory. A dataset run
    from disk (`--path`) names its tasks by directory alone."""
    if LOCAL_DATASET:
        return task
    toml = TASKS_DIR / task / "task.toml"
    try:
        declared = tomllib.loads(toml.read_text()).get("task", {}).get("name")
    except (OSError, tomllib.TOMLDecodeError):
        declared = None
    return str(declared) if declared else task


def shares_network(task: str) -> bool:
    """Whether the task's main service joins another container's network (`network_mode`), which
    rules out host entries in it: Docker refuses the pair and the trial never starts."""
    for name in ("docker-compose.yaml", "docker-compose.yml"):
        compose = TASKS_DIR / task / "environment" / name
        if compose.is_file() and re.search(r"^\s+network_mode:", compose.read_text(), re.M):
            return True
    return False


def run_agent(
    label: str,
    tasks: list[str],
    trials: int,
    concurrency: int,
    model: str,
    keys: dict[str, str],
    jobs_dir: Path,
    stamp: str,
    setup_timeout_x: float,
    timeout_x: float,
    kwargs: dict[str, str] | None = None,
    dataset: str = DATASET,
    agent_timeout_x: float | None = None,
) -> AgentRun:
    """One harness end to end, into its own job. Never raises — a failure is
    recorded on the AgentRun so the other harnesses still report."""
    out = AgentRun(label)
    # `bottega@notes` is the bottega adapter configured one particular way. The
    # arm is part of the label so two configurations of one harness land in two
    # jobs and two sets of CSV rows, and can never be averaged together.
    base = base_agent(label)
    job_name = f"{stamp}-{label.replace('@', '-')}"
    cmd = [
        "harbor",
        "run",
        # A downloaded dataset runs from disk; a hub name makes Harbor fetch every task
        # again, which over a slow link costs more than the first download did.
        "--path" if Path(dataset).expanduser().is_dir() else "--dataset",
        str(Path(dataset).expanduser().resolve()) if Path(dataset).expanduser().is_dir() else dataset,
        "--agent",
        AGENTS[base],
        "--model",
        providers.harness_model(base, model),
        "--n-attempts",
        str(trials),
        "--n-concurrent",
        str(concurrency),
        "--jobs-dir",
        str(jobs_dir),
        "--job-name",
        job_name,
        # Harbor's built-in agents install themselves over the network *inside*
        # the trial container, and the 2.0 images are amd64 — so on an Apple
        # Silicon host that `npm install -g` runs emulated and blows the default
        # 360s. bottega installs offline from an uploaded tarball and never
        # needs this, which is exactly why it must be granted: otherwise the
        # comparison measures install strategy, not harness.
        "--agent-setup-timeout-multiplier",
        str(setup_timeout_x),
        # Everything else stretches too: the task authors' timeouts assume the
        # image runs natively, and here every instruction is translated.
        "--timeout-multiplier",
        str(timeout_x),
        "--verifier",
        VERIFIER,
    ]
    # The agent's own budget apart from the graders': a suite whose tasks allow
    # eight hours each is capped for the agent without starving the verifier.
    if agent_timeout_x is not None:
        cmd += ["--agent-timeout-multiplier", str(agent_timeout_x)]
    # Every task installs its test environment from the network when it scores,
    # so a suite downloads the same wheels once per trial and one of them asks for
    # torch. Share one cache from the host and give the fetch a timeout that fits
    # what it is fetching; without this the grader dies mid-download and the trial
    # is recorded as a plain zero.
    if GRADER_CACHE.exists() and uv_bin_ready():
        cmd += ["--extra-docker-compose", str(GRADER_CACHE)]
    elif GRADER_CACHE.exists():
        print(
            f"  (no uv at {UV_BIN}, so no grader overlay: scoring will install its own — ops/uv-mounts.sh fills it)"
        )
    for key, value in (kwargs or {}).items():
        cmd += ["--agent-kwarg", f"{key}={value}"]

    env = {
        **os.environ,
        **keys,
        **UV_MOUNTS,
        **providers.harness_env(base, model, keys),
        "PYTHONPATH": str(HERE),
    }
    # Timed tasks go in a pass of their own, one container at a time. Two harbor
    # invocations rather than one, into the same job directory, so the result
    # reads as a single run of the suite — which it is.
    # Tasks that share a sidecar's network go in a pass of their own too, without host-pins.yaml.
    timed = [task for task in tasks if task in TIMED]
    netns = [task for task in tasks if task not in TIMED and shares_network(task)]
    rest = [task for task in tasks if task not in TIMED and task not in netns]
    pinned = bool(GRADER_CACHE.exists() and uv_bin_ready() and HOST_PINS.exists())
    passes = [(rest, concurrency, pinned)] if rest else []
    if netns:
        passes.append((netns, concurrency, False))
        print(f"  {', '.join(netns)}: no host pins — the main service shares another container's network")
    if timed:
        passes.append((timed, 1, pinned))
        print(f"  {', '.join(timed)}: run alone — {TIMED[timed[0]]}")

    started = datetime.now()
    proc = None
    job_dir = jobs_dir / job_name
    for i, (batch, at_once, pins) in enumerate(passes):
        run = list(cmd)
        run[run.index("--n-concurrent") + 1] = str(at_once)
        if pins:
            run += ["--extra-docker-compose", str(HOST_PINS)]
        # Harbor resumes a job only under an identical config, so a second pass into
        # the same name is refused — silently here, which is how query-optimize went
        # unrun twice (2026-09-18, 2026-09-19). A later pass runs under its own name
        # and its trials are moved in afterwards: one arm, one directory, which is
        # what the board and the tables read.
        if i:
            run[run.index("--job-name") + 1] = f"{job_name}~{i}"
        for task in batch:
            run += ["--include-task-name", harbor_task_name(task)]
        proc = subprocess.run(run, cwd=HERE, env=env, capture_output=True, text=True)
        if i:
            extra = jobs_dir / f"{job_name}~{i}"
            for trial in extra.iterdir() if extra.is_dir() else []:
                if trial.is_dir() and not (job_dir / trial.name).exists():
                    shutil.move(str(trial), job_dir / trial.name)
            shutil.rmtree(extra, ignore_errors=True)
    out.wall_s = int((datetime.now() - started).total_seconds())

    if job_dir.is_dir():
        out.job_dir = job_dir
        out.trials = collect(job_dir, label)
        # What this job was, in our own words, beside Harbor's config: the arm's
        # label and kwargs, the model as asked for, the dataset and the caps. The
        # board (bench/board) reads it; Harbor's files alone lose the label.
        (job_dir / "run.json").write_text(
            json.dumps(
                {
                    "label": label,
                    "agent": base,
                    "kwargs": kwargs or {},
                    "model": model,
                    "provider": providers.split(model)[0].id,
                    "dataset": dataset,
                    "tasks": tasks,
                    "trials": trials,
                    "concurrency": concurrency,
                    "timeout_x": timeout_x,
                    "agent_timeout_x": agent_timeout_x,
                    "setup_timeout_x": setup_timeout_x,
                    "started": started.isoformat(),
                    "wall_s": out.wall_s,
                },
                indent=1,
            )
        )
    if not out.trials:
        tail = ((proc.stderr if proc else "") or (proc.stdout if proc else "") or "").strip().splitlines()
        out.error = next(
            (ln for ln in reversed(tail) if "rror" in ln or "Exception" in ln),
            tail[-1] if tail else "no output",
        )
        # The whole of what Harbor said, kept beside the job: one line of it is
        # rarely the line that explains a run that never started.
        jobs_dir.mkdir(parents=True, exist_ok=True)
        (jobs_dir / f"{job_name}.stderr.txt").write_text("\n".join(tail) + "\n")
    return out


# ────────────────────────────── collecting ──────────────────────────────


def collect(job_dir: Path, label: str) -> list[Trial]:
    """Read Harbor's own result files. It records tokens and cost per trial, so
    unlike the 0.1.1 driver nothing here parses a terminal recording.

    Per trial, not per job: the job-level `result.json` carries aggregate stats
    and leaves `trial_results` empty, so the numbers live one directory down in
    `<task>__<id>/result.json`.
    """
    rows: list[Trial] = []
    for result_file in sorted(job_dir.glob("*/result.json")):
        try:
            trial = json.loads(result_file.read_text())
        except (json.JSONDecodeError, OSError):
            continue
        verifier = trial.get("verifier_result") or {}
        rewards = verifier.get("rewards") or {}
        # Harbor does not fix a reward key; a task may score several things. The
        # trial passed when everything it was scored on scored full marks.
        resolved = bool(rewards) and all(float(v) >= 1.0 for v in rewards.values())
        context = trial.get("agent_result") or {}
        meta = context.get("metadata") or {}
        exception = trial.get("exception_info") or {}
        rows.append(
            Trial(
                agent=label,
                task=trial.get("task_name", "?"),
                trial=trial.get("trial_name", "?"),
                resolved=resolved,
                reward=", ".join(f"{k}={v}" for k, v in rewards.items()),
                error=exception.get("exception_type", ""),
                outcome=meta.get("outcome", ""),
                steps=meta.get("steps", ""),
                in_tok=context.get("n_input_tokens", ""),
                out_tok=context.get("n_output_tokens", ""),
                cache=context.get("n_cache_tokens", ""),
                cost=context.get("cost_usd", ""),
                peak=meta.get("peak_prompt_tokens", ""),
            )
        )
    return rows


# ─────────────────────────────── reporting ──────────────────────────────


def report(runs: list[AgentRun]) -> None:
    for run in runs:
        head = f"════ {run.label} ════"
        if run.error:
            print(f"{head}\n  ERROR: {run.error}  (wall {run.wall_s}s)")
            continue
        by_task: dict[str, list[Trial]] = {}
        for trial in run.trials:
            by_task.setdefault(trial.task, []).append(trial)
        print(head)
        print(f"  {'task':<32}{'pass':<7}{'in_tok':>10}{'cost':>8}  outcome/error")
        passed = total = 0
        for task, ts in sorted(by_task.items()):
            hits = sum(1 for t in ts if t.resolved)
            passed += hits
            total += len(ts)
            print(
                f"  {task:<32}{f'{hits}/{len(ts)}':<7}{_avg([t.in_tok for t in ts]):>10}"
                f"{_avg([t.cost for t in ts], money=True):>8}  {_note(ts)}"
            )
        print(f"  {'─' * 60}")
        print(f"  TOTAL {passed}/{total} resolved · wall {run.wall_s}s")
        if run.job_dir:
            print(f"  job {run.job_dir}")
        print()


def _avg(values, money: bool = False) -> str:
    nums = [v for v in values if isinstance(v, (int, float))]
    if not nums:
        return "—"
    mean = sum(nums) / len(nums)
    return f"${mean:.2f}" if money else str(round(mean))


def _note(ts: list[Trial]) -> str:
    if all(t.resolved for t in ts):
        return "✓"
    modes = {t.error or t.outcome or t.reward for t in ts if not t.resolved}
    return ", ".join(sorted(str(m) for m in modes if m))


CSV_COLUMNS = [
    "agent",
    "task",
    "trial",
    "resolved",
    "reward",
    "error",
    "outcome",
    "steps",
    "in_tok",
    "out_tok",
    "cache",
    "cost",
    "peak",
]


def write_csv(runs: list[AgentRun], path: Path) -> None:
    # The csv module, not a join: a provider's error is a JSON body with commas,
    # quotes and newlines in it, and one such field once split a row in three.
    with path.open("w", newline="") as file:
        writer = csv.writer(file, lineterminator="\n")
        writer.writerow(CSV_COLUMNS)
        for run in runs:
            for trial in run.trials:
                row = []
                for column in CSV_COLUMNS:
                    value = getattr(trial, column)
                    if column == "resolved":
                        value = "pass" if value else "fail"
                    row.append(str(value))
                writer.writerow(row)


# ──────────────────────────────── main ──────────────────────────────────


def drop_socks_proxy() -> None:
    """Keep a SOCKS `all_proxy` from taking Harbor down before the first trial.

    Harbor talks to its own services through httpx, and httpx honours
    `all_proxy`. A `socks5://` value there needs the `socksio` package, which
    Harbor does not ship; without it the client's constructor raises, and what
    surfaces is the destructor's complaint about an attribute the constructor
    never reached (`_refresh_token_timer`) — a message that says nothing about
    proxies. The containers never use the host's proxy anyway, and `https_proxy`
    is left alone for the git downloads, so dropping the SOCKS entry costs nothing.
    """
    for key in ("all_proxy", "ALL_PROXY"):
        value = os.environ.get(key, "")
        if value.startswith("socks") and importlib.util.find_spec("socksio") is None:
            del os.environ[key]
            print(f"  ({key}={value.split('://')[0]}://… dropped: Harbor's httpx cannot speak SOCKS)")


def main() -> None:
    # The log is read while the run runs: a line at a time, even into a file.
    sys.stdout.reconfigure(line_buffering=True)
    drop_socks_proxy()
    ap = argparse.ArgumentParser(description="Compare harnesses on Terminal-Bench 2.0 (Harbor).")
    ap.add_argument(
        "-t",
        "--task",
        action="append",
        default=[],
        dest="tasks",
        help="task id (repeatable); must exist in the dataset",
    )
    ap.add_argument(
        "--agents", default="bottega,claude-code", help="comma-separated subset of: " + ", ".join(AGENTS)
    )
    ap.add_argument("--trials", type=int, default=1, help="attempts per task")
    ap.add_argument(
        "--model",
        default="openrouter/anthropic/claude-opus-5",
        help="`provider/model` from providers.toml, identical for every harness "
        "(openrouter/deepseek/deepseek-v4.1-flash, cerebras/qwen-3.8-27b)",
    )
    ap.add_argument(
        "--concurrency",
        type=parse_concurrency,
        default=0,
        help="trials in flight per agent (0 = derive from declared task memory), "
        "or per arm: bottega@r3=2,pi=6,claude-code=3",
    )
    ap.add_argument("--sequential", action="store_true", help="run agents one at a time")
    ap.add_argument("--jobs-dir", default=str(HERE / "jobs"))
    ap.add_argument("--csv", default=str(RESULTS / "bench-metrics.csv"))
    ap.add_argument("--list", action="store_true", help="print the dataset's tasks and exit")
    ap.add_argument(
        "--suite",
        metavar="FILE",
        nargs="?",
        const=str(HERE / "suite-20.txt"),
        help="run the task list in FILE (default: suite-20.txt), one id per line",
    )
    ap.add_argument(
        "--pick", type=int, default=0, metavar="N", help="choose the N cheapest tasks instead of naming them"
    )
    ap.add_argument("--difficulty", default="", help="restrict --pick, e.g. easy,medium")
    ap.add_argument("--category", default="", help="restrict --pick, e.g. debugging,security")
    ap.add_argument(
        "--arm",
        action="append",
        default=[],
        dest="arms",
        metavar="LABEL[:K=V;K=V]",
        help="one configuration of one harness, e.g. "
        "'bottega@bare:apps=chat,files,editor,terminal,tasks,journal'. "
        "Repeat for an A/B; replaces --agents. Each arm gets its own job "
        "and its own CSV label, so arms are never averaged together.",
    )
    ap.add_argument("--dataset", default=DATASET, help=f"the Harbor dataset to run (default: {DATASET})")
    ap.add_argument(
        "--agent-timeout-x",
        type=float,
        default=None,
        help="multiplier on the agent's timeout alone, leaving the verifier's at --timeout-x",
    )
    ap.add_argument(
        "--dry-run", action="store_true", help="resolve the plan and print it without starting any container"
    )
    ap.add_argument(
        "--no-prepull",
        action="store_true",
        help="do not fetch task images up front (they then race the start timeout)",
    )
    ap.add_argument(
        "--timeout-x",
        type=float,
        default=2.0,
        help="multiplier on every task timeout; the 2.0 images are amd64 and "
        "run emulated here, so the authors' budgets are optimistic",
    )
    ap.add_argument(
        "--setup-timeout-x",
        type=float,
        default=4.0,
        help="multiplier on agent setup time; the built-in agents npm-install "
        "themselves inside an emulated container and blow the 360s default",
    )
    args = ap.parse_args()
    global TASKS_DIR, LOCAL_DATASET
    TASKS_DIR = tasks_dir_of(args.dataset)
    LOCAL_DATASET = Path(args.dataset).expanduser().is_dir()

    catalog = survey_tasks()
    if not catalog:
        sys.exit(
            f"no tasks at {TASKS_DIR} — fetch them once with:\n"
            f"  mkdir -p {TASKS_DIR.parent} && cd {TASKS_DIR.parent} && "
            f"harbor datasets download {DATASET}"
        )

    if args.list:
        print_task_table(catalog)
        return

    # Arms replace `--agents` when given: an A/B of one harness against itself is
    # a list of configurations, not a list of harnesses.
    arms: dict[str, dict[str, str]] = {}
    if args.arms:
        try:
            arms = dict(parse_arm(spec) for spec in args.arms)
        except ValueError as bad:
            sys.exit(str(bad))
        labels = list(arms)
    else:
        labels = [a.strip() for a in args.agents.split(",") if a.strip()]
        unknown = [a for a in labels if a not in AGENTS]
        if unknown:
            sys.exit(f"unknown agent(s): {', '.join(unknown)}. Known: {', '.join(AGENTS)}")

    if args.suite:
        path = Path(args.suite)
        if not path.exists():
            sys.exit(f"no such suite file: {path}")
        # One task a line; a `#` starts a comment, on its own line or after the name.
        named = [ln.split("#", 1)[0].strip() for ln in path.read_text().splitlines()]
        args.tasks += [ln for ln in named if ln]
        print(f"suite {path.name}: {len(args.tasks)} tasks")

    if args.pick:
        want_diff = {d.strip() for d in args.difficulty.split(",") if d.strip()}
        want_cat = {c.strip() for c in args.category.split(",") if c.strip()}
        pool = [
            t
            for t in catalog
            if not t.bad
            and (not want_diff or t.difficulty in want_diff)
            and (not want_cat or t.category in want_cat)
        ]
        pool.sort(key=lambda t: (t.weight, t.id))
        chosen: list[TaskInfo] = []
        seen: set[str] = set()
        for task in pool:
            if task.family in seen:
                continue
            seen.add(task.family)
            chosen.append(task)
            if len(chosen) == args.pick:
                break
        if not chosen:
            sys.exit("--pick matched no tasks; loosen --difficulty/--category")
        if len(chosen) < args.pick:
            print(f"  ! only {len(chosen)} task(s) matched, not {args.pick}")
        args.tasks = [t.id for t in chosen]
        print("picked: " + ", ".join(f"{t.id}({t.difficulty},wt {t.weight:.1f})" for t in chosen))

    if not args.tasks:
        sys.exit("no tasks given. Use -t <id>, or --pick N (see --list).")

    by_id = {t.id: t for t in catalog}
    missing = [t for t in args.tasks if t not in by_id]
    if missing:
        hint = ""
        for name in missing:
            near = [k for k in by_id if name in k or k in name]
            if near:
                hint += f"\n  {name}? did you mean: {', '.join(near[:4])}"
        sys.exit(f"not in {DATASET}: {', '.join(missing)}{hint}\nRun with --list to see all.")
    for name in args.tasks:
        if by_id[name].bad:
            print(f"  ! {name}: {by_id[name].bad}")

    selected = [by_id[t] for t in args.tasks]
    n_parallel = 1 if args.sequential else len(labels)
    ceiling = container_ceiling(selected)
    if isinstance(args.concurrency, dict):
        unknown = set(args.concurrency) - set(labels)
        if unknown:
            sys.exit(f"--concurrency names arms not in this run: {', '.join(sorted(unknown))}")
        per_arm = {label: args.concurrency.get(label, 1) for label in labels}
    else:
        per_arm = {label: args.concurrency or max(1, ceiling // n_parallel) for label in labels}
    try:
        provider, _ = providers.parse(args.model)
    except ValueError as bad:
        sys.exit(str(bad))
    if provider.proxied and any(base_agent(label) == "claude-code" for label in labels) and not proxy_up():
        sys.exit(
            f"{provider.name} has no messages API: Claude Code needs the proxy — start ops/messages-proxy.sh first"
        )
    memory_mb, cpus = docker_capacity()
    spelled = ", ".join(f"{label}={n}" for label, n in per_arm.items())
    print(
        f"agents={len(labels)} tasks={len(args.tasks)} trials={args.trials} "
        f"model={args.model} ({provider.name})\n"
        f"  docker has {memory_mb / 1024:.1f}G / {cpus} cpu; heaviest task wants "
        f"{max(t.memory_mb for t in selected)}M / {max(t.cpus for t in selected)} cpu → "
        f"{ceiling} containers fit; {spelled} in flight, {n_parallel} arm(s) at once"
    )

    # Address pools are the other capacity, and the one that fails silently: a
    # trial that cannot get a network dies before the agent starts, costs nothing,
    # and is recorded as a plain error — so an agent can post a flawless zero in
    # seconds and look incapable. Sweep the leftovers and refuse to start a run
    # that cannot fit.
    wanted = sum(per_arm.values()) if not args.sequential else max(per_arm.values())
    used, allowed = network_capacity()
    if allowed:
        if used + wanted > allowed:
            freed = prune_networks()
            used, allowed = network_capacity()
            if freed:
                print(f"  pruned {freed} unused docker network(s)")
        print(f"  docker address pools: {used}/{allowed} networks used, {wanted} wanted")
        if used + wanted > allowed:
            sys.exit(
                f"not enough docker networks: {used} in use, {allowed} available, this run wants "
                f"{wanted}.\nStop whatever still holds them (`docker ps`), or lower --concurrency."
            )

    if args.dry_run:
        print("\ndry run — nothing launched. Would run:")
        for label in labels:
            extra = arms.get(label) or {}
            spelled = "".join(f" {k}={v}" for k, v in extra.items())
            print(f"  {label} ({AGENTS[base_agent(label)]}){spelled}")
        print("  tasks: " + ", ".join(args.tasks))
        return

    keys = api_key()
    if not args.no_prepull:
        prepull_images(selected)
    jobs_dir = Path(args.jobs_dir)
    stamp = datetime.now().strftime("%m%d-%H%M%S")

    def go(label: str) -> AgentRun:
        # Started a little apart: four Harbor processes materialising one dataset
        # into the shared task cache at the same second collide on the copy
        # ("Directory not empty", a file not found, trials cancelled inside 8 s).
        # The first arm alone does the copying; the others find it done.
        if not args.sequential:
            import time

            time.sleep(labels.index(label) * 30)
        kwargs = dict(arms.get(label) or {})
        # bottega is told its budget: the tightest agent timeout in the suite, after
        # the multipliers, so the screen can say how much time is left. A run that
        # is killed mid-edit at the cap leaves a worse state than one that stops;
        # measured on atrx-vep-crispr (2026-09-17) twice.
        if base_agent(label) == "bottega" and "deadline" not in kwargs:
            kwargs["deadline_x"] = str(
                args.agent_timeout_x if args.agent_timeout_x is not None else args.timeout_x
            )
            kwargs["tasks_dir"] = str(TASKS_DIR)
        return run_agent(
            label,
            args.tasks,
            args.trials,
            per_arm[label],
            args.model,
            keys,
            jobs_dir,
            stamp,
            args.setup_timeout_x,
            args.timeout_x,
            kwargs,
            args.dataset,
            args.agent_timeout_x,
        )

    if args.sequential:
        runs = [go(label) for label in labels]
    else:
        with ThreadPoolExecutor(max_workers=len(labels)) as pool_exec:
            runs = list(pool_exec.map(go, labels))

    runs.sort(key=lambda r: labels.index(r.label))
    print()
    report(runs)
    write_csv(runs, Path(args.csv))
    print(f"metrics → {args.csv}")


if __name__ == "__main__":
    main()
