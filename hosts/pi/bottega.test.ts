/** The extension against a stand-in for pi.
 *
 * The whole trick is one handler: before every model call, `context` throws
 * pi's transcript away and returns exactly one user message, the screen. This
 * drives the extension with a fake `ExtensionAPI` that records what it
 * registers and lets the test fire the events pi would, and asserts that the
 * trick is still the trick — and that every tool the world offers is
 * registered under its own name, so the cast on `parameters` cannot drift
 * without a test noticing.
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_APPS, installStandardApps } from "@bottega/apps/index.ts";
import { toolsFor } from "@bottega/core/actions.ts";
import { overheadTokens } from "@bottega/core/prompt.ts";
import { estimateTokens, STALL_STOP } from "@bottega/core/render.ts";
import { counted } from "@bottega/core/tokens.ts";
import { familyRatios } from "@bottega/host/tokens.ts";
import extension from "./bottega.ts";

installStandardApps();

process.env.PI_BOTTEGA_HOME = mkdtempSync(join(tmpdir(), "bottega-home-"));

type Handler = (event: Record<string, unknown>, ctx: unknown) => Promise<unknown> | unknown;

interface FakeTool {
	name: string;
	execute(id: string, params: Record<string, unknown>): Promise<{ content: { type: string; text: string }[] }>;
}
type Command = { handler: (args: string, ctx: unknown) => Promise<void> };

/** What pi would hand the extension, reduced to what the extension touches. */
function fakePi() {
	const handlers = new Map<string, Handler>();
	const registered: FakeTool[] = [];
	const commands = new Map<string, Command>();
	const active: string[][] = [];
	const messages: unknown[] = [];
	const userMessages: string[] = [];
	const pi = {
		on(event: string, handler: Handler) {
			handlers.set(event, handler);
		},
		registerTool(tool: FakeTool) {
			registered.push(tool);
		},
		setActiveTools(names: string[]) {
			active.push(names);
		},
		registerCommand(name: string, command: Command) {
			commands.set(name, command);
		},
		sendMessage(message: unknown) {
			messages.push(message);
		},
		sendUserMessage(content: string) {
			userMessages.push(content);
		},
	};
	const tools = registered;
	return {
		pi,
		handlers,
		tools,
		get names() {
			return registered.map((tool) => tool.name);
		},
		commands,
		active,
		messages,
		userMessages,
	};
}

function fakeCtx(cwd: string, hasUI = false) {
	const status: string[] = [];
	const notices: string[] = [];
	return {
		cwd,
		hasUI,
		mode: hasUI ? "tui" : "print",
		model: undefined,
		sessionManager: { getSessionId: () => "test-session" },
		ui: {
			setStatus: (_key: string, text: string) => {
				status.push(text);
			},
			notify(text: string) {
				notices.push(text);
			},
		},
		waitForIdle: async () => {},
		/** How many times the extension asked pi to end the run. `this`, because tests spread the ctx. */
		aborted: 0,
		abort() {
			this.aborted += 1;
		},
		status,
		notices,
	};
}

/** The screen as the model reads it, whether it went as one string or as cut blocks. */
type Content = string | { type: string; text: string; cacheControl?: true }[];
function textOf(content: Content | undefined): string {
	if (content === undefined) return "";
	return typeof content === "string" ? content : content.map((block) => block.text).join("");
}

test("every tool of the world is registered, and pi is told to use only those", () => {
	const fake = fakePi();
	extension(fake.pi as never);
	const expected = toolsFor(DEFAULT_APPS).map((tool) => tool.name);
	assert.deepEqual(fake.names, expected);
	assert.ok(fake.handlers.has("context"));
	assert.ok(fake.handlers.has("before_agent_start"));
	assert.ok(fake.handlers.has("turn_end"));
	assert.ok(fake.handlers.has("session_before_compact"));
});

test("before a model call the context is exactly one user message: the screen", async () => {
	const fake = fakePi();
	extension(fake.pi as never);
	const cwd = mkdtempSync(join(tmpdir(), "bottega-work-"));
	const ctx = fakeCtx(cwd);

	await fake.handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx);
	assert.deepEqual(
		fake.active.at(-1),
		toolsFor(DEFAULT_APPS).map((tool) => tool.name),
	);

	const started = (await fake.handlers.get("before_agent_start")?.(
		{
			type: "before_agent_start",
			messageType: "user",
			prompt: "find out why the build is slow",
			systemPrompt: "pi's own",
		},
		ctx,
	)) as { systemPrompt: string };
	assert.match(started.systemPrompt, /no conversation history/);

	const result = (await fake.handlers.get("context")?.(
		{ type: "context", messages: [{ role: "user" }, { role: "assistant" }] },
		ctx,
	)) as {
		messages: { role: string; content: Content }[];
	};
	assert.equal(result.messages.length, 1);
	assert.equal(result.messages[0]?.role, "user");
	// The screen carries the person's words, in the chat window, and nothing of
	// pi's transcript.
	const shown = textOf(result.messages[0]?.content);
	assert.match(shown, /find out why the build is slow/);
	assert.match(shown, /w1 chat/);
	assert.doesNotMatch(shown, /assistant/);

	// Compaction is refused: nothing accumulates, so there is nothing to compact.
	const compact = (await fake.handlers.get("session_before_compact")?.({ type: "session_before_compact" }, ctx)) as {
		cancel: boolean;
	};
	assert.equal(compact.cancel, true);
});

test("a run pi starts for a message of its own is not the person speaking", async () => {
	const fake = fakePi();
	extension(fake.pi as never);
	const ctx = fakeCtx(mkdtempSync(join(tmpdir(), "bottega-work-")));
	await fake.handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx);

	// What `pi.sendMessage(…, { triggerTurn: true })` starts while idle: no prompt.
	const started = (await fake.handlers.get("before_agent_start")?.(
		{
			type: "before_agent_start",
			messageType: "custom",
			message: { role: "custom", customType: "reminder", content: "check the build", display: true },
			systemPrompt: "pi's own",
		},
		ctx,
	)) as { systemPrompt: string };
	assert.match(started.systemPrompt, /no conversation history/);

	const result = (await fake.handlers.get("context")?.({ type: "context", messages: [] }, ctx)) as {
		messages: { role: string; content: Content }[];
	};
	assert.doesNotMatch(textOf(result.messages[0]?.content), /check the build/);
});

/** One tool call, the way pi would make it, and the note it came back with. */
/** The calls made since the last turn ended, so the turn's message can carry them as pi's does. */
let made: { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> }[] = [];

async function call(fake: ReturnType<typeof fakePi>, name: string, params: Record<string, unknown>): Promise<string> {
	const tool = fake.tools.find((candidate) => candidate.name === name);
	assert.ok(tool, `pi has no tool '${name}'`);
	const id = `${name}-${Date.now()}`;
	made.push({ type: "toolCall", id, name, arguments: params });
	const result = await tool.execute(id, params);
	return result.content[0]?.text ?? "";
}

/** The screen the next call would carry, as pi is handed it. */
async function content(fake: ReturnType<typeof fakePi>, ctx: unknown): Promise<Content | undefined> {
	const result = (await fake.handlers.get("context")?.({ type: "context", messages: [] }, ctx)) as {
		messages: { content: Content }[];
	};
	return result.messages[0]?.content;
}

/** The screen the next call would carry, as the model reads it. */
async function screen(fake: ReturnType<typeof fakePi>, ctx: unknown): Promise<string> {
	return textOf(await content(fake, ctx));
}

/** The turn ends: the model's message carries the calls it made, as pi's does. With none, pi would end the run here. */
async function yields(fake: ReturnType<typeof fakePi>, ctx: unknown): Promise<void> {
	const content = [{ type: "text", text: "" }, ...made];
	made = [];
	await fake.handlers.get("turn_end")?.({ type: "turn_end", message: { role: "assistant", content } }, ctx);
}

/** The summary the extension leaves for a bench when a run ends. */
async function result(fake: ReturnType<typeof fakePi>, ctx: unknown): Promise<{ outcome: string; steps: number }> {
	const file = join(mkdtempSync(join(tmpdir(), "bottega-result-")), "result.json");
	process.env.BOTTEGA_RESULT_FILE = file;
	try {
		await fake.handlers.get("agent_end")?.({ type: "agent_end", messages: [] }, ctx);
	} finally {
		delete process.env.BOTTEGA_RESULT_FILE;
	}
	return JSON.parse(readFileSync(file, "utf8"));
}

test("every standard app works under pi: the agent through its tools, the person through /act", async () => {
	const fake = fakePi();
	extension(fake.pi as never);
	const cwd = mkdtempSync(join(tmpdir(), "bottega-work-"));
	writeFileSync(join(cwd, "main.py"), "print(1)\n");
	const ctx = fakeCtx(cwd, true);

	await fake.handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx);
	await fake.handlers.get("before_agent_start")?.(
		{ type: "before_agent_start", messageType: "user", prompt: "ship 0.2", systemPrompt: "pi's own" },
		ctx,
	);
	let shown = await screen(fake, ctx);
	assert.match(shown, /user: ship 0\.2/);
	assert.match(shown, /board/, "the board is on: it is local, and the agent alone can keep it");

	// The agent, app by app. Each note is what pi would show as the tool's result.
	assert.match(await call(fake, "ls", { path: "." }), /main\.py|1 entr/);
	assert.match(await call(fake, "read", { path: "main.py" }), /main\.py/);
	assert.match(await call(fake, "write", { path: "hello.txt", content: "hi\n" }), /hello\.txt/);
	assert.equal(readFileSync(join(cwd, "hello.txt"), "utf8"), "hi\n", "the editor writes the real file");
	assert.match(await call(fake, "sh", { command: "echo from-the-terminal" }), /from-the-terminal|exit|\$/);
	assert.match(await call(fake, "notes_add", { text: "the build is slow because of the tests" }), /n1|note/);
	assert.match(await call(fake, "tasks_add", { text: "write the changelog", acceptance: "it lists every PR" }), /t1/);
	assert.match(await call(fake, "board_add", { text: "tag the release", acceptance: "the tag exists" }), /b1 added/);
	assert.match(await call(fake, "chat_post", { text: "on it" }), /posted|sent|said/i);
	assert.equal(fake.messages.length, 1, "what the agent posts is shown to the person as a message of its own");

	await fake.handlers.get("turn_end")?.(
		{ type: "turn_end", message: { role: "assistant", content: [{ type: "text", text: "" }] } },
		ctx,
	);
	shown = await screen(fake, ctx);
	// Every app's window is on the screen with what the agent did in it.
	assert.match(shown, /hello\.txt/, "files");
	assert.match(shown, /print\(1\)/, "editor");
	assert.match(shown, /from-the-terminal/, "terminal");
	assert.match(shown, /the build is slow/, "notes");
	assert.match(shown, /write the changelog/, "tasks");
	assert.match(shown, /tag the release/, "board");
	assert.match(shown, /agent \(you\): on it/, "chat");
	assert.match(shown, /\[agent \(you\)\] write\(/, "the journal says whose each action was");

	// The person, through the same door: the board changes, the journal says
	// so as theirs, and a turn is started for the agent to look.
	const act = fake.commands.get("act");
	assert.ok(act, "the person has /act");
	await act.handler('board add acceptance="it is on the blog" write the announcement', ctx);
	assert.match(ctx.notices.at(-1) ?? "", /b2 added/);
	assert.equal(fake.userMessages.length, 1, "a person's act wakes the agent");
	// The turn it starts is not the person speaking: nothing lands in the chat.
	await fake.handlers.get("before_agent_start")?.(
		{ type: "before_agent_start", messageType: "user", prompt: fake.userMessages[0], systemPrompt: "pi's own" },
		ctx,
	);
	shown = await screen(fake, ctx);
	assert.match(shown, /write the announcement/);
	assert.match(shown, /\[user\] app\(app=board/, "the journal marks the person's action as theirs");
	assert.doesNotMatch(shown, /user: \(user · board/, "the act is not a message");

	// A refused act is a line in the board's own window, told to the person
	// too, and still a change the agent is woken to see.
	await act.handler("board set b9 done", ctx);
	assert.match(ctx.notices.at(-1) ?? "", /no item 'b9'/);
	assert.equal(fake.userMessages.length, 2);
	// The wrong shape is told what the right one is, and wakes nobody.
	await act.handler("board", ctx);
	assert.match(ctx.notices.at(-1) ?? "", /usage/);
	assert.equal(fake.userMessages.length, 2);
});

test("Slack is on exactly when the environment has a token for it, and nothing is configured", async () => {
	const saved = process.env.BOTTEGA_KEY_SLACK_TOKEN;
	delete process.env.BOTTEGA_KEY_SLACK_TOKEN;
	try {
		const without = fakePi();
		extension(without.pi as never);
		const cwd = mkdtempSync(join(tmpdir(), "bottega-work-"));
		const ctx = { ...fakeCtx(cwd), sessionManager: { getSessionId: () => "no-token" } };
		await without.handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx);
		const plain = (await without.handlers.get("before_agent_start")?.(
			{ type: "before_agent_start", messageType: "user", prompt: "go", systemPrompt: "" },
			ctx,
		)) as { systemPrompt: string };
		assert.doesNotMatch(plain.systemPrompt, /slack/);
		assert.doesNotMatch(await screen(without, ctx), /slack/);

		// The app's own setting, as its schema spells it in an environment.
		process.env.BOTTEGA_KEY_SLACK_TOKEN = "xoxb-test";
		const withToken = fakePi();
		extension(withToken.pi as never);
		const ctx2 = { ...fakeCtx(cwd), sessionManager: { getSessionId: () => "with-token" } };
		await withToken.handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx2);
		const slack = (await withToken.handlers.get("before_agent_start")?.(
			{ type: "before_agent_start", messageType: "user", prompt: "go", systemPrompt: "" },
			ctx2,
		)) as { systemPrompt: string };
		// Installed, not standard: reached through the text door, listed on the
		// screen, and absent from the prompt so the cached prefix does not move.
		assert.doesNotMatch(slack.systemPrompt, /slack/);
		assert.ok(
			withToken.tools.some((tool) => tool.name === "app"),
			"no text door for the installed app",
		);
		assert.ok(!withToken.tools.some((tool) => tool.name.startsWith("slack_")), "an installed app's verbs became tools");
		assert.match(await screen(withToken, ctx2), /─── apps · 1 installed[\s\S]*slack — /);
	} finally {
		if (saved === undefined) delete process.env.BOTTEGA_KEY_SLACK_TOKEN;
		else process.env.BOTTEGA_KEY_SLACK_TOKEN = saved;
	}
});

test("a bench names the apps, and gets exactly those", async () => {
	process.env.BOTTEGA_APPS = "chat,files,editor";
	try {
		const fake = fakePi();
		extension(fake.pi as never);
		const cwd = mkdtempSync(join(tmpdir(), "bottega-work-"));
		const ctx = { ...fakeCtx(cwd), sessionManager: { getSessionId: () => "bench" } };
		await fake.handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx);
		await fake.handlers.get("before_agent_start")?.(
			{ type: "before_agent_start", messageType: "user", prompt: "go", systemPrompt: "" },
			ctx,
		);
		const shown = await screen(fake, ctx);
		assert.match(shown, /w1 chat/);
		assert.doesNotMatch(shown, /board|notes|journal/);
	} finally {
		delete process.env.BOTTEGA_APPS;
	}
});

test("the screen goes out cut at core's cache marks, so the settled prefix can be cached", async () => {
	const fake = fakePi();
	extension(fake.pi as never);
	const cwd = mkdtempSync(join(tmpdir(), "bottega-work-"));
	const ctx = { ...fakeCtx(cwd), sessionManager: { getSessionId: () => "cache" } };
	await fake.handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx);
	// A long task, painted first and never changed again.
	const task = Array.from({ length: 200 }, (_, i) => `line ${i}: the build is slow and here is why, at length`).join(
		"\n",
	);
	await fake.handlers.get("before_agent_start")?.(
		{ type: "before_agent_start", messageType: "user", prompt: task, systemPrompt: "" },
		ctx,
	);
	// Even the first screen is cut where its tail begins, so the next one can
	// read what this one writes.
	const first = await content(fake, ctx);
	assert.ok(Array.isArray(first), "the screen went as one block, so no breakpoint can land inside it");
	assert.equal(first[0]?.cacheControl, true, "the settled part carries the breakpoint");
	assert.equal(first.at(-1)?.cacheControl, undefined, "the volatile tail carries none");
	await call(fake, "ls", { path: "." });
	await yields(fake, ctx);
	// The second reads where the first wrote and writes at its own tail: text
	// blocks, the settled ones flagged, and the same bytes end to end.
	const second = await content(fake, ctx);
	assert.ok(Array.isArray(second));
	assert.ok(second.length >= 2);
	assert.ok(
		second.every((block) => block.type === "text"),
		"every block is text",
	);
	assert.equal(second[0]?.cacheControl, true, "the settled prefix carries the breakpoint");
	assert.equal(second.at(-1)?.cacheControl, undefined, "the volatile tail carries none");
	assert.match(textOf(second), /line 199: the build is slow/);
});

test("a run that spoke is done, and one that never did is idle — the world's words, not pi's", async () => {
	const fake = fakePi();
	extension(fake.pi as never);
	const cwd = mkdtempSync(join(tmpdir(), "bottega-work-"));
	const ctx = { ...fakeCtx(cwd), sessionManager: { getSessionId: () => "settled" } };
	await fake.handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx);
	await fake.handlers.get("before_agent_start")?.(
		{ type: "before_agent_start", messageType: "user", prompt: "go", systemPrompt: "" },
		ctx,
	);
	await screen(fake, ctx);
	await call(fake, "ls", { path: "." });
	await yields(fake, ctx);
	assert.equal((await result(fake, ctx)).outcome, "idle");

	await fake.handlers.get("before_agent_start")?.(
		{ type: "before_agent_start", messageType: "user", prompt: "say something", systemPrompt: "" },
		ctx,
	);
	await screen(fake, ctx);
	await call(fake, "chat_post", { text: "there is nothing here" });
	await yields(fake, ctx);
	const done = await result(fake, ctx);
	assert.equal(done.outcome, "done");
	assert.equal(done.steps, 2);
	assert.equal(ctx.aborted, 0, "a run that yields is pi's to end");
});

test("with no result file asked for, the run's end reads none of the frames", async () => {
	const fake = fakePi();
	extension(fake.pi as never);
	const cwd = mkdtempSync(join(tmpdir(), "bottega-work-"));
	const ctx = { ...fakeCtx(cwd), sessionManager: { getSessionId: () => "unsummed" } };
	await fake.handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx);
	await fake.handlers.get("before_agent_start")?.(
		{ type: "before_agent_start", messageType: "user", prompt: "go", systemPrompt: "" },
		ctx,
	);
	await screen(fake, ctx);
	await call(fake, "ls", { path: "." });
	await yields(fake, ctx);
	// A frame no reader could parse stands for one too long to read.
	const home = process.env.PI_BOTTEGA_HOME as string;
	const dir = readdirSync(home, { recursive: true }).find((path) => String(path).endsWith("pi-unsummed"));
	const frames = join(home, String(dir), "frames.jsonl");
	assert.ok(existsSync(frames), "the session recorded its step");
	writeFileSync(frames, "{ not a frame\n");
	await fake.handlers.get("agent_end")?.({ type: "agent_end", messages: [] }, ctx);
	await assert.rejects(result(fake, ctx), SyntaxError, "a summary asked for still reads them");
});

test("an agent repeating one call with one result is stopped, the way bottega stops it", async () => {
	const fake = fakePi();
	extension(fake.pi as never);
	const cwd = mkdtempSync(join(tmpdir(), "bottega-work-"));
	const ctx = { ...fakeCtx(cwd), sessionManager: { getSessionId: () => "circling" } };
	await fake.handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx);
	await fake.handlers.get("before_agent_start")?.(
		{ type: "before_agent_start", messageType: "user", prompt: "go", systemPrompt: "" },
		ctx,
	);
	for (let step = 1; step <= STALL_STOP; step += 1) {
		await screen(fake, ctx);
		await call(fake, "ls", { path: "." });
		await fake.handlers.get("turn_end")?.(
			{
				type: "turn_end",
				message: { role: "assistant", content: [{ type: "toolCall", id: `ls-${step}`, name: "ls", arguments: {} }] },
			},
			ctx,
		);
		assert.equal(ctx.aborted, step < STALL_STOP ? 0 : 1, `after ${step} identical calls`);
	}
	assert.match(ctx.notices.at(-1) ?? "", /looping: ls\(/);
	const stopped = await result(fake, ctx);
	assert.match(stopped.outcome, new RegExp(`^looping: ls\\(.*×${STALL_STOP}$`));
	assert.equal(stopped.steps, STALL_STOP);
});

test("the screen is the context in the tokens pi's model counts, and each turn's count resizes it", async () => {
	const fake = fakePi();
	extension(fake.pi as never);
	const model = {
		provider: "openrouter",
		id: "anthropic/claude-haiku-5.5",
		contextWindow: 1_000_000,
		maxTokens: 32_000,
	};
	const ctx = {
		...fakeCtx(mkdtempSync(join(tmpdir(), "bottega-work-"))),
		model,
		sessionManager: { getSessionId: () => "counting" },
	};
	const budget = () => Number(/screen \d+\/(\d+)/.exec(ctx.status.at(-1) ?? "")?.[1]);
	process.env.BOTTEGA_CONTEXT = "32000";
	try {
		await fake.handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx);
		const overhead = overheadTokens(DEFAULT_APPS, null, ["fresh-screen"]);
		const claude = familyRatios("openrouter/anthropic/claude-haiku-5.5");
		const first = budget();
		assert.ok(Math.abs(counted(claude, overhead, first) - 32_000) <= 2, `a 32k context bought a ${first}-token screen`);

		// The provider counts twice what the estimate does, and says so in the turn's usage.
		await fake.handlers.get("before_agent_start")?.(
			{ type: "before_agent_start", messageType: "user", prompt: "go", systemPrompt: "pi's own" },
			ctx,
		);
		const sent = textOf(await content(fake, ctx));
		const twice = 2 * (overhead + estimateTokens(sent));
		const usage = { input: twice, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: twice, cost: { total: 0 } };
		await fake.handlers.get("turn_end")?.(
			{ type: "turn_end", message: { role: "assistant", content: [{ type: "text", text: "" }], usage } },
			ctx,
		);
		assert.ok(budget() < first * 0.9, `counted at twice the estimate, the screen went from ${first} to ${budget()}`);
	} finally {
		delete process.env.BOTTEGA_CONTEXT;
	}
});
