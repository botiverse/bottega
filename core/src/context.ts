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
 *
 * `step.ts` asks the strategy twice per step, before the model and after; the
 * runtimes send what it returns and never look inside. A workspace runs the
 * incremental one unless it turned on `fresh-screen` (`features.ts`).
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Message, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { getApp } from "./app.ts";
import { answersKept, hasFeature } from "./features.ts";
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
import type { Workspace } from "./workspace.ts";

export type ContextMode = "fresh" | "incremental";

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
	return hasFeature(ws.data.config.features, "fresh-screen") ? fresh : incremental;
}

function user(content: string | Block[]): Message {
	// pi-ai's user content type does not declare `cacheControl`; the patched
	// converter reads it and the unpatched one ignores it.
	return { role: "user", content: content as never, timestamp: Date.now() };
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
		const delta = kept && kept.apps === apps ? renderDelta(ws, damaged, closed, kept) : null;
		const fits = delta !== null && kept !== undefined && kept.tokens + estimateTokens(delta) <= budget;
		if (fits && !repaintDue(ws, kept)) {
			writeFileSync(ws.promptPath, delta);
			const carrying = kept.carrying && {
				...kept.carrying,
				rent: kept.carrying.rent + READ_PRICE * (kept.tokens - kept.carrying.base),
			};
			return {
				messages: [...kept.messages, user(delta)],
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
			messages: [user(whole.content), ...after],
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
function renderDelta(ws: Workspace, damaged: string[], closed: string[], kept: KeptContext): string {
	const visible = composited(ws);
	// A window that is the transcript says what the kept messages say; it goes
	// only when the screen goes whole. See `AppDefaults.transcript`.
	const moved = visible.filter((win) => damaged.includes(win.id) && !getApp(win.app).defaults?.transcript);
	const header = [
		moved.length
			? `WORKSPACE · changed since the last screen: ${moved.map((win) => win.id).join(", ")} — every other window stands as last shown`
			: "WORKSPACE · nothing on the screen changed since the last screen",
	];
	if (closed.length) header.push(`closed: ${closed.join(", ")}`);
	const unsent = unsentText(ws, kept);
	if (unsent) header.push(unsent);
	const parts = [header.join("\n"), ...moved.map((win) => renderWindow(ws, win).join("\n"))];
	parts.push(screenStatus(ws, visible, false).join("\n"));
	return `${parts.join("\n\n").trimEnd()}\n`;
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
