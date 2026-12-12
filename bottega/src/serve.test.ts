/** `bottega serve`: a host on the other end of two streams, in the presenter's place. */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { after, describe, test } from "node:test";
import { raft } from "@bottega/app-raft/index.ts";
import { installStandardApps } from "@bottega/apps/index.ts";
import { registerApps, setExec } from "@bottega/core/app.ts";
import { notify } from "@bottega/core/inbox.ts";
import { DEFAULT_CONTEXT_BUDGET, Workspace } from "@bottega/core/workspace.ts";
import { bottegaStore } from "@bottega/host/store.ts";
import { SERVE_PROTOCOL, serve } from "./serve.ts";

installStandardApps();
registerApps(raft);

const roots: string[] = [];
process.env.BOTTEGA_HOME = mkdtempSync(join(tmpdir(), "bottega-home-"));
roots.push(process.env.BOTTEGA_HOME);
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

type Line = Record<string, unknown>;

/** The host's end: commands in, and every line bottega wrote, kept in order. */
class Host {
	readonly lines: Line[] = [];
	readonly done: Promise<void>;
	private readonly input = new PassThrough();
	private readonly waiting: { test: (line: Line) => boolean; resolve: (line: Line) => void }[] = [];
	private seen = 0;
	private rest = "";
	private calls = 0;

	constructor() {
		const output = new PassThrough();
		output.on("data", (chunk: Buffer) => {
			this.rest += chunk.toString("utf8");
			for (let end = this.rest.indexOf("\n"); end >= 0; end = this.rest.indexOf("\n")) {
				const line = JSON.parse(this.rest.slice(0, end)) as Line;
				this.rest = this.rest.slice(end + 1);
				this.lines.push(line);
			}
			this.settle();
		});
		this.done = serve(this.input, output);
	}

	private settle(): void {
		for (const waiter of this.waiting.splice(0)) {
			const at = this.lines.findIndex((line, index) => index >= this.seen && waiter.test(line));
			if (at < 0) this.waiting.push(waiter);
			else {
				this.seen = at + 1;
				waiter.resolve(this.lines[at] as Line);
			}
		}
	}

	/** The next line, after the last one waited for, that passes. */
	next(test: (line: Line) => boolean): Promise<Line> {
		return new Promise((resolve) => {
			this.waiting.push({ test, resolve });
			this.settle();
		});
	}

	/** A command, and its answer: the result, or the error bottega refused it with. */
	async call(method: string, fields: Line = {}): Promise<{ result?: Line; error?: { code: string; message: string } }> {
		this.calls += 1;
		const id = `c${this.calls}`;
		this.input.write(`${JSON.stringify({ id, method, ...fields })}\n`);
		const answer = await new Promise<Line>((resolve) => {
			const poll = () => {
				const found = this.lines.find((line) => line.type === "response" && line.id === id);
				if (found) resolve(found);
				else setTimeout(poll, 5);
			};
			poll();
		});
		return answer as { result?: Line; error?: { code: string; message: string } };
	}

	types(from = 0): string[] {
		return this.lines.slice(from).map((line) => String(line.type));
	}
}

function project(): string {
	const root = mkdtempSync(join(tmpdir(), "bottega-serve-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	return workdir;
}

describe("a session a host drives", () => {
	test("says it is ready, opens a session, and runs a person's line as a turn", async () => {
		const host = new Host();
		assert.deepEqual(await host.next((line) => line.type === "ready"), {
			type: "ready",
			protocol: SERVE_PROTOCOL,
			version: host.lines[0]?.version,
		});
		assert.equal((await host.call("prompt", { text: "too early" })).error?.code, "not_open");
		const cwd = project();
		const opened = await host.call("open", { cwd, provider: "faux", model: "faux", thinking: "low" });
		assert.equal(opened.result?.provider, "faux");
		assert.equal(opened.result?.thinking, "low");
		assert.match(String(opened.result?.sessionId), /^\d{4}-\d{4}-/);
		assert.equal((await host.call("open", { cwd })).error?.code, "already_open");
		assert.equal((await host.call("steer", { text: "nothing runs" })).error?.code, "no_active_turn");
		assert.equal((await host.call("cancel")).error?.code, "no_active_turn");

		assert.deepEqual((await host.call("prompt", { text: "hello", inputId: "i1" })).result, { as: "line" });
		const ended = await host.next((line) => line.type === "turn_ended");
		assert.equal(ended.outcome, "completed");
		assert.deepEqual(ended.inputIds, ["i1"]);
		const said = host.lines.find((line) => line.type === "said");
		assert.deepEqual(
			{ who: said?.who, text: said?.text, inputId: said?.inputId },
			{ who: "user", text: "hello", inputId: "i1" },
		);
		const started = host.lines.find((line) => line.type === "turn_started");
		assert.equal(started?.inputId, "i1");
		type Usage = { input?: number; cacheRead?: number; cacheWrite?: number };
		const step = host.lines.find((line) => line.type === "step") as { usage?: Usage; model?: string };
		assert.equal(step.model, "faux");
		// pi's scripted provider counts the prompt as written to its cache since pi-ai 1.7, not as input.
		const prompt = (step.usage?.input ?? 0) + (step.usage?.cacheRead ?? 0) + (step.usage?.cacheWrite ?? 0);
		assert.ok(prompt > 0, "a step says what the model call cost");
		// After the step, the screen it was taken from: the person's line is on it, as the model read it.
		type Screen = { step?: number; windows?: { app: string; onScreen: boolean; lines: string[] }[] };
		const screen = host.lines.find((line) => line.type === "screen") as Screen;
		assert.ok(host.lines.indexOf(screen) > host.lines.indexOf(step));
		assert.equal(screen.step, (step as { step?: number }).step);
		assert.ok(
			screen.windows?.some((win) => win.onScreen && win.lines.some((line) => line.includes("hello"))),
			JSON.stringify(screen.windows),
		);

		assert.deepEqual((await host.call("dispose")).result, {});
		await host.done;
	});

	test("a session taken up again with an event no step saw starts no turn of its own: the host's input is taken", async () => {
		const cwd = project();
		const first = new Host();
		const sessionId = String((await first.call("open", { cwd, provider: "faux", model: "faux" })).result?.sessionId);
		await first.call("dispose");
		await first.done;
		// Its process ended mid-step: an event waits that no step saw.
		notify(Workspace.open(bottegaStore(), sessionId, cwd).root, "host", {
			subject: "host",
			line: "a message",
			urgency: "wake",
		});

		const host = new Host();
		await host.call("resume", { sessionId, cwd });
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal(
			host.lines.find((line) => line.type === "turn_started"),
			undefined,
			"no turn before the host's input",
		);
		assert.deepEqual((await host.call("prompt", { text: "what is waiting?", inputId: "i1" })).result, { as: "line" });
		assert.equal((await host.next((line) => line.type === "turn_started")).inputId, "i1");
		assert.deepEqual((await host.next((line) => line.type === "turn_ended")).inputIds, ["i1"]);
		await host.call("dispose");
		await host.done;
	});

	test("a session taken up again shows the screen its last step was taken from, after the answer", async () => {
		const cwd = project();
		const first = new Host();
		const sessionId = String((await first.call("open", { cwd, provider: "faux", model: "faux" })).result?.sessionId);
		await first.call("prompt", { text: "hello" });
		await first.next((line) => line.type === "turn_ended");
		const last = [...first.lines].reverse().find((line) => line.type === "screen");
		await first.call("dispose");
		await first.done;

		const host = new Host();
		await host.call("resume", { sessionId, cwd });
		const answer = host.lines.findIndex((line) => line.type === "response");
		const screen = await host.next((line) => line.type === "screen");
		assert.ok(host.lines.indexOf(screen) > answer);
		assert.deepEqual(screen, last);
		await host.call("dispose");
		await host.done;
	});

	test("a session opened without features names none; a host's own list is kept", async () => {
		const featuresOf = async (fields: Line): Promise<unknown> => {
			const host = new Host();
			const cwd = project();
			const opened = await host.call("open", { cwd, provider: "faux", model: "faux", ...fields });
			const sessionId = String(opened.result?.sessionId);
			await host.call("dispose");
			await host.done;
			return Workspace.open(bottegaStore(), sessionId, cwd).data.config.features;
		};
		assert.equal(await featuresOf({}), undefined);
		assert.deepEqual(await featuresOf({ features: ["fresh-screen"] }), ["fresh-screen"]);
		assert.equal(await featuresOf({ features: [] }), undefined, "an empty list is no features");
	});

	test("a turn under a host that gave no cap runs past 30 steps; one going round ends failed, with why", async () => {
		const host = new Host();
		const cwd = project();
		const opened = await host.call("open", { cwd, provider: "faux", model: "faux" });
		const ws = Workspace.open(bottegaStore(), String(opened.result?.sessionId), cwd);
		for (let i = 0; i < 35; i += 1) ws.pushScript(`action: sh {"command": "echo ${i}"}`);
		await host.call("prompt", { text: "build 812 failed", origin: { kind: "notification", source: "ci" } });
		const ended = await host.next((line) => line.type === "turn_ended");
		assert.equal(ended.outcome, "completed", JSON.stringify(ended));
		assert.ok(Number(ended.step) > 35, `ended at step ${ended.step}`);

		for (let i = 0; i < 40; i += 1) ws.pushScript('action: sh {"command": "false"}');
		await host.call("prompt", { text: "build 813 failed", origin: { kind: "notification", source: "ci" } });
		const circled = await host.next((line) => line.type === "turn_ended");
		assert.equal(circled.outcome, "failed");
		assert.match(String(circled.reason), /^stopped: `.*` ran 12 times with the same result$/);
		await host.call("dispose");
		await host.done;
	});

	test("a host's event is a knock: it starts a turn and is no line of the conversation", async () => {
		const host = new Host();
		await host.call("open", { cwd: project(), provider: "faux", model: "faux" });
		const from = host.lines.length;
		assert.deepEqual(
			(
				await host.call("prompt", {
					text: "build 812 failed",
					inputId: "k1",
					origin: { kind: "notification", source: "ci" },
				})
			).result,
			{ as: "event" },
		);
		const ended = await host.next((line) => line.type === "turn_ended");
		assert.deepEqual(ended.inputIds, ["k1"]);
		assert.ok(!host.types(from).includes("said"), "a knock is not said by anybody");
		assert.ok(
			host.lines.some((line) => line.type === "note" && line.text === "(woken by ci: build 812 failed)"),
			"the session says what woke it",
		);
		await host.call("dispose");
		await host.done;
	});

	test("a knock from an app that lists what waits gives the app its words: the screen it wakes lists what it named", async () => {
		// Raft, standing in, as it answers at the instant of a wake: its list has not counted the message yet.
		const calls: string[] = [];
		setExec(async (argv) => {
			calls.push(argv.join(" "));
			if (argv.slice(1).join(" ") !== "inbox check") throw new Error(`not stood in: ${argv.join(" ")}`);
			return "Inbox: nothing unread.\n\nNext: nothing to do; new messages will reach you as they arrive.\n";
		});
		try {
			const host = new Host();
			const cwd = project();
			const opened = await host.call("open", { cwd, provider: "faux", model: "faux", apps: ["chat", "raft"] });
			await host.call("prompt", {
				text:
					"[Raft inbox notice: Inbox update: 1 message pending your read across all conversations; 1 changed target\n" +
					"#eng  pending: 1 message · first msg=b2b9b570 · latest sender @ana · latest msg=b2b9b570 · you were mentioned\n" +
					'  latest @ana: "the Top50 list by 17:00" (preview; still unread, full text: raft message read --target "#eng" --unread)\n' +
					"]\nThese messages have not been read.",
				inputId: "k1",
				origin: { kind: "notification", source: "raft" },
			});
			const ended = await host.next((line) => line.type === "turn_ended");
			assert.deepEqual(ended.inputIds, ["k1"], "the turn the knock started covers it");
			assert.deepEqual(calls, [], "nothing is asked of Raft at the wake");
			const ws = Workspace.open(bottegaStore(), String(opened.result?.sessionId), cwd);
			const screen = JSON.stringify(JSON.parse(readFileSync(ws.framesPath, "utf8").split("\n")[0] as string));
			assert.match(screen, /inbox: 1 item waiting/, "the first screen lists what the knock named");
			assert.match(screen, /#eng {2}1 unread {2}@ana \(mentions you\) {2}\\"the Top50 list by 17:00\\"/);
			await host.call("dispose");
			await host.done;
		} finally {
			setExec(null);
		}
	});

	test("a knock signed by an app the session lacks turns that app on before it is told; one bottega has no app for does not", async () => {
		setExec(async (argv) => {
			if (argv.slice(1).join(" ") !== "inbox check") throw new Error(`not stood in: ${argv.join(" ")}`);
			return "Inbox: nothing unread.\n";
		});
		try {
			const host = new Host();
			const cwd = project();
			const opened = await host.call("open", { cwd, provider: "faux", model: "faux", apps: ["chat"] });
			const sessionId = String(opened.result?.sessionId);
			const apps = (): string[] => Workspace.open(bottegaStore(), sessionId, cwd).data.config.apps;
			await host.call("prompt", {
				text: "build 812 failed",
				inputId: "k1",
				origin: { kind: "notification", source: "ci" },
			});
			await host.next((line) => line.type === "turn_ended");
			assert.deepEqual(apps(), ["chat"], "no app is named ci");

			await host.call("prompt", {
				text: "Inbox update: 1 unread",
				inputId: "k2",
				origin: { kind: "notification", source: "raft" },
			});
			const on = await host.next((line) => line.type === "note" && String(line.text).startsWith("(raft is on"));
			const ended = await host.next((line) => line.type === "turn_ended");
			assert.ok(host.lines.indexOf(on) < host.lines.indexOf(ended));
			assert.deepEqual(apps(), ["chat", "raft"]);
			const ws = Workspace.open(bottegaStore(), sessionId, cwd);
			const frames = readFileSync(ws.framesPath, "utf8").trim().split("\n");
			assert.match(frames.at(-1) as string, /raft/, "the turn the knock started is drawn with the app on");

			await host.call("prompt", {
				text: "Inbox update: 2 unread",
				inputId: "k3",
				origin: { kind: "notification", source: "raft" },
			});
			await host.next((line) => line.type === "turn_ended");
			assert.equal(
				host.lines.filter((line) => line.type === "note" && String(line.text).startsWith("(raft is on")).length,
				1,
				"once",
			);
			await host.call("dispose");
			await host.done;
		} finally {
			setExec(null);
		}
	});

	test("how often the world wakes a served session is the host's rule: knock after knock starts a turn", async () => {
		const host = new Host();
		await host.call("open", { cwd: project(), provider: "faux", model: "faux" });
		const origin = { kind: "notification", source: "ci" };
		// Past the desktop's bound of ten: Raft's daemon calls a person's message a notification too.
		for (let index = 1; index <= 12; index += 1) {
			await host.call("prompt", { text: `event ${index}`, inputId: `k${index}`, origin });
			const settled = await host.next((line) => line.type === "turn_ended" || line.type === "input_dropped");
			assert.equal(settled.type, "turn_ended", `event ${index} starts a turn`);
		}
		await host.call("dispose");
		await host.done;
	});

	test("one turn at a time; a cancel ends it aborted and holds the world until a person speaks; a steer joins the turn", async () => {
		// A provider that never answers: the turn stays open until something ends it.
		const server = createServer(() => {});
		await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
		const port = (server.address() as { port: number }).port;
		process.env.ANTHROPIC_API_KEY ??= "not-a-real-key";
		process.env.BOTTEGA_IDLE_TIMEOUT_MS = "20000";
		const ends = (line: Line) => line.type === "turn_ended";
		const settles = (line: Line) => line.type === "turn_started" || line.type === "input_dropped";

		const host = new Host();
		const opened = await host.call("open", {
			cwd: project(),
			provider: "anthropic",
			model: "claude-opus-5",
			baseUrl: `http://127.0.0.1:${port}`,
		});
		assert.equal(opened.result?.provider, "anthropic");
		await host.call("prompt", { text: "/screen is text here, not a verb", inputId: "p1" });
		await host.next((line) => line.type === "turn_started");
		assert.equal((await host.call("prompt", { text: "second" })).error?.code, "busy");
		assert.deepEqual((await host.call("cancel")).result, {});
		assert.equal((await host.next(ends)).outcome, "aborted");
		assert.ok(
			host.lines.some((line) => line.type === "said" && String(line.text).includes("/screen is text here")),
			"a host's line that opens with a slash reaches the conversation",
		);

		// Stopped: the world may not start a turn, and the host is told so.
		await host.call("prompt", { text: "event", inputId: "k1", origin: { kind: "notification", source: "raft" } });
		const dropped = await host.next(settles);
		assert.equal(dropped.type, "input_dropped");
		assert.match(String(dropped.reason), /not waking the agent: you stopped the agent/);

		// A person's line starts one again. A steer is theirs too: put into a turn
		// that is stopped before its next step, it starts the turn after.
		await host.call("prompt", { text: "carry on", inputId: "p2" });
		assert.equal((await host.next(settles)).inputId, "p2");
		assert.deepEqual((await host.call("steer", { text: "and this", inputId: "s1" })).result, { as: "line" });
		await host.call("cancel");
		assert.deepEqual((await host.next(ends)).inputIds, ["p2"]);
		assert.equal((await host.next(settles)).inputId, "s1");
		await host.call("cancel");
		assert.deepEqual((await host.next(ends)).inputIds, ["s1"]);

		delete process.env.BOTTEGA_IDLE_TIMEOUT_MS;
		await host.call("dispose");
		await host.done;
		server.closeAllConnections();
		server.close();
	});

	test("a turn that fails ends failed with the error's words, and holds the world as a stop does", async () => {
		const host = new Host();
		const cwd = project();
		const opened = await host.call("open", { cwd, provider: "faux", model: "faux" });
		// The scripted provider fails the step, however often it is asked again.
		const ws = Workspace.open(bottegaStore(), String(opened.result?.sessionId), cwd);
		for (let asks = 0; asks < 12; asks += 1) ws.pushScript("stop: error the provider is on fire");
		await host.call("prompt", { text: "hello", inputId: "p1" });
		const ended = await host.next((line) => line.type === "turn_ended");
		assert.equal(ended.outcome, "failed");
		assert.match(String(ended.reason), /^the agent hit an error: .*the provider is on fire/);

		await host.call("prompt", { text: "event", inputId: "k1", origin: { kind: "notification", source: "raft" } });
		const dropped = await host.next((line) => line.type === "turn_started" || line.type === "input_dropped");
		assert.equal(dropped.type, "input_dropped");
		assert.match(String(dropped.reason), /not waking the agent: you stopped the agent/);
		await host.call("dispose");
		await host.done;
	});

	test("a session is taken up again by its id and directory, with the host's standing text as given then", async () => {
		const cwd = project();
		const first = new Host();
		const opened = await first.call("open", { cwd, provider: "faux", model: "faux", instructions: "one" });
		const sessionId = String(opened.result?.sessionId);
		await first.call("prompt", { text: "remember the blue door" });
		await first.next((line) => line.type === "turn_ended");
		await first.call("dispose");
		await first.done;

		const second = new Host();
		assert.equal((await second.call("resume", { sessionId: "0101-0000-none", cwd })).error?.code, "session_not_found");
		const resumed = await second.call("resume", { sessionId, cwd, instructions: "two" });
		assert.equal(resumed.result?.sessionId, sessionId);
		await second.call("prompt", { text: "hello again", inputId: "p2" });
		const ended = await second.next((line) => line.type === "turn_ended");
		assert.deepEqual(ended.inputIds, ["p2"]);
		// Only what happens from here on is news: the first life's lines are not said again.
		assert.ok(!second.lines.some((line) => line.type === "said" && line.text === "remember the blue door"));
		await second.call("dispose");
		await second.done;
	});

	test("rejects an invalid step cap without opening or changing a saved session", async () => {
		const cwd = project();
		const store = bottegaStore();
		const fields = { cwd, provider: "faux", model: "faux", context: 32_000 };
		const first = new Host();
		assert.equal((await first.call("open", { ...fields, maxSteps: 0 })).error?.code, "invalid_request");
		assert.deepEqual(Workspace.sessions(store, cwd), []);
		const sessionId = String((await first.call("open", { ...fields, maxSteps: 3 })).result?.sessionId);
		await first.call("dispose");
		await first.done;

		const resumed = new Host();
		assert.equal(
			(await resumed.call("resume", { cwd, sessionId, maxSteps: 0, context: 48_000 })).error?.code,
			"invalid_request",
		);
		assert.equal(Workspace.open(store, sessionId, cwd).data.config.contextBudget, 32_000);
		assert.equal(
			(await resumed.call("resume", { cwd, sessionId, maxSteps: 3, context: 48_000 })).result?.sessionId,
			sessionId,
		);
		assert.equal(Workspace.open(store, sessionId, cwd).data.config.contextBudget, 48_000);
		await resumed.call("dispose");
		await resumed.done;
	});

	test("a session works within the context its home names, at the open and when taken up again; a host's own wins", async () => {
		const cwd = project();
		const sized = (sessionId: string) => Workspace.open(bottegaStore(), sessionId, cwd).data.config.contextBudget;
		const first = new Host();
		const before = String((await first.call("open", { cwd, provider: "faux", model: "faux" })).result?.sessionId);
		await first.call("dispose");
		await first.done;
		assert.equal(
			sized(before),
			DEFAULT_CONTEXT_BUDGET,
			"no setting: the model's whole window, the default where it is unknown",
		);
		const settings = join(String(process.env.BOTTEGA_HOME), "settings.json");
		writeFileSync(settings, JSON.stringify({ defaults: { context: 48_000 } }));
		let opened = "";
		try {
			const second = new Host();
			opened = String((await second.call("open", { cwd, provider: "faux", model: "faux" })).result?.sessionId);
			await second.call("dispose");
			await second.done;
			assert.equal(sized(opened), 48_000, "a new session takes its home's context");
			const third = new Host();
			await third.call("resume", { sessionId: before, cwd });
			await third.call("dispose");
			await third.done;
			assert.equal(sized(before), 48_000, "a session taken up again takes the context its home names now");
			const fourth = new Host();
			await fourth.call("resume", { sessionId: before, cwd, context: 32_000 });
			await fourth.call("dispose");
			await fourth.done;
			assert.equal(sized(before), 32_000, "the host's own context wins");
			const fifth = new Host();
			await fifth.call("resume", { sessionId: before, cwd });
			await fifth.call("dispose");
			await fifth.done;
			assert.equal(sized(before), 48_000, "the host gave no size this time: its home's, as it is now");
		} finally {
			rmSync(settings, { force: true });
		}
		// The home names no size any more: the session goes back on the default.
		const sixth = new Host();
		await sixth.call("resume", { sessionId: opened, cwd });
		await sixth.call("dispose");
		await sixth.done;
		assert.equal(sized(opened), DEFAULT_CONTEXT_BUDGET, "a session kept the size its home no longer names");
	});

	test("a thinking level the model cannot run is refused, at the open and when the session is taken up again", async () => {
		const cwd = project();
		const first = new Host();
		// pi's scripted model reasons, with no level past high mapped.
		assert.equal(
			(await first.call("open", { cwd, provider: "faux", model: "faux", thinking: "max" })).error?.code,
			"unsupported_thinking",
		);
		assert.equal(
			(await first.call("open", { cwd, provider: "faux", model: "faux", thinking: "loud" })).error?.code,
			"unsupported_thinking",
		);
		const opened = await first.call("open", { cwd, provider: "faux", model: "faux", thinking: "low" });
		const sessionId = String(opened.result?.sessionId);
		await first.call("dispose");
		await first.done;

		const refused = new Host();
		assert.equal(
			(await refused.call("resume", { sessionId, cwd, thinking: "max" })).error?.code,
			"unsupported_thinking",
		);
		await refused.call("dispose");
		await refused.done;
		const second = new Host();
		const resumed = await second.call("resume", { sessionId, cwd, thinking: "high" });
		assert.equal(resumed.result?.thinking, "high", "the host's level for this life");
		await second.call("dispose");
		await second.done;
		const third = new Host();
		assert.equal((await third.call("resume", { sessionId, cwd })).result?.thinking, "high", "and kept for the next");
		await third.call("dispose");
		await third.done;
	});

	test("the input ending is the host leaving: the session ends with it", async () => {
		const host = new Host();
		await host.call("open", { cwd: project(), provider: "faux", model: "faux" });
		(host as unknown as { input: PassThrough }).input.end();
		await host.done;
	});
});
