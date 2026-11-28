/** How the screen reaches the model, under either context strategy.
 *
 * Where the breakpoints go and the cut are pure — no apps, no model, no workspace. The
 * strategies themselves run on a real workspace with the smallest of apps,
 * with the model's answer handed in as a harness would hand it.
 *
 *     node --test src/context.test.ts
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import {
	CACHE_TTL_MS,
	cheaperWhole,
	keepsRecord,
	placeMarks,
	planCompaction,
	planSnapshot,
	snapshotRoom,
	snapshotScreen,
	splitForCache,
} from "./context.ts";

describe("forward-looking breakpoints", () => {
	const stable = "W".repeat(500);
	const screen = (tail: string) => `${stable}${tail}`;

	test("the first screen writes where its tail begins, and reads nothing", () => {
		const { marks, entries } = placeMarks([], screen("journal 1"), 0, stable.length);
		assert.deepEqual(marks, [stable.length]);
		assert.equal(entries.length, 1);
	});

	test("the next screen reads that entry and writes at its own tail", () => {
		const first = placeMarks([], screen("journal 1"), 0, stable.length);
		const next = `${stable}NEW WINDOW${"journal 2"}`;
		const { marks } = placeMarks(first.entries, next, stable.length + 1, stable.length + 10);
		assert.deepEqual(marks, [stable.length, stable.length + 10], "read the old tail, write the new one");
	});

	test("an entry the screen no longer agrees with is not read", () => {
		const first = placeMarks([], screen("journal 1"), 0, stable.length);
		const changed = `X${stable.slice(1)}journal 2`;
		const { marks } = placeMarks(first.entries, changed, 0, stable.length);
		assert.deepEqual(marks, [stable.length], "nothing to read; only the write");
	});
});

describe("cutting the screen into blocks does not change the screen", () => {
	// The model must see the same characters it would have seen as one block, and
	// the block framing itself goes into the cache key — so a screen that renders
	// differently depending on where it was cut is a screen whose prefix moves for
	// reasons the window manager cannot see. This was verified by hand on the wire
	// once and never held anywhere; now it is held here.
	const screen = ["─── w1 chat ───", "hello", "", "─── w2 terminal ───", "$ ls", "a  b  c", ""].join("\n");

	test("whatever the cuts, the blocks concatenate to exactly the input", () => {
		for (const marks of [[], [1], [screen.length - 1], [10], [10, 25], [25, 10], [10, 10], [0, 10, screen.length]]) {
			const joined = splitForCache(screen, marks)
				.map((b) => b.text)
				.join("");
			assert.equal(joined, screen, `cuts at ${marks.join(",")} changed the screen`);
		}
	});

	test("every cut point is a breakpoint, and the tail is not", () => {
		const cut = splitForCache(screen, [10, 25]);
		assert.deepEqual(
			cut.map((b) => b.cacheControl ?? false),
			[true, true, false],
		);
	});

	test("a cut outside the text is dropped rather than producing an empty block", () => {
		assert.equal(splitForCache(screen, [0]).length, 1, "a cut at zero is not a cut");
		assert.equal(splitForCache(screen, [screen.length]).length, 1, "a cut at the end is not a cut");
		assert.ok(splitForCache(screen, [10, 10, 10]).every((b) => b.text.length > 0));
	});
});

// -- the strategies on a workspace ---------------------------------------------

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { applyAction, bootstrapWorkspace } from "./actions.ts";
import { type AppDef, registerApps } from "./app.ts";
import type { Feature } from "./features.ts";
import { systemPrompt } from "./prompt.ts";
import { personSays } from "./roles.ts";
import { beginStep, finishStep } from "./step.ts";
import { envStore } from "./store.ts";
import { Workspace } from "./workspace.ts";

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A window that grows when twisted, and one that never changes. */
const knob: AppDef = {
	name: "knob",
	summary: "a knob",
	defaults: { budget: 200, anchor: "top" },
	openAtStart: "",
	verbs: [
		{
			name: "twist",
			tool: "twist",
			description: "Twist it.",
			run(_args, ctx) {
				const win = ctx.ws.windows.find((entry) => entry.app === "knob");
				if (win) win.lines.push(`twisted at step ${ctx.step}`);
				return "twisted";
			},
		},
	],
};
const stone: AppDef = {
	name: "stone",
	summary: "a stone",
	defaults: { budget: 200, anchor: "top" },
	openAtStart: "",
	verbs: [],
	open: (_arg, win) => {
		win.lines.push("still");
	},
};
/** A window that records every step, as the journal does. */
const ledger: AppDef = {
	name: "ledger",
	summary: "a ledger",
	defaults: { budget: 200, anchor: "bottom", transcript: true },
	openAtStart: "",
	verbs: [],
	onStep(win, event) {
		win.lines.push(`step ${event.step}: ${event.actions.length} action(s)`);
	},
};
/** The person's side of a conversation, and nothing else: what a checkpoint at a message needs. */
const heard: { text: string; step: number }[] = [];
const talk: AppDef = {
	name: "talk",
	summary: "a conversation",
	defaults: { budget: 200, anchor: "bottom" },
	verbs: [],
	conversation: {
		speak: "`talk_say`",
		hear: (text, ctx) => {
			heard.push({ text, step: ctx.step });
		},
		said: () => false,
		turns: () => heard.map((turn, i) => ({ id: `m${i + 1}`, step: turn.step, who: "user" as const, text: turn.text })),
	},
};
/** A large window that never changes once open: a file read once and left. */
const slab: AppDef = {
	name: "slab",
	summary: "a slab",
	defaults: { budget: 600, anchor: "top" },
	openAtStart: "",
	verbs: [],
	open: (_arg, win) => {
		for (let i = 1; i <= 30; i += 1) win.lines.push(`slab line ${i}, as it was read`);
	},
};
registerApps(knob, stone, ledger, talk, slab);

async function workspace(features: Feature[], budget = 8000, apps = ["knob", "stone", "ledger"]): Promise<Workspace> {
	const root = mkdtempSync(join(tmpdir(), "bottega-context-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	const config = {
		provider: "faux",
		model: "faux",
		workdir,
		apps,
		order: "stable" as const,
		features,
	};
	return bootstrapWorkspace("ctx", config, { store: envStore(root), cwd: root, budget });
}

/** One step: begin, the answer as a provider would return it, finish. */
async function step(ws: Workspace, ...calls: string[]) {
	const begun = beginStep(ws);
	const actions = [];
	for (const name of calls) {
		const result = await applyAction(ws, { type: "toolCall", id: `c${name}`, name, arguments: {} });
		actions.push({ name, arguments: {}, note: result.note });
	}
	const message: AssistantMessage = {
		role: "assistant",
		content: calls.map((name) => ({ type: "toolCall", id: `c${name}`, name, arguments: {} })),
		api: "anthropic-messages",
		provider: "faux",
		model: "faux",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: calls.length ? "toolUse" : "stop",
		timestamp: Date.now(),
	};
	const report = await finishStep(ws, begun, { message, actions });
	return { begun, report };
}

const textOf = (message: { content: unknown }) =>
	typeof message.content === "string"
		? message.content
		: (message.content as { text?: string }[]).map((block) => block.text ?? "").join("");

describe("the fresh context, under fresh-screen", () => {
	test("is one user message holding the whole screen, and keeps nothing", async () => {
		const ws = await workspace(["fresh-screen"]);
		const { begun } = await step(ws, "twist");
		assert.equal(begun.messages.length, 1);
		assert.equal(textOf(begun.messages[0] as never), begun.sent);
		assert.match(begun.sent, /^WORKSPACE · workdir/);
		assert.equal(ws.data.context, undefined);
		assert.ok(begun.painted);
	});

	test("paints a window that changed last in the very next screen", async () => {
		const ws = await workspace(["fresh-screen"]);
		await step(ws, "twist");
		const { begun } = await step(ws);
		const knob = begun.sent.indexOf(" knob ");
		const stone = begun.sent.indexOf(" stone ");
		assert.ok(stone >= 0 && knob > stone, "the twisted knob should follow the stone that held still");
	});
});

describe("the incremental context, the default", () => {
	test("paints the screen whole first, then keeps the answer and the results", async () => {
		const ws = await workspace([]);
		const first = await step(ws, "twist");
		assert.equal(first.begun.messages.length, 1);
		assert.ok(first.begun.painted);
		assert.match(first.begun.sent, /^WORKSPACE · workdir/);
		const kept = ws.data.context;
		assert.ok(kept);
		assert.deepEqual(
			kept.messages.map((message) => message.role),
			["user", "assistant", "toolResult"],
		);
		const result = kept.messages[2] as { toolCallId: string; content: { text: string }[] };
		assert.equal(result.content[0]?.text, "twisted");
	});

	test("cuts a whole screen where its cache marks go, as the fresh context does, and leaves a delta to pi-ai", async () => {
		const ws = await workspace([]);
		const first = await step(ws, "twist");
		const painted = first.begun.messages[0]?.content as { cacheControl?: true }[] | string;
		assert.ok(Array.isArray(painted), "the whole screen went as one block, written whole to the cache");
		assert.ok(
			painted.some((block) => block.cacheControl),
			"no breakpoint on the whole screen",
		);
		const second = await step(ws, "twist");
		assert.equal(second.begun.painted, false);
		assert.equal(typeof second.begun.messages.at(-1)?.content, "string", "a delta carries no mark of core's");
		// Kept, the repaint's marks would ride along beside pi-ai's on the delta:
		// five breakpoints, which Anthropic refuses.
		const marks = second.begun.messages.flatMap((message) =>
			Array.isArray(message.content)
				? (message.content as { cacheControl?: true }[]).filter((block) => block.cacheControl)
				: [],
		);
		assert.equal(marks.length, 0, "a kept repaint still carries core's marks");
	});

	test("then sends only the windows that changed, behind everything kept", async () => {
		const ws = await workspace([]);
		await step(ws, "twist");
		const second = await step(ws, "twist");
		assert.equal(second.begun.painted, false);
		assert.equal(second.begun.messages.length, 4, "the kept three, then the changes");
		const delta = second.begun.sent;
		const knobId = ws.windows.find((win) => win.app === "knob")?.id;
		const stoneId = ws.windows.find((win) => win.app === "stone")?.id;
		assert.match(delta, new RegExp(`^WORKSPACE · changed since the last screen: ${knobId}`));
		assert.ok(delta.includes("twisted at step"), "the changed window's whole block");
		assert.ok(!delta.includes(`${stoneId} stone`), "the still window is not sent again");
		assert.match(delta, /─── screen · step 1 ·/);
		// The accounting: everything kept was shown before, and the request is the
		// kept transcript plus the changes.
		assert.equal(second.begun.reused, ws.data.context?.tokens ? second.begun.reused : 0);
		assert.equal(second.report.promptTokens, second.begun.total);
		assert.ok(second.report.reusablePrefixShare > 0.5, `share ${second.report.reusablePrefixShare}`);
		assert.equal(ws.data.context?.messages.length, 6);
	});

	test("leaves a window that is the transcript out of the deltas", async () => {
		const ws = await workspace([]);
		const ledger = ws.windows.find((win) => win.app === "ledger");
		assert.ok(ledger);
		await step(ws, "twist");
		const { begun } = await step(ws, "twist");
		assert.ok(begun.damaged.includes(ledger.id), "it changed");
		assert.ok(!begun.sent.includes(`${ledger.id} ledger`), "but it is not sent again");
		const painted = await workspace([]);
		assert.ok(beginStep(painted).sent.includes("ledger"), "the whole screen carries it");
	});

	test("names a window that closed", async () => {
		const ws = await workspace([]);
		await step(ws, "twist");
		const stoneId = ws.windows.find((win) => win.app === "stone")?.id ?? "";
		await applyAction(ws, { type: "toolCall", id: "x", name: "close", arguments: { target: stoneId } });
		const next = beginStep(ws);
		assert.match(next.sent, new RegExp(`closed: ${stoneId}`));
	});

	test("paints the screen whole again when what is kept reaches the screen budget", async () => {
		const ws = await workspace([], 700);
		await step(ws, "twist");
		let painted = 0;
		for (let i = 0; i < 6; i += 1) {
			const { begun } = await step(ws, "twist");
			if (begun.painted) {
				painted += 1;
				assert.equal(begun.messages.length, 1, "a repaint drops the transcript");
				assert.match(begun.sent, /^WORKSPACE · workdir/);
			}
		}
		assert.ok(painted > 0, "never repainted");
		assert.ok(painted < 6, "repainted every step");
	});

	test("paints the screen whole at the step after a person speaks, and only then", async () => {
		const ws = await workspace([], 8000, ["knob", "stone", "ledger", "talk"]);
		heard.length = 0;
		await step(ws, "twist");
		assert.equal((await step(ws, "twist")).begun.painted, false);
		personSays(ws, "one more thing");
		assert.equal((await step(ws, "twist")).begun.painted, true, "the message did not start a whole screen");
		assert.equal((await step(ws, "twist")).begun.painted, false, "the same message repainted twice");
	});

	test("the system prompt says so", async () => {
		assert.match(systemPrompt([], undefined, []), /shown whole again/);
		assert.match(systemPrompt([], undefined, ["fresh-screen"]), /no conversation history/);
	});

	test("is what a workspace runs that still names the switches it replaced", async () => {
		const root = mkdtempSync(join(tmpdir(), "bottega-context-"));
		roots.push(root);
		const workdir = join(root, "project");
		mkdirSync(workdir, { recursive: true });
		// A chat made when the incremental context was two switches, as its workspace.json still says.
		const retired = ["incremental-context", "checkpoint-turn"] as unknown as Feature[];
		const config = { provider: "faux", model: "faux", workdir, apps: ["knob"], order: "stable" as const };
		const made = await bootstrapWorkspace(
			"old",
			{ ...config, features: retired },
			{ store: envStore(root), cwd: root },
		);
		made.save();
		const ws = Workspace.open(envStore(root), "old", root);
		assert.deepEqual(ws.data.config.features, retired, "the names are read back as they were written");
		await step(ws, "twist");
		assert.ok(ws.data.context, "a name no longer known turned the default off");
		assert.match(systemPrompt(ws.data.config.apps, undefined, ws.data.config.features), /shown whole again/);
	});
});

// -- carried across repaints and messages: the turn-free switches ---------------

/** A conversation that draws what the person says into its window, so a message is a changed window. */
const said: { text: string; step: number }[] = [];
const hall: AppDef = {
	name: "hall",
	summary: "a conversation that shows itself",
	defaults: { budget: 200, anchor: "bottom" },
	openAtStart: "",
	verbs: [],
	conversation: {
		speak: "`hall_say`",
		hear: (text, ctx) => {
			said.push({ text, step: ctx.step });
			ctx.ws.windows.find((win) => win.app === "hall")?.lines.push(`person: ${text}`);
		},
		said: () => false,
		turns: () => said.map((turn, i) => ({ id: `h${i + 1}`, step: turn.step, who: "user" as const, text: turn.text })),
	},
};
registerApps(hall);

/** One step whose answer reasons, may say something, and calls what it is given — or nothing. */
async function answer(ws: Workspace, text: string, ...calls: string[]) {
	const begun = beginStep(ws);
	const id = (name: string) => `s${begun.step}-${name}`;
	const actions = [];
	for (const name of calls) {
		const result = await applyAction(ws, { type: "toolCall", id: id(name), name, arguments: {} });
		actions.push({ name, arguments: {}, note: result.note });
	}
	const message: AssistantMessage = {
		role: "assistant",
		content: [
			{ type: "thinking", thinking: `why step ${begun.step} `.repeat(20), thinkingSignature: `signed-${begun.step}` },
			...(text ? [{ type: "text" as const, text: `s${begun.step}: ${text}` }] : []),
			...calls.map((name) => ({ type: "toolCall" as const, id: id(name), name, arguments: {} })),
		],
		api: "anthropic-messages",
		provider: "faux",
		model: "faux",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: calls.length ? "toolUse" : "stop",
		timestamp: Date.now(),
	};
	await finishStep(ws, begun, { message, actions });
	return { begun, message };
}

/**
 * A request in short: `SCREEN` the whole screen, `a4` the answer given at
 * step 4 and `r` its result, `a8.text` an answer that called nothing,
 * `delta` the windows that changed (`delta+msg` when the person's line is
 * among them, `delta!` when it says the last answer reached nobody), `note`
 * the line after the answers a repaint kept.
 */
function layoutOf(messages: Message[]): string {
	return messages
		.map((message) => {
			if (message.role === "assistant") {
				const call = message.content.find((block) => block.type === "toolCall");
				if (call?.type === "toolCall") return `a${call.id.slice(1).split("-")[0]}`;
				const text = message.content.find((block) => block.type === "text");
				return `a${text?.type === "text" ? text.text.slice(1).split(":")[0] : "?"}.text`;
			}
			if (message.role === "toolResult") return "r";
			return partsOf(message).map(named).join(" ");
		})
		.join(" ");
}

const STARTS = [
	"one more thing",
	"(earlier turns were dropped",
	"! you tried to end your turn",
	"WORKSPACE · workdir",
	"WORKSPACE · the whole screen above",
	"WORKSPACE · changed since",
];

/**
 * What a user message holds, an entry each: user messages in a row go as one
 * message, a block each, and a whole screen is itself cut into blocks, so a
 * block that starts as no entry does continues the one before it.
 */
function partsOf(message: { content: unknown }): string[] {
	if (typeof message.content === "string") return [message.content];
	const parts: string[] = [];
	for (const block of message.content as { text?: string }[]) {
		const text = block.text ?? "";
		const starts = STARTS.some((start) => text.trimStart().startsWith(start));
		if (starts || !parts.length) parts.push(text.trimStart());
		else parts[parts.length - 1] += text;
	}
	return parts;
}

function named(text: string): string {
	if (text.startsWith("one more thing")) return "msg";
	if (text.startsWith("(earlier turns were dropped")) return "dropped";
	if (text.startsWith("! you tried to end your turn")) return "guard";
	if (text.startsWith("WORKSPACE · workdir")) return "SCREEN";
	if (text.startsWith("WORKSPACE · the whole screen above")) return "note";
	if (text.includes("reached nobody")) return "delta!";
	return text.includes("person:") ? "delta+msg" : "delta";
}

/**
 * The scripted stream: the person speaks before steps 4 and 6, in the middle
 * of the work; step 8's answer is text alone; then the turn goes on, long,
 * until what is kept overflows a 3,000-token screen. Returns each step's
 * request in short, a `*` on those that drew the screen whole.
 */
async function stream(features: Feature[], steps = 18): Promise<string[]> {
	said.length = 0;
	const ws = await workspace(features, 3000, ["knob", "hall"]);
	// Under snapshot-increment the windows' 3,000 is half the room, and the record has the rest.
	const room = keepsRecord(features) ? snapshotRoom(3000, 0) : 3000;
	const out: string[] = [];
	for (let i = 1; i <= steps; i += 1) {
		if (i === 4 || i === 6) personSays(ws, `one more thing, before step ${i}`);
		const { begun } = i === 8 ? await answer(ws, "done, as plain text") : await answer(ws, "", "twist");
		assert.ok(begun.total <= room, `step ${i} sent ${begun.total} tokens, over the room of ${room}`);
		out.push(`${begun.step}${begun.painted ? "*" : ""} ${layoutOf(begun.messages)}`);
	}
	return out;
}

describe("the context across a stream, under the turn-free switches", () => {
	test("by default, each message drops the turn, and a long turn keeps all until it overflows", async () => {
		assert.deepEqual(await stream([]), [
			"1* SCREEN",
			"2 SCREEN a1 r delta",
			"3 SCREEN a1 r delta a2 r delta",
			"4* SCREEN",
			"5 SCREEN a4 r delta",
			"6* SCREEN",
			"7 SCREEN a6 r delta",
			"8 SCREEN a6 r delta a7 r delta",
			"9 SCREEN a6 r delta a7 r delta a8.text delta",
			"10 SCREEN a6 r delta a7 r delta a8.text delta a9 r delta",
			"11 SCREEN a6 r delta a7 r delta a8.text delta a9 r delta a10 r delta",
			"12 SCREEN a6 r delta a7 r delta a8.text delta a9 r delta a10 r delta a11 r delta",
			"13 SCREEN a6 r delta a7 r delta a8.text delta a9 r delta a10 r delta a11 r delta a12 r delta",
			"14 SCREEN a6 r delta a7 r delta a8.text delta a9 r delta a10 r delta a11 r delta a12 r delta a13 r delta",
			"15* SCREEN",
			"16 SCREEN a15 r delta",
			"17 SCREEN a15 r delta a16 r delta",
			"18 SCREEN a15 r delta a16 r delta a17 r delta",
		]);
	});

	test("keep-answers-1: a repaint, at a message or an overflow, keeps the last answer that called something", async () => {
		assert.deepEqual(await stream(["keep-answers-1"]), [
			"1* SCREEN",
			"2 SCREEN a1 r delta",
			"3 SCREEN a1 r delta a2 r delta",
			"4* SCREEN a3 r note",
			"5 SCREEN a3 r note a4 r delta",
			"6* SCREEN a5 r note",
			"7 SCREEN a5 r note a6 r delta",
			"8 SCREEN a5 r note a6 r delta a7 r delta",
			"9 SCREEN a5 r note a6 r delta a7 r delta a8.text delta!",
			"10 SCREEN a5 r note a6 r delta a7 r delta a8.text delta! a9 r delta",
			"11 SCREEN a5 r note a6 r delta a7 r delta a8.text delta! a9 r delta a10 r delta",
			"12 SCREEN a5 r note a6 r delta a7 r delta a8.text delta! a9 r delta a10 r delta a11 r delta",
			"13 SCREEN a5 r note a6 r delta a7 r delta a8.text delta! a9 r delta a10 r delta a11 r delta a12 r delta",
			"14 SCREEN a5 r note a6 r delta a7 r delta a8.text delta! a9 r delta a10 r delta a11 r delta a12 r delta a13 r delta",
			"15* SCREEN a14 r note",
			"16 SCREEN a14 r note a15 r delta",
			"17 SCREEN a14 r note a15 r delta a16 r delta",
			"18 SCREEN a14 r note a15 r delta a16 r delta a17 r delta",
		]);
	});

	test("keep-answers-3: the last three, whole, oldest first", async () => {
		const steps = await stream(["keep-answers-3"]);
		assert.equal(steps[3], "4* SCREEN a1 r a2 r a3 r note");
		assert.equal(steps[5], "6* SCREEN a3 r a4 r a5 r note");
		assert.equal(steps[13], "14* SCREEN a11 r a12 r a13 r note", "the overflow");
	});

	test("repaint-on-cost: a message is a changed window, and the screen goes whole when carrying has cost one", async () => {
		assert.deepEqual(await stream(["repaint-on-cost"]), [
			"1* SCREEN",
			"2 SCREEN a1 r delta",
			"3 SCREEN a1 r delta a2 r delta",
			"4 SCREEN a1 r delta a2 r delta a3 r delta+msg",
			"5 SCREEN a1 r delta a2 r delta a3 r delta+msg a4 r delta",
			"6* SCREEN",
			"7 SCREEN a6 r delta",
			"8 SCREEN a6 r delta a7 r delta",
			"9 SCREEN a6 r delta a7 r delta a8.text delta!",
			"10 SCREEN a6 r delta a7 r delta a8.text delta! a9 r delta",
			"11 SCREEN a6 r delta a7 r delta a8.text delta! a9 r delta a10 r delta",
			"12* SCREEN",
			"13 SCREEN a12 r delta",
			"14 SCREEN a12 r delta a13 r delta",
			"15 SCREEN a12 r delta a13 r delta a14 r delta",
			"16 SCREEN a12 r delta a13 r delta a14 r delta a15 r delta",
			"17 SCREEN a12 r delta a13 r delta a14 r delta a15 r delta a16 r delta",
			"18* SCREEN",
		]);
	});

	test("the rent is a tenth of what was appended since the whole screen, summed over the steps", async () => {
		said.length = 0;
		const ws = await workspace(["repaint-on-cost"], 3000, ["knob", "hall"]);
		await answer(ws, "", "twist");
		const base = ws.data.context?.carrying?.base ?? 0;
		const first = ws.data.context?.tokens ?? 0;
		await answer(ws, "", "twist");
		const rent = ws.data.context?.carrying?.rent ?? 0;
		assert.ok(Math.abs(rent - 0.1 * (first - base)) < 1e-9, `rent ${rent}`);
	});

	test("a kept answer is the message as the provider returned it, and one that called nothing is not kept", async () => {
		const ws = await workspace(["keep-answers-1"], 3000, ["knob", "hall"]);
		said.length = 0;
		await answer(ws, "", "twist");
		const { message } = await answer(ws, "looking", "twist");
		await answer(ws, "done, in my own words");
		personSays(ws, "and now?");
		const { begun } = await answer(ws, "", "twist");
		assert.ok(begun.painted);
		assert.equal(begun.kept, 1);
		assert.equal(
			layoutOf(begun.messages),
			"SCREEN a2 r note",
			"the text alone was kept, or the answer before it was not",
		);
		assert.deepEqual(begun.messages[1], message, "the kept answer was changed: its signed reasoning would be refused");
		assert.equal(
			(begun.messages[2] as { toolCallId?: string }).toolCallId,
			"s2-twist",
			"its result does not follow it",
		);
	});

	test("a repaint with answers after it marks one breakpoint, where the screen's tail begins", async () => {
		const ws = await workspace(["keep-answers-1"], 3000, ["knob", "stone", "hall"]);
		said.length = 0;
		await answer(ws, "", "twist");
		await answer(ws, "", "twist");
		personSays(ws, "and now?");
		const { begun } = await answer(ws, "", "twist");
		const marks = begun.messages.flatMap((message) =>
			Array.isArray(message.content)
				? (message.content as { cacheControl?: true }[]).filter((block) => block.cacheControl)
				: [],
		);
		// pi-ai adds its own on the last message, beside the system prompt's and the
		// last tool's: one more of core's than this, and Anthropic refuses it.
		assert.equal(marks.length, 1, `${marks.length} breakpoints of core's`);
	});

	test("the windows leave an eighth of the screen budget for a kept answer, and the turn window keeps its own", async () => {
		const plain = await workspace([], 2600, ["knob"]);
		const keeping = await workspace(["keep-answers-1"], 2600, ["knob"]);
		const costed = await workspace(["repaint-on-cost"], 2600, ["knob"]);
		for (const ws of [plain, keeping, costed]) {
			const knob = ws.windows.find((win) => win.app === "knob");
			if (knob) knob.lines.push(...Array.from({ length: 400 }, (_, i) => `a long line of the knob, number ${i}`));
			beginStep(ws);
		}
		const spent = (ws: Workspace) => ws.onScreen().reduce((sum, win) => sum + win.budget, 0);
		assert.ok(spent(plain) > 2275, `the default spent ${spent(plain)} of 2600`);
		assert.ok(spent(keeping) <= 2275, `the keeping screen spent ${spent(keeping)} of 2600`);
		assert.equal(spent(costed), spent(plain), "repaint-on-cost took room it keeps nothing in");
		const turn = (ws: Workspace) => ws.onScreen().find((win) => win.app === "turn")?.budget;
		assert.equal(turn(keeping), turn(plain));
	});

	test("the system prompt says what survives a repaint", () => {
		assert.match(systemPrompt([], undefined, ["keep-answers-1"]), /all but your last answer and its results are gone/);
		assert.match(systemPrompt([], undefined, ["keep-answers-3"]), /all but your last 3 answers and their results/);
		assert.match(systemPrompt([], undefined, ["repaint-on-cost"]), /and\nthen they are gone/);
	});
});

// -- snapshot + increment: the record kept across messages ---------------------

describe("the context under snapshot-increment", () => {
	test("keeps the person's messages, the answers and the guard's line across a message, and drops only the screens", async () => {
		const steps = await stream(["snapshot-increment"], 22);
		assert.deepEqual(steps.slice(0, 9), [
			"1* SCREEN",
			"2 SCREEN a1 r delta",
			"3 SCREEN a1 r delta a2 r delta",
			// The person spoke: a whole screen, the earlier one and its changes out, the answers kept before the message.
			"4* a1 r a2 r a3 r msg SCREEN",
			"5 a1 r a2 r a3 r msg SCREEN a4 r delta",
			"6* a1 r a2 r a3 r msg a4 r a5 r msg SCREEN",
			"7 a1 r a2 r a3 r msg a4 r a5 r msg SCREEN a6 r delta",
			"8 a1 r a2 r a3 r msg a4 r a5 r msg SCREEN a6 r delta a7 r delta",
			// Step 8 answered in its own text, owing a reply, and was held: the guard's line stays.
			"9 a1 r a2 r a3 r msg a4 r a5 r msg SCREEN a6 r delta a7 r delta a8.text guard delta",
		]);
		// Past the room, the screen goes whole and the changes go; every answer is still there.
		assert.equal(
			steps[21],
			"22* a1 r a2 r a3 r msg a4 r a5 r msg a6 r a7 r a8.text guard a9 r a10 r a11 r a12 r a13 r a14 r a15 r a16 r a17 r a18 r a19 r a20 r a21 r SCREEN",
		);
	});

	test("drops the oldest whole turns when a whole screen does not fit, says so at the front, and keeps a call with its result", async () => {
		said.length = 0;
		const ws = await workspace(["snapshot-increment"], 700, ["knob", "hall"]);
		const room = snapshotRoom(700, 0);
		let cuts = 0;
		let oldest: string | undefined;
		for (let i = 1; i <= 24; i += 1) {
			if (i === 3) personSays(ws, "one more thing, before step 3");
			const { begun } = await answer(ws, "", "twist");
			assert.ok(begun.total <= room, `step ${i} sent ${begun.total} tokens, over the room of ${room}`);
			const layout = layoutOf(begun.messages).split(" ");
			if (layout[0] !== "dropped") {
				assert.equal(cuts, 0, `step ${i} lost the note once turns were dropped`);
				continue;
			}
			assert.notEqual(layout[1], "r", `step ${i} parted a result from its call: ${layout.join(" ")}`);
			assert.equal(layout.filter((part) => part === "dropped").length, 1, "the note is said once");
			// A step that drops more draws the screen whole; the ones after it send their changes.
			if (layout[1] !== oldest) {
				cuts += 1;
				assert.ok(begun.painted, `step ${i} dropped turns without drawing the screen whole`);
			}
			oldest = layout[1];
		}
		assert.ok(cuts > 1, "the record overflowed once at most");
		assert.ok(ws.data.record?.cut, "the record does not remember it was cut");
	});

	test("shows a call that failed the screen whole again", async () => {
		const ws = await workspace(["snapshot-increment"]);
		await step(ws, "twist");
		await step(ws, "twist");
		assert.equal(beginStep(ws).painted, false, "the step after a twist is its changes");
		// The provider failed that request, and the loop retries the step.
		ws.data.inferenceFailures = { count: 1, last: "Connection error.", step: ws.data.step };
		assert.equal(beginStep(ws).painted, true, "what a failed call was shown may not have reached the model");
	});

	test("cuts in front of an answer or a message, never between a call and its result, to half of what the screen leaves", () => {
		const record = [
			{ kind: "person" as const, tokens: 50 },
			{ kind: "answer" as const, tokens: 300 },
			{ kind: "receipt" as const, tokens: 20 },
			{ kind: "receipt" as const, tokens: 20 },
			{ kind: "screen" as const, tokens: 900 },
			{ kind: "answer" as const, tokens: 300 },
			{ kind: "receipt" as const, tokens: 20 },
			{ kind: "change" as const, tokens: 100 },
		];
		const fits = planSnapshot(record, false, { due: false, change: 100, whole: () => 900 }, 2000);
		assert.deepEqual(fits, { whole: false, keep: [0, 1, 2, 3, 4, 5, 6, 7], cut: false, over: false });
		// Over the room: whole, the screen and its change out; still over at 1,200, so turns go to half of 300.
		const cut = planSnapshot(record, false, { due: false, change: 100, whole: () => 900 }, 1200);
		assert.deepEqual(cut, { whole: true, keep: [5, 6], cut: true, over: true });
		// A checkpoint that fits keeps every turn and takes only the screens out.
		const due = planSnapshot(record, false, { due: true, change: undefined, whole: () => 900 }, 2000);
		assert.deepEqual(due, { whole: true, keep: [0, 1, 2, 3, 5, 6], cut: false, over: false });
	});

	test("gives the windows half the room, and the system prompt says the conversation is kept", () => {
		assert.equal(snapshotScreen(10_000, 200), 4_900);
		assert.equal(snapshotRoom(4_900, 200), 10_200);
		assert.match(systemPrompt([], undefined, ["snapshot-increment"]), /Your conversation keeps what you did/);
		assert.doesNotMatch(systemPrompt([], undefined, []), /Your conversation keeps what you did/);
	});
});

// -- the screen as compaction ----------------------------------------------------

describe("the context under screen-compaction", () => {
	test("a message is one more entry and the window it changed; at 90% of the room the history gives way to the screen", async () => {
		const steps = await stream(["screen-compaction"], 20);
		assert.deepEqual(steps.slice(0, 6), [
			"1* SCREEN",
			"2 SCREEN a1 r delta",
			"3 SCREEN a1 r delta a2 r delta",
			// The person spoke: no whole screen, their message and the chat's change appended.
			"4 SCREEN a1 r delta a2 r delta a3 r msg delta+msg",
			"5 SCREEN a1 r delta a2 r delta a3 r msg delta+msg a4 r delta",
			"6 SCREEN a1 r delta a2 r delta a3 r msg delta+msg a4 r delta a5 r msg delta+msg",
		]);
		// The record reached 90% of the room: the note and the whole screen, nothing kept after them, then appending again.
		assert.deepEqual(steps.slice(17, 19), ["18* dropped SCREEN", "19 dropped SCREEN a18 r delta"]);
		assert.equal(steps.filter((line) => line.includes("*")).length, 2, "the screen went whole more than twice");
	});

	test("user messages in a row go as one, a block each, and the next request repeats it as it was sent", async () => {
		said.length = 0;
		const ws = await workspace(["screen-compaction"], 3000, ["knob", "hall"]);
		await answer(ws, "", "twist");
		personSays(ws, "one more thing, before step 2");
		const { begun: second } = await answer(ws, "", "twist");
		// Two user strings in a row reached Anthropic as one block when neither carried the cache mark and as two
		// when the last did: the entry a request wrote was not the prefix the next one sent (2026-11-11, 100% of
		// the steps after a person's message, a quarter of all steps, on three Opus runs).
		const roles = second.messages.map((message) => message.role);
		assert.ok(
			roles.every((role, at) => role !== "user" || roles[at - 1] !== "user"),
			`two user messages in a row: ${roles.join(" ")}`,
		);
		const last = second.messages.at(-1)?.content as { type: string; text: string }[];
		assert.ok(Array.isArray(last), "the person's message and the change went as one string");
		assert.deepEqual(
			last.map((block) => block.text.trimStart().split("\n")[0]?.slice(0, 25)),
			["one more thing, before st", "WORKSPACE · changed since"],
		);
		assert.ok(last[1]?.text.startsWith("\n"), "nothing parts the person's line from the change after it");
		const { begun: third } = await answer(ws, "", "twist");
		const bare = (messages: Message[]) => messages.map((message) => ({ role: message.role, content: message.content }));
		assert.deepEqual(
			bare(third.messages.slice(0, second.messages.length)),
			bare(second.messages),
			"a request no longer starts with what the last one sent",
		);
	});

	test("a whole screen the record keeps carries no mark of core's, so pi-ai's goes where it ends", async () => {
		const ws = await workspace(["screen-compaction"]);
		const { begun } = await step(ws, "twist");
		assert.equal(begun.painted, true);
		// Cut and marked where its tail begins, the rest of the screen was billed as plain input at the repaint
		// and written to the cache at the next step: 20k tokens paid twice at each of 27 repaints (2026-11-11).
		// pi-ai marks the last block of a last message that has no mark: one block, the whole screen.
		const marks = (messages: Message[]) =>
			messages.flatMap((message) =>
				Array.isArray(message.content)
					? (message.content as { cacheControl?: true }[]).filter((block) => block.cacheControl)
					: [],
			);
		assert.equal(typeof begun.messages.at(-1)?.content, "string", "the whole screen went cut into blocks");
		const next = await step(ws, "twist");
		assert.equal(marks(next.begun.messages).length, 0);
		assert.equal(next.begun.messages[0]?.content, begun.messages.at(-1)?.content, "the kept screen is not as sent");
	});

	test("a change carries the lines a window had not shown, the rest folded", async () => {
		const ws = await workspace(["screen-compaction"]);
		for (let i = 0; i < 4; i += 1) await step(ws, "twist");
		const { sent } = beginStep(ws);
		assert.match(sent, /⋮ \d+ line\(s\) as last shown/, "lines shown before were sent again");
		assert.match(sent, /twisted at step 3/, "the new line was not sent");
	});

	test("a retried call carries the change the failed one did", async () => {
		const ws = await workspace(["screen-compaction"]);
		await step(ws, "twist");
		await step(ws, "twist");
		const knob = ws.windows.find((win) => win.app === "knob")?.id ?? "";
		assert.match(beginStep(ws).sent, new RegExp(`changed since the last screen: [^\n]*${knob}`));
		// That request failed: its begin stamped the knob's change, and the retry must still carry it.
		const retry = beginStep(ws);
		assert.equal(retry.painted, false, "a failed call drew the screen whole");
		assert.match(retry.sent, new RegExp(`changed since the last screen: [^\n]*${knob}`), "the retry lost the change");
	});

	test("a pause past the cache's TTL draws the screen whole, the history given way", async () => {
		const ws = await workspace(["screen-compaction"]);
		await step(ws, "twist");
		await step(ws, "twist");
		assert.equal(beginStep(ws).painted, false);
		const record = ws.data.record;
		assert.ok(record, "no record kept");
		record.at = Date.now() - CACHE_TTL_MS - 1_000;
		const cold = beginStep(ws);
		assert.equal(cold.painted, true, "a cold cache did not draw the screen whole");
		assert.equal(layoutOf(cold.messages), "dropped SCREEN");
	});

	test("the rule on sizes: the first screen keeps what came before it, then append until 90%", () => {
		const record = [
			{ kind: "person" as const, tokens: 50 },
			{ kind: "screen" as const, tokens: 900 },
			{ kind: "answer" as const, tokens: 300 },
			{ kind: "receipt" as const, tokens: 20 },
		];
		const at = { due: false, change: 100, first: false };
		assert.deepEqual(planCompaction(record.slice(0, 1), false, { due: true, change: undefined, first: true }, 2000), {
			whole: true,
			keep: [0],
			cut: false,
			over: false,
		});
		assert.deepEqual(planCompaction(record, false, at, 2000), {
			whole: false,
			keep: [0, 1, 2, 3],
			cut: false,
			over: false,
		});
		// 1,370 of 1,500 passes 90%: the history gives way, and nothing is kept.
		assert.deepEqual(planCompaction(record, false, at, 1500), { whole: true, keep: [], cut: true, over: true });
		assert.deepEqual(planCompaction(record, false, { ...at, due: true }, 2000), {
			whole: true,
			keep: [],
			cut: true,
			over: false,
		});
	});

	test("under compact-on-cost a whole screen is due where it is the cheaper side, a rebuild being worth two cents to avoid", () => {
		const screen = { kind: "screen" as const, tokens: 16_000 };
		// A step: the windows that changed, the answer, a receipt. 600 tokens in all.
		const step = [
			{ kind: "change" as const, tokens: 400 },
			{ kind: "answer" as const, tokens: 180 },
			{ kind: "receipt" as const, tokens: 20 },
		];
		const after = (steps: number) => [screen, ...Array.from({ length: steps }, () => step).flat()];
		const opus = { read: 0.2 / 1e6, write: 5 / 1e6 };
		const flash = { read: 0.000684 / 1e6, write: 0.0342 / 1e6 };
		// Warm, on Opus: 2 × (16,000 × $5/M + $0.02) / ($0.20/M) = 1,000,000 = 41 steps × 24,600 added. About 40k in all.
		assert.equal(cheaperWhole(after(40), opus), false);
		assert.equal(cheaperWhole(after(41), opus), true);
		// On DeepSeek flash a history costs next to nothing to read, and is kept: to about 200k.
		assert.equal(cheaperWhole(after(300), flash), false);
		assert.equal(cheaperWhole(after(320), flash), true);
		// Cold, the history is written again anyway: on Opus a screen wins past 4,000 tokens of it, on flash not below 585,000.
		assert.equal(cheaperWhole(after(6), opus, true), false);
		assert.equal(cheaperWhole(after(7), opus, true), true);
		assert.equal(cheaperWhole(after(900), flash, true), false);
		assert.equal(cheaperWhole(after(1000), flash, true), true);
		// Counted from the last whole screen: what came before it is gone already.
		assert.equal(cheaperWhole([...after(60), ...after(10)], opus), false);
		// No prices: nothing here decides. A cache free to read is never left for its cost while warm.
		assert.equal(cheaperWhole(after(500), undefined), false);
		assert.equal(cheaperWhole(after(500), { read: 0, write: 5 / 1e6 }), false);
		assert.equal(cheaperWhole(after(500).slice(1), opus), false, "no whole screen yet");
	});

	test("the system prompt says the conversation is replaced by the windows, not cut", () => {
		assert.match(systemPrompt([], undefined, ["screen-compaction"]), /replaced by your windows shown whole/);
	});
});

describe("the context under stand-down-stale", () => {
	test("a whole screen stands a window still for 20 steps down to one line, and the changes after keep it so", async () => {
		for (const features of [["screen-compaction"], ["screen-compaction", "stand-down-stale"]] as Feature[][]) {
			const ws = await workspace(features, 8000, ["knob", "stone", "ledger", "slab"]);
			for (let i = 0; i < 21; i += 1) await step(ws, "twist");
			const record = ws.data.record;
			assert.ok(record, "no record kept");
			record.at = Date.now() - CACHE_TTL_MS - 1_000;
			const { begun: whole } = await step(ws, "twist");
			assert.equal(whole.painted, true, "a cold cache did not draw the screen whole");
			if (features.length === 1) {
				assert.match(whole.sent, /slab line 1,/, "without the feature a still window stood down");
				continue;
			}
			const id = ws.windows.find((win) => win.app === "slab")?.id ?? "";
			assert.doesNotMatch(whole.sent, /slab line 1,/, "a window still for 20 steps went whole");
			assert.match(whole.sent, new RegExp(`no room to show it; \`focus ${id}\` to bring it back`));
			assert.match(whole.sent, /step 21: 1 action\(s\)/, "a window that changes every step stood down");
			assert.match(whole.sent, /^still$/m, "a window too small to free anything stood down");
			const next = beginStep(ws);
			assert.equal(next.painted, false);
			assert.doesNotMatch(next.sent, /slab line/, "the change after brought the still window back");
		}
	});
});
