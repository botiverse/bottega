/** channels, end to end — with the service replaced and nothing else.
 *
 * The only thing stubbed is `run`, the one function that spawns the backend's
 * argv. Everything above it is the real thing: the real dispatcher, the real
 * `app` text door an installed app is reached through, the real Slack adapter
 * parsing real Slack JSON, the real windows, and assertions on what
 * `renderWorkspace` actually prints.
 *
 * That seam is chosen deliberately. Faking at the *app* level would test a mock;
 * faking at the *process* level tests the adapter's argv and its parsers too, so
 * a wrong query parameter or a mis-sorted history is a failing test rather than
 * something discovered against a live workspace.
 *
 *     node --test src/channels.test.ts
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { setExec } from "@bottega/channels/backend.ts";
import { applyAction, setApps, toolsFor } from "@bottega/core/actions.ts";
import { registerApps } from "@bottega/core/app.ts";
import type { Feature } from "@bottega/core/features.ts";
import { renderWorkspace } from "@bottega/core/render.ts";
import { envStore } from "@bottega/core/store.ts";
import { Workspace, type WorkspaceConfig } from "@bottega/core/workspace.ts";
import { slack } from "./index.ts";

registerApps(slack);

// The app's settings, the way a container or a CI job hands them over: the
// secret under its `BOTTEGA_KEY_` name, and the fixture's store is the environment.
process.env.BOTTEGA_KEY_SLACK_TOKEN = "xoxb-test";

/** Every call the app made, as argv — so a test can assert on the API request. */
let calls: string[][] = [];

/** What the fake service holds. Slack's own JSON, because that is what is parsed. */
const CHANNELS = {
	ok: true,
	channels: [
		{ id: "C_ENG", name: "eng", topic: { value: "deploys &amp; incidents" }, is_member: true },
		{ id: "C_GEN", name: "general", topic: { value: "" }, is_member: true },
		// Listed, and refused. Slack answers both in one call, which is the whole
		// reason the list can say so before anything is opened.
		{ id: "C_SHUT", name: "locked", topic: { value: "" }, is_member: false },
	],
};

/** Undo a `join` between tests: the directory is a module-level literal. */
function resetMembership(): void {
	for (const channel of CHANNELS.channels) channel.is_member = channel.id !== "C_SHUT";
}

const USERS = {
	ok: true,
	members: [
		{ id: "U_ALICE", name: "alice", profile: { display_name: "alice" } },
		{ id: "U_BOB", name: "bob", profile: { display_name: "", real_name: "Bob Loblaw" } },
	],
};

/** Newest first, as `conversations.history` really answers. */
let HISTORY: Record<string, any> = {};

/** What `pins.list` answers: a pinned message in #eng, none readable elsewhere (a token without `pins:read`). */
const PINS: Record<string, any> = {
	C_ENG: {
		ok: true,
		items: [
			{
				type: "message",
				created: 1756299500,
				message: { type: "message", user: "U_ALICE", text: "Deploys freeze on Fridays.", ts: "1756200000.000100" },
			},
			{ type: "file", created: 1756299600, file: { id: "F1", name: "runbook.pdf" } },
		],
	},
};

function resetService(): void {
	HISTORY = {
		C_ENG: {
			ok: true,
			messages: [
				{ type: "message", user: "U_BOB", text: "on it <@U_ALICE>", ts: "1756300000.000200" },
				{
					type: "message",
					user: "U_ALICE",
					text: "can you look at <https://ci.example.com/42|build 42>?",
					ts: "1756299000.000100",
					reply_count: 2,
				},
				{ type: "message", subtype: "channel_join", user: "U_BOB", text: "has joined", ts: "1756298000.000000" },
			],
		},
		C_GEN: { ok: true, messages: [] },
	};
}

const REPLIES = {
	ok: true,
	messages: [
		{ type: "message", user: "U_ALICE", text: "can you look at build 42?", ts: "1756299000.000100", reply_count: 2 },
		{
			type: "message",
			user: "U_BOB",
			text: "it was the cache",
			ts: "1756299100.000100",
			thread_ts: "1756299000.000100",
		},
	],
};

/** Stand in for the process: read the argv, answer the way Slack would. */
/** What each call fed curl on stdin — the header the argv deliberately lacks. */
const inputs: (string | undefined)[] = [];

function service(argv: string[], _seconds?: number, input?: string): Promise<string> {
	calls.push(argv);
	inputs.push(input);
	const url = argv[argv.length - 1] as string;
	if (url.includes("auth.test"))
		return Promise.resolve(JSON.stringify({ ok: true, team: "botiverse", user: "bottega" }));
	if (url.includes("conversations.list")) return Promise.resolve(JSON.stringify(CHANNELS));
	if (url.includes("users.list")) return Promise.resolve(JSON.stringify(USERS));
	if (url.includes("conversations.replies")) return Promise.resolve(JSON.stringify(REPLIES));
	if (url.includes("pins.list")) {
		const channel = new URL(url).searchParams.get("channel") ?? "";
		return Promise.resolve(JSON.stringify(PINS[channel] ?? { ok: false, error: "missing_scope", needed: "pins:read" }));
	}
	if (url.includes("conversations.join")) {
		const body = JSON.parse(argv[argv.indexOf("-d") + 1] as string);
		const channel = CHANNELS.channels.find((c) => c.id === body.channel);
		if (channel) channel.is_member = true;
		HISTORY[body.channel] ??= { ok: true, messages: [] };
		return Promise.resolve(JSON.stringify({ ok: true, channel: { id: body.channel } }));
	}
	if (url.includes("conversations.history")) {
		const channel = new URL(url).searchParams.get("channel") ?? "";
		const known = CHANNELS.channels.find((c) => c.id === channel);
		if (known && !known.is_member) return Promise.resolve(JSON.stringify({ ok: false, error: "not_in_channel" }));
		return Promise.resolve(JSON.stringify(HISTORY[channel] ?? { ok: false, error: "channel_not_found" }));
	}
	if (url.includes("chat.postMessage")) {
		const body = JSON.parse(argv[argv.indexOf("-d") + 1] as string);
		const known = CHANNELS.channels.find((c) => c.id === body.channel);
		if (known && !known.is_member) return Promise.resolve(JSON.stringify({ ok: false, error: "not_in_channel" }));
		const ts = `17563001${String(Object.keys(HISTORY).length).padStart(2, "0")}.000300`;
		// A posted message becomes history, so "read it back" is a real read-back.
		(HISTORY[body.channel].messages as any[]).unshift({
			type: "message",
			user: "U_ME",
			text: body.text,
			ts,
			...(body.thread_ts ? { thread_ts: body.thread_ts } : {}),
		});
		if (body.thread_ts) {
			(REPLIES.messages as any[]).push({
				type: "message",
				user: "U_ME",
				text: body.text,
				ts,
				thread_ts: body.thread_ts,
			});
			// Slack counts it on the parent as well, in both calls that return it.
			for (const set of [HISTORY[body.channel].messages as any[], REPLIES.messages as any[]]) {
				const parent = set.find((m) => m.ts === body.thread_ts);
				if (parent) parent.reply_count = (parent.reply_count ?? 0) + 1;
			}
		}
		return Promise.resolve(JSON.stringify({ ok: true, ts, channel: body.channel, message: { ts, text: body.text } }));
	}
	return Promise.resolve(JSON.stringify({ ok: false, error: "unknown_method" }));
}

const roots: string[] = [];

async function fixture(apps = ["slack"], features: Feature[] = []): Promise<{ ws: Workspace }> {
	const root = mkdtempSync(join(tmpdir(), "bottega-channels-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	const config: WorkspaceConfig = {
		provider: "faux",
		model: "faux",
		workdir,
		apps,
		order: "stable",
		features,
	};
	return { ws: Workspace.create(envStore(root), "channels", config, root) };
}

/** Dispatch exactly what the model would emit: an installed app is reached through `app`. */
async function verb(ws: Workspace, input: string): Promise<string> {
	const result = await applyAction(ws, {
		type: "toolCall",
		id: "t",
		name: "app",
		arguments: { app: "slack", input },
	});
	return result.note;
}

/**
 * Post through the verb's own tool, arguments and all. The text door is one
 * line — it re-tokenizes what it is given, so quotes and newlines inside a
 * message do not survive it — and the tests that use this are about the seam
 * *below* the app: whether the message reaches `curl` as one argument.
 */
async function post(ws: Workspace, channel: string, text: string): Promise<string> {
	const result = await applyAction(ws, {
		type: "toolCall",
		id: "t",
		name: "slack_post",
		arguments: { channel, text },
	});
	return result.note;
}

function block(screen: string, id: string): string {
	const start = screen.indexOf(`─── ${id} `);
	assert.notEqual(start, -1, `window ${id} is not on the screen:\n${screen}`);
	const next = screen.indexOf("\n─── ", start + 1);
	return screen.slice(start, next === -1 ? undefined : next);
}

/** The app's front door, whatever id it got. */
function homeOf(ws: Workspace): string {
	const win = ws.windows.find((w) => w.app === "slack" && w.primary === true);
	assert.ok(win, "no channel-list window");
	return win.id;
}

/** The window whose title is this, whatever id it got. */
function idOf(ws: Workspace, title: string): string {
	const win = ws.windows.find((w) => w.title === title);
	assert.ok(win, `no window titled '${title}' (have: ${ws.windows.map((w) => `${w.id} ${w.title}`).join(", ")})`);
	return win.id;
}

beforeEach(() => {
	calls = [];
	inputs.length = 0;
	resetService();
	resetMembership();
	setExec(service);
});

after(() => {
	setExec(null);
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("the slack app", () => {
	test("contributes no tools, and is reached through the one app action", async () => {
		const named = toolsFor(["slack"]).map((tool) => tool.name);
		assert.ok(named.includes("app"), "the app action should be offered when an installed app declares verbs");
		assert.equal(
			named.filter((name) => name.startsWith("slack")).length,
			0,
			"an installed app must not add tool schemas: it has to be installable without moving the tool set",
		);
	});

	test("`list` opens one window holding the channel directory", async () => {
		const { ws } = await fixture();
		const note = await verb(ws, "list");
		assert.match(note, /3 channel\(s\)/);
		const screen = renderWorkspace(ws);
		const home = block(screen, homeOf(ws));
		assert.match(home, /#eng — deploys & incidents/, "the topic is unescaped");
		assert.match(home, /#general/);
		assert.doesNotMatch(home, /C_ENG/, "ids are the service's business, not the screen's");
	});

	test("`open` projects a channel into a window of its own, named and de-marked", async () => {
		const { ws } = await fixture();
		await verb(ws, "open #eng");
		const screen = renderWorkspace(ws);
		const eng = block(screen, idOf(ws, "#eng"));
		// Oldest first, however the service ordered it.
		const alice = eng.indexOf("can you look at");
		const bob = eng.indexOf("on it");
		assert.ok(alice > 0 && bob > alice, `history should read oldest-first:\n${eng}`);
		assert.match(eng, /\[1\] .* alice: can you look at build 42\? \(2 replies\)/, eng);
		assert.match(eng, /\[2\] .* Bob Loblaw: on it @alice/, "ids become names, in the text too");
		assert.doesNotMatch(eng, /has joined/, "joins and leaves are not worth a token");
	});

	test("messages are dated in the workspace's time zone, the day and the hour alike", async () => {
		const { ws } = await fixture();
		ws.data.config.timeZone = "Pacific/Auckland";
		await verb(ws, "open #eng");
		const eng = block(renderWorkspace(ws), idOf(ws, "#eng"));
		// 12:50 UTC on 27 August is ten to one the next morning in Auckland.
		assert.match(eng, /── 2025-08-28 ──\n\[1\] 00:50 alice:/, eng);
		assert.doesNotMatch(eng, /2025-08-27/, "no part of the date is left in UTC");
	});

	test("what the channel pinned is drawn in its window, and a channel without readable pins still opens", async () => {
		const { ws } = await fixture();
		await verb(ws, "open #eng");
		await verb(ws, "open #general");
		const screen = renderWorkspace(ws);
		assert.match(block(screen, idOf(ws, "#eng")), /^pinned · .* alice: Deploys freeze on Fridays\.$/m);
		assert.doesNotMatch(block(screen, idOf(ws, "#eng")), /runbook/, "a pinned file is not a message");
		assert.doesNotMatch(block(screen, idOf(ws, "#general")), /pinned/);
	});

	test("the directory says which channels are already on screen", async () => {
		const { ws } = await fixture();
		await verb(ws, "list");
		await verb(ws, "open #eng");
		const home = block(renderWorkspace(ws), homeOf(ws));
		assert.match(home, new RegExp(`#eng — deploys & incidents → ${idOf(ws, "#eng")}`));
		assert.doesNotMatch(home, /#general →/);
	});

	test("opening the same channel twice refreshes one window rather than making two", async () => {
		const { ws } = await fixture();
		await verb(ws, "open #eng");
		const first = idOf(ws, "#eng");
		(HISTORY.C_ENG.messages as any[]).unshift({
			type: "message",
			user: "U_ALICE",
			text: "still broken",
			ts: "1756300500.000400",
		});
		await verb(ws, "open eng");
		assert.equal(ws.windows.filter((w) => w.title === "#eng").length, 1, "one channel, one window");
		const eng = block(renderWorkspace(ws), first);
		assert.match(eng, /still broken/, "a window is a view of the channel, not a copy of one fetch");
	});

	test("`post` sends, then reads back what the service kept", async () => {
		const { ws } = await fixture();
		await verb(ws, "open #eng");
		const note = await verb(ws, "post #eng deploy is green");
		assert.match(note, /sent to #eng/);
		const sent = calls.find((argv) => argv[argv.length - 1]?.includes("chat.postMessage"));
		assert.ok(sent, "nothing was posted");
		assert.deepEqual(JSON.parse(sent[sent.indexOf("-d") + 1] as string), {
			channel: "C_ENG",
			text: "deploy is green",
		});
		assert.match(block(renderWorkspace(ws), idOf(ws, "#eng")), /deploy is green/);
	});

	test("a message with quotes and newlines is an argument, never syntax", async () => {
		const { ws } = await fixture();
		const nasty = 'it said "$(rm -rf /)" and `date`';
		await post(ws, "#eng", nasty);
		const sent = calls.find((argv) => argv[argv.length - 1]?.includes("chat.postMessage")) as string[];
		assert.equal(JSON.parse(sent[sent.indexOf("-d") + 1] as string).text, nasty);
	});

	test("`thread` and `reply` address a message by its position on screen", async () => {
		const { ws } = await fixture();
		await verb(ws, "open #eng");
		await verb(ws, "thread #eng 1");
		const thread = block(renderWorkspace(ws), idOf(ws, "#eng thread"));
		assert.match(thread, /it was the cache/);

		await verb(ws, "reply #eng 1 fixed");
		const sent = calls.filter((argv) => argv[argv.length - 1]?.includes("chat.postMessage")).at(-1) as string[];
		const body = JSON.parse(sent[sent.indexOf("-d") + 1] as string);
		assert.equal(body.thread_ts, "1756299000.000100", "the reply hangs off the message the agent pointed at");
		assert.match(block(renderWorkspace(ws), idOf(ws, "#eng thread")), /fixed/);
		// And the channel window's reply count moved with it, rather than going on
		// showing a number that is wrong without looking wrong.
		assert.match(block(renderWorkspace(ws), idOf(ws, "#eng")), /\(3 replies\)/);
	});

	test("a full page that takes one more message moves no handle, and a reply reaches it", async () => {
		// Fifty messages, newest first as Slack answers; then one more arrives.
		const said = (n: number) => ({
			type: "message",
			user: "U_ALICE",
			text: `note ${n}`,
			ts: `${1756200000 + n}.000100`,
		});
		const handleOf = (screen: string, n: number) => screen.match(new RegExp(`\\[(\\d+)\\] [^\\n]*note ${n}\\b`))?.[1];
		HISTORY.C_ENG = { ok: true, messages: Array.from({ length: 50 }, (_, i) => said(50 - i)) };
		const { ws } = await fixture(["slack"]);
		await verb(ws, "open #eng");
		assert.equal(handleOf(block(renderWorkspace(ws), idOf(ws, "#eng")), 10), "10");
		(HISTORY.C_ENG.messages as any[]).unshift(said(51));
		await verb(ws, "open #eng");
		const screen = block(renderWorkspace(ws), idOf(ws, "#eng"));
		assert.doesNotMatch(screen, /note 1\b/, "the page did not slide");
		assert.equal(handleOf(screen, 10), "10", "a message still on the page took a new handle");
		assert.equal(handleOf(screen, 51), "51");
		assert.match(await verb(ws, "reply #eng 1 seen"), /no message \[1\] in w\d+ — it shows \[2\]\.\.\[51\]/);
		await verb(ws, "reply #eng 10 seen");
		const sent = calls.filter((argv) => argv[argv.length - 1]?.includes("chat.postMessage")).at(-1) as string[];
		const body = JSON.parse(sent[sent.indexOf("-d") + 1] as string);
		assert.equal(body.thread_ts, said(10).ts, "the reply did not reach the message its handle names");
	});

	// Every test below was written after the same failure against a real
	// workspace: a bot token lists channels it may not read, and the app found
	// that out one refused call at a time, leaving a window behind each time.

	test("a channel the token cannot read is marked before anything is opened", async () => {
		const { ws } = await fixture();
		await verb(ws, "list");
		const home = block(renderWorkspace(ws), homeOf(ws));
		assert.match(home, /#locked · not joined/);
		assert.doesNotMatch(home, /#eng[^\n]*not joined/, "a channel it can read is not marked");
	});

	test("a refused `open` leaves no window behind", async () => {
		const { ws } = await fixture();
		// After the front door exists, so the count is about the *channel* window.
		await verb(ws, "list");
		const before = ws.windows.length;
		const note = await verb(ws, "open #locked");
		assert.match(note, /not_in_channel/);
		assert.match(note, /join it first/, "the error has to say what to do next");
		assert.equal(
			ws.windows.length,
			before,
			"a window opened for a channel that refused to be read is paid for every turn",
		);
		assert.doesNotMatch(renderWorkspace(ws), /not read yet/);
	});

	test("`join` makes it readable, and the list says so without being asked again", async () => {
		const { ws } = await fixture();
		await verb(ws, "list");
		const note = await verb(ws, "join #locked");
		assert.match(note, /joined #locked/);
		assert.doesNotMatch(block(renderWorkspace(ws), homeOf(ws)), /not joined/);
		assert.match(await verb(ws, "open #locked"), /#locked: 0 message\(s\)/);
	});

	test("pointing at [n] in a channel that is not open says to open it", async () => {
		const { ws } = await fixture();
		const note = await verb(ws, "thread #eng 1");
		assert.match(note, /#eng is not open/, note);
		assert.equal(ws.windows.filter((w) => w.title.startsWith("#eng")).length, 0);
	});

	test("a refused send is an error, never reported as sent", async () => {
		const { ws } = await fixture();
		await verb(ws, "list");
		const note = await verb(ws, "post #locked hello");
		assert.match(note, /not_in_channel/, note);
		assert.doesNotMatch(note, /sent to/, "believing it has spoken is the worst state this app can leave the agent in");
	});

	test("a bad verb is refused by core, before the app is asked", async () => {
		const { ws } = await fixture();
		const note = await verb(ws, "yell #eng hello");
		assert.match(note, /no verb 'yell'/);
		assert.equal(calls.length, 0, "a verb the app does not have should not reach the service");
	});

	test("a refused verb is an error in the app's own window, not a lost turn", async () => {
		const { ws } = await fixture();
		await verb(ws, "list");
		const note = await verb(ws, "open #nope");
		assert.match(note, /no channel '#nope' \(have: #eng, #general, #locked\)/);
		assert.match(block(renderWorkspace(ws), homeOf(ws)), /\[error\] .*no channel '#nope'/);
	});

	test("the service refusing is reported in the service's own words", async () => {
		const { ws } = await fixture();
		setExec(async () => JSON.stringify({ ok: false, error: "invalid_auth" }));
		const note = await verb(ws, "list");
		assert.match(note, /invalid_auth/);
	});

	test("a missing token is caught before anything is spawned", async () => {
		const saved = process.env.BOTTEGA_KEY_SLACK_TOKEN;
		delete process.env.BOTTEGA_KEY_SLACK_TOKEN;
		try {
			// The runtime's door: an app without what it needs is not enabled at all,
			// and the refusal names the setting rather than "no token".
			const { ws } = await fixture([]);
			await assert.rejects(setApps(ws, ["slack"]), /slack needs token — set it up first/);
			assert.equal(ws.data.config.apps.length, 0, "a refused app is not enabled");
			// And a session that already had it, from before the token went away,
			// still spawns nothing for a call it cannot authorize.
			const { ws: stale } = await fixture();
			const note = await verb(stale, "list");
			assert.match(note, /no token — set the bot token in Settings/);
			assert.equal(calls.length, 0, "no call should be made without credentials");
		} finally {
			process.env.BOTTEGA_KEY_SLACK_TOKEN = saved;
		}
	});

	test("a verb still lands on the front door when four channel windows are open", async () => {
		const { ws } = await fixture();
		await verb(ws, "open #eng");
		await verb(ws, "open #general");
		// The focused window is a channel, not the list; a bare `list` must still work.
		const note = await verb(ws, "list");
		assert.match(note, /3 channel\(s\)/, note);
	});
});

/** The half the stub cannot reach: the argv, the spawn, and `curl` itself.
 *
 * Everything above runs the adapter's *intent* — it asserts on the argv the
 * adapter builds and hands back the JSON Slack would have sent. What it cannot
 * say is whether `curl` accepts that argv, whether a query string survives a
 * shell-less exec, or whether the `-d` payload arrives as a body. Those are
 * exactly where the bugs in a thing like this live, and none of them need a
 * token: they need a socket that answers in Slack's dialect.
 *
 * So this runs the real `spawnExec`, the real `curl`, over a real HTTP request,
 * against a local stand-in. What is left untested afterwards is one thing only,
 * and it is the one thing that cannot be faked: whether Slack agrees.
 */
describe("the slack app, over a real process and a real socket", () => {
	let server: import("node:http").Server;
	let base = "";
	/** What the stand-in was actually asked, as the wire saw it. */
	let seen: { method: string; url: string; auth: string; body: string }[] = [];

	before(async () => {
		const { createServer } = await import("node:http");
		server = createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on("data", (chunk: Buffer) => chunks.push(chunk));
			req.on("end", () => {
				const body = Buffer.concat(chunks).toString();
				const url = req.url ?? "";
				seen.push({ method: req.method ?? "", url, auth: String(req.headers.authorization ?? ""), body });
				const answer = (json: unknown) => {
					res.writeHead(200, { "content-type": "application/json" });
					res.end(JSON.stringify(json));
				};
				if (url.startsWith("/conversations.list")) return answer(CHANNELS);
				if (url.startsWith("/users.list")) return answer(USERS);
				if (url.startsWith("/conversations.history")) {
					const channel = new URLSearchParams(url.slice(url.indexOf("?") + 1)).get("channel") ?? "";
					return answer(HISTORY[channel] ?? { ok: false, error: "channel_not_found" });
				}
				if (url.startsWith("/chat.postMessage")) {
					const sent = JSON.parse(body);
					(HISTORY[sent.channel].messages as any[]).unshift({
						type: "message",
						user: "U_ALICE",
						text: sent.text,
						ts: "1756400000.000900",
					});
					return answer({ ok: true, ts: "1756400000.000900", channel: sent.channel });
				}
				answer({ ok: false, error: "unknown_method" });
			});
		});
		await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
		const port = (server.address() as { port: number }).port;
		base = `http://127.0.0.1:${port}`;
		// The setting under its environment name, as `resolveConfig` reads it.
		process.env.BOTTEGA_SLACK_BASE_URL = base;
	});

	after(async () => {
		delete process.env.BOTTEGA_SLACK_BASE_URL;
		await new Promise<void>((done) => server.close(() => done()));
	});

	beforeEach(() => {
		seen = [];
		resetService();
		// The point of this suite: no stub. The real spawn, the real curl.
		setExec(null);
	});

	test("a channel is fetched by spawning curl, and arrives as a window", async () => {
		const { ws } = await fixture();
		const note = await verb(ws, "open #eng");
		assert.match(note, /#eng: 2 message\(s\)/, note);
		assert.match(block(renderWorkspace(ws), idOf(ws, "#eng")), /Bob Loblaw: on it @alice/);

		const asked = seen.find((call) => call.url.startsWith("/conversations.history"));
		assert.ok(asked, `no history request reached the server: ${seen.map((c) => c.url).join(", ")}`);
		// The query survived being spawned without a shell.
		const query = new URLSearchParams(asked.url.slice(asked.url.indexOf("?") + 1));
		assert.equal(query.get("channel"), "C_ENG");
		// One over the page, so the app can tell whether anything is behind it.
		assert.equal(query.get("limit"), "51");
		assert.equal(asked.method, "GET");
		assert.equal(asked.auth, "Bearer xoxb-test", "the token reaches the wire as a header, not a query parameter");
	});

	test("a posted message arrives as a JSON body, intact, however it is punctuated", async () => {
		const { ws } = await fixture();
		const nasty = 'shipped "build 42" — `date`; $(whoami) & <@U_ALICE>\nsecond line';
		await post(ws, "#eng", nasty);
		const sent = seen.find((call) => call.url.startsWith("/chat.postMessage"));
		assert.ok(sent, "nothing reached chat.postMessage");
		assert.equal(sent.method, "POST");
		assert.deepEqual(JSON.parse(sent.body), { channel: "C_ENG", text: nasty });
		// And the read-back put it on the screen.
		assert.match(block(renderWorkspace(ws), idOf(ws, "#eng")), /shipped "build 42"/);
	});

	test("a dead endpoint is reported as a transport failure, not as a parse failure", async () => {
		const { ws } = await fixture();
		const saved = process.env.BOTTEGA_SLACK_BASE_URL;
		// Nothing listens here. `curl` exits non-zero for it in the ordinary case
		// and 0 with an empty body behind some proxies, and the agent must be told
		// the same thing either way: the service did not answer.
		process.env.BOTTEGA_SLACK_BASE_URL = "http://127.0.0.1:1/api";
		try {
			const note = await verb(ws, "list");
			assert.match(note, /no answer|connect|refused/i, note);
			assert.doesNotMatch(note, /not JSON/, "a socket that did not answer is not a parsing problem");
		} finally {
			process.env.BOTTEGA_SLACK_BASE_URL = saved;
		}
	});
});

/**
 * The settings, as a runtime with a settings page uses them: the schema says
 * what to ask for, and `verify` says whether what was typed works — in Slack's
 * words, before it is kept.
 */
describe("the slack app's settings", () => {
	test("declares the token as a secret and the API base with its default", () => {
		const schema = slack.config as unknown as {
			properties: Record<string, Record<string, unknown>>;
			required?: string[];
		};
		assert.equal(schema.properties.token?.secret, true);
		assert.deepEqual(schema.required, ["token"]);
		assert.equal(schema.properties.baseUrl?.default, "https://slack.com/api");
	});

	test("the token reaches the wire from the settings, and nowhere on the command line", async () => {
		const { ws } = await fixture();
		await verb(ws, "list");
		const asked = calls.find((argv) => argv[argv.length - 1]?.includes("conversations.list")) as string[];
		assert.equal(inputs[calls.indexOf(asked)], "Authorization: Bearer xoxb-test");
		assert.ok(!asked.some((arg) => arg.includes("xoxb-")), asked.join(" "));
	});

	test("`verify` says whose the token is, in Slack's own answer", async () => {
		assert.ok(slack.verify, "the app has no way to try its settings");
		assert.equal(await slack.verify({ token: "xoxb-candidate" }), "team botiverse as bottega");
		const asked = calls.find((argv) => argv[argv.length - 1]?.includes("auth.test")) as string[];
		assert.ok(asked, "verify did not ask auth.test");
		assert.equal(
			inputs[calls.indexOf(asked)],
			"Authorization: Bearer xoxb-candidate",
			"it tries the candidate, not the store",
		);
		assert.match(
			asked[asked.length - 1] ?? "",
			/^https:\/\/slack\.com\/api\/auth\.test$/,
			"the default base, unfilled",
		);
	});

	test("`verify` reports a refusal with Slack's error word, and where the token goes", async () => {
		const verify = slack.verify;
		assert.ok(verify);
		setExec(async () => JSON.stringify({ ok: false, error: "invalid_auth" }));
		await assert.rejects(async () => verify({ token: "xoxb-bad" }), /invalid_auth.*Settings › Apps › Slack/);
		setExec(async () => JSON.stringify({ ok: false, error: "account_inactive" }));
		await assert.rejects(async () => verify({ token: "xoxb-old" }), /account_inactive/);
	});
});
