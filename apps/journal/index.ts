/** journal — everything the agent has done, one elided line each.
 *
 * A traditional agent loop hands the model its whole transcript, which is doing
 * three jobs at once: *what I did*, *what came back*, and *what I wrote* — the
 * reasoning, and the text outside any call that the world drops.
 * The middle one belongs in the windows — copying tool results into a log would
 * rebuild the message list and undo the design. The other two live here.
 *
 * The shape is a log, and nobody reads a log by reading every line in full. So:
 *
 * - **every action is recorded**, including tab switches and scrolling. An
 *   earlier version filtered navigation out because it was 86% of the volume;
 *   that was the harness deciding for the agent what mattered. Navigation is
 *   also the *most* useful thing to have when the agent is lost in navigation —
 *   it is a back stack, the thing a browser or an editor keeps for exactly this.
 * - **each entry is one elided line, but the call itself is explicit.** The tool
 *   name is never abbreviated and the arguments are shown in call form, because
 *   what the agent needs to remember is *how it actually operated* — a log of
 *   prose summaries teaches it nothing about its own tool use, and makes
 *   repeated work hard to spot. Only the values are elided. a `post` records
 *   that a message was sent, not the message: the chat window already holds it.
 * - **the agent expands what it needs.** `journal_find` filters by text, tool,
 *   or step; `journal_expand` opens one entry in full, in a window of its
 *   own, since an entry far up the log is above what the tail shows. That is how a log is
 *   read.
 *
 * It is **locked**, so `close` refuses it: a window whose only job is retention
 * loses every competition for screen space, because it is never the thing that
 * looks urgent. It is also **volatile**, so it paints last — it grows on every
 * step whatever the agent does, and a window like that anywhere but the end
 * throws away the cache of everything behind it, every turn.
 */

import {
	type ActCtx,
	type AppDef,
	appState,
	replaceBuffer,
	result,
	type StepEvent,
	Type,
	type Verb,
	verb,
	type WindowState,
} from "@bottega/core/app.ts";
import type { JournalEntry as Entry } from "./shape.ts";

/** Characters of an entry's summary before it is elided. */
const SUMMARY = 64;
/** How much of a failed action's note the line keeps. */
const FAILURE = 240;

/** How many entries a snapshot hands a front end at most. */
const SNAPSHOT_ENTRIES = 600;

type State = {
	/**
	 * Every entry, unbounded on purpose: a cap on storage decides months ahead
	 * which part of a session stops being answerable, and a session here has no
	 * compaction to end it. Cost is bounded where it is paid, by `maxContent` on
	 * what is rendered. (It lives in `workspace.json`, rewritten whole on every
	 * save; a log that outgrows that wants an append-only file, not a number.)
	 */
	entries: Entry[];
};

interface Filter {
	query: string;
	tool: string;
	since: number;
}

function entries(win: WindowState): Entry[] {
	return appState<Entry[]>(win, "entries", () => [], Array.isArray);
}

/**
 * Shorten to `limit`, saying how much was left out.
 *
 * A bare `…` tells the reader that something was cut but not whether it was a
 * word or a thousand lines, and the difference matters: `content=import sys…`
 * looks like a small file. Naming the remainder turns an ambiguous fragment into
 * a fact about the call — and for a whole-file `write`, that fact is the size of
 * what was just re-emitted.
 */
function elide(text: string, limit = SUMMARY): string {
	const flat = text.replace(/\s+/g, " ").trim();
	if (flat.length <= limit) return flat;
	const lines = text.split("\n").length;
	// Lines are the unit for anything multi-line; characters for a long one-liner.
	const rest = lines > 1 ? `+${lines} lines` : `+${flat.length - limit + 1} chars`;
	return `${flat.slice(0, Math.max(0, limit - 1))}…${rest}`;
}

/**
 * The call as it was made: full tool name, arguments in `key=value` form with
 * only the values shortened. Reading `editor_tab(tab=SPEC.md)` back is what
 * makes a repeated action recognisable as repetition.
 */
function callForm(tool: string, args: string): string {
	if (!args || args === "{}") return `${tool}()`;
	try {
		const parsed = JSON.parse(args) as Record<string, unknown>;
		const parts = Object.entries(parsed).map(
			([key, value]) => `${key}=${elide(typeof value === "string" ? value : JSON.stringify(value), 30)}`,
		);
		return `${tool}(${parts.join(" ")})`;
	} catch {
		return `${tool}(${elide(args, 40)})`;
	}
}

function matching(all: Entry[], { query, tool, since }: Filter): Entry[] {
	const needle = query.toLowerCase();
	return all.filter(
		(entry) =>
			(!tool || entry.tool === tool) &&
			(!since || entry.step >= since) &&
			(!needle || `${entry.tool} ${entry.args} ${entry.note}`.toLowerCase().includes(needle)),
	);
}

/**
 * Rebuild the visible buffer: one line per entry.
 *
 * `follow` snaps back to the newest entry, which is what a new action should
 * do; a redraw for any other reason keeps the place an agent scrolled to.
 */
function redraw(win: WindowState, follow = false): void {
	const all = entries(win);
	if (!all.length) {
		replaceBuffer(win, "(nothing yet)");
		return;
	}
	const lines: string[] = [];
	for (const entry of all) {
		// The agent's reasoning is kept, for the person and for `expand`, but never
		// shown back to the agent: claude-opus-5.5 refuses a prompt that tells it
		// its own reasoning will be shown to it, and one that shows it (2026-10-24,
		// 3 of 3 and 3 of 3; 0 of 6 with both gone), the same under every upstream
		// OpenRouter routes it to.
		if (entry.tool === "think") continue;
		// Every action says whose it was. The agent's are marked as its own and as
		// itself, so a line is never read as somebody else's, or as nobody's.
		const own = entry.tool === "think" || entry.tool === "unsent";
		const who = entry.actor === "user" ? "[user] " : own ? "" : "[agent (you)] ";
		const call = own ? `${entry.tool} ${elide(entry.note, 72)}` : `${who}${callForm(entry.tool, entry.args)}`;
		// A refusal is read in full: what went wrong is the one line worth the
		// room, and cut short it costs a step to expand.
		const failed = /^\S+ (failed|rejected):/.test(entry.note);
		const outcome = own ? "" : ` → ${elide(entry.note, failed ? FAILURE : 44)}`;
		lines.push(`${entry.id.padEnd(7)} ${call}${outcome}`);
	}
	const scroll = win.scroll;
	replaceBuffer(win, lines.join("\n"));
	if (!follow) win.scroll = scroll;
}

/**
 * Everything the agent has done, in full. The window elides each entry to a
 * line; a person watching wants the same entries unelided, and this is the
 * other face of the same buffer, not a second record kept alongside it.
 */
export function activity(win: WindowState): Entry[] {
	return entries(win);
}

/** How much of the model's own words a step keeps: enough to read back, not a transcript. */
const OWN_WORDS = 2000;

/**
 * Record one step: the agent's reasoning as `s12.r think …`, the text it wrote
 * outside any call as `s12.0 unsent …`, then each action as `s12.3` (a person's,
 * `s12.u1`). The text is the entry that matters most: the world drops it, so
 * an answer written there reached nobody, and the journal is the one place the
 * agent — and a person watching — can see that it was written.
 */
export function appendEntries(win: WindowState, event: StepEvent): void {
	const { step, text, thinking, actions } = event;
	const all = entries(win);
	// A step may be told about in pieces — a person's action arrives on its own,
	// between the agent's steps — so numbering continues from what the step
	// already holds, and no two entries share an id.
	const before = all.filter((entry) => entry.step === step);
	let n = before.filter((entry) => !entry.actor && entry.tool !== "think" && entry.tool !== "unsent").length;
	let u = before.filter((entry) => entry.actor === "user").length;
	const own = (words: string) => words.trim().replace(/\s+/g, " ").slice(0, OWN_WORDS);
	if (thinking.trim()) all.push({ id: `s${step}.r`, step, tool: "think", args: "", note: own(thinking) });
	// `unsent`, not `text` or `output`: written, and delivered to nobody. A name
	// that read as delivered would tell the agent its answer had arrived.
	if (text.trim()) all.push({ id: `s${step}.0`, step, tool: "unsent", args: "", note: own(text) });
	for (const action of actions) {
		const user = action.actor === "user";
		all.push({
			id: user ? `s${step}.u${++u}` : `s${step}.${++n}`,
			step,
			tool: action.name,
			args: JSON.stringify(action.arguments ?? {}),
			// The window id prefix is noise in a log that is already per-window.
			note: action.note.replace(/^w\d+: /, ""),
			...(user ? { actor: "user" as const } : {}),
		});
	}
	redraw(win, true);
}

/**
 * The matches go into a window of their own. Filtering the journal in place
 * replaced the recent activity with the matches — the thing the journal is read
 * for — and getting it back meant remembering to search for nothing.
 */
async function find(win: WindowState, filter: Filter, ctx: ActCtx): Promise<string> {
	const all = entries(win);
	const { query, tool, since } = filter;
	if (!query && !tool && !since) {
		return `the journal window is already showing what fits of its ${all.length} operations`;
	}
	// Reasoning is not shown back to the agent here either; see `redraw`.
	const rows = matching(all, filter).filter((entry) => entry.tool !== "think");
	const terms = [query && `"${query}"`, tool && `tool=${tool}`, since && `since s${since}`].filter(Boolean).join(" ");
	const found = await result(ctx, "journal", `journal ${terms}`, `find:${terms}`);
	replaceBuffer(
		found,
		rows.length
			? rows.map((entry) => `${entry.id.padEnd(7)} ${callForm(entry.tool, entry.args)} → ${entry.note}`).join("\n")
			: `(nothing matches ${terms})`,
	);
	return `${rows.length} of ${all.length} match ${terms} — in ${found.id}`;
}

/**
 * One entry in full, in a window of its own. In place it was invisible: the
 * journal shows its tail, and the entry worth expanding is rarely in it.
 */
async function expand(win: WindowState, id: string, ctx: ActCtx): Promise<string> {
	const entry = entries(win).find((row) => row.id === id && row.tool !== "think");
	if (!entry) throw new Error(`no journal entry '${id}' — ids look like 's12.3'`);
	const own = entry.tool === "think" || entry.tool === "unsent";
	const who = entry.actor === "user" ? "the user" : own ? "you, outside any call" : "you";
	const lines = [`${entry.id} · step ${entry.step} · ${who}`, own ? entry.tool : callForm(entry.tool, entry.args)];
	if (!own && entry.args && entry.args !== "{}") {
		let args = entry.args;
		try {
			args = JSON.stringify(JSON.parse(entry.args), null, 2);
		} catch {
			// As written, then.
		}
		lines.push("", "args:", ...args.split("\n").map((line) => `  ${line}`));
	}
	lines.push("", own ? entry.note : `→ ${entry.note}`);
	const found = await result(ctx, "journal", `journal ${id}`, `entry:${id}`);
	replaceBuffer(found, lines.join("\n"));
	return `${id} in full — ${found.id}`;
}

const verbs: Verb<any, State>[] = [
	verb({
		name: "find",
		description:
			"Search the journal. The matches open in a window of their own, so the recent activity stays where it " +
			"was — use it to answer questions about your own past: which files you have already opened, whether you " +
			"have tried something before. `close` the result when you are done with it.",
		params: Type.Object({
			query: Type.Optional(Type.String({ description: "Text to match against the tool, arguments and result." })),
			tool: Type.Optional(Type.String({ description: "Only this tool, e.g. 'editor_replace'." })),
			since_step: Type.Optional(Type.Number({ description: "Only steps at or after this one." })),
		}),
		navigation: true,
		run: async ({ query, tool, since_step }, ctx) =>
			find(await ctx.door(), { query: query?.trim() ?? "", tool: tool?.trim() ?? "", since: since_step ?? 0 }, ctx),
	}),
	verb({
		name: "expand",
		description:
			"Show one journal entry in full — its arguments and its complete result — in a window of its own. " +
			"Entries are elided to one line each, so this is how you read the detail of something you did " +
			"earlier; `close` the window when you are done with it.",
		params: Type.Object({ entry: Type.String({ description: "Entry id, e.g. 's12.3'." }) }),
		navigation: true,
		run: async ({ entry }, ctx) => expand(await ctx.door(), entry.trim(), ctx),
	}),
];

export const journal: AppDef<State> = {
	name: "journal",
	label: "Journal",
	about: "Everything the agent has done, one line per action.",
	summary: "a searchable log of every action you have taken, one elided line each",
	guidance: `The journal is your record: every action you have taken, written as the call
you made — \`edit(path=data.py old=…)\` — one elided line each, and any text you wrote outside a call as \`unsent\`, since
nobody received it. Read it before deciding what to do. If the same call
appears three times you are repeating yourself; if the last entry that
*changed* something is many steps ago, you have been looking rather than
working. \`journal_find\` searches it and \`journal_expand\` opens one entry in full.`,
	// Locked because it is the agent's memory; volatile because it grows on every
	// step whatever the agent does, and belongs last for it. `maxContent` is the
	// one ceiling a log needs: at 1,200 tokens (~48 entries) it was clipped on 20
	// of 43 screens and 68 of 89, hiding the first 52 actions, and both runs took
	// about twice their usual steps. 12,000 holds ~500 entries — the longest run
	// was 100 — for 10K of a 219K screen; `resize` pins past it if it ever bites.
	defaults: { budget: 450, anchor: "bottom", locked: true, volatile: true, transcript: true, maxContent: 12_000 },
	openAtStart: "",
	verbs,

	open(_arg, win) {
		win.state.entries = [];
		// Second person, like every other word the OS draws: the screen speaks in
		// one voice, and it is the OS talking to the agent, titles included.
		win.title = "what you have done";
		replaceBuffer(win, "(nothing yet)");
	},

	/**
	 * Where the agent is in its own history: the total, and the span in view.
	 *
	 * A log the agent cannot locate itself in is worse than none: it reads a
	 * tail, assumes it is everything, and concludes it has done less than it has.
	 * Nothing here hides anything — what does not fit is clipped by the screen
	 * budget, which says so on the line it clips at — so there is no hidden count.
	 */
	chrome(win) {
		const all = entries(win);
		const span = all.length ? `${all[0]?.id}…${all[all.length - 1]?.id}` : "nothing";
		return [`── ${all.length} operation${all.length === 1 ? "" : "s"} · ${span} ──`];
	},

	status(win) {
		return `${entries(win).length} ops`;
	},

	snapshot(win) {
		// A search result or an expanded entry is text, and is drawn as its lines;
		// the journal's own shape would draw it as a log with nothing in it.
		if (win.result !== undefined) return undefined;
		const all = entries(win);
		return { entries: all.slice(-SNAPSHOT_ENTRIES), dropped: Math.max(0, all.length - SNAPSHOT_ENTRIES) };
	},

	onStep(win, event) {
		appendEntries(win, event);
	},
};
