/** Core with no apps in it, and with one it has never heard of. */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { applyAction, bootstrapWorkspace, callFromText, personActs, setApps, toolsFor } from "./actions.ts";
import {
	type AppDef,
	ctxOf,
	getApp,
	isClosed,
	type JsonObject,
	knownApps,
	missingConfig,
	registerApps,
	resolveConfig,
	resolvePath,
	StringEnum,
	shared,
	Type,
	verb,
} from "./app.ts";
import { systemPrompt } from "./prompt.ts";
import { renderWorkspace } from "./render.ts";
import { applyCall } from "./step.ts";
import { envStore } from "./store.ts";
import type { Workspace, WorkspaceConfig } from "./workspace.ts";

const roots: string[] = [];

async function workspace(apps: string[]): Promise<Workspace> {
	const root = mkdtempSync(join(tmpdir(), "bottega-app-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	const config: WorkspaceConfig = { provider: "faux", model: "faux", workdir, apps, order: "stable" };
	return bootstrapWorkspace("app", config, { store: envStore(root), cwd: root });
}

/** An app that is nothing but a counter: the smallest thing the contract admits. */
const counter: AppDef<{ n: number }> = {
	name: "counter",
	summary: "a number, and a way to add to it",
	defaults: { budget: 100, anchor: "top" },
	openAtStart: "0",
	verbs: [
		verb({
			name: "add",
			description: "Add to the count. The window shows the new total.",
			params: Type.Object({ by: Type.Optional(Type.Number({ description: "How much; 1 when left out." })) }),
			async run({ by = 1 }, ctx) {
				const win = await ctx.door();
				win.state.n += by;
				return `now ${win.state.n}`;
			},
		}),
	],
	open(arg, win) {
		win.state.n = Number(arg) || 0;
		win.title = "counter";
	},
	status: (win) => `n=${win.state.n}`,
	body: (win) => [`count: ${win.state.n}`],
};

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("the app registry", () => {
	test("core starts with no apps but its own, and says so when asked for one", async () => {
		assert.deepEqual(knownApps(), [], "the turn is not an app a session is given");
		assert.throws(() => getApp("chat"), /no apps are registered/);
		const ws = await workspace([]);
		assert.deepEqual(
			ws.windows.map((win) => win.app),
			["turn"],
			"the turn window is in every session",
		);
		const tools = toolsFor([]).map((tool) => tool.name);
		assert.deepEqual(
			tools,
			["close", "open", "focus", "scroll_window", "resize"],
			"the window controls are core's own; `wait` needs someone to wait for",
		);
		// No conversation means nobody is there, and the prompt says so rather than
		// naming a way to speak that goes nowhere.
		assert.match(systemPrompt([]), /a person who is not here/);
		assert.doesNotMatch(systemPrompt([]), /is how you speak/);
		assert.doesNotMatch(renderWorkspace(ws), /counter/);
	});

	test("an app core has never heard of works once registered, through the contract alone", async () => {
		registerApps(counter);
		assert.deepEqual(knownApps(), ["counter"]);
		assert.throws(() => getApp("editor"), /available: counter/);
		const ws = await workspace(["counter"]);
		assert.deepEqual(
			ws.windows.filter((win) => win.app !== "turn").map((win) => [win.app, win.state.n]),
			[["counter", 0]],
		);
		// Its verb is a tool, named after it, described with the app it belongs to.
		const tool = toolsFor(["counter"]).find((t) => t.name === "counter_add");
		assert.ok(tool, "the verb did not become a tool");
		assert.match(tool.description, /Add to the count\./);
		assert.match(tool.description, /App: counter — a number/);
		assert.match(systemPrompt(["counter"]), /## counter — a number/);
		assert.doesNotMatch(systemPrompt(["counter"]), /counter_add/, "a tool is described by its schema, not twice");
		const done = await applyAction(ws, { type: "toolCall", id: "t", name: "counter_add", arguments: { by: 4 } });
		assert.match(done.note, /now 4/);
		assert.match(renderWorkspace(ws), /count: 4/);
	});

	test("a refused verb is a note and a line in the window, not a throw", async () => {
		registerApps({
			...counter,
			verbs: [{ ...counter.verbs[0], name: "add", description: "…", run: () => Promise.reject(new Error("no")) }],
		});
		const ws = await workspace(["counter"]);
		const done = await applyAction(ws, { type: "toolCall", id: "t", name: "counter_add", arguments: {} });
		assert.equal(done.note, "counter_add failed: no");
		// Into the window's buffer, which this app's `body` happens not to draw.
		assert.match(ws.windows[0]?.lines.join("\n") ?? "", /\[error\] counter_add: no/);
	});
});

describe("the person acting", () => {
	test("a person's action goes through the same door, attributed to them, and is not the agent's repetition", async () => {
		registerApps(counter);
		const ws = await workspace(["counter"]);
		const done = await personActs(ws, { type: "toolCall", id: "u1", name: "counter_add", arguments: { by: 2 } });
		assert.match(done.note, /now 2/);
		assert.equal(ws.windows[0]?.state.n, 2, "the world did not change");
		assert.equal(ws.data.recent.length, 0, "a person's action was counted as the agent repeating itself");
		assert.equal(ws.data.lastChangeStep, ws.data.step, "the change was not noticed as one");
	});

	test("a typed line becomes the call the model would make", () => {
		registerApps(counter);
		const call = callFromText(["counter"], "counter", "add by=3");
		assert.equal(call.name, "counter_add");
		assert.deepEqual(call.arguments, { by: 3 });
		assert.throws(() => callFromText(["counter"], "counter", "subtract 1"), /has no verb 'subtract' — it has: add/);
	});
});

describe("changing a workspace's apps", () => {
	test("an app that leaves takes its windows, and one that arrives opens its first", async () => {
		registerApps(counter, { ...counter, name: "other", openAtStart: undefined });
		const ws = await workspace(["counter", "other"]);
		const opened = () => ws.windows.map((win) => win.app).filter((app) => app !== "turn");
		assert.deepEqual(opened(), ["counter"]);
		await setApps(ws, ["other"]);
		assert.deepEqual(ws.data.config.apps, ["other"]);
		assert.deepEqual(opened(), [], "the counter's window outlived the counter");
		await setApps(ws, ["other", "counter"]);
		assert.deepEqual(opened(), ["counter"], "the counter came back without its window");
		await assert.rejects(setApps(ws, ["nothing"]), /unknown app/);
		assert.deepEqual(ws.data.config.apps, ["other", "counter"], "a failed change still changed something");
	});
});

describe("an installable app", () => {
	test("a word from a fixed set is one token, so what follows it is still parsed", () => {
		registerApps({
			...counter,
			name: "list",
			verbs: [
				{
					name: "set",
					description: "Move an item.",
					params: Type.Object({
						id: Type.String({ description: "Id." }),
						status: StringEnum(["todo", "done"], { description: "Where." }),
						note: Type.Optional(Type.String({ description: "How." })),
					}),
					run: () => "moved",
				},
			],
		});
		const call = callFromText(["list"], "list", 'set t1 done note="ran clean"');
		assert.deepEqual(call.arguments, { id: "t1", status: "done", note: "ran clean" });
	});

	test("is reached through the text door, and listed on the screen rather than in the prompt", async () => {
		registerApps({ ...counter, name: "tally", installable: true });
		const ws = await workspace(["counter", "tally"]);
		const names = toolsFor(["counter", "tally"]).map((tool) => tool.name);
		assert.ok(names.includes("counter_add") && names.includes("app"), "the standard app's tool and the door");
		assert.ok(!names.includes("tally_add"), "an installed app's verb became a tool of its own");
		assert.doesNotMatch(systemPrompt(["counter", "tally"]), /tally/);
		const screen = renderWorkspace(ws);
		assert.match(screen, /─── apps · 1 installed/);
		assert.match(screen, /tally — a number, and a way to add to it\n {2}add \[by=…\] — Add to the count\./);
		const done = await applyAction(ws, {
			type: "toolCall",
			id: "t",
			name: "app",
			arguments: { app: "tally", input: "add by=3" },
		});
		assert.match(done.note, /now 3/);
		const wrong = await applyAction(ws, {
			type: "toolCall",
			id: "t",
			name: "app",
			arguments: { app: "tally", input: "sub 1" },
		});
		assert.equal(wrong.note, "app failed: tally has no verb 'sub' — it has: add");
	});

	test("called by its own name, as if it were a tool, is the door's call it meant", async () => {
		registerApps({ ...counter, name: "tally", installable: true });
		const ws = await workspace(["counter", "tally"]);
		const tools = toolsFor(["counter", "tally"]);
		const call = (name: string, args: JsonObject) =>
			applyCall(ws, tools, { type: "toolCall", id: "t", name, arguments: args });
		const routed = await call("tally", { input: "add by=2" });
		assert.equal(routed.name, "app");
		assert.deepEqual(routed.arguments, { app: "tally", input: "add by=2" });
		assert.equal(routed.note, 'now 2 [read as app(app="tally", input=…)]');
		assert.match((await call("tally", { input: "add", by: 3 })).note, /^now 5 /, "a named argument beside the line");
		assert.match((await call("tally", { app: "tally" })).note, /^app failed: tally has no verb '' — it has: add/);
		// A standard app has tools of its own, and its name is not one.
		assert.equal((await call("counter", { input: "add" })).note, 'counter rejected: Tool "counter" not found');
	});

	test("positional text fills the required parameters in order, the last string taking the rest", () => {
		registerApps({
			...counter,
			name: "post",
			verbs: [
				{
					name: "say",
					description: "Say something somewhere.",
					params: Type.Object({
						where: Type.String({ description: "Channel." }),
						n: Type.Number({ description: "A number." }),
						text: Type.String({ description: "What to say." }),
						loud: Type.Optional(Type.Boolean({ description: "Shout." })),
					}),
					run: () => "said",
				},
			],
		});
		const call = callFromText(["post"], "post", 'say loud=true #eng 4 the deploy is "green"\n  and so is\n  the build');
		assert.deepEqual(call.arguments, {
			where: "#eng",
			n: 4,
			text: 'the deploy is "green"\n  and so is\n  the build',
			loud: true,
		});
		// After the text, where the catalog prints them, options are still options.
		assert.deepEqual(callFromText(["post"], "post", "say #eng 4 the deploy is green loud=true").arguments, {
			where: "#eng",
			n: 4,
			text: "the deploy is green",
			loud: true,
		});
	});

	/** A mailbox's verbs, as Google's MCP server shapes them: an id, then lists. */
	const mail: AppDef = {
		name: "mail",
		summary: "threads and who is free",
		installable: true,
		verbs: [
			{
				name: "modify_thread",
				description: "Label a thread.",
				params: Type.Object({
					thread_id: Type.String({ description: "Thread." }),
					add_labels: Type.Optional(Type.Array(Type.String(), { description: "Labels to add." })),
					remove_labels: Type.Optional(Type.Array(Type.String(), { description: "Labels to take off." })),
				}),
				run: (args) => JSON.stringify(args),
			},
			{
				name: "freebusy",
				description: "Who is busy when.",
				params: Type.Object({
					emails: Type.Array(Type.String(), { description: "Whose calendars." }),
					time_min: Type.String({ description: "From." }),
					time_max: Type.String({ description: "To." }),
					days: Type.Optional(Type.Array(Type.Number(), { description: "Which weekdays." })),
				}),
				run: (args) => JSON.stringify(args),
			},
		],
	};

	test("options written after the last required word are options, as the catalog prints them", async () => {
		registerApps(mail);
		const ws = await workspace(["mail"]);
		/** What the verb was handed, through the door as the model reaches it. */
		const door = async (input: string, args?: JsonObject) => {
			const call = { app: "mail", input, ...(args ? { args } : {}) };
			const { note } = await applyAction(ws, { type: "toolCall", id: "t", name: "app", arguments: call });
			return note.startsWith("{") ? JSON.parse(note) : note;
		};
		assert.match(renderWorkspace(ws), /modify_thread <thread_id> \[add_labels=…\] \[remove_labels=…\]/);
		assert.deepEqual(await door("modify_thread t05 remove_labels=INBOX"), {
			thread_id: "t05",
			remove_labels: ["INBOX"],
		});
		assert.deepEqual(await door('modify_thread t10 add_labels=STARRED,IMPORTANT remove_labels=["INBOX"]'), {
			thread_id: "t10",
			add_labels: ["STARRED", "IMPORTANT"],
			remove_labels: ["INBOX"],
		});
		// A list in the required slots is written with commas too.
		assert.deepEqual(await door("freebusy a@x.co,b@y.co 2026-11-02T00:00:00Z 2026-11-05T00:00:00Z days=1,3"), {
			emails: ["a@x.co", "b@y.co"],
			time_min: "2026-11-02T00:00:00Z",
			time_max: "2026-11-05T00:00:00Z",
			days: [1, 3],
		});
		// A list given by name as one string is read the same way; a real list is left alone.
		assert.deepEqual(await door("modify_thread t01", { add_labels: "STARRED", remove_labels: ["INBOX"] }), {
			thread_id: "t01",
			add_labels: ["STARRED"],
			remove_labels: ["INBOX"],
		});
	});
});

describe("an app's settings", () => {
	const needs = Type.Object({
		token: Type.String({ title: "Token", secret: true, description: "The key." }),
		region: Type.Optional(Type.String({ title: "Region", default: "eu", description: "Where." })),
		loud: Type.Optional(Type.Boolean({ title: "Loud", description: "Whether." })),
	});
	// The settings' type is the schema's: what a person is asked for is what the code may read.
	const needy: AppDef<{ n: number }, typeof needs> = {
		...counter,
		name: "needy",
		config: needs,
		verbs: [
			{
				name: "add",
				description: "Say what the settings are.",
				run(_args, ctx) {
					const token: string = ctx.config.token;
					const region: string | undefined = ctx.config.region;
					// @ts-expect-error — `endpoint` was never declared, so it cannot be read
					ctx.config.endpoint;
					return `${token} in ${region}${ctx.config.loud ? " loudly" : ""}`;
				},
			},
		],
	};

	test("a required secret missing keeps the app out, and says so", async () => {
		registerApps(counter, needy);
		const ws = await workspace(["counter"]);
		assert.deepEqual(missingConfig(ws.store, getApp("needy")), ["token"]);
		await assert.rejects(setApps(ws, ["counter", "needy"]), /needy needs token — set it up first/);
	});

	test("the environment fills a secret and a setting, and the hook reads them typed", async () => {
		registerApps(counter, needy);
		const saved = { ...process.env };
		process.env.BOTTEGA_KEY_NEEDY_TOKEN = "xoxb-1";
		process.env.BOTTEGA_NEEDY_LOUD = "true";
		try {
			const ws = await workspace(["counter"]);
			assert.deepEqual(resolveConfig(ws.store, getApp("needy")), { token: "xoxb-1", region: "eu", loud: true });
			await setApps(ws, ["counter", "needy"]);
			const done = await applyAction(ws, { type: "toolCall", id: "t", name: "needy_add", arguments: {} });
			assert.equal(done.note, "xoxb-1 in eu loudly");
		} finally {
			delete process.env.BOTTEGA_KEY_NEEDY_TOKEN;
			delete process.env.BOTTEGA_NEEDY_LOUD;
			Object.assign(process.env, saved);
		}
	});
});

describe("a verb's arguments", () => {
	/** A verb with a number, a fixed set and an optional word: enough for every kind of mistake. */
	const typed: AppDef = {
		name: "typed",
		summary: "a verb whose arguments are typed",
		verbs: [
			verb({
				name: "move",
				description: "Move something.",
				params: Type.Object({
					by: Type.Number({ description: "How far." }),
					to: StringEnum(["left", "right"] as const, { description: "Which way." }),
					label: Type.Optional(Type.String({ description: "A name for it." })),
				}),
				run({ by, to, label }) {
					// What the schema says, the handler has — no cast, and the compiler holds it to that.
					const step: number = by;
					const side: "left" | "right" = to;
					const name: string | undefined = label;
					// @ts-expect-error — a number has no `trim`
					by.trim;
					// @ts-expect-error — `up` is not one of the set
					const wrong: "up" = to;
					void wrong;
					return `${step} ${side} ${name ?? "-"}`;
				},
			}),
			verb({
				name: "bad",
				description: "A handler that reads what was never declared.",
				params: Type.Object({ text: Type.String({ description: "Words." }) }),
				// @ts-expect-error — `missing` is not a parameter of this verb
				run: ({ missing }) => String(missing),
			}),
		],
	};

	test("reach the handler as the schema types them, whoever called", async () => {
		registerApps(typed);
		const ws = await workspace(["typed"]);
		const call = (args: JsonObject) => ({
			type: "toolCall" as const,
			id: "t",
			name: "typed_move",
			arguments: args,
		});
		assert.equal((await applyAction(ws, call({ by: 2, to: "left" }))).note, "2 left -");
		// A line of text is coerced by the schema on its way in.
		const line = callFromText(["typed"], "typed", "move 3 right label=box");
		assert.equal((await applyAction(ws, line)).note, "3 right box");
		// The person's hand comes through the same door, and is held to the same schema:
		// before this, only the agent's calls were checked.
		assert.match((await personActs(ws, call({ by: "far", to: "left" }))).note, /failed|must be number|by/i);
		assert.match((await personActs(ws, call({ by: 1, to: "up" }))).note, /failed|to/i);
	});
});

describe("what an app keeps", () => {
	test("has a directory of its own at each scope, apart from every other app's, and nothing is made until written", async () => {
		registerApps(counter);
		const ws = await workspace(["counter"]);
		const ctx = ctxOf(ws, "agent", getApp("counter"));
		const dirs = (["session", "project", "machine"] as const).map((scope) => ctx.dataDir(scope));
		assert.equal(new Set(dirs).size, 3);
		for (const dir of dirs) {
			assert.ok(dir.startsWith(ws.store.root) && dir.endsWith(join("", "counter")), dir);
			assert.equal(existsSync(dir), false);
		}
		assert.ok(dirs[0]?.startsWith(ws.root));
	});

	test("as a shared document: writers take turns, a broken file starts over, and the stamp moves with it", () => {
		const root = mkdtempSync(join(tmpdir(), "bottega-shared-"));
		roots.push(root);
		const path = join(root, "deep", "list.json");
		const one = shared<{ items: string[] }>(path, () => ({ items: [] }));
		const two = shared<{ items: string[] }>(path, () => ({ items: [] }));
		assert.equal(one.stamp(), "");
		assert.deepEqual(one.read(), { items: [] });
		one.update((doc) => void doc.items.push("a"));
		const stamped = two.stamp();
		assert.notEqual(stamped, "");
		assert.equal(
			two.update((doc) => doc.items.push("b")),
			2,
		);
		assert.deepEqual(one.read(), { items: ["a", "b"] });
		assert.notEqual(one.stamp(), stamped);
		// A refusal inside a change writes nothing and lets go of the lock.
		assert.throws(() =>
			one.update(() => {
				throw new Error("no");
			}),
		);
		assert.deepEqual(
			two.update((doc) => doc),
			{ items: ["a", "b"] },
		);
		writeFileSync(path, "{ half");
		assert.deepEqual(one.read(), { items: [] });
	});
});

describe("places the operator closed", () => {
	const before = process.env.BOTTEGA_CLOSED;
	// The system's own temporary folder is a link on some machines: the place is named as it really is.
	const root = realpathSync(mkdtempSync(join(tmpdir(), "closed-")));
	roots.push(root);
	const state = join(root, "state");
	const project = join(root, "project");
	mkdirSync(join(state, "home"), { recursive: true });
	mkdirSync(project);
	writeFileSync(join(state, "home", "frames.jsonl"), "{}\n");
	symlinkSync(state, join(project, "shortcut"));
	after(() => {
		if (before === undefined) delete process.env.BOTTEGA_CLOSED;
		else process.env.BOTTEGA_CLOSED = before;
	});

	test("with none named, every path resolves as it always did", () => {
		delete process.env.BOTTEGA_CLOSED;
		assert.equal(isClosed(join(state, "home")), false);
		assert.equal(resolvePath({ workdir: project }, "../state/home/frames.jsonl"), join(state, "home", "frames.jsonl"));
	});

	test("a closed place does not open: by its own path, from below, or through a link", () => {
		process.env.BOTTEGA_CLOSED = `${state}:/proc`;
		for (const path of [state, join(state, "home", "frames.jsonl"), "../state/home", "shortcut/home/frames.jsonl"])
			assert.throws(() => resolvePath({ workdir: project }, path), /permission denied/, path);
		// A file that is not there yet is closed with the place it would be in.
		assert.throws(() => resolvePath({ workdir: project }, join(state, "new", "file.txt")), /permission denied/);
		assert.throws(() => resolvePath({ workdir: project }, "/proc/1/environ"), /permission denied/);
	});

	test("what lies beside a closed place stays open, a name that only begins like it too", () => {
		process.env.BOTTEGA_CLOSED = state;
		assert.equal(resolvePath({ workdir: project }, "notes.md"), join(project, "notes.md"));
		assert.equal(isClosed(`${state}-backup`), false);
		assert.equal(isClosed(root), false);
	});
});
