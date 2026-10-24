#!/bin/bash
# Run the marathon in a container: the agent runs shell commands for hours, and
# the machine it runs them on should not be this one. `gate.sh` runs bottega and
# pi side by side and reports; this runs one of them.
#
#   bench/longrun/marathon/run.sh <tag> <node-dir> [--pi] [run.ts or pi.ts flags…]
#   bench/longrun/marathon/run.sh flash-16k ~/node-linux-arm64 --context 16000
#   bench/longrun/marathon/run.sh pi-flash-16k ~/node-linux-arm64 --pi --context 16000
#
# `--pi` drives the day through stock pi (`pi.ts`) instead of bottega (`run.ts`).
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
driver=run.ts
if [ "${1:-}" = "--pi" ]; then
	driver=pi.ts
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

mounts=(-v "$repo:/repo:ro" -v "$node:/opt/node:ro" -v "$(cd "$runs" && pwd):/runs")
for shared in .env catalog settings.json; do
	[ -e "$home/$shared" ] && mounts+=(-v "$home/$shared:/root/.bottega/$shared:ro")
done

exec docker run --rm --platform "linux/$(uname -m | sed 's/x86_64/amd64/')" "${mounts[@]}" \
	-e HOME=/root -e PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin -e PYTHONDONTWRITEBYTECODE=1 -e "MARATHON_COMMIT=$commit" \
	-w /repo/bench python:3.13-slim \
	node "longrun/marathon/$driver" --out "/runs/$tag" "$@"
