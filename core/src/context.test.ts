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
import { placeMarks, splitForCache } from "./context.ts";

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
import { carryRoom, type Feature } from "./features.ts";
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
registerApps(knob, stone, ledger, talk);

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
			const text = textOf(message);
			if (text.startsWith("WORKSPACE · workdir")) return "SCREEN";
			if (text.startsWith("WORKSPACE · the whole screen above")) return "note";
			if (text.includes("reached nobody")) return "delta!";
			return text.includes("person:") ? "delta+msg" : "delta";
		})
		.join(" ");
}

/**
 * The scripted stream: the person speaks before steps 4 and 6, in the middle
 * of the work; step 8's answer is text alone; then the turn goes on, long,
 * until what is kept overflows a 3,000-token screen. Returns each step's
 * request in short, a `*` on those that drew the screen whole.
 */
async function stream(features: Feature[]): Promise<string[]> {
	said.length = 0;
	const ws = await workspace(features, 3000, ["knob", "hall"]);
	const out: string[] = [];
	for (let i = 1; i <= 18; i += 1) {
		if (i === 4 || i === 6) personSays(ws, `one more thing, before step ${i}`);
		const { begun } = i === 8 ? await answer(ws, "done, as plain text") : await answer(ws, "", "twist");
		assert.ok(begun.total <= 3000, `step ${i} sent ${begun.total} tokens, over the budget`);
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

	test("stale-room holds back a quarter, the larger room winning over keep-answers'", () => {
		const budget = 39_870;
		assert.equal(carryRoom([], budget), 0);
		assert.equal(carryRoom(["stale-room"], budget), 9967);
		assert.equal(carryRoom(["keep-answers-1"], budget), 4983, "keep-answers-1's room is as it was");
		assert.equal(carryRoom(["keep-answers-3"], budget), 9967, "keep-answers-3's room is as it was");
		assert.equal(carryRoom(["keep-answers-1", "stale-room"], budget), 9967, "the larger room, not the sum");
		assert.equal(carryRoom(["repaint-on-cost", "stale-room"], budget), 9967);
		assert.equal(carryRoom(["fresh-screen", "stale-room"], budget), 0, "a fresh screen carries nothing");
	});

	/** Twelve steps twisting the knob beside a stone that would fill the screen: each request's size, whether it went whole, and its layout. */
	async function fullScreen(features: Feature[], apps = ["knob", "stone"], lines = 400) {
		const ws = await workspace(features, 3000, apps);
		const stone = ws.windows.find((win) => win.app === "stone");
		stone?.lines.push(...Array.from({ length: lines }, (_, i) => `a long line of the stone, number ${i}`));
		const requests: { total: number; painted: boolean; layout: string }[] = [];
		for (let i = 0; i < 12; i += 1) {
			const { begun } = await answer(ws, "", "twist");
			requests.push({ total: begun.total, painted: begun.painted, layout: layoutOf(begun.messages) });
		}
		return { ws, requests };
	}

	test("stale-room stands the window left alone down and lets the history run on, to the whole budget and no further", async () => {
		// The stone opens first and never changes; whole, it draws more than the screen less the room. The knob changes every step.
		const plain = await fullScreen([], ["stone", "knob"], 240);
		const roomy = await fullScreen(["stale-room"], ["stone", "knob"], 240);
		const whole = (requests: typeof plain.requests) => requests.filter((request) => request.painted).length;
		for (const request of [...plain.requests, ...roomy.requests]) {
			assert.ok(request.total <= 3000, `a request of ${request.total} tokens, over the budget`);
		}
		assert.ok(
			whole(plain.requests) > whole(roomy.requests),
			`whole screens: ${whole(plain.requests)} by default, ${whole(roomy.requests)} with the room`,
		);
		const of = (ws: Workspace, app: string) => ws.windows.find((win) => win.app === app);
		assert.equal(of(roomy.ws, "stone")?.collapsed, true, "the window left alone stood down");
		assert.ok(!of(plain.ws, "stone")?.collapsed, "without the room it stays open");
		assert.ok(
			(of(roomy.ws, "knob")?.budget ?? 0) >= (of(plain.ws, "knob")?.budget ?? 0),
			"the window being worked on keeps its share",
		);
		for (const request of roomy.requests.filter((request) => request.painted)) {
			assert.equal(request.layout, "SCREEN", "a repaint kept an answer, which only keep-answers does");
		}
	});

	test("stale-room never stands down the newest window or the focused one, and cuts neither", async () => {
		const plain = await workspace([], 3000, ["knob", "stone"]);
		const roomy = await workspace(["stale-room"], 3000, ["knob", "stone"]);
		for (const ws of [plain, roomy]) {
			ws.windows
				.find((win) => win.app === "stone")
				?.lines.push(...Array.from({ length: 400 }, (_, i) => `a long line of the stone, number ${i}`));
			// The stone opened last but the knob has the focus: both are kept.
			ws.focus(ws.windows.find((win) => win.app === "knob")?.id ?? "");
			ws.allocateBudgets();
		}
		for (const app of ["knob", "stone"]) {
			const mine = roomy.windows.find((win) => win.app === app);
			const theirs = plain.windows.find((win) => win.app === app);
			assert.ok(!mine?.collapsed, `the ${app} stood down`);
			assert.equal(mine?.budget, theirs?.budget, `the ${app} was cut for the room`);
		}
	});

	test("the system prompt says what survives a repaint", () => {
		assert.match(systemPrompt([], undefined, ["keep-answers-1"]), /all but your last answer and its results are gone/);
		assert.match(systemPrompt([], undefined, ["keep-answers-3"]), /all but your last 3 answers and their results/);
		assert.match(systemPrompt([], undefined, ["repaint-on-cost"]), /and\nthen they are gone/);
	});
});
