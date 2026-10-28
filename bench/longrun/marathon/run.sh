#!/bin/bash
# Run the marathon in a container: the agent runs shell commands for hours, and
# the machine it runs them on should not be this one. `gate.sh` runs bottega and
# pi side by side and reports; this runs one of them.
#
#   bench/longrun/marathon/run.sh <tag> <node-dir> [--pi|--stream] [run.ts or pi.ts flags…]
#   bench/longrun/marathon/run.sh flash-16k ~/node-linux-arm64 --context 16000
#   bench/longrun/marathon/run.sh pi-flash-16k ~/node-linux-arm64 --pi --context 16000
#   bench/longrun/marathon/run.sh stream-flash ~/node-linux-arm64 --stream --context 32000
#
# `--pi` drives the day through stock pi (`pi.ts`) instead of bottega (`run.ts`);
# `--stream` runs the streaming yardstick (`../stream/run.ts`) instead of the week.
# <node-dir> is an unpacked Linux Node 24+ for the container's architecture
# (`bench/terminal_bench/fetch-node.sh` caches the tarballs). The repository is
# mounted read-only; the run, its sandbox and its session land in
# `bench/longrun/.runs/<tag>/`. The keys and the model catalog are this
# machine's, mounted read-only, as bench/tasks shares them.

set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
tag="${1:?usage: run.sh <tag> <node-dir> [run.ts flags]}"
node="$(cd "${2:?usage: run.sh <tag> <node-dir> [run.ts flags]}" && pwd)"
shift 2
driver=marathon/run.ts
if [ "${1:-}" = "--pi" ]; then
	driver=marathon/pi.ts
	shift
elif [ "${1:-}" = "--stream" ]; then
	driver=stream/run.ts
	shift
fi
runs="$here/../.runs"
mkdir -p "$runs"
home="${BOTTEGA_HOME:-$HOME/.bottega}"
# Which code made the run: other sessions change the allocator, the verbs and
# the prompts under it, so a number without its commit is not a number. Notes
# being written while runs start do not change the code.
commit="$(git -C "$repo" rev-parse --short HEAD 2>/dev/null || echo unknown)"
[ -n "$(git -C "$repo" status --porcelain -- ':(exclude,glob)**/*.md' 2>/dev/null)" ] && commit="$commit+dirty"

# The provider every request is pinned to (`route` in providers.toml), unless
# the caller set one; `BOTTEGA_OPENROUTER_ROUTING=default` lets OpenRouter route.
if [ -z "${BOTTEGA_OPENROUTER_ROUTING:-}" ]; then
	model=deepseek/deepseek-v4.1-flash
	provider=openrouter
	args=("$@")
	for ((i = 0; i < ${#args[@]} - 1; i++)); do
		case "${args[i]}" in
		--model) model="${args[i + 1]}" ;;
		--provider) provider="${args[i + 1]}" ;;
		esac
	done
	BOTTEGA_OPENROUTER_ROUTING="$(python3 "$repo/bench/terminal_bench/providers.py" route "$provider/$model")"
	[ -n "$BOTTEGA_OPENROUTER_ROUTING" ] || BOTTEGA_OPENROUTER_ROUTING=default
fi
export BOTTEGA_OPENROUTER_ROUTING

mounts=(-v "$repo:/repo:ro" -v "$node:/opt/node:ro" -v "$(cd "$runs" && pwd):/runs")
for shared in .env catalog settings.json; do
	[ -e "$home/$shared" ] && mounts+=(-v "$home/$shared:/root/.bottega/$shared:ro")
done

# A ChatGPT plan's run: Codex's login, read-only, since a refresh is never
# started where it cannot be written back; and this machine's proxy, because
# chatgpt.com did not finish a TLS handshake with a container in 20 s while it
# answered one through the proxy (2026-10-28). Nothing changes for any other run.
env=()
args=("$@")
for ((i = 0; i < ${#args[@]} - 1; i++)); do
	[ "${args[i]}" = --provider ] && [ "${args[i + 1]}" = openai-codex ] || continue
	auth="${CODEX_HOME:-$HOME/.codex}/auth.json"
	[ -e "$auth" ] && mounts+=(-v "$auth:/root/.codex/auth.json:ro")
	proxy="${HTTPS_PROXY:-${https_proxy:-}}"
	[ -n "$proxy" ] && env+=(-e "HTTPS_PROXY=$(sed -E 's#//(127\.0\.0\.1|localhost)([:/]|$)#//host.docker.internal\2#' <<<"$proxy")")
done

exec docker run --rm --platform "linux/$(uname -m | sed 's/x86_64/amd64/')" "${mounts[@]}" \
	-e HOME=/root -e PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin -e PYTHONDONTWRITEBYTECODE=1 -e "MARATHON_COMMIT=$commit" \
	-e BOTTEGA_OPENROUTER_ROUTING ${env[@]+"${env[@]}"} \
	-w /repo/bench python:3.13-slim \
	node "longrun/$driver" --out "/runs/$tag" "$@"
