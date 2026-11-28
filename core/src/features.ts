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
	"progress-cap": {
		title: "A step cap that waits for the work",
		description:
			"A turn that reaches the step cap goes on while its steps keep turning something up, to twice the " +
			"cap: past the cap, it stops once five steps in a row have brought fewer than ten lines its windows had " +
			"not shown in the turn. A line counts as itself whatever path, line number or margin leads it, so a " +
			"file read again is not news, and the agent's notes, plan, journal and conversation are not the work. " +
			"Not measured live. Replayed on the dogfood host's ten sessions (deepseek-v4.1-flash, 25 tasks, " +
			"2026-10-27/28), where 27 turns stopped at 30 steps: on the five with the default context, 9 of their " +
			"10 would have finished the work they carried into the next turn, at 32–54 steps, and the tenth " +
			"stopped at 38; on the five with a room for the history, where agents paged or went round in circles, " +
			"6 of 17 would have finished, and 10 ran on for 174 steps without committing, four of them to 58–60.",
	},
	"snapshot-increment": {
		title: "Snapshot and increment",
		description:
			"The conversation is kept across the person's messages instead of dropped at each: their messages, the " +
			"model's answers with their reasoning (through the API's reasoning channel, never as screen text), each " +
			"call's one-line receipt and the guard's lines. The screen goes in whole when the person says or does " +
			"something, when a call failed, or when the request would pass the room the context leaves, and takes the " +
			"earlier screens and changes out; in between, a step adds the windows that changed. The windows get half " +
			"the room and the record the rest; when a whole screen still does not fit, the oldest whole turns are " +
			"dropped to half of what the record may hold, and one fixed line says so. Nothing is summarized. It is H2 " +
			"of the pi hybrid, in bottega's own loop. Not measured live. Replayed on H2's five DeepSeek weeks at 32k " +
			"(deepseek-v4.1-flash, 680–769 steps each, 2026-10-26; `bench/longrun/snapshot-parity.ts`), with the " +
			"record built from bottega's own sources: the same request, token for token, up to the first step where " +
			"the room decides; over each week, input per step −1.6% to +0.5% of H2's, the screen's part −0.7% to " +
			"+0.3% and the record's −2.9% to +1.9%, the whole screen drawn at the same step on 80–88% of steps.",
	},
	"screen-compaction": {
		title: "The screen as compaction",
		description:
			"`snapshot-increment`'s record, appended to and never repainted for what the person says or does: their " +
			"message is one more entry, and each step adds the windows that changed, with the lines each had shown " +
			"before folded into one. When the request would pass 90% of the room, or after a pause longer than a " +
			"provider keeps its cache, the history gives way to the windows shown whole, with nothing kept after the " +
			"note but the screen: the state rendered from the apps rather than a summary written by the model. A " +
			"prefix cache then reads every request but those. Not measured live. Replayed on H2's DeepSeek week 1 " +
			"(2026-10-29, `prefix-study`): cache 77.9% against snapshot-increment's 60.9% at 32k and 85.4% against " +
			"67.3% at 64k, $1.03 against $1.65 and $1.23 against $2.47 a week at DeepInfra's rates; what losing the " +
			"reasoning at each repaint costs, the replay cannot see.",
	},
	"stable-handles": {
		title: "Handles that stay put",
		description:
			"A conversation window's `[n]` handles number each message once, when the window first shows it, " +
			"instead of counting from the top of the page: once the page is full, a new message no longer moves " +
			"every handle, and every line, by one. Under `screen-compaction` a change then carries the new " +
			"message, not the whole conversation again. Not measured live. Replayed on screen-compaction's live " +
			"DeepSeek week at 256k (2026-10-29, `prefix-study/live_sim.py`): a step's change 656 estimated tokens " +
			"against 1,233, 8 whole screens against 10, $0.667 against $0.725 a week at DeepInfra's rates; at " +
			"64k, 685 against 931.",
	},
	"stand-down-stale": {
		title: "Stale windows stand down at a whole screen",
		description:
			"Under `screen-compaction`, when the screen goes whole, a window that has not changed in 20 steps " +
			"stands down to its one line — as the layout stands one down for room, and with the same way back: " +
			"`focus` it, or act on it. Never the agent's own windows, the one in focus, a pinned size, or an " +
			"app's front door. A whole screen then carries what is being worked on, and the history after it " +
			"grows from less. Not measured live. Replayed with `stable-handles` on the same week: $0.624 against " +
			"$0.667 at 256k, 7 whole screens against 8; $0.239 against $0.242 on 45 tasks at 64k.",
	},
	"compact-on-cost": {
		title: "The screen gives way where that is cheapest",
		description:
			"Under `screen-compaction`. A whole screen asks no model, so when it comes is a matter of price, and of " +
			"what a rebuild is worth avoiding: two cents, for the reasoning and whatever no app holds that it drops. " +
			"The windows are given 16,000 tokens at most, whatever the context: a screen that is a compaction is " +
			"small, and what does not fit stands down to its handle. While the provider's cache is warm, the history " +
			"gives way once reading it again costs more than that: when the steps since the last whole screen, " +
			"times the tokens added since, reach twice the price of writing the screen plus the worth, over the " +
			"price of reading a token. On Opus (read $0.20, write $5 a million) that is at about 40,000 tokens; on " +
			"DeepSeek flash (read $0.0007) at about 200,000, since a history that costs next to nothing to read is " +
			"kept. When the cache went cold, the screen comes only if writing the history again would cost more " +
			"than the worth: past about 20,000 tokens on Opus, and not below 600,000 on DeepSeek. Where the model's " +
			"prices are not known, as on a local model, the 90% rule and the cold cache decide as before. Not " +
			"measured: neither the worth nor what the more frequent rebuilds lose.",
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

/**
 * Tokens of the screen budget held back from the windows for the answers a
 * repaint keeps: none unless `keep-answers-*`. Fixed for the session, so the
 * windows' shares, and so their title bars and the cached prefix, do not move
 * with the size of an answer.
 */
export function carryRoom(features: readonly string[] | undefined, budget: number): number {
	if (hasFeature(features, "fresh-screen")) return 0;
	return Math.floor(budget * Math.min(MOST_KEPT_SHARE, answersKept(features) * ANSWER_SHARE));
}
