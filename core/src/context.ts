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
 *   whose block changed. When what is kept reaches the screen budget, the
 *   screen is sent whole again and the transcript before it dropped. Nothing
 *   is summarized: the screen *is* the summary, and it is always current.
 *
 * `step.ts` asks the strategy twice per step, before the model and after; the
 * runtimes send what it returns and never look inside. Which strategy a
 * workspace runs is the `incremental-context` feature (`features.ts`).
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Message, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { getApp } from "./app.ts";
import { hasFeature } from "./features.ts";
import {
	composited,
	estimateTokens,
	imagesOf,
	renderWindow,
	renderWorkspace,
	screenStatus,
	trackDamage,
} from "./render.ts";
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
	return hasFeature(ws.data.config.features, "incremental-context") ? incremental : fresh;
}

function user(content: string | Block[]): Message {
	// pi-ai's user content type does not declare `cacheControl`; the patched
	// converter reads it and the unpatched one ignores it.
	return { role: "user", content: content as never, timestamp: Date.now() };
}

// -- fresh --------------------------------------------------------------------

/**
 * One snapshot of the screen, split where its settled part ends so the second
 * of Anthropic's four cache breakpoints can land there. pi-ai places three —
 * system prompt, last tool, end of the conversation — and the last of those is
 * behind the whole screen, which is why a stable prefix inside the screen was
 * worth nothing until now: reuse is checked at breakpoints, not wherever the
 * bytes happen to agree. Requires the pi-ai patch in `patches/`, which pnpm
 * applies on install; without it the flag is ignored and this is exactly the
 * single block it used to be.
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
		const prompt = renderWorkspace(ws);
		writeFileSync(ws.promptPath, prompt);
		const shared = commonPrefix(previous, prompt);
		// The mark is sticky: it stays where it was for as long as the screen still
		// agrees with it, which is exactly the condition for a hit — see `cacheMarks`.
		const marks = cacheMarks(ws.data.cacheMark ?? 0, shared, prompt.length);
		ws.data.cacheMark = marks[marks.length - 1] ?? 0;
		const cut = splitForCache(prompt, marks);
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
 * Anthropic will not cache a block below 1024 tokens, so a breakpoint under that
 * caches nothing and spends one of the four. In characters, with a margin —
 * measured on a full suite, 39% of the breakpoints placed by the previous
 * threshold (4000 characters, about 1000 tokens) were too small to be cached.
 */
const MIN_CACHE_BLOCK = 4800;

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

/**
 * Where this turn's cache breakpoints go, given where the last one went.
 *
 * `shared` is the byte prefix this screen has in common with the previous one —
 * the most that could possibly be reused. There are two marks because one is not
 * enough to be both safe and complete:
 *
 * - the **deep** mark is the entry already held. It is a floor: when a screen
 *   shrinks past the near mark, this one still matches, so a shrink costs one
 *   block rather than everything.
 * - the **near** mark is as far as the two screens actually agree, and it moves
 *   every step it can.
 *
 * The near mark moving every step used to be the mistake this file exists to fix
 * — measured over 1134 turns it moved on 97% of steps and every turn wrote an
 * entry the next turn never asked about. What changed is the price of not moving.
 * While pi-ai marked the volatile tail, the tail was written anyway, so a mark
 * that stayed put cost nothing extra; now that the tail carries no breakpoint,
 * everything past the mark is billed as fresh input on *every* step. Writing the
 * delta costs 1.25x sending it fresh once and saves 0.9x of it on every step
 * after, so it repays in under two steps — and the screens where this was
 * measured had a mark that stopped moving at step 3 while fresh input climbed
 * from 1,158 to 4,268 tokens a step.
 *
 * A mark is only worth spending on a block at least `MIN_CACHE_BLOCK` long,
 * because Anthropic will not cache anything smaller and the breakpoint is one of
 * four.
 */
export function cacheMarks(previous: number, shared: number, promptLength: number): number[] {
	// Nothing worth caching yet.
	if (shared < MIN_CACHE_BLOCK || shared >= promptLength) return previous && previous < promptLength ? [previous] : [];
	// The deep mark: the entry we already hold, as long as the screen still agrees
	// with it. It is the floor — when the prefix shrinks past the near mark, this
	// one is still there, and a shrink costs one block instead of everything.
	const deep = previous > 0 && previous <= shared ? previous : shared;
	// The near mark: as far as the screens actually agree. Extending costs one
	// write of the delta and saves the fresh charge on every later step, so it is
	// only skipped when the delta is too small to be cached at all.
	const near = shared - deep >= MIN_CACHE_BLOCK ? shared : 0;
	return near ? [deep, near] : [deep];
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
}

/**
 * The screen once, then only what moved on it.
 *
 * Three things bring the whole screen back: nothing kept yet; the kept
 * transcript, plus this step's changes, would exceed the screen budget — the
 * one bound a `--context` setting puts on a request, honoured in either mode;
 * or the apps block changed, which the fresh screen repaints on line one too.
 * A closed window is named as closed, since its absence from a delta would
 * look like stillness. A window that is itself the transcript (the journal)
 * goes only with the whole screen.
 */
export const incremental: ContextStrategy = {
	mode: "incremental",
	begin(ws, step) {
		const kept = ws.data.context;
		// Stamped first: a delta is exactly the windows the stamp names.
		const damaged = trackDamage(ws, step);
		const onScreen = composited(ws);
		const ids = new Set(onScreen.map((win) => win.id));
		const closed = kept?.shown.filter((id) => !ids.has(id)) ?? [];
		const apps = ws.data.config.apps.join(",");
		const delta = kept && kept.apps === apps ? renderDelta(ws, damaged, closed) : null;
		const fits = delta !== null && kept !== undefined && kept.tokens + estimateTokens(delta) <= ws.data.viewport.budget;
		const sent = fits ? delta : renderWorkspace(ws);
		writeFileSync(ws.promptPath, sent);
		const reused = fits ? kept.tokens : 0;
		return {
			messages: [...(fits ? kept.messages : []), user(sent)],
			sent,
			total: reused + estimateTokens(sent),
			reused,
			damaged,
			painted: !fits,
		};
	},
	finish(ws, shown, { message, actions }) {
		const results = resultsOf(message, actions);
		ws.data.context = {
			messages: [...shown.messages, message, ...results],
			tokens: shown.total + [message, ...results].reduce((sum, entry) => sum + tokensOf(entry), 0),
			shown: composited(ws).map((win) => win.id),
			apps: ws.data.config.apps.join(","),
		};
	},
};

/**
 * One step's changes, in the screen's own shapes: the header says which
 * windows follow and that the rest stand as last shown, then those windows'
 * blocks as the whole screen would paint them, then the status line.
 */
function renderDelta(ws: Workspace, damaged: string[], closed: string[]): string {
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
	const parts = [header.join("\n"), ...moved.map((win) => renderWindow(ws, win).join("\n"))];
	parts.push(screenStatus(ws, visible, false).join("\n"));
	return `${parts.join("\n\n").trimEnd()}\n`;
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
