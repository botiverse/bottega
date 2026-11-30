"""Harbor's built-in agents, installed offline.

Harbor gives every trial a fresh container and destroys it afterwards, so
whatever an agent installs is installed *again* on the next trial. That is fine
when the install is a file copy and ruinous when it is a network install running
under emulation, which is what the built-in agents do:

    pi           `nvm` fetches node, then `npm install -g` the agent   4.5–8 min
    claude-code  downloads a linux-x64 binary and runs its installer   17–24 min
                                                                       (timed out)

bottega's own adapter takes 9–17 seconds for the same job, because it uploads a
tarball and unpacks it. There is nothing special about bottega in that — it is
just the only one written for a machine where the containers are emulated. So
these subclasses replace `install()` with the same trick, and change nothing
else: same class, same flags, same command line, same everything Harbor measures.

The artifacts are fetched once by `fetch-agents.sh` into `.cache/`:

    claude-linux-x64          the released binary, straight from downloads.claude.ai
    node-pi-linux-x64.tar.gz  node with `pi` installed into it, built in a container

Without this, a three-harness comparison spends more wall time installing agents
than running them, and claude-code cannot be measured here at all.
"""

from __future__ import annotations

import json
import tempfile
from pathlib import Path
from typing import override

from harbor.agents.installed.base import BaseInstalledAgent
from harbor.agents.installed.claude_code import ClaudeCode
from harbor.agents.installed.pi import Pi
from harbor.environments.base import BaseEnvironment

import providers

CACHE = Path(__file__).resolve().parent / ".cache"

HINT = "run bench/terminal_bench/fetch-agents.sh first"

#: The container's architecture, as `uname -m` says it, to the artifacts' suffix.
#: Terminal-Bench 2.0 images are amd64 and run emulated on this host; the Aider
#: polyglot images are multi-arch and come up native, so the artifact has to be
#: chosen per container rather than per host.
ARCH = {"x86_64": "x64", "amd64": "x64", "aarch64": "arm64", "arm64": "arm64"}


async def arch_of(agent: BaseInstalledAgent, environment: BaseEnvironment) -> str:
    result = await agent.exec_as_root(environment, command="uname -m")
    machine = (result.stdout or "").strip()
    try:
        return ARCH[machine]
    except KeyError:
        raise RuntimeError(f"no cached agent build for a {machine!r} container") from None


def claude_binary(arch: str) -> Path:
    return CACHE / f"claude-linux-{arch}"


def pi_bundle(arch: str) -> Path:
    return CACHE / f"node-pi-linux-{arch}.tar.gz"


async def install_pi_bundle(agent: BaseInstalledAgent, environment: BaseEnvironment) -> None:
    """Unpack the cached node+pi bundle into the container, with `pi` on PATH.

    Stock pi and bottega's world inside pi (`bottega_agent.PiBottegaAgent`) start from
    the same tarball, so they install it through the same lines.
    """
    bundle = pi_bundle(await arch_of(agent, environment))
    if not bundle.exists():
        raise FileNotFoundError(f"{bundle} missing — {HINT}")
    await agent.exec_as_root(environment, command="mkdir -p /opt/pi-dist")
    await environment.upload_file(bundle, "/opt/pi-dist/node-pi.tar.gz")
    await agent.exec_as_root(
        environment,
        command=(
            "set -eu; "
            "tar -xzf /opt/pi-dist/node-pi.tar.gz -C /opt --strip-components=0; "
            "ln -sf /opt/node/bin/node /usr/local/bin/node; "
            "ln -sf /opt/node/bin/npm /usr/local/bin/npm; "
            # Not a link: pi's entry starts `#!/usr/bin/env node`, and an image with its own
            # node earlier on PATH runs pi on that one. freecad-platform-drawing's conda node
            # 22.6 has no `enableCompileCache`, so pi died at import (11-30).
            "printf '#!/bin/sh\\nexec /opt/node/bin/node /opt/node/bin/pi \"$@\"\\n' > /usr/local/bin/pi; "
            "chmod 755 /usr/local/bin/pi; "
            "pi --version"
        ),
    )


#: Where Harbor's pi `run()` loads the MCP adapter from (`_REMOTE_PI_MCP_ADAPTER_DIR`): it passes
#: `--extension <dir>/node_modules/pi-mcp-adapter/index.ts` whenever a task names MCP servers.
PI_MCP_ADAPTER_DIR = "/tmp/harbor-pi-mcp-adapter"


def pi_mcp_adapter_bundle() -> Path:
    return CACHE / "pi-mcp-adapter-linux-x64.tar.gz"


async def install_pi_mcp_adapter(agent: BaseInstalledAgent, environment: BaseEnvironment) -> None:
    """Unpack the cached MCP adapter where Harbor's pi run looks for it.

    Harbor's own install fetches `pi-mcp-adapter@2.34.0` with npm, which supports pi <0.86; pi 1.7.0
    needs the 7.x line. Skipping the stock install skipped this too, and pi died at start on every
    task that names an MCP server ("Extension path does not exist", medical-claims-processing 11-30).
    `fetch-mcp-adapter.sh` builds the bundle, on a linux x64 machine (one native dependency).
    """
    bundle = pi_mcp_adapter_bundle()
    if not bundle.exists():
        raise FileNotFoundError(
            f"{bundle} missing — run bench/terminal_bench/fetch-mcp-adapter.sh on linux x64"
        )
    await agent.exec_as_root(environment, command=f"mkdir -p /opt/pi-dist {PI_MCP_ADAPTER_DIR}")
    await environment.upload_file(bundle, "/opt/pi-dist/pi-mcp-adapter.tar.gz")
    await agent.exec_as_root(
        environment,
        command=(
            f"set -eu; tar -xzf /opt/pi-dist/pi-mcp-adapter.tar.gz -C {PI_MCP_ADAPTER_DIR}; "
            f"chmod -R a+rX {PI_MCP_ADAPTER_DIR}; test -f {PI_MCP_ADAPTER_DIR}/node_modules/pi-mcp-adapter/index.ts"
        ),
    )


class ClaudeCodeOffline(ClaudeCode):
    """Claude Code, installed by uploading the released binary."""

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        binary = claude_binary(await arch_of(self, environment))
        if not binary.exists():
            raise FileNotFoundError(f"{binary} missing — {HINT}")
        await environment.upload_file(binary, "/usr/local/bin/claude")
        # The bootstrap script the stock install runs also puts the binary on
        # PATH under ~/.local/bin and appends to .bashrc; /usr/local/bin is
        # already on PATH for every shell, so the link is all that is needed.
        await self.exec_as_root(
            environment,
            command="chmod 755 /usr/local/bin/claude && claude --version",
        )


class PiOffline(Pi):
    """pi, installed by unpacking a node that already contains it."""

    @override
    def render_instruction(self, instruction: str) -> str:
        """Keep an instruction that opens with a bullet from reading as a flag.

        Harbor passes the task to pi as a positional argument, shell-quoted. One
        task in the suite — pytorch-model-recovery — has an instruction whose
        first character is `-`, and pi's own argument parser takes it for an
        unknown option and exits 1 before the model is ever called. In the first
        baseline that showed up as pi scoring 0/3 on the task, with zero tokens
        spent and a 1.4 kB log holding nothing but the echoed prompt, which is a
        fact about the command line and not about pi.

        The proper fix is a `--` separator, which is what bottega's own adapter
        uses — but Harbor builds pi's command line inside `run()` and offers no
        hook for it, and `render_instruction` is the only seam. So the text gets
        one leading newline, which every parser treats as an ordinary character
        and no reader notices. It is a change to the prompt, and a smaller one
        than not delivering the prompt at all.
        """
        rendered = super().render_instruction(instruction)
        return f"\n{rendered}" if rendered.startswith("-") else rendered

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        await install_pi_bundle(self, environment)
        if self.mcp_servers:
            await install_pi_mcp_adapter(self, environment)
        # The stock adapter sources ~/.nvm/nvm.sh before every command, since that
        # is where its own install puts node. Ours is on PATH already, so give
        # that line something harmless to source rather than override every
        # command builder in the class.
        await self.exec_as_agent(
            environment,
            command='mkdir -p ~/.nvm && printf "%s\\n" "# node is on PATH already" > ~/.nvm/nvm.sh',
        )
        # A model pi's catalog does not describe yet is described from the registry,
        # merged into the built-in provider of that name.
        models = providers.pi_models(self.model_name or "")
        if models:
            with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
                json.dump(models, handle, indent=2)
                local = Path(handle.name)
            # Readable by the agent's user: the temp file is 600, the upload keeps the mode, and a
            # task image that runs the agent as `nobody` (risk-scorer-replay) could not copy it.
            local.chmod(0o644)
            try:
                await environment.upload_file(local, "/tmp/pi-models.json")
            finally:
                local.unlink(missing_ok=True)
            await self.exec_as_agent(
                environment,
                command="mkdir -p ~/.pi/agent && cp /tmp/pi-models.json ~/.pi/agent/models.json",
            )
