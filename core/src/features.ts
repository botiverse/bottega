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
	"keep-answers-1": {
		title: "Keep the last answer",
		description:
			"When the screen goes whole again, the model's last answer that called something — its reasoning, " +
			"its text and its calls, with their results — is kept after the whole screen instead of dropped, " +
			"so a repaint, whatever caused it, does not cut the model off from what it was doing. The windows " +
			"leave an eighth of the screen budget for it, so a request stays inside the budget; an answer that " +
			"does not fit is not kept. Not measured live. Replayed on recorded IM days, weeks and streams " +
			"(deepseek-v4.1-flash and qwen3.8-27b, 16k to 64k, 2026-10-27): a step sees its own last answer " +
			"91–98% of the time against the default's 48–80%, for −2 to +19 points of fresh screens' input " +
			"against the default's — the least on full screens, the most on small ones. What it saves in " +
			"reasoning, the replay cannot see.",
	},
	"keep-answers-3": {
		title: "Keep the last three answers",
		description:
			"`keep-answers-1`, with the last three answers that called something, as many of them as fit, newest " +
			"first: whole answers, never part of one. The windows leave a quarter of the screen budget. Not " +
			"measured live; replayed the same way, +5 to +45 points of input against the default.",
	},
	"repaint-on-cost": {
		title: "Repaint on cost",
		description:
			"The screen goes whole again when carrying the history since it last did has cost as much as a " +
			"whole screen would, or when the history no longer fits — never because the person spoke, whose " +
			"message is then one more changed window. A turn that never ends, or a stream of messages from " +
			"many people, neither keeps the history forever nor drops it at every message. Carrying is " +
			"priced as the cache reads it adds: each step, a tenth of what was appended since the last whole " +
			"screen. An answer that called nothing is named as such in the next change, so the history does " +
			"not read as if its text had reached anyone. Not measured live. Replayed the same way: the " +
			"default's input within −1 to +4 points, with 8–35% fewer repaints.",
	},
	"stale-room": {
		title: "Room for the history, from the windows left alone",
		description:
			"What the open windows draw is held to three quarters of the screen budget, so what is carried after " +
			"a whole screen — the model's answers, its tools' results, the windows that changed — may grow by a " +
			"quarter before the screen goes whole again. The quarter comes from the windows left alone longest: " +
			"they stand down to their title line, as when the screen is full, and come back when the agent returns " +
			"to one; never the focused window or the newest. The windows that stay open are divided as if there " +
			"were no room, so none of them is cut for it. Taken from every window's share instead (2026-10-28, " +
			"dogfood host, deepseek-v4.1-flash at a 43k screen, one run a side), the room cut the cost of a step " +
			"by 22–25% but cut the file being read to a page; the agent paged, took 37–45% more steps, and spent " +
			"3–13% more. Not measured live. Replayed on those three sessions and a fourth: input −9 to −21% " +
			"against the default, about two thirds of what the share-cut room saved, with a window being read " +
			"shown less at 0.2–3.3% of reads against 9–25%. With `keep-answers-*`, the larger of the two rooms.",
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

/** How many of its own answers the model keeps across a repaint: `keep-answers-*`, or none. */
export function answersKept(features: readonly string[] | undefined): number {
	if (hasFeature(features, "keep-answers-3")) return 3;
	return hasFeature(features, "keep-answers-1") ? 1 : 0;
}

/**
 * The share of the screen budget the windows leave for each answer kept, and
 * the most they leave. An answer — its reasoning, its text and its calls,
 * with their results — came to 7–12% of the screen on average in the
 * marathon's records: deepseek-v4.1-flash at 16k, 43.7k and 64k, qwen3.8-27b
 * at 16k.
 */
const ANSWER_SHARE = 1 / 8;
const MOST_KEPT_SHARE = 1 / 4;

/** The share of the screen budget `stale-room` holds back for what is carried after a whole screen. */
const HISTORY_SHARE = 1 / 4;

/** Whether the room comes from the windows left alone longest, standing down, rather than from every window's share. */
export function roomFromStale(features: readonly string[] | undefined): boolean {
	return hasFeature(features, "stale-room");
}

/**
 * Tokens of the screen budget held back from the windows: for the answers a
 * repaint keeps (`keep-answers-*`), or for the history carried after a whole
 * screen (`stale-room`), the larger of the two; none otherwise. Fixed for
 * the session, so the windows' shares, and so their title bars and the cached
 * prefix, do not move with the size of an answer.
 */
export function carryRoom(features: readonly string[] | undefined, budget: number): number {
	if (hasFeature(features, "fresh-screen")) return 0;
	const kept = Math.min(MOST_KEPT_SHARE, answersKept(features) * ANSWER_SHARE);
	return Math.floor(budget * Math.max(kept, roomFromStale(features) ? HISTORY_SHARE : 0));
}
