"""Harbor adapters for the bottega runtimes.

Terminal-Bench exists to compare *harnesses*: the agent is pluggable, the tasks
and the grading are not, and Claude Code, Codex and pi are all first-class
built-in agents. So this is the only way to put these runtimes next to them on
equal terms — identical tasks, identical containers, identical scoring, and
(pointing everything at OpenRouter) an identical model underneath.

Every runtime that takes its steps through core's `beginStep`/`finishStep`
honours one contract, and this file is the bench's half of it. A runtime is
given `BOTTEGA_RESULT_FILE` and `BOTTEGA_TRACE_DIR`; it leaves a `RunResult` in
the first and a trajectory in the second; the reader here cannot tell which
runtime it was. `RuntimeAgent` is that reader plus the offline install of the
workspace; a runtime is a subclass that says what to install beside it and
what command line to type:

    BottegaAgent     bottega's own loop, driven by `bottega solve`
    PiBottegaAgent the same world inside pi, driven by `pi --print -e hosts/pi/bottega.ts`

Harbor takes a custom agent as an import path, exactly as terminal-bench 0.2 did:

    harbor run --dataset terminal-bench@2.0 \
        --agent bottega_agent:BottegaAgent --model openrouter/anthropic/claude-opus-5

Everything is installed **offline**. The task base images ship no node, and some
tasks break the network before the agent runs (cron-broken-network cuts egress in
an init script), so a runtime `nvm`/`npm` download is not an option. Instead the
node runtime and the whole app (source *and* node_modules) are uploaded as
tarballs and the install only unpacks them. Nothing touches the network, and
nothing is base64'd through a shell (a 20 MB payload would blow past ARG_MAX).

Everything written under `/logs/agent` in the container is synced back to
`self.logs_dir` on the host after the run, which is how the result summary and
the whole trajectory survive the container — including when the trial times out.
"""

from __future__ import annotations

import json
import os
import shlex
import tarfile
import tempfile
from pathlib import Path
from typing import override

from harbor.agents.capabilities import AgentCapabilities
from harbor.agents.installed.base import BaseInstalledAgent
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

import providers
from offline_agents import CACHE, install_pi_bundle

# The workspace — two levels up from bench/terminal_bench/ — is what ships.
# bottega depends on core/ through a pnpm workspace link, and every package under
# either one's node_modules is a symlink into the workspace's `.pnpm` store, so
# a tarball of bottega alone is a tarball of dangling links. The container gets
# the same shape as the checkout: /opt/bottega/{apps,framework,bottega,core,hosts/pi,node_modules/.pnpm}.
WORKSPACE_ROOT = Path(__file__).resolve().parents[2]
INCLUDE = (
    "apps",
    "framework",
    "bottega/src",
    "bottega/package.json",
    "bottega/node_modules",
    "core/src",
    "core/package.json",
    "core/node_modules",
    "hosts/pi/bottega.ts",
    "hosts/pi/package.json",
    "hosts/pi/node_modules",
)
STORE = "node_modules/.pnpm"
# Store entries the agent never loads: the desktop's Electron, the type checker,
# and the pi types the extension package pins. Together they are most of the
# store's bytes.
STORE_SKIP = ("electron@", "@electron", "typescript@", "@types+", "@earendil-works+pi-coding-agent")

# The container's architecture is not the host's: the Terminal-Bench 2.0 task
# images are linux/amd64, so on an Apple Silicon host they run emulated and need
# an x64 node. Ask the container what it is rather than assuming — a mismatch
# fails as a bare `exit 127: cannot execute: required file not found`, which
# looks like a missing binary and is not.
NODE_BY_MACHINE = {
    "x86_64": "node-linux-x64.tar.gz",
    "amd64": "node-linux-x64.tar.gz",
    "aarch64": "node-linux-arm64.tar.gz",
    "arm64": "node-linux-arm64.tar.gz",
}

# Where the agent writes inside the container. Harbor downloads this whole
# directory to the host after the run, so anything here survives the trial.
AGENT_LOGS = "/logs/agent"
RESULT_FILE = "bottega-result.json"
TRACE_DIR = "trajectory"
# The benchmark's own app set: the local ones. No board — that is a list to
# share with a person, and nobody is here; the agent's own plan is `tasks`.
# An arm's `apps=` overrides it.
BENCH_APPS = "chat,files,editor,terminal,notes,tasks,journal"
# The runtime contract, as environment: where to leave the summary and the
# trajectory, and which apps the run gets. Set for every runtime; the files are
# read by core's `writeResult` and `traceStep`, the apps by each runtime when it
# makes its workspace.
CONTRACT_ENV = {
    "BOTTEGA_RESULT_FILE": f"{AGENT_LOGS}/{RESULT_FILE}",
    "BOTTEGA_TRACE_DIR": f"{AGENT_LOGS}/{TRACE_DIR}",
    "BOTTEGA_APPS": BENCH_APPS,
}


def _dist_tarball() -> Path:
    """Package the app — source and dependencies — into a gzip tarball.

    Harbor runs trials concurrently, so several `BottegaAgent`s call this at
    once. Writing the final path in place means one trial can upload a
    half-written tarball another trial is still gzipping — the upload succeeds,
    the archive is truncated, and the container dies at startup with a missing
    dependency. So build into a process-unique temp file and `os.replace` it into
    place: rename is atomic, so every reader sees either the previous complete
    tarball or the new one, never a partial. Built once per process: a suite
    is a few hundred trials of one build, and gzipping 30k files for each of
    them was a minute of setup a trial (measured 2026-09-16: 74 s of a 219 s
    trial). An edit during a job ships with the next job, not the next trial.
    """
    global _DIST
    if _DIST is not None and _DIST.exists():
        return _DIST
    out = CACHE / "bottega-dist.tar.gz"
    CACHE.mkdir(exist_ok=True)
    tmp = CACHE / f"bottega-dist.{os.getpid()}.tmp.tar.gz"

    def strip(info: tarfile.TarInfo) -> tarfile.TarInfo | None:
        if ".test." in Path(info.name).name:
            return None
        info.uid = info.gid = 0
        info.uname = info.gname = "root"
        return info

    def store_entry(info: tarfile.TarInfo) -> tarfile.TarInfo | None:
        head = Path(info.name).parts[2] if len(Path(info.name).parts) > 2 else ""
        if head.startswith(STORE_SKIP):
            return None
        return strip(info)

    try:
        with tarfile.open(tmp, "w:gz") as tar:
            for name in INCLUDE:
                path = WORKSPACE_ROOT / name
                if not path.exists():
                    raise FileNotFoundError(f"cannot package the workspace: {path} is missing")
                tar.add(path, arcname=name, filter=strip)
            tar.add(WORKSPACE_ROOT / STORE, arcname=STORE, filter=store_entry)
        os.replace(tmp, out)  # atomic: readers never see a partial archive
    finally:
        tmp.unlink(missing_ok=True)
    _DIST = out
    return out


_DIST: Path | None = None


# The launcher, written into the container. It is a file rather than a long
# `env A=B node ...` command line so that the trajectory and result paths are
# fixed in one place and cannot drift between install and run.
# {AGENT_LOGS} is synced back to the host, so anything written there survives
# the container: the result summary (which outlives a truncated console capture)
# and the full trajectory — every step's screen, response, actions and cost — so
# an expensive run can be analysed and replayed afterwards without re-running it.
CONTRACT_EXPORTS = "\n".join(f'export {key}="{value}"' for key, value in CONTRACT_ENV.items())
# bottega's home inside the container: its sessions, and the provider catalogs it
# last fetched. The catalogs are copied in from the host's — pi's bundled list
# is as old as the pinned dependency, and a model released since (deepseek
# v4.1 flash on OpenRouter) is "unknown" to a container that has never asked.
BOTTEGA_HOME = "/opt/bottega-home"

LAUNCHER = f"""#!/bin/bash
export PATH="/opt/node/bin:$PATH"
export BOTTEGA_HOME={BOTTEGA_HOME}
{CONTRACT_EXPORTS}
exec node --experimental-strip-types /opt/bottega/bottega/src/cli.ts "$@"
"""


class RuntimeAgent(BaseInstalledAgent):
    """What every bottega runtime shares: the offline install and the reader.

    A subclass names itself, installs whatever runs beside the workspace, and
    says what command line starts a run. Everything after that — the result
    file, the trajectory, the numbers Harbor is told — is this class's.
    """

    #: The node tarball to unpack at /opt/node, or None when the runtime's own
    #: bundle brings node with it.
    NEEDS_NODE = True

    def __init__(
        self,
        *args,
        # Not a budget — a backstop against a runaway process. What actually ends
        # a run is the agent calling `done`, the stall guard catching a repeat, or
        # Harbor's own `agent.timeout_sec`. A low cap here adds nothing except a
        # way to truncate a task that was going to finish, and `steps_exhausted`
        # reads exactly like an incapable harness. cobol-modernization needed 49.
        steps: int = 1000,
        # How much context the run may occupy, all in — the sweepable one. What
        # is left for windows falls out of it, after the system prompt, the tool
        # schemas and room for the model's own turn.
        context: int | None = None,
        # Which apps the workspace opens with. Dropping an app removes its tools,
        # its window and the part of the system prompt that describes it, so an
        # arm without `notes` is not the same build with a feature ignored — it
        # is a build that never had it.
        apps: str | None = None,
        # Seconds the agent has, shown on the screen: a fixed number, or worked
        # out per task from its `task.toml` (`tasks_dir`) times the multiplier the
        # runner applies to agent timeouts (`deadline_x`).
        deadline: int | str | None = None,
        deadline_x: float | str | None = None,
        tasks_dir: str | None = None,
        # How hard the model thinks, as `bottega solve --thinking` takes it. Unset
        # is the command's own default, `off`, which on OpenRouter is sent as
        # `reasoning: {effort: "none"}` — thinking turned off, not left to the
        # provider — so a run comparing models says what it chose.
        thinking: str | None = None,
        # Harness switches (`core/src/features.ts`), as `bottega solve --feature`
        # takes them: a comma list, so an arm says `features=a,b` on the command
        # line. Unset is the shipped procedure.
        features: str | None = None,
        **kwargs,
    ):
        super().__init__(*args, **kwargs)
        self._steps = int(steps)
        self._context = int(context) if context else None
        self._apps = str(apps).strip() if apps else None
        self._deadline = int(deadline) if deadline else None
        self._deadline_x = float(deadline_x) if deadline_x else None
        self._tasks_dir = Path(tasks_dir) if tasks_dir else None
        self._thinking = str(thinking).strip() if thinking else None
        self._features = [f.strip() for f in str(features).split(",") if f.strip()] if features else []

    def _deadline_for(self, environment: BaseEnvironment) -> int | None:
        """The seconds this trial's agent has, if the runner told us how to know."""
        if self._deadline:
            return self._deadline
        if not (self._deadline_x and self._tasks_dir):
            return None
        try:
            paths = environment.trial_paths
            config = Path(getattr(paths, "config_path", Path(paths.trial_dir) / "config.json"))
            # A hub task carries its name; one run from disk (`harbor run --path`) only its path.
            given = json.loads(config.read_text())["task"]
            task = str(given.get("name") or Path(given["path"]).name).split("/")[-1]
            toml = self._tasks_dir / task / "task.toml"
            import tomllib

            declared = tomllib.loads(toml.read_text()).get("agent", {}).get("timeout_sec")
            return int(float(declared) * self._deadline_x) if declared else None
        except Exception:
            return None

    @override
    def get_version_command(self) -> str | None:
        # bottega ships no version command, and a package version would say
        # nothing anyway: what identifies a build here is the commit, which the
        # trajectory's meta.json already records.
        return None

    async def _node_tarball(self, environment: BaseEnvironment) -> Path:
        """The node build that will actually run in *this* container."""
        result = await self.exec_as_root(environment, command="uname -m")
        machine = (result.stdout or "").strip().splitlines()[-1].strip()
        name = NODE_BY_MACHINE.get(machine)
        if name is None:
            raise RuntimeError(
                f"no cached node for container architecture {machine!r} "
                f"(known: {', '.join(sorted(set(NODE_BY_MACHINE)))})"
            )
        tarball = CACHE / name
        if not tarball.exists():
            raise FileNotFoundError(f"{tarball} missing — run bench/terminal_bench/fetch-node.sh first")
        return tarball

    def _provider_and_model(self) -> tuple[str, str]:
        if not self.model_name or "/" not in self.model_name:
            raise ValueError(
                f"model must be 'provider/model', got {self.model_name!r} "
                "(e.g. openrouter/anthropic/claude-opus-5)"
            )
        provider, model = self.model_name.split("/", 1)
        return provider, model

    async def upload_text(self, environment: BaseEnvironment, text: str, path: str) -> None:
        """Write a small file into the container, by upload rather than by shell."""
        with tempfile.NamedTemporaryFile("w", suffix=".sh", delete=False) as handle:
            handle.write(text)
            local = Path(handle.name)
        try:
            await environment.upload_file(local, path)
        finally:
            local.unlink(missing_ok=True)

    async def install_runtime(self, environment: BaseEnvironment) -> None:
        """What runs beside the workspace: a launcher, a second runtime, anything."""

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        await self.exec_as_root(
            environment,
            command=f"mkdir -p /opt/node-dist /opt/bottega-dist /opt/node /opt/bottega {AGENT_LOGS}",
        )
        # Upload before unpacking: the install must not need the network, whatever
        # state the task's own setup left it in.
        unpack = f"tar -xzf /opt/bottega-dist/bottega.tar.gz -C /opt/bottega; chmod 777 {AGENT_LOGS}"
        if self.NEEDS_NODE:
            await environment.upload_file(await self._node_tarball(environment), "/opt/node-dist/node.tar.gz")
            unpack = f"tar -xzf /opt/node-dist/node.tar.gz -C /opt/node --strip-components=1; {unpack}"
        await environment.upload_file(_dist_tarball(), "/opt/bottega-dist/bottega.tar.gz")
        await self.exec_as_root(environment, command=f"set -eu; {unpack}")
        await self.install_runtime(environment)

    def command(self, instruction: str, deadline: int | None = None) -> str:
        """The command line that runs the task, in the runtime's own words."""
        raise NotImplementedError

    def log_name(self) -> str:
        return f"{self.name()}.log"

    @override
    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        provider, _ = self._provider_and_model()
        # Only the key the chosen provider needs, so a missing unrelated key is
        # never the reason a run fails.
        wanted = [providers.providers()[provider].key] if provider in providers.providers() else []
        env = {key: os.environ[key] for key in wanted if os.environ.get(key)}
        if wanted and not env:
            raise ValueError(f"provider '{provider}' needs one of {wanted} in the environment")
        route = providers.routing(self.model_name or "")
        if route:
            env["BOTTEGA_OPENROUTER_ROUTING"] = json.dumps(route)

        command = self.command(self.render_instruction(instruction), self._deadline_for(environment))
        await self.exec_as_agent(
            environment,
            command=f"{command} 2>&1 | tee {AGENT_LOGS}/{self.log_name()}",
            env={**CONTRACT_ENV, **env},
        )

    def _result_from_trajectory(self) -> dict | None:
        """Rebuild the run summary by adding up the per-step trace.

        Same shape as the result file, so the caller cannot tell which source
        it got. `outcome` says `killed`, because a trajectory that exists
        without a summary is precisely a run that did not reach its own ending.
        """
        trace = self.logs_dir / TRACE_DIR / "trace.jsonl"
        if not trace.exists():
            return None
        steps = 0
        totals = dict.fromkeys(("in", "out", "cache_read", "cache_write"), 0)
        cost = 0.0
        peak = 0
        try:
            for line in trace.read_text().splitlines():
                if not line.strip():
                    continue
                row = json.loads(line)
                steps += 1
                for key in totals:
                    totals[key] += row.get(key) or 0
                cost += row.get("cost") or 0.0
                peak = max(peak, row.get("prompt_tokens") or 0)
        except (json.JSONDecodeError, OSError):
            return None
        if not steps:
            return None
        return {
            "outcome": "killed",
            "steps": steps,
            "input_tokens": totals["in"] + totals["cache_read"] + totals["cache_write"],
            "output_tokens": totals["out"],
            "cache_read": totals["cache_read"],
            "cache_write": totals["cache_write"],
            "cost_usd": cost,
            "peak_prompt_tokens": peak,
        }

    @override
    def populate_context_post_run(self, context: AgentContext) -> None:
        """Read the run's own result file, synced back from the container.

        Preferred over parsing the console because it survives a truncated
        capture and a timed-out trial — the case where the numbers matter most.
        """
        result_file = self.logs_dir / RESULT_FILE
        result: dict | None = None
        if result_file.exists():
            try:
                result = json.loads(result_file.read_text())
            except (json.JSONDecodeError, OSError):
                result = None
        if result is None:
            # The summary is written when `solve` returns, so a trial killed by
            # the agent timeout leaves none — and that is exactly the trial whose
            # numbers matter, since it is the expensive one. The trajectory is
            # written a step at a time, so add up what it recorded instead.
            result = self._result_from_trajectory()
        if result is None:
            return

        context.n_input_tokens = result.get("input_tokens")
        context.n_output_tokens = result.get("output_tokens")
        context.n_cache_tokens = result.get("cache_read")
        context.cost_usd = result.get("cost_usd")
        # The harness-specific numbers Harbor has no field for, kept alongside so
        # a comparison can ask why a run cost what it did, not just how much.
        context.metadata = {
            "outcome": result.get("outcome"),
            "steps": result.get("steps"),
            "cache_write": result.get("cache_write"),
            "peak_prompt_tokens": result.get("peak_prompt_tokens"),
        }


# What a task can give the agent beyond its instruction, the way stock pi is given it
# (harbor/agents/installed/pi.py): MCP servers and a skills directory. A task that names either
# is refused before the agent starts unless the agent says it takes them (11-30:
# cumulative-layout-shift, medical-claims-processing) — so bottega takes both, in its own form.


def mcp_manifest(server) -> dict:
    """A task's MCP server as a bottega MCP app (`framework/mcp`): the same `mcpServers` entry
    pi's config gets, under an `agent-app.json` the CLI registers at start."""
    if server.transport == "stdio":
        mcp = {"command": server.command, "args": list(server.args)}
    else:
        mcp = {"type": server.transport, "url": server.url}
    return {"name": server.name, "summary": f"the task's MCP server '{server.name}'", "mcp": mcp}


def _xml(text: str) -> str:
    return (
        text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )


#: Prints every SKILL.md under a directory, each as a record separator, its path, then its
#: frontmatter. Shell and awk only: the task image is all there is to run it with.
_SKILLS_SCAN = (
    "find {dir} -name SKILL.md -not -path '*/node_modules/*' 2>/dev/null | sort | while read -r f; do "
    "printf '\\036%s\\n' \"$f\"; awk 'NR==1&&/^---/{{f=1;next}} f&&/^---/{{exit}} f' \"$f\"; done"
)


def skills_catalog(scan: str) -> str:
    """pi's system-prompt list of skills (`formatSkillsForPrompt`, the wording for a reader with no
    `read` tool), built from what `_SKILLS_SCAN` printed. Like pi: a directory holding SKILL.md is one
    skill and nothing below it is another; the name defaults to the directory; no description, no skill."""
    import yaml

    records = []
    for record in scan.split("\x1e")[1:]:
        path, _, front = record.partition("\n")
        if path.strip():
            records.append((path.strip(), front))
    found: list[tuple[str, str, str]] = []
    # Shallowest first, so a skill is seen before anything inside it.
    for path, front in sorted(records, key=lambda record: (record[0].count("/"), record[0])):
        if any(path.startswith(str(Path(p).parent) + "/") for p, _, _ in found):
            continue
        try:
            meta = yaml.safe_load(front) or {}
        except yaml.YAMLError:
            meta = {}
        meta = meta if isinstance(meta, dict) else {}
        description = meta.get("description")
        if not isinstance(description, str) or not description.strip():
            continue
        name = meta.get("name") if isinstance(meta.get("name"), str) else Path(path).parent.name
        if meta.get("disable-model-invocation") is True:
            continue
        found.append((path, name, description.strip()))
    if not found:
        return ""
    lines = [
        "The following skills provide specialized instructions for specific tasks.",
        "Load a skill's file when the task matches its description.",
        "Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
        "",
        "<available_skills>",
    ]
    for path, name, description in found:
        lines += [
            "  <skill>",
            f"    <name>{_xml(name)}</name>",
            f"    <description>{_xml(description)}</description>",
            f"    <location>{_xml(path)}</location>",
            "  </skill>",
        ]
    lines.append("</available_skills>")
    return "\n".join(lines) + "\n"


class BottegaAgent(RuntimeAgent):
    """bottega, driven non-interactively by `bottega solve`."""

    capabilities = AgentCapabilities(skills=True, mcp_servers=True)
    SKILLS_FILE = f"{BOTTEGA_HOME}/skills.md"

    @staticmethod
    @override
    def name() -> str:
        return "bottega"

    @override
    async def install_runtime(self, environment: BaseEnvironment) -> None:
        await self.upload_text(environment, LAUNCHER, "/usr/local/bin/bottega")
        # 755, not +x: the launcher is uploaded from a private temp file (mode 600), and a
        # task image that runs the agent as `nobody` (risk-scorer-replay does) then cannot
        # read it — "Permission denied", and a trial recorded as a harness error.
        await self.exec_as_root(
            environment, command=f"chmod 755 /usr/local/bin/bottega; mkdir -p {BOTTEGA_HOME}/catalog"
        )
        catalogs = Path.home() / ".bottega" / "catalog"
        for catalog in sorted(catalogs.glob("*.json")) if catalogs.is_dir() else []:
            await environment.upload_file(catalog, f"{BOTTEGA_HOME}/catalog/{catalog.name}")
        # A model the catalogs do not describe yet is described from the registry:
        # an endpoint entry extending the provider pi already ships.
        settings = providers.bottega_settings(self.model_name or "")
        if settings:
            await self.upload_text(
                environment, json.dumps(settings, indent=2) + "\n", f"{BOTTEGA_HOME}/settings.json"
            )
        for server in self.mcp_servers:
            await self.exec_as_root(
                environment, command=f"mkdir -p {BOTTEGA_HOME}/apps/{shlex.quote(server.name)}"
            )
            await self.upload_text(
                environment,
                json.dumps(mcp_manifest(server), indent=2) + "\n",
                f"{BOTTEGA_HOME}/apps/{server.name}/agent-app.json",
            )
        await self.exec_as_root(environment, command=f"chmod -R 777 {BOTTEGA_HOME}")

    @override
    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        # The skills are listed where pi lists them, in the system prompt (`--instructions-file`
        # appends to it), read from the task's own directory inside the container.
        self._skills = False
        if self.skills_dir:
            scan = await self.exec_as_root(
                environment, command=_SKILLS_SCAN.format(dir=shlex.quote(self.skills_dir))
            )
            catalog = skills_catalog(scan.stdout or "")
            if catalog:
                await self.upload_text(environment, catalog, self.SKILLS_FILE)
                await self.exec_as_root(environment, command=f"chmod 644 {self.SKILLS_FILE}")
                self._skills = True
        await super().run(instruction, environment, context)

    @override
    def command(self, instruction: str, deadline: int | None = None) -> str:
        provider, model = self._provider_and_model()
        # A task's MCP servers open beside the arm's apps; with no `apps=` the run opens its default set.
        apps = ",".join([self._apps, *(server.name for server in self.mcp_servers)]) if self._apps else None
        return (
            "bottega solve "
            f"--provider {shlex.quote(provider)} --model {shlex.quote(model)} "
            f"--steps {self._steps} "
            + (f"--context {self._context} " if self._context else "")
            + (f"--apps {shlex.quote(apps)} " if apps else "")
            + (f"--deadline {deadline} " if deadline else "")
            + (f"--thinking {shlex.quote(self._thinking)} " if self._thinking else "")
            + "".join(f"--feature {shlex.quote(f)} " for f in self._features)
            + (f"--instructions-file {self.SKILLS_FILE} " if getattr(self, "_skills", False) else "")
            # `--` before the instruction: task instructions are markdown, and one
            # of them opens with a bullet. Without this the argument parser reads
            # the leading `-` as an unknown option and the run dies before its
            # first step, which looks like an agent that did nothing.
            + f"--workdir . -- {shlex.quote(instruction)}"
        )


class PiBottegaAgent(RuntimeAgent):
    """The same world inside pi: pi's loop and print mode, bottega's screen.

    pi comes from the node+pi bundle `fetch-agents.sh` builds, which brings its
    own node, so the plain node tarball is not needed. The extension is loaded
    from the workspace tarball; it imports `@bottega/core` through the workspace
    link that ships with it, and pi resolves its own packages from its own tree.
    """

    NEEDS_NODE = False

    @staticmethod
    @override
    def name() -> str:
        return "pi-bottega"

    @override
    async def install_runtime(self, environment: BaseEnvironment) -> None:
        await install_pi_bundle(self, environment)

    @override
    def command(self, instruction: str, deadline: int | None = None) -> str:
        provider, model = self._provider_and_model()
        # `--print` reads stdin when it is not a terminal, so close it; the
        # session dir lands under the synced logs so pi's own record survives too.
        return (
            (f"BOTTEGA_APPS={shlex.quote(self._apps)} " if self._apps else "")
            + (f"BOTTEGA_CONTEXT={self._context} " if self._context else "")
            + "pi --print --mode json "
            f"--session-dir {AGENT_LOGS}/pi/sessions "
            "-e /opt/bottega/hosts/pi/bottega.ts "
            f"--provider {shlex.quote(provider)} --model {shlex.quote(model)} "
            # The instruction opens with a bullet in one task; pi's parser takes
            # a leading `-` for a flag. A leading newline is the seam pi's own
            # adapter uses, and the only one there is.
            f"{shlex.quote(chr(10) + instruction if instruction.startswith('-') else instruction)} "
            "< /dev/null"
        )
