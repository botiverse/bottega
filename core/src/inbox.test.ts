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
import { type AppDef, type AppEvent, type InboxItem, registerApps, replaceBuffer } from "./app.ts";
import { formatInbox, listen, notify, waking } from "./inbox.ts";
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

/** What waits in a mailbox, outside any window: asked of the app each time the screen is drawn. */
let waiting: InboxItem[] = [];
const mail: AppDef = {
	name: "mail",
	summary: "a mailbox with things waiting",
	verbs: [{ name: "read", description: "Read one item.", run: () => "read" }],
	items: () => waiting,
};
registerApps(mail);

async function workspace(apps = ["board"]): Promise<Workspace> {
	const root = mkdtempSync(join(tmpdir(), "bottega-inbox-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	const config = { provider: "faux", model: "faux", workdir, apps, order: "stable" as const };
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

describe("what is waiting", () => {
	const eng: InboxItem = {
		target: "#eng",
		unread: 3,
		from: "Ana",
		preview: "the build is red again",
		read: 'app("mail", "read #eng")',
	};

	test("is asked of the apps each time: no event says it, and a step that saw the list does not clear it", async () => {
		const ws = await workspace(["board", "mail"]);
		waiting = [eng];
		const listed =
			/\ninbox: 1 item waiting, read one at a time\n#eng {2}3 unread {2}Ana {2}"the build is red again"\n {2}read: app\("mail", "read #eng"\)\nyou: nothing yet\n/;
		assert.match(turnBlock(ws), listed);
		await step(ws);
		assert.match(turnBlock(ws), /\n#eng {2}3 unread /, "seen is not read");
		// Read a page of it, and the row says what is left; read it out, and it is gone.
		waiting = [{ ...eng, unread: 1 }];
		assert.match(turnBlock(ws), /\n#eng {2}1 unread /);
		waiting = [];
		assert.doesNotMatch(turnBlock(ws), /inbox:|#eng/);
	});

	test("an app that lists items is not said twice: its event rings, and the row is the word", async () => {
		const ws = await workspace(["board", "mail"]);
		waiting = [eng];
		notify(ws.root, "mail", { subject: "#eng", line: "3 new in #eng", urgency: "wake" });
		assert.equal(waking(ws).length, 1, "the doorbell still wakes an idle session");
		const block = turnBlock(ws);
		assert.doesNotMatch(block, /mail: 3 new/);
		assert.match(block, /\n#eng {2}3 unread /);
		waiting = [];
	});

	test("an event signed by an app the session does not have keeps its pointer: nothing here lists for it", async () => {
		const ws = await workspace(["board"]);
		notify(ws.root, "mail", { subject: "#eng", line: "3 new in #eng", urgency: "wake" });
		assert.match(turnBlock(ws), /\nmail: 3 new in #eng\n/);
	});

	test("is a few rows, with the rest counted, and an app that cannot list says so", async () => {
		const ws = await workspace(["board", "mail"]);
		waiting = Array.from({ length: 8 }, (_, n) => ({
			target: `#c${n + 1}`,
			unread: 1,
			read: `app("mail", "read #c${n + 1}")`,
		}));
		const block = turnBlock(ws);
		assert.match(block, /\ninbox: 8 items waiting, read one at a time\n/);
		assert.equal(block.match(/^#c\d {2}1 unread$/gm)?.length, 5);
		assert.match(block, /\n… and 3 more items waiting\n/);
		mail.items = () => {
			throw new Error("the server is away");
		};
		assert.match(turnBlock(ws), /\n! mail could not list what is waiting: the server is away\n/);
		mail.items = () => waiting;
		waiting = [];
	});

	test("a row is one line of what it is, never the thing: a preview is cut and kept on its line", () => {
		assert.deepEqual(
			formatInbox([
				{
					target: "app:ci/pr-42",
					unread: 2,
					from: "CI",
					about: "#proj-web:#12",
					preview: `checks failed on\n${"x".repeat(200)}`,
					read: "raft inbox read --target app:ci/pr-42",
				},
			]),
			[
				"inbox: 1 item waiting, read one at a time",
				`app:ci/pr-42  2 unread  CI  about #proj-web:#12  "checks failed on ${"x".repeat(102)}…"`,
				"  read: raft inbox read --target app:ci/pr-42",
			],
		);
		assert.deepEqual(formatInbox([]), []);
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
