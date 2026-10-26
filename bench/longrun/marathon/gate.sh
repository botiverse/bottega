#!/bin/bash
# The marathon as a regression gate: the week on bottega and on stock pi, side
# by side, then the report.
#
#   bench/longrun/marathon/gate.sh <node-dir> [--smoke] [--context N] [--model ID] [--runs N] [--tag NAME] [--features a,b]
#   bench/longrun/marathon/gate.sh ~/node-linux-arm64 --smoke                       # Monday only: cents
#   bench/longrun/marathon/gate.sh ~/node-linux-arm64 --context 16000 --runs 2      # the week, twice
#
# <node-dir> is an unpacked Linux Node 24+ (see run.sh). Each run pairs one
# bottega container with one pi container, so a gate never holds more than two
# at once. Runs land in bench/longrun/.runs/<tag>-<harness>-<n>/ with their
# logs beside them; the report is printed at the end and can be printed again
# with `node bench/longrun/marathon/report.ts <run dirs>`. --features turns
# bottega features on (core/src/features.ts); pi has none, so its arm is the
# same either way.

set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
node_dir="${1:?usage: gate.sh <node-dir> [--smoke] [--context N] [--model ID] [--runs N] [--tag NAME] [--features a,b]}"
shift
days=5
context=32000
model=deepseek/deepseek-v4.1-flash
runs=1
tag=""
features=()
while [ $# -gt 0 ]; do
	case "$1" in
	--smoke) days=1 ;;
	--context) context="$2" && shift ;;
	--model) model="$2" && shift ;;
	--runs) runs="$2" && shift ;;
	--tag) tag="$2" && shift ;;
	--features) features=(--features "$2") && shift ;;
	*) echo "gate.sh: unknown option $1" >&2 && exit 2 ;;
	esac
	shift
done
mode=$([ "$days" = 1 ] && echo smoke || echo week)
name="${tag:-$mode-$(basename "$model")-$((context / 1000))k}"
store="$here/../.runs"
mkdir -p "$store"

dirs=()
for n in $(seq 1 "$runs"); do
	"$here/run.sh" "$name-bottega-$n" "$node_dir" --model "$model" --context "$context" --days "$days" \
		${features[@]+"${features[@]}"} >"$store/$name-bottega-$n.log" 2>&1 &
	"$here/run.sh" "$name-pi-$n" "$node_dir" --pi --model "$model" --context "$context" --days "$days" \
		>"$store/$name-pi-$n.log" 2>&1 &
	wait
	dirs+=("$store/$name-bottega-$n" "$store/$name-pi-$n")
done
node "$here/report.ts" "${dirs[@]}"
