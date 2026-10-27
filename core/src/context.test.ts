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
import type { AssistantMessage } from "@earendil-works/pi-ai";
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
