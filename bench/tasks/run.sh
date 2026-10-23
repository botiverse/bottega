#!/bin/bash
# Run the task set against one model and report pass/fail plus action mix.
#
#   bench/tasks/run.sh <provider> <model> [steps] [tag] [flags]
#
# `flags` is passed to `bottega solve` as is — `"--feature incremental-context"`,
# `"--context 32000"` — so an arm of a comparison is one word on this line.
#
# Each task gets a fresh sandbox and a fresh workspace, so runs are independent.
# `check.sh <sandbox> <log>` decides pass/fail: the point of the whole exercise
# is that success is judged by the world, not by what the agent says it did.

set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
cli="$repo/bottega/src/cli.ts"

provider="${1:?usage: run.sh <provider> <model> [steps] [tag]}"
model="${2:?}"
steps="${3:-24}"
tag="${4:-run}"
extra="${5:-}"

out="$here/.runs/$tag"
rm -rf "$out"
mkdir -p "$out/home"
# The runs get a home of their own so the sandbox never holds the harness's
# state — but the keys and the live model catalog are this machine's, not a
# run's, so those are shared.
for shared in .env catalog settings.json; do
	[ -e "$HOME/.bottega/$shared" ] && ln -s "$HOME/.bottega/$shared" "$out/home/$shared"
done

printf '%-13s %-6s %-6s %-6s %-6s %-7s %s\n' task result steps nav act "\$" note
printf -- '---------------------------------------------------------------------------\n'

for dir in "$here"/*/; do
	task="$(basename "$dir")"
	[ -f "$dir/task.md" ] || continue

	sandbox="$out/$task"
	cp -R "$dir/setup" "$sandbox"
	log="$out/$task.log"

	# `solve` makes its own session under $BOTTEGA_HOME, so the sandbox the task is
	# graded on never contains the harness's own state.
	# The result file is what makes `solve` print its `BOTTEGA_RESULT` line.
	# shellcheck disable=SC2086 — the flags are meant to split
	BOTTEGA_HOME="$out/home" BOTTEGA_RESULT_FILE="$out/$task.result.json" node "$cli" solve \
		--provider "$provider" --model "$model" \
		--workdir "$sandbox" --thinking low --steps "$steps" $extra \
		"$(cat "$dir/task.md")" >"$log" 2>&1

	# What the agent said to the user, from the conversation itself rather than
	# from how the console happens to echo it: the echo changed once and every
	# check that read it failed a run that had answered.
	conversation="$(ls -t "$out"/home/projects/*/*/conversation.jsonl 2>/dev/null | head -1)"
	[ -n "$conversation" ] && python3 -c '
import json, sys
for line in open(sys.argv[1]):
    turn = json.loads(line)
    if turn.get("who") == "agent":
        print("agent → user: " + " ".join(turn.get("text", "").split()))
' "$conversation" >>"$log"

	note="$(bash "$dir/check.sh" "$sandbox" "$log" 2>&1 | head -1)"
	result=$([ -z "$note" ] && echo PASS || echo FAIL)

	# Everything the run reports about itself is on one line, printed last.
	result_line="$(grep -oE 'BOTTEGA_RESULT .*' "$log" | tail -1)"
	read -r used cost outcome <<<"$(printf '%s' "${result_line#*_RESULT }" |
		python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["steps"], round(d["cost_usd"],2), d["outcome"])' 2>/dev/null)"

	# Navigation is everything that only changes what the agent is looking at.
	nav=$(grep -oE '^· [a-z_]+' "$log" | grep -cE 'read|ls|grep|glob|scroll_|resize|focus|screen_budget|close|open|journal_')
	act=$(grep -oE '^· [a-z_]+' "$log" | grep -cvE 'read|ls|grep|glob|scroll_|resize|focus|screen_budget|close|open|journal_')

	printf '%-13s %-6s %-6s %-6s %-6s %-7s %s\n' \
		"$task" "$result" "${used:-?}" "$nav" "$act" "${cost:-?}" \
		"${note:-${outcome:-no result line}}"
done

printf -- '---------------------------------------------------------------------------\n'
echo "logs and sandboxes under $out"
