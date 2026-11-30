/** Switches on the harness.
 *
 * The harness runs one procedure, chosen by measurement: a record kept across
 * the person's messages, with the screen as its compaction (`context.ts`). A
 * switch here is an experiment against it, offered as `--feature` on the
 * command line and as an arm's flags on the benches, or, for `fresh-screen`,
 * the way a host whose own loop keeps the history draws the screen. The
 * desktop offers none: a person there chooses the model, the context and the
 * reasoning, and the procedure is ours to get right. Each switch is
 * documented here and nowhere else: what it changes, and what it measured. A
 * workspace carries the names it turned on in `config.features`; one it
 * carries that is no longer here is ignored, so a session saved under a
 * switch since folded into the procedure, or since retired, runs the
 * procedure.
 */

export const FEATURES = {
	"fresh-screen": {
		title: "Fresh screen every step",
		description:
			"Every step is shown the whole screen and nothing else: the model's earlier answers and its tools' " +
			"results are gone, and what survives is what the windows hold. It is how bottega draws the screen for " +
			"a host whose own loop keeps the conversation, as pi's does, and the baseline every other way of " +
			"carrying the screen was first measured against.",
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
	"turn-procedure": {
		title: "Turn procedure",
		description:
			"The system prompt's closing section becomes a numbered decision procedure — what arrived from the " +
			"user, what is unfinished, when the turn is over — instead of a paragraph. Measured on bench/turns " +
			"(2026-09-13, 420 runs per arm, six inexpensive models): +9 points for qwen3.8-flash, −4 for " +
			"gpt-5.6-luna, −5 for MiniMax-M3, within noise for the rest; 83% against 81% overall.",
	},
	"agent-refresh": {
		title: "Agent-driven screen refresh",
		description:
			"Exposes a `refresh` window control (with an optional `note` when a memory app is enabled) in " +
			"snapshot mode so the agent can request a whole-screen repaint at task boundaries instead of waiting " +
			"for cost or capacity compaction, and shows current context usage against the compaction ceiling in " +
			"the screen status line. Not measured live.",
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
