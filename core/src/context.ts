/** What reaches the model each step: the context strategy.
 *
 * A step is one inference over one screen, and the screen is rendered from
 * the windows — that much is fixed. What is *not* fixed is how the screen is
 * carried to the model, and that is the whole of what this module decides:
 *
 * - **fresh** sends the screen whole, as the one user message, every step.
 *   Nothing is kept between steps; the prompt is bounded by the screen budget
 *   and reuse is a matter of the paint order holding a byte-identical prefix,
 *   with cache breakpoints placed where it does.
 * - **incremental** sends the screen whole once, then keeps the transcript
 *   the way a conventional agent loop does — the model's answer, its tools'
 *   results — and each step adds one user message carrying only the windows
 *   whose block changed. When the person has said something, or what is kept
 *   reaches the screen budget, the screen is sent whole again and the
 *   transcript before it dropped. Nothing is summarized: the screen *is* the
 *   summary, and it is always current. Two switches loosen that from the
 *   person's turns, for a stream of events in which a turn may never end:
 *   `keep-answers-*` keeps the model's last answers across a repaint, and
 *   `repaint-on-cost` repaints when carrying has cost a whole screen, not when
 *   the person speaks.
 * - **snapshot** (`snapshot-increment`) keeps a record across the person's
 *   messages instead: theirs, the model's answers, the receipts, the guard's
 *   lines. The screen goes in whole at a checkpoint and as its changes in
 *   between, and a checkpoint takes the earlier screens and changes out of
 *   the record, so it holds one copy of the state. The windows get half the
 *   room; the oldest turns are dropped when a whole screen no longer fits.
 *
 * `step.ts` asks the strategy twice per step, before the model and after; the
 * runtimes send what it returns and never look inside. A workspace runs the
 * incremental one unless it turned on `fresh-screen` or `snapshot-increment`
 * (`features.ts`).
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Message, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { getApp } from "./app.ts";
import { answersKept, hasFeature } from "./features.ts";
import { standDownStale } from "./layout.ts";
import {
	composited,
	estimateTokens,
	imagesOf,
	renderScreen,
	renderWindow,
	screenStatus,
	trackDamage,
} from "./render.ts";
import { conversationApp, transcript } from "./roles.ts";
import type { StepOutcome } from "./step.ts";
import { heldLine } from "./turn.ts";
import { MIN_WINDOW_BUDGET, type Workspace } from "./workspace.ts";

export type ContextMode = "fresh" | "incremental" | "snapshot";

/** A block of the screen, with the cache flag the patched pi-ai converter reads. */
export interface TextBlock {
	type: "text";
	text: string;
	cacheControl?: true;
}
/** A picture beside the screen: an image file open in a window, for a model that can look. */
export interface ImageBlock {
	type: "image";
	data: string;
	mimeType: string;
}
export type Block = TextBlock | ImageBlock;

/** What the model is shown this step, and the accounting of it. */
export interface Shown {
	/** The messages to send, oldest first. Under `fresh`, one. */
	messages: Message[];
	/** The text new to the model this step: the whole screen, or what changed on it. */
	sent: string;
	/** Estimated tokens of everything in `messages`… */
	total: number;
	/** …and of the part the model had already been shown, byte for byte, before this step. */
	reused: number;
	/** Windows whose rendered block moved since the previous step. */
	damaged: string[];
	/** The screen went whole this step. Always, under `fresh`. */
	painted: boolean;
	/** Under `incremental`, the step the screen last went whole at, carried to the next step. */
	paintedAt?: number;
	/** Under `incremental`, what carrying has cost since then (`repaint-on-cost`), carried to the next step. */
	carrying?: Carrying;
	/** Of the model's own answers, how many a repaint kept after the whole screen (`keep-answers-*`). */
	kept?: number;
	/** Under `snapshot`, the record this request was cut from, with its screen or changes: `finish` keeps it. */
	record?: SnapshotRecord;
}

export interface ContextStrategy {
	readonly mode: ContextMode;
	/**
	 * Before the model is asked. Stamps the damage and moves the cache marks —
	 * mutating the workspace without saving it, so a step whose inference fails
	 * leaves the store where the last finished step left it.
	 */
	begin(ws: Workspace, step: number): Shown;
	/** After the model answered: keep what the next step should see again, if anything. */
	finish(ws: Workspace, shown: Shown, outcome: StepOutcome): void;
}

/** The strategy a workspace runs. */
export function contextOf(ws: Workspace): ContextStrategy {
	const features = ws.data.config.features;
	if (hasFeature(features, "fresh-screen")) return fresh;
	return keepsRecord(features) ? snapshot : incremental;
}

function user(content: string | Block[]): Message {
	// pi-ai's user content type does not declare `cacheControl`; the patched
	// converter reads it and the unpatched one ignores it.
	return { role: "user", content: content as never, timestamp: Date.now() };
}

/**
 * User messages in a row, as one message with a block each.
 *
 * Two user strings in a row do not reach Anthropic the same way twice. pi-ai
 * turns the last user message into a block to hang the cache mark on, so the
 * request that ends `person, change` sends a string and a block, and the next
 * one, where both are history, sends two strings — which arrive as one block.
 * The entry the first request wrote is then not a prefix of the second, and
 * the step is written to the cache again: measured on three Opus runs
 * (2026-11-11), every step after a person's message, 26–35% of all steps and
 * 37–45% of what the steps between screens wrote. One message with a block
 * for each is the same bytes whether or not its last block carries the mark.
 *
 * A block after the first starts on a new line: a provider that joins the
 * blocks of a message joins them with nothing. The line break goes in front
 * of the later block, not behind the earlier, so a block already sent never
 * changes when another follows it.
 */
export function joined(messages: Message[]): Message[] {
	const out: Message[] = [];
	for (const message of messages) {
		const before = out.at(-1);
		if (message.role !== "user" || before?.role !== "user") {
			out.push(message);
			continue;
		}
		const held = blocksOf(before);
		const last = held.at(-1);
		const parted = last?.type !== "text" || last.text.endsWith("\n");
		const [first, ...rest] = blocksOf(message);
		const next = first?.type === "text" && !parted ? { ...first, text: `\n${first.text}` } : first;
		out[out.length - 1] = { ...message, content: [...held, ...(next ? [next] : []), ...rest] as never };
	}
	return out;
}

function blocksOf(message: Message): Block[] {
	if (typeof message.content === "string") return [{ type: "text", text: message.content }];
	return [...(message.content as Block[])];
}

// -- fresh --------------------------------------------------------------------

/**
 * One snapshot of the screen, cut where cache breakpoints go so a provider that
 * reads only at breakpoints (Anthropic) can reuse the part that held still.
 * pi-ai places two of the four — the system prompt and the last tool — and core
 * places the rest inside the screen (`placeMarks`). Requires the pi-ai patch in
 * `patches/`, which pnpm applies on install; without it the flag is ignored and
 * pi marks the last block, the status line, which writes the whole screen every
 * step and reads none of it.
 */
export const fresh: ContextStrategy = {
	mode: "fresh",
	begin(ws, step) {
		// How much of this prompt is byte-identical to the last one is the whole
		// question the paint order exists to answer, so measure it directly rather
		// than inferring it from which windows were marked damaged.
		const previous = existsSync(ws.promptPath) ? readFileSync(ws.promptPath, "utf8") : "";
		// Stamped first, so a window that changed since the last prompt paints last
		// in this one. Stamped after, it moved a step late: still in front, where
		// its change threw away everything behind it, and then moved — which threw
		// that away a second time.
		const damaged = trackDamage(ws, step);
		const { text: prompt, tail } = renderScreen(ws);
		writeFileSync(ws.promptPath, prompt);
		const shared = commonPrefix(previous, prompt);
		const placed = placeMarks(ws.data.cacheEntries ?? [], prompt, shared, tail);
		ws.data.cacheEntries = placed.entries;
		const cut = splitForCache(prompt, placed.marks);
		// Pictures ride after the text, so the cache breakpoints inside the screen
		// stand where they would without them; the caption is in the screen already.
		const images = imagesOf(ws).map((image): Block => ({ type: "image", data: image.data, mimeType: image.mimeType }));
		const blocks: Block[] = cut.length > 1 ? [...cut] : [{ type: "text", text: prompt }];
		return {
			messages: [user(images.length ? [...blocks, ...images] : cut.length > 1 ? cut : prompt)],
			sent: prompt,
			total: estimateTokens(prompt),
			reused: estimateTokens(prompt.slice(0, shared)),
			damaged,
			painted: true,
		};
	},
	finish() {},
};

/**
 * Cut the screen into text blocks at the given offsets, marking each cut point.
 *
 * The invariant is that the blocks concatenate to exactly what was passed in.
 * Nothing may be inserted between them — not a newline, not a separator — and
 * nothing may be dropped, because the model must see the same characters it
 * would have seen as one block, and because the block framing itself goes into
 * the cache key. A screen that renders differently depending on how it was cut
 * is a screen whose prefix moves for reasons the window manager cannot see.
 *
 * Offsets are sorted, de-duplicated, and any that fall outside the text are
 * dropped, so a caller may pass candidates without having to reason about which
 * of them survived.
 */
export function splitForCache(prompt: string, marks: number[]): TextBlock[] {
	const cuts = [...new Set(marks.filter((at) => at > 0 && at < prompt.length))].sort((a, b) => a - b);
	const blocks: TextBlock[] = [];
	let from = 0;
	for (const at of cuts) {
		blocks.push({ type: "text", text: prompt.slice(from, at), cacheControl: true });
		from = at;
	}
	blocks.push({ type: "text", text: prompt.slice(from) });
	return blocks;
}

/** A cache entry an earlier request wrote: the screen's prefix up to `at`, by digest. */
export interface CacheEntry {
	at: number;
	hash: string;
}

/** How many entries are remembered: a few steps' worth, well inside a cache's lifetime. */
const ENTRIES_KEPT = 8;

function prefixHash(text: string, at: number): string {
	return createHash("sha1").update(text.slice(0, at)).digest("hex").slice(0, 16);
}

/**
 * Where this screen's breakpoints go: one to read, one to write.
 *
 * A breakpoint only ever reads an entry that an earlier request wrote at the same
 * offset, so the read mark sits on the deepest remembered entry this screen still
 * agrees with. The write mark looks forward: it sits where the tail begins (the
 * windows that paint last, then the status line), because what is in front of the
 * tail is what the next screen is expected to share. Marking only where the screens
 * already agreed paid a new window fresh on the step it opened, as a write on the
 * next, and read it only on the one after.
 */
export function placeMarks(
	entries: CacheEntry[],
	prompt: string,
	shared: number,
	tail: number,
): { marks: number[]; entries: CacheEntry[] } {
	let read = 0;
	for (const entry of entries) {
		if (entry.at <= shared && entry.at > read && prefixHash(prompt, entry.at) === entry.hash) read = entry.at;
	}
	const marks = [...new Set([read, tail])].filter((at) => at > 0 && at < prompt.length).sort((a, b) => a - b);
	const written = marks.map((at) => ({ at, hash: prefixHash(prompt, at) }));
	const kept = [...entries.filter((entry) => !marks.includes(entry.at)), ...written].slice(-ENTRIES_KEPT);
	return { marks, entries: kept };
}

/** Length of the longest common prefix of two strings. */
export function commonPrefix(a: string, b: string): number {
	const limit = Math.min(a.length, b.length);
	let i = 0;
	while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
	return i;
}

// -- incremental --------------------------------------------------------------

/** The transcript an incremental workspace carries between steps. */
export interface KeptContext {
	/** Everything the model has been shown since the screen last went whole, oldest first. */
	messages: Message[];
	/** Their estimated tokens. */
	tokens: number;
	/** The windows on the screen at the last message, so one closing is noticed. */
	shown: string[];
	/** The apps block those messages were painted under; it changing repaints. */
	apps: string;
	/** The step the screen last went whole at (`repaintsAtMessage`). Absent in a context kept before it was recorded. */
	paintedAt?: number;
	/** What carrying has cost since the screen last went whole (`repaint-on-cost`). */
	carrying?: Carrying;
}

/**
 * The screen as last sent whole, and what carrying the history since has
 * cost: each step, the part appended since that request at the price of a
 * cache read, counted in uncached tokens.
 */
export interface Carrying {
	/** Tokens of the whole screen: what sending it again would cost, uncached. */
	screen: number;
	/** Tokens of the request it went in, answers kept after it included. */
	base: number;
	rent: number;
}

/** What a cached token costs against an uncached one, at most providers. */
const READ_PRICE = 0.1;

/**
 * Whether the person has said something since the screen last went whole: a
 * turn then starts on a whole screen, and its transcript holds that turn
 * alone — reasoning kept within a turn and dropped across turns, as open
 * models are trained to see it.
 */
function repaintsAtMessage(ws: Workspace, paintedAt: number | undefined): boolean {
	if (paintedAt === undefined) return false;
	const said =
		transcript(ws)
			.filter((turn) => turn.who === "user")
			.at(-1)?.step ?? -1;
	return Math.max(said, ws.data.lastAct ?? -1) >= paintedAt;
}

/**
 * Whether the screen goes whole now though what is kept still fits: at the
 * person's message by default; under `repaint-on-cost`, once carrying has
 * cost what a whole screen would — ski rental, renting until the rent paid
 * reaches the price of buying — whoever spoke.
 */
function repaintDue(ws: Workspace, kept: KeptContext): boolean {
	if (!hasFeature(ws.data.config.features, "repaint-on-cost")) return repaintsAtMessage(ws, kept.paintedAt);
	return kept.carrying !== undefined && kept.carrying.rent >= kept.carrying.screen;
}

/**
 * The model's last answers that called something, each with its calls'
 * results, oldest first: at most `count` of them, newest first, as many as
 * `room` holds. Whole answers only — a signed reasoning block is replayed
 * as it was signed or not at all — and an answer that called nothing is no
 * answer to keep: it ended a turn, and kept, its text would read as if it
 * had reached somebody.
 */
function lastAnswers(
	kept: KeptContext | undefined,
	count: number,
	room: number,
): { messages: Message[]; tokens: number } {
	const answers: Message[][] = [];
	for (const [index, message] of (kept?.messages ?? []).entries()) {
		if (message.role !== "assistant" || !message.content.some((block) => block.type === "toolCall")) continue;
		const results: Message[] = [];
		for (const next of kept?.messages.slice(index + 1) ?? []) {
			if (next.role !== "toolResult") break;
			results.push(next);
		}
		answers.push([message, ...results]);
	}
	const chosen: Message[][] = [];
	let tokens = 0;
	for (const answer of answers.reverse()) {
		const cost = answer.reduce((sum, message) => sum + tokensOf(message), 0);
		if (chosen.length === count || tokens + cost > room) break;
		chosen.unshift(answer);
		tokens += cost;
	}
	return { messages: chosen.flat(), tokens };
}

/**
 * The screen once, then only what moved on it.
 *
 * Four things bring the whole screen back: nothing kept yet; the person said
 * something since (or, under `repaint-on-cost`, carrying has cost a whole
 * screen); the kept transcript, plus this step's changes, would exceed the
 * screen budget — the one bound a `--context` setting puts on a request,
 * honoured in either mode; or the apps block changed, which the fresh screen
 * repaints on line one too. A repaint drops the transcript, but for the
 * model's last answers under `keep-answers-*`, which follow the whole screen.
 * A closed window is named as closed, since its absence from a delta would
 * look like stillness. A window that is itself the transcript (the journal)
 * goes only with the whole screen.
 */
export const incremental: ContextStrategy = {
	mode: "incremental",
	begin(ws, step) {
		const kept = ws.data.context;
		const budget = ws.data.viewport.budget;
		// Stamped first: a delta is exactly the windows the stamp names.
		const damaged = trackDamage(ws, step);
		const onScreen = composited(ws);
		const ids = new Set(onScreen.map((win) => win.id));
		const closed = kept?.shown.filter((id) => !ids.has(id)) ?? [];
		const apps = ws.data.config.apps.join(",");
		const delta = kept && kept.apps === apps ? renderDelta(ws, damaged, closed, unsentText(ws, kept)) : null;
		const fits = delta !== null && kept !== undefined && kept.tokens + estimateTokens(delta) <= budget;
		if (fits && !repaintDue(ws, kept)) {
			writeFileSync(ws.promptPath, delta);
			const carrying = kept.carrying && {
				...kept.carrying,
				rent: kept.carrying.rent + READ_PRICE * (kept.tokens - kept.carrying.base),
			};
			return {
				messages: joined([...kept.messages, user(delta)]),
				sent: delta,
				total: kept.tokens + estimateTokens(delta),
				reused: kept.tokens,
				damaged,
				painted: false,
				paintedAt: kept.paintedAt ?? step,
				...(carrying ? { carrying } : {}),
			};
		}
		const screen = renderScreen(ws);
		const count = answersKept(ws.data.config.features);
		const room = budget - estimateTokens(screen.text) - estimateTokens(closingNote(count));
		const answers = lastAnswers(kept, count, room);
		const carried = answers.messages.filter((message) => message.role === "assistant").length;
		const whole = repaint(ws, screen, carried > 0);
		writeFileSync(ws.promptPath, whole.text);
		const after = carried ? [...answers.messages, user(closingNote(carried))] : [];
		const total = estimateTokens(whole.text) + after.reduce((sum, message) => sum + tokensOf(message), 0);
		const costed = hasFeature(ws.data.config.features, "repaint-on-cost");
		return {
			messages: joined([user(whole.content), ...after]),
			sent: whole.text,
			total,
			reused: 0,
			damaged,
			painted: true,
			paintedAt: step,
			...(costed ? { carrying: { screen: estimateTokens(whole.text), base: total, rent: 0 } } : {}),
			...(carried ? { kept: carried } : {}),
		};
	},
	finish(ws, shown, { message, actions }) {
		const results = resultsOf(message, actions);
		ws.data.context = {
			messages: [...shown.messages.map(unmarked), message, ...results],
			tokens: shown.total + [message, ...results].reduce((sum, entry) => sum + tokensOf(entry), 0),
			shown: composited(ws).map((win) => win.id),
			apps: ws.data.config.apps.join(","),
			paintedAt: shown.paintedAt,
			...(shown.carrying ? { carrying: shown.carrying } : {}),
		};
	},
};

/**
 * The line after the answers a repaint kept: the whole screen in front of
 * them was drawn after them, so it is the world as it stands, not as it was
 * when they were given.
 */
function closingNote(count: number): string {
	const answers = count === 1 ? "your last answer" : `your last ${count} answers`;
	return `WORKSPACE · the whole screen above was drawn after ${answers}, kept between it and this line — nothing has changed since\n`;
}

/**
 * A kept message without core's cache marks. A repaint's marks are for the
 * request that sends it; kept, they would ride along in every request after,
 * beside the one pi-ai puts on the newest delta and its own two, and Anthropic
 * refuses a request with more than four. Later requests read what the repaint
 * wrote through pi-ai's mark, which walks back to it.
 */
function unmarked(message: Message): Message {
	if (message.role !== "user" || typeof message.content === "string") return message;
	const blocks = message.content as (Block & { cacheControl?: true })[];
	if (!blocks.some((block) => block.type === "text" && block.cacheControl)) return message;
	return {
		...message,
		content: blocks.map((block) => (block.type === "text" ? { type: "text", text: block.text } : block)) as never,
	};
}

/**
 * The whole screen, cut and marked as `fresh` cuts it: it reads what the last
 * repaint wrote where the two screens still agree, and writes where its tail
 * begins. Sent as one block, a repaint left the breakpoint to pi-ai, which put
 * it on the last block and wrote the whole screen to the cache at every
 * repaint. Between repaints a delta carries no mark of core's, so pi-ai's,
 * on its last block, covers everything kept. The prompt file holds deltas
 * then, so an entry is read wherever its prefix still matches.
 *
 * With answers kept after it, pi-ai puts its mark on the last of those, and
 * Anthropic refuses a fifth breakpoint: so the screen is still cut at both
 * places but marked only where its tail begins, and the entry it would have
 * read is found by that mark walking back to the cut, as a delta's is.
 */
function repaint(
	ws: Workspace,
	{ text, tail }: { text: string; tail: number },
	followed: boolean,
): { text: string; content: string | TextBlock[] } {
	const placed = placeMarks(ws.data.cacheEntries ?? [], text, text.length, tail);
	ws.data.cacheEntries = placed.entries;
	const cut = splitForCache(text, placed.marks);
	if (followed) {
		let at = 0;
		for (const block of cut) {
			at += block.text.length;
			if (at !== tail) delete block.cacheControl;
		}
	}
	return { text, content: cut.length > 1 ? cut : text };
}

/**
 * One step's changes, in the screen's own shapes: the header says which
 * windows follow and that the rest stand as last shown, then those windows'
 * blocks as the whole screen would paint them, then the status line.
 */
function renderDelta(
	ws: Workspace,
	damaged: string[],
	closed: string[],
	unsent: string | undefined,
	shown?: Map<string, string[]>,
): string {
	const visible = composited(ws);
	// A window that is the transcript says what the kept messages say; it goes
	// only when the screen goes whole. See `AppDefaults.transcript`.
	const lines = new Map(visible.map((win) => [win.id, renderWindow(ws, win)]));
	// Given what each window last showed, a window moved if its lines differ from those, whatever the damage
	// stamps say: a request that failed stamped its windows, and the retry must still carry them.
	const moved = visible.filter(
		(win) =>
			!getApp(win.app).defaults?.transcript &&
			(shown
				? (shown.get(win.id) ?? []).join("\n") !== (lines.get(win.id) ?? []).map(lineKey).join("\n")
				: damaged.includes(win.id)),
	);
	const header = [
		moved.length
			? `WORKSPACE · changed since the last screen: ${moved.map((win) => win.id).join(", ")} — every other window stands as last shown${shown ? ', and "⋮" folds lines shown before' : ""}`
			: "WORKSPACE · nothing on the screen changed since the last screen",
	];
	if (closed.length) header.push(`closed: ${closed.join(", ")}`);
	if (unsent) header.push(unsent);
	const blocks = moved.map((win) => {
		const block = lines.get(win.id) ?? [];
		if (!shown) return block.join("\n");
		const before = shown.get(win.id);
		shown.set(win.id, block.map(lineKey));
		return (before ? diffBlock(before, block) : block).join("\n");
	});
	const parts = [header.join("\n"), ...blocks];
	parts.push(screenStatus(ws, visible, false).join("\n"));
	return `${parts.join("\n\n").trimEnd()}\n`;
}

/** A line as `diffBlock` compares it: short, so a kept record can carry every window's. */
export function lineKey(line: string): string {
	return createHash("sha1").update(line).digest("base64").slice(0, 10);
}

/** Every window's lines as the whole screen shows them now, by key. */
export function shownBlocks(ws: Workspace): Map<string, string[]> {
	return new Map(composited(ws).map((win) => [win.id, renderWindow(ws, win).map(lineKey)]));
}

/**
 * A window's block against the one last shown (`before`, by line key): the
 * title bar, then its lines, each run of two or more that were shown before,
 * in order, folded into one line. The whole block when folding saves nothing.
 */
export function diffBlock(before: string[], after: string[]): string[] {
	const [bar, ...body] = after;
	const old = before.slice(1);
	const keys = body.map(lineKey);
	const n = old.length;
	const m = keys.length;
	if (!n || !m) return after;
	// Longest common subsequence of lines, filled from the end.
	const width = m + 1;
	const table = new Uint16Array((n + 1) * width);
	for (let i = n - 1; i >= 0; i -= 1) {
		for (let j = m - 1; j >= 0; j -= 1) {
			table[i * width + j] =
				old[i] === keys[j]
					? (table[(i + 1) * width + j + 1] ?? 0) + 1
					: Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
		}
	}
	const kept: boolean[] = new Array(m).fill(false);
	for (let i = 0, j = 0; i < n && j < m; ) {
		if (old[i] === keys[j]) {
			kept[j] = true;
			i += 1;
			j += 1;
		} else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) i += 1;
		else j += 1;
	}
	const out = [bar ?? ""];
	for (let j = 0; j < m; ) {
		let run = 0;
		while (j + run < m && kept[j + run]) run += 1;
		if (run >= 2) {
			out.push(`  ⋮ ${run} line(s) as last shown`);
			j += run;
		} else {
			out.push(body[j] ?? "");
			j += 1;
		}
	}
	return out.length < after.length ? out : after;
}

/**
 * Where the history is carried past a turn's end, the line saying that the
 * answer which ended it reached nobody. Kept, an answer of text alone and
 * then the person's next message read as a conversation in which that text
 * was the reply: on IM Monday under repaint-by-cost's first version, every
 * one of Flash's four undelivered tasks was answered in its own text and
 * ended with no call (2026-10-25, before the turn was held open for it).
 */
function unsentText(ws: Workspace, kept: KeptContext): string | undefined {
	const features = ws.data.config.features;
	if (!hasFeature(features, "repaint-on-cost") && !answersKept(features)) return undefined;
	const last = kept.messages.at(-1);
	if (last?.role !== "assistant" || last.content.some((block) => block.type === "toolCall")) return undefined;
	if (!last.content.some((block) => block.type === "text" && block.text.trim())) return undefined;
	const speak = conversationApp(ws.data.config.apps)?.conversation?.speak;
	return `your last answer called nothing, so its text reached nobody${speak ? ` — only what you send with ${speak} is seen` : ""}`;
}

// -- snapshot + increment --------------------------------------------------------

/** Whether a workspace keeps a record across messages: `snapshot-increment`, or `screen-compaction` on it. */
export function keepsRecord(features: readonly string[] | undefined): boolean {
	return hasFeature(features, "snapshot-increment") || hasFeature(features, "screen-compaction");
}

/** The share of the room the windows are given under `snapshot-increment`; the record has the rest. */
export const SNAPSHOT_SHARE = 0.5;

/**
 * The windows' budget under `snapshot-increment`, from the screen the session
 * would draw without it: a share of the room that screen and its chrome take,
 * fixed, so the windows are not re-cut as the record grows.
 */
export function snapshotScreen(screen: number, chrome: number): number {
	return Math.max(MIN_WINDOW_BUDGET, Math.floor((screen + chrome) * SNAPSHOT_SHARE) - chrome);
}

/** The room a request has for messages, read back from the windows' budget, where no room was sized (`viewport.room`). */
export function snapshotRoom(budget: number, chrome: number): number {
	return Math.floor((budget + chrome) / SNAPSHOT_SHARE);
}

/** Where turns were dropped. Fixed, so the prefix it starts holds until the next cut. */
export const DROPPED = "(earlier turns were dropped here; the screen holds the current state)";

/** What an entry of the record is. */
export type RecordKind = "person" | "answer" | "receipt" | "guard" | "screen" | "change";

export interface RecordEntry {
	/** Numbered as made, so a request can tell how much of the last one it repeats. */
	id: number;
	kind: RecordKind;
	message: Message;
	tokens: number;
}

/** The record a `snapshot-increment` workspace keeps between steps. */
export interface SnapshotRecord {
	/** Oldest first; a screen or its changes stand where they went in. */
	entries: RecordEntry[];
	/** Turns were dropped from the front, and a request starts with `DROPPED`. */
	cut: boolean;
	/** How many of the person's messages the record has taken in, kept or since dropped. */
	heard: number;
	/** The person's last act the screen went whole for. */
	act?: number;
	/** The windows on the screen at the last request, so one closing is named. */
	shown: string[];
	/** The apps block the screen was drawn under; it changing draws the screen whole. */
	apps: string;
	/** The entries the last request carried, by id, oldest first (0 is `DROPPED`): what the next may repeat. */
	sent: number[];
	/** The last id given. */
	serial: number;
	/** Under `screen-compaction`, each window's lines as the record last showed them, by key (`lineKey`). */
	blocks?: Record<string, string[]>;
	/** When the last call was answered, so a pause past the cache's TTL is seen. */
	at?: number;
}

const isScreen = (kind: RecordKind | undefined) => kind === "screen" || kind === "change";

/** What one request carries: whether the screen goes whole, which entries stay, and whether turns were dropped. */
export interface SnapshotPlan {
	whole: boolean;
	/** Indices into the record, oldest first. */
	keep: number[];
	cut: boolean;
	/** The request would have passed the room, so the screen went whole and turns may have been dropped. */
	over: boolean;
}

/**
 * The rules, on sizes alone, so a replay decides as a session does.
 *
 * The screen goes whole when a checkpoint is due — the person said or did
 * something, a call failed, nothing is kept yet — and takes the earlier
 * screens and changes out of the record; otherwise the request adds what
 * changed. One that would pass `room` goes whole, and one that still would
 * drops the oldest whole turns until the record is under half of what the
 * whole screen leaves. A cut falls in front of an entry that is not a
 * receipt, so a call and its result go together; if nothing short of the
 * last turn fits, the last turn is what is kept.
 */
export function planSnapshot(
	record: readonly { kind: RecordKind; tokens: number }[],
	cut: boolean,
	next: { due: boolean; change: number | undefined; whole: () => number },
	room: number,
): SnapshotPlan {
	const note = estimateTokens(DROPPED);
	const size = (keep: number[], from: number, dropped: boolean) =>
		(dropped || from > 0 ? note : 0) + keep.slice(from).reduce((sum, at) => sum + (record[at]?.tokens ?? 0), 0);
	const all = record.map((_, at) => at);
	let whole = next.due || next.change === undefined;
	let keep = whole ? all.filter((at) => !isScreen(record[at]?.kind)) : all;
	let tail = whole ? next.whole() : (next.change ?? 0);
	let over = false;
	let from = 0;
	if (size(keep, 0, cut) + tail > room) {
		over = true;
		if (!whole) {
			whole = true;
			keep = keep.filter((at) => !isScreen(record[at]?.kind));
			tail = next.whole();
		}
		if (size(keep, 0, cut) + tail > room) {
			const target = Math.floor((room - tail) / 2);
			for (let at = 1; at < keep.length; at += 1) {
				if (record[keep[at] ?? -1]?.kind === "receipt") continue;
				from = at;
				if (size(keep, at, true) <= target) break;
			}
		}
	}
	return { whole, keep: keep.slice(from), cut: cut || from > 0, over };
}

/** Under `screen-compaction`, the share of the room at which the history gives way to a whole screen. */
export const COMPACT_AT = 0.9;

/** Under `compact-on-cost`, the most the windows are given, whatever the context: a screen that is a compaction is small. */
export const COMPACT_SCREEN = 16_000;

/**
 * Under `compact-on-cost`, what going without one rebuild is taken to be
 * worth, in dollars: a rebuild drops the model's reasoning and whatever no app
 * holds. Not measured yet; two cents is a quarter of what Opus spends on a
 * task of the IM month.
 */
export const REBUILD_WORTH = 0.02;

/** What a provider charges for a token of its prefix cache, in dollars: read back, and written (or sent uncached). */
export interface CachePrices {
	read: number;
	write: number;
}

/**
 * Under `compact-on-cost`: whether a whole screen is now cheaper than going
 * on with the history, a rebuild being worth `REBUILD_WORTH` to avoid.
 *
 * While the cache is warm, a cycle of n steps from a screen of S tokens,
 * adding g a step, costs a step (write·S + worth)/n for the rebuild and
 * read·(S + g·n/2) for the reads: least at n² = 2·(write·S + worth)/(read·g).
 * With g read off the record as the tokens added over the steps taken, that
 * is steps × added ≥ 2 × (write × S + worth) / read. Where reading costs next
 * to nothing the right side is far off, and the history is kept.
 *
 * When the cache went cold the history is written again whatever happens:
 * going on costs the write price on all of it, a whole screen on the screen
 * alone, so the screen wins once the difference passes the worth.
 */
export function cheaperWhole(
	record: readonly { kind: RecordKind; tokens: number }[],
	prices: CachePrices | undefined,
	cold = false,
): boolean {
	if (!prices || !(prices.write > 0)) return false;
	const at = record.findLastIndex((entry) => entry.kind === "screen");
	if (at < 0) return false;
	const since = record.slice(at + 1);
	const added = since.reduce((sum, entry) => sum + entry.tokens, 0);
	if (cold) return prices.write * added > REBUILD_WORTH;
	if (!(prices.read > 0)) return false;
	const steps = since.filter((entry) => entry.kind === "change").length;
	return steps * added >= (2 * (prices.write * (record[at]?.tokens ?? 0) + REBUILD_WORTH)) / prices.read;
}

/**
 * How long a provider keeps a prefix cached: five minutes, the shortest of
 * those bottega talks to keep one. A request after a longer pause is read
 * whole at full price anyway, so replacing its history costs nothing extra.
 */
export const CACHE_TTL_MS = 5 * 60_000;

/**
 * The rules of `screen-compaction`, on sizes alone: append, and when the
 * request would pass `COMPACT_AT` of the room, or a checkpoint is due (the
 * cache went cold), the history gives way to a whole screen, with nothing
 * kept after the note but the screen itself. The session's first screen has
 * nothing to give way, and keeps what came before it.
 */
export function planCompaction(
	record: readonly { kind: RecordKind; tokens: number }[],
	cut: boolean,
	next: { due: boolean; change: number | undefined; first: boolean },
	room: number,
): SnapshotPlan {
	const size = (cut ? estimateTokens(DROPPED) : 0) + record.reduce((sum, entry) => sum + entry.tokens, 0);
	const all = record.map((_, at) => at);
	if (next.first) return { whole: true, keep: all.filter((at) => !isScreen(record[at]?.kind)), cut, over: false };
	if (!next.due && next.change !== undefined && size + next.change <= COMPACT_AT * room) {
		return { whole: false, keep: all, cut, over: false };
	}
	return { whole: true, keep: [], cut: true, over: !next.due };
}

/**
 * Snapshot and increment: a record kept across the person's messages, and
 * the screen as the state.
 *
 * The record keeps what was said and done: the person's messages as they
 * wrote them, the model's answers as the provider returned them (their
 * reasoning replayed through the API's own channel, never as screen text),
 * each call's one-line receipt, and the guard's line when a turn was held
 * open. What the model saw is not kept but for the screen and its changes
 * since the last whole one; `planSnapshot` says when it goes whole and what
 * is dropped. Nothing is summarized.
 */
export const snapshot: ContextStrategy = {
	mode: "snapshot",
	begin(ws, step) {
		const before = ws.data.record;
		// Stamped first: a change is exactly the windows the stamp names.
		const damaged = trackDamage(ws, step);
		const ids = composited(ws).map((win) => win.id);
		const closed = before?.shown.filter((id) => !ids.includes(id)) ?? [];
		const apps = ws.data.config.apps.join(",");
		let serial = before?.serial ?? 0;
		const made = (kind: RecordKind, message: Message): RecordEntry => {
			serial += 1;
			return { id: serial, kind, message, tokens: tokensOf(message) };
		};
		// What arrived since the last request: the guard's line, then the person's messages.
		const entries = [...(before?.entries ?? [])];
		const held = heldLine(ws);
		if (held) entries.push(made("guard", user(held)));
		const theirs = transcript(ws).filter((turn) => turn.who === "user");
		const heard = before?.heard ?? 0;
		for (const turn of theirs.slice(heard)) entries.push(made("person", user(turn.text)));
		const act = ws.data.lastAct;
		const compacting = hasFeature(ws.data.config.features, "screen-compaction");
		// Under screen-compaction nothing the person says or does draws the screen whole, nor does a failed
		// call (a change is diffed against what the record last showed, so a retry carries what it carried);
		// a cold cache does, since its request is read at full price whatever it holds.
		const cold = before?.at !== undefined && Date.now() - before.at > CACHE_TTL_MS;
		// Under compact-on-cost with the cache's prices known, a whole screen is due where it is the cheaper side:
		// warm, once reading the history again costs more; cold, only if writing it again does. Without prices a
		// cold cache alone decides, as before.
		const prices = hasFeature(ws.data.config.features, "compact-on-cost") ? ws.data.viewport.cache : undefined;
		const costly = compacting && prices !== undefined && cheaperWhole(entries, prices, cold);
		const due = compacting
			? before === undefined ||
				(prices === undefined ? cold : costly) ||
				before.apps !== apps ||
				!entries.some((entry) => isScreen(entry.kind))
			: before === undefined ||
				theirs.length > heard ||
				act !== before.act ||
				// A failed call is not known to have reached the model: what it was shown is shown again whole.
				ws.data.inferenceFailures !== undefined ||
				before.apps !== apps ||
				!entries.some((entry) => isScreen(entry.kind));
		const shown = compacting ? new Map(Object.entries(before?.blocks ?? {})) : undefined;
		const change = due ? undefined : renderDelta(ws, damaged, closed, undefined, shown);
		let screen: { text: string; tail: number } | undefined;
		const drawn = () => {
			screen ??= renderScreen(ws);
			return screen;
		};
		const room = ws.data.viewport.room ?? snapshotRoom(ws.data.viewport.budget, ws.data.tokens?.chrome ?? 0);
		const changeTokens = change === undefined ? undefined : estimateTokens(change);
		const plan = compacting
			? planCompaction(entries, before?.cut ?? false, { due, change: changeTokens, first: before === undefined }, room)
			: planSnapshot(
					entries,
					before?.cut ?? false,
					{ due, change: changeTokens, whole: () => estimateTokens(drawn().text) },
					room,
				);
		// A whole screen under stand-down-stale leaves out what has sat still, before it is drawn.
		if (compacting && plan.whole && hasFeature(ws.data.config.features, "stand-down-stale")) standDownStale(ws, step);
		const kept = plan.keep.flatMap((at) => entries[at] ?? []);
		const text = plan.whole ? drawn().text : (change ?? "");
		// A whole screen carries no mark of core's. The record keeps it in front of everything after, so it is
		// written to the cache where it ends, which is where pi-ai's mark goes on a message that has none.
		// Cut and marked as `fresh` cuts it — where its tail begins — the rest of the screen was plain input at
		// the repaint and a cache write at the next step: about 20k tokens paid twice at each of 27 repaints of
		// one Opus run, 7% of its cost (2026-11-11), and nothing of an earlier screen was ever read through
		// the cut.
		const sent = user(text);
		const tail = made(plan.whole ? "screen" : "change", sent);
		writeFileSync(ws.promptPath, text);
		const order = [...(plan.cut ? [0] : []), ...kept.map((entry) => entry.id), tail.id];
		const weight = new Map([
			[0, estimateTokens(DROPPED)],
			...[...kept, tail].map((entry) => [entry.id, entry.tokens] as const),
		]);
		let reused = 0;
		for (const [at, id] of order.entries()) {
			if (before?.sent[at] !== id) break;
			reused += weight.get(id) ?? 0;
		}
		return {
			messages: joined([...(plan.cut ? [user(DROPPED)] : []), ...kept.map((entry) => entry.message), sent]),
			sent: text,
			total: order.reduce((sum, id) => sum + (weight.get(id) ?? 0), 0),
			reused,
			damaged,
			painted: plan.whole,
			record: {
				entries: [...kept, tail],
				cut: plan.cut,
				heard: theirs.length,
				...(act !== undefined ? { act } : {}),
				shown: ids,
				apps,
				sent: order,
				serial,
				...(compacting ? { blocks: Object.fromEntries(plan.whole ? shownBlocks(ws) : (shown ?? new Map())) } : {}),
			},
		};
	},
	finish(ws, shown, { message, actions }) {
		const record = shown.record;
		if (!record) return;
		let serial = record.serial;
		const made = (kind: RecordKind, entry: Message): RecordEntry => {
			serial += 1;
			return { id: serial, kind, message: entry, tokens: tokensOf(entry) };
		};
		// A request answered with nothing — stopped before a word — leaves nothing to keep.
		const answer = message.content.length ? [made("answer", message)] : [];
		const receipts = resultsOf(message, actions).map((result) => made("receipt", result));
		ws.data.record = { ...record, entries: [...record.entries, ...answer, ...receipts], serial, at: Date.now() };
	},
};

/** Each call's result, paired with the call in the order both were made. */
function resultsOf(message: StepOutcome["message"], actions: StepOutcome["actions"]): ToolResultMessage[] {
	const calls = message.content.filter((block): block is ToolCall => block.type === "toolCall");
	return calls.map((call, index) => {
		const note = actions[index]?.note ?? "(no result recorded)";
		return {
			role: "toolResult",
			toolCallId: call.id,
			toolName: call.name,
			content: [{ type: "text", text: note }],
			isError: note.startsWith(`${call.name} rejected:`),
			timestamp: Date.now(),
		};
	});
}

/** What a kept message costs, by the same estimate everything else is budgeted with. */
function tokensOf(message: Message): number {
	if (typeof message.content === "string") return estimateTokens(message.content);
	return message.content.reduce((sum, block) => {
		if (block.type === "text") return sum + estimateTokens(block.text);
		if (block.type === "thinking") return sum + estimateTokens(block.thinking);
		if (block.type === "toolCall") return sum + estimateTokens(`${block.name}${JSON.stringify(block.arguments)}`);
		return sum;
	}, 0);
}
