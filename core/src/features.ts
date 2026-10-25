/** Switches on the harness that a person may turn on.
 *
 * Every one is off by default and is documented here and nowhere else: what
 * it changes, and what it measured. A feature is an advanced control by
 * definition — the harness is meant to work without it — so a front end
 * offers them behind an "Advanced" fold, and the command line as `--feature`.
 * A workspace carries the names it turned on in `config.features`.
 */

export const FEATURES = {
	"incremental-context": {
		title: "Incremental context",
		description:
			"The screen is sent whole once, then each step sends only the windows that changed, after the " +
			"model's own answer and its tools' results, which are kept — the usual transcript, without " +
			"summaries. When what is kept reaches the screen budget the screen is sent whole again and the " +
			"transcript before it dropped. Measured in bench/layout (2026-09-13): on the task set with " +
			"deepseek-v4.1-flash, the same 8/10 for 41–50% less per run; on the turn benchmark 74% against 75% " +
			"over three models, deepseek +9 points, qwen −11; offline over 933 recorded steps it costs more " +
			"than the fresh screen unless the journal stays out of the deltas, which it does.",
	},
	"checkpoint-turn": {
		title: "Repaint at each message",
		description:
			"With the incremental context, the screen is also sent whole when the person has said something " +
			"since it last was, so each turn starts on a whole screen with only its own transcript behind it: " +
			"reasoning kept within a turn and dropped across turns, as open models are trained to see it. " +
			"Measured on the marathon's IM Monday (2026-10-26, 18 tasks a day, against fresh screens): " +
			"qwen3.8-27b $0.136 → $0.084 a day at 16k (n=3) and $0.167 → $0.089 at 32k (n=2), its reasoning " +
			"per step 656 → 283 and 864 → 206; deepseek-v4.1-flash −10% at 16k (within noise) and " +
			"$0.045 → $0.031 at 32k. Tasks 1–2 in 54 lower, inside the spread; rules and recall held. " +
			"Not yet measured on Claude, on Terminal-Bench or over the week.",
	},
	"turn-procedure": {
		title: "Turn procedure",
		description:
			"The system prompt's closing section becomes a numbered decision procedure — what arrived from the " +
			"user, what is unfinished, when the turn is over — instead of a paragraph. Measured on bench/turns " +
			"(2026-09-13, 420 runs per arm, six inexpensive models): +9 points for qwen3.8-flash, −4 for " +
			"gpt-5.6-luna, −5 for MiniMax-M3, within noise for the rest; 83% against 81% overall.",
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
