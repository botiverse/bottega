/** The inbox: what arrived while the agent was not looking, drawn into its
 * windows and pointed at from the turn window — until a step has seen it.
 *
 *     node --test src/inbox.test.ts
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { bootstrapWorkspace, personActs } from "./actions.ts";
import { type AppDef, type AppEvent, registerApps, replaceBuffer } from "./app.ts";
import { listen, notify, waking } from "./inbox.ts";
import { renderWorkspace } from "./render.ts";
import { beginStep, finishStep } from "./step.ts";
import { envStore } from "./store.ts";
import { Workspace } from "./workspace.ts";

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** What a board holds, outside any window: the world a window is a view of. */
let posted = "nothing posted";
const board: AppDef = {
	name: "board",
	summary: "a board somebody else writes on",
	openAtStart: "",
	verbs: [{ name: "tap", description: "Tap it.", run: () => "tapped" }],
	open(_arg, win) {
		replaceBuffer(win, posted);
	},
	redraw(win, events) {
		replaceBuffer(win, `${posted} (${events.length} event(s))`);
	},
};
registerApps(board);

async function workspace(): Promise<Workspace> {
	const root = mkdtempSync(join(tmpdir(), "bottega-inbox-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	const config = { provider: "faux", model: "faux", workdir, apps: ["board"], order: "stable" as const };
	return bootstrapWorkspace("inbox", config, { store: envStore(root), cwd: root });
}

/** The turn window's block alone. */
function turnBlock(ws: Workspace): string {
	const screen = renderWorkspace(ws);
	const start = screen.indexOf("turn · since your last step");
	assert.notEqual(start, -1, `no turn window:\n${screen}`);
	return screen.slice(start, screen.indexOf("\n─── screen", start));
}

const answer = { role: "assistant", content: [] } as unknown as AssistantMessage;

/** A step through core's two halves, with something arriving while the model is asked. */
async function step(ws: Workspace, meanwhile?: () => void): Promise<string> {
	const begun = beginStep(ws);
	const screen = renderWorkspace(ws);
	meanwhile?.();
	await finishStep(ws, begun, { message: answer, actions: [] });
	return screen;
}

const ci = (line: string, more: Partial<AppEvent> = {}): AppEvent => ({
	subject: "run 4812",
	line,
	urgency: "notice",
	...more,
});

describe("what arrived", () => {
	test("is one line after the user's, until a step has seen it", async () => {
		const ws = await workspace();
		notify(ws.root, "ci", ci("run 4812 failed — `sh gh run view 4812`", { urgency: "wake" }));
		assert.match(
			turnBlock(ws),
			/\nuser: not here — [^\n]*\nci: run 4812 failed — `sh gh run view 4812`\nyou: nothing yet\n/,
		);
		await step(ws);
		assert.doesNotMatch(turnBlock(ws), /ci:/);
	});

	test("an ambient event says nothing, and one that comes during a step is news at the next", async () => {
		const ws = await workspace();
		notify(ws.root, "ci", ci("queued", { urgency: "ambient" }));
		assert.doesNotMatch(turnBlock(ws), /ci:/);
		const screen = await step(ws, () => notify(ws.root, "ci", ci("run 4812 passed")));
		assert.doesNotMatch(screen, /passed/);
		assert.match(turnBlock(ws), /\nci: run 4812 passed\n/);
	});

	test("is one line per subject, the latest word, and five subjects at most", async () => {
		const ws = await workspace();
		for (const line of ["started", "half way", "run 4812 failed"]) notify(ws.root, "ci", ci(line));
		for (let n = 1; n <= 6; n += 1) {
			notify(ws.root, n % 2 ? "slack" : "linear", { subject: `#${n}`, line: `${n} new`, urgency: "notice" });
		}
		const block = turnBlock(ws);
		assert.doesNotMatch(block, /started|half way/);
		assert.deepEqual(block.match(/^(ci|slack|linear): .*$/gm), [
			"linear: 2 new",
			"slack: 3 new",
			"linear: 4 new",
			"slack: 5 new",
			"linear: 6 new",
		]);
		assert.match(block, /\n… and 2 more from ci, slack\n/);
		notify(ws.root, "ci", ci("run 4812 failed"));
		assert.match(turnBlock(ws), /\nci: run 4812 failed \(×4\)\n/);
	});

	test("said twice under one id is taken once, before the step and after it", async () => {
		const ws = await workspace();
		notify(ws.root, "ci", ci("run 4812 failed", { id: "e1" }));
		notify(ws.root, "ci", ci("run 4812 failed", { id: "e1" }));
		assert.match(turnBlock(ws), /\nci: run 4812 failed\n/);
		await step(ws);
		notify(ws.root, "ci", ci("run 4812 failed", { id: "e1" }));
		assert.doesNotMatch(turnBlock(ws), /ci:/);
	});
});

describe("a window an event names", () => {
	test("is drawn again by its app before the step's screen is, once", async () => {
		const ws = await workspace();
		const win = ws.windows.find((entry) => entry.app === "board");
		assert.ok(win);
		posted = "deploy at five";
		notify(ws.root, "board", { subject: "board", line: "a new post — w1", refresh: [win.id], urgency: "ambient" });
		notify(ws.root, "board", { subject: "board", line: "and another", refresh: [win.id], urgency: "ambient" });
		const screen = await step(ws);
		assert.match(screen, /\ndeploy at five \(2 event\(s\)\)\n/);
		posted = "moved to six";
		await step(ws);
		assert.match(renderWorkspace(ws), /\ndeploy at five \(2 event\(s\)\)\n/, "an event is drawn once, not every step");
	});
});

describe("the person's acts", () => {
	test("are the user's lines, as before, and the agent's work is counted from the last", async () => {
		const ws = await workspace();
		await personActs(ws, { type: "toolCall", id: "t", name: "board_tap", arguments: {} });
		assert.match(turnBlock(ws), /\nuser: board_tap → tapped\nyou, since it: nothing yet\n/);
		assert.deepEqual(waking(ws), [], "the person wakes the agent through their own door");
		await step(ws);
		assert.doesNotMatch(turnBlock(ws), /board_tap/);
	});

	test("kept as a list by an older session are read as the step of the last", async () => {
		const ws = await workspace();
		const saved = JSON.parse(JSON.stringify(ws.data));
		saved.fromUser = [
			{ step: 0, tool: "board_tap", note: "tapped" },
			{ step: 3, tool: "board_tap", note: "tapped" },
		];
		writeFileSync(ws.dataPath, JSON.stringify(saved));
		const reopened = Workspace.open(ws.store, ws.name, ws.store.root);
		assert.equal(reopened.data.lastAct, 3);
		assert.ok(!("fromUser" in reopened.data));
	});
});

describe("listening", () => {
	test("hears this process at once, and another through the file", async () => {
		const ws = await workspace();
		let rang = 0;
		const stop = listen(ws.root, () => {
			rang += 1;
		});
		notify(ws.root, "ci", ci("run 4812 failed", { urgency: "wake" }));
		assert.equal(rang, 1);
		assert.equal(waking(ws).length, 1);
		// Another process appends to the file and nothing else.
		const before = rang;
		writeFileSync(
			join(ws.root, "inbox.jsonl"),
			`${JSON.stringify({ app: "cron", at: Date.now(), subject: "nightly", line: "nightly done", urgency: "wake" })}\n`,
			{ flag: "a" },
		);
		for (let waited = 0; waited < 3000 && rang === before; waited += 20) {
			await new Promise((done) => setTimeout(done, 20));
		}
		stop();
		assert.ok(rang > before, "the file changing rang");
		assert.equal(waking(ws).length, 2);
	});
});
