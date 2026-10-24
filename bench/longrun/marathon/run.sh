#!/bin/bash
# Run the marathon in a container: the agent runs shell commands for hours, and
# the machine it runs them on should not be this one.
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

mounts=(-v "$repo:/repo:ro" -v "$node:/opt/node:ro" -v "$(cd "$runs" && pwd):/runs")
for shared in .env catalog settings.json; do
	[ -e "$home/$shared" ] && mounts+=(-v "$home/$shared:/root/.bottega/$shared:ro")
done

exec docker run --rm --platform "linux/$(uname -m | sed 's/x86_64/amd64/')" "${mounts[@]}" \
	-e HOME=/root -e PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin -e PYTHONDONTWRITEBYTECODE=1 \
	-w /repo/bench python:3.13-slim \
	node "longrun/marathon/$driver" --out "/runs/$tag" "$@"
