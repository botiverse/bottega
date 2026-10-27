/** Switches on the harness, for experiments.
 *
 * Every one is off by default and is documented here and nowhere else: what
 * it changes, and what it measured. Each changes a procedure inside the
 * harness, which is chosen by measurement, and the measured one is the
 * default; so the command line offers them as `--feature` and the benches as
 * an arm's flags, and the desktop offers none. A person there chooses the
 * model, the context and the reasoning, and the procedure is ours to get right.
 * A workspace carries the names it turned on in `config.features`; one it
 * carries that is no longer here is ignored.
 */

export const FEATURES = {
	"fresh-screen": {
		title: "Fresh screen every step",
		description:
			"Every step is shown the whole screen and nothing else: the model's earlier answers and its tools' " +
			"results are gone, and what survives is what the windows hold. Without it, a turn starts on the " +
			"whole screen, then each step sends only the windows that changed, after the model's own answers " +
			"and its tools' results, which are kept until the person speaks or they would pass the screen " +
			"budget; the screen then goes whole again. Nothing is summarized. That became the default on " +
			"deepseek-v4.1-flash's measurements against this switch (2026-10-27): Terminal-Bench 2.1, ten tasks " +
			"twice, 17 against 16 passed for $0.311 against $0.606, its output per step 3,070 tokens against " +
			"8,496; the marathon's working week at --context 43700, two runs a side, 128 against 127 of 130 " +
			"tasks, 602 against 601 of 604 standing-rule checks, $0.918 against $0.948; the same week at " +
			"--context 64000, 129 against 127 of 130 tasks, every rule kept on both, $0.989 against $0.990 — " +
			"not worse over a week, and cheaper only on its Monday. On the IM Monday alone: " +
			"qwen3.8-27b $0.084 against $0.136 a day at 16k (n=3), Claude Haiku 5.5 $0.055 against $0.077 " +
			"(n=2), rules held and tasks within the spread.",
	},
	"turn-procedure": {
		title: "Turn procedure",
		description:
			"The system prompt's closing section becomes a numbered decision procedure — what arrived from the " +
			"user, what is unfinished, when the turn is over — instead of a paragraph. Measured on bench/turns " +
			"(2026-09-13, 420 runs per arm, six inexpensive models): +9 points for qwen3.8-flash, −4 for " +
			"gpt-5.6-luna, −5 for MiniMax-M3, within noise for the rest; 83% against 81% overall.",
	},
	"quiet-ending": {
		title: "A quiet ending is stated",
		description:
			"A turn that owes the person a reply may end without one only by saying so: `wait` takes `quiet`, the " +
			"person's own words asking for no reply, and is refused when those words are not in what they said " +
			"since the agent last posted. A stated quiet ending is neither held nor refused as not acted on, and " +
			"no `wait` — let, held or refused — counts toward the repeat guard, which never refuses one. Built " +
			"for the streaming yardstick (bench/longrun/stream, 2026-10-27), where on main every silent, " +
			"tracker-only or FYI task held the turn four times and two quiet tasks in a row locked `wait` out.",
	},
} as const satisfies Record<string, { title: string; description: string }>;

export type Feature = keyof typeof FEATURES;

export function isFeature(name: string): name is Feature {
	return Object.hasOwn(FEATURES, name);
}

/** Whether a workspace turned this feature on. */
export function hasFeature(features: readonly string[] | undefined, name: Feature): boolean {
	return features?.includes(name) ?? false;
}
