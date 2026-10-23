/** problem — the problem statement, on the screen, and one verb: `solved`.
 *
 * A benchmark task is a conversation with nobody: the words arrive once and no
 * answer will ever come back. Put through `chat`, that shape lies to the agent
 * twice — the window says a person is there, and the tools offer to ask them —
 * and a small model takes the offer: it posts progress to an empty room,
 * refreshes the chat for a reply, and waits. This app is the other shape. One
 * locked window holds the statement in full, and the run ends when the agent
 * says `solved` — a claim, made against the statement, not a `wait` for a
 * person who is not coming.
 *
 * `solved` is refused when nothing has been run since the last change: a claim
 * about the world that nothing has looked at is not one to end a run on.
 *
 * Opened with the statement as its argument: `openWindow(ws, "problem", text)`.
 */

import { type AppDef, appState, replaceBuffer, Type, verb, type WindowState } from "@bottega/core/app.ts";

type State = {
	/** The statement, verbatim. */
	text: string;
	/** The step `solved` was last refused at, so the refusal is said once. */
	refused_at?: number;
};

function text(win: WindowState): string {
	return appState<string>(
		win,
		"text",
		() => "",
		(value): value is string => typeof value === "string",
	);
}

/** Tools that change the world, and the one that checks it. */
const CHANGES = new Set(["write", "edit", "sh"]);
const CHECKS = new Set(["sh"]);

export const problem: AppDef<State> = {
	name: "problem",
	label: "Problem",
	about: "The problem statement, for a run with nobody watching.",
	// Turned on by the bench, by name; not a thing to pick in a desktop.
	unlisted: true,
	summary: "the problem you were given, in full; nobody will add to it or answer a question; `solved` ends the run",
	guidance: "The statement is the whole request. `solved` ends the run; what is on disk then is the answer.",
	// Locked and anchored at the top: the statement is the one line of the
	// screen that never stops being relevant. Roomy, because a statement with
	// its examples is the longest thing on the screen at step one.
	defaults: { budget: 1800, locked: true, maxContent: 12_000, minContent: 200 },
	verbs: [
		verb({
			name: "solved",
			tool: "solved",
			description: "End the run: the problem is solved. Refused when something changed since you last ran anything.",
			params: Type.Object({
				checked: Type.String({ description: "What you ran that shows the problem is solved." }),
			}),
			yields: true,
			async run({ checked }, ctx) {
				const win = await ctx.door();
				if (!checked.trim()) throw new Error("solved needs `checked`: what you ran that shows the problem is solved");
				// The last change and the last check, in the order they happened. A change
				// after the last check is work nobody has looked at.
				const recent = [...(ctx.ws.data.recent ?? []), ...ctx.ws.stepSoFar];
				const lastChange = recent.map((e) => CHANGES.has(e.tool)).lastIndexOf(true);
				const lastCheck = recent.map((e) => CHECKS.has(e.tool)).lastIndexOf(true);
				if (lastChange > lastCheck && win.state.refused_at !== ctx.step) {
					win.state.refused_at = ctx.step;
					const what = recent[lastChange];
					throw new Error(
						`not yet: the last thing you did was \`${what?.tool}\` (${(what?.note ?? "").slice(0, 60)}) and nothing has ` +
							"been run since",
					);
				}
				return "solved; the run is over";
			},
		}),
	],

	open(arg, win) {
		win.state.text = arg;
		win.title = "the problem";
		replaceBuffer(win, arg.trim() || "(empty)");
	},

	status(win) {
		return text(win) ? "read-only" : "empty";
	},

	snapshot(win) {
		return { text: text(win) };
	},
};
