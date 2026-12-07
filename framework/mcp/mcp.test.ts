/** An MCP server as an app: its tools reached, its answers windowed, its changes arriving.
 *
 * Drives a real server on stdio — `test-server.ts`, a counter with a look,
 * an act and a resource — through the app, and asserts on the screen.
 *
 *     node --test mcp.test.ts
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { applyAction, bootstrapWorkspace } from "@bottega/core/actions.ts";
import { ctxOf, getApp, registerApps, Type } from "@bottega/core/app.ts";
import { waking } from "@bottega/core/inbox.ts";
import { imagesOf, renderWorkspace } from "@bottega/core/render.ts";
import { beginStep } from "@bottega/core/step.ts";
import { envStore } from "@bottega/core/store.ts";
import type { Workspace } from "@bottega/core/workspace.ts";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { disconnect, headersOf, isMcpSpec, type McpSpec, mcpApp } from "./index.ts";

const SERVER = new URL("./test-server.ts", import.meta.url).pathname;

const counter: McpSpec = {
	name: "counter",
	summary: "a counter on an MCP server",
	mcp: { command: "node", args: [SERVER] },
};
const noted: McpSpec = {
	...counter,
	name: "noted",
	tools: { get_note: { window: "note {id}" }, set_note: { refresh: ["note {id}"] } },
};
const prefixed: McpSpec = {
	...counter,
	name: "prefixed",
	mcp: { command: "node", args: [SERVER], env: { PREFIX: "ctr-" } },
	tools: { get_note: { window: "note {id}" } },
};
/** Two of the server's tools and no others, named by the verb though the server prefixes them. */
const few: McpSpec = {
	...prefixed,
	name: "few",
	tools: { get_note: { window: "note {id}" }, add: {} },
	offer: "listed",
};
/** The same server, whose every change is worth waking for. */
const loud: McpSpec = { ...counter, name: "loud", updates: "wake" };
registerApps(mcpApp(counter), mcpApp(noted), mcpApp(prefixed), mcpApp(few), mcpApp(loud));

const roots: string[] = [];
after(async () => {
	await disconnect("counter");
	await disconnect("noted");
	await disconnect("prefixed");
	await disconnect("few");
	await disconnect("loud");
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function workspace(app: string): Promise<Workspace> {
	const root = mkdtempSync(join(tmpdir(), "bottega-mcp-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	return bootstrapWorkspace(
		"m",
		{ provider: "faux", model: "faux", workdir, apps: [app], order: "stable" },
		{ store: envStore(root), cwd: root },
	);
}

/** Sessions in one project: separate stores, one working directory — so one connection between them. */
async function sharing(app: string, count: number): Promise<Workspace[]> {
	const project = mkdtempSync(join(tmpdir(), "bottega-mcp-"));
	roots.push(project);
	const workdir = join(project, "project");
	mkdirSync(workdir, { recursive: true });
	const sessions: Workspace[] = [];
	for (let n = 0; n < count; n += 1) {
		const root = mkdtempSync(join(tmpdir(), "bottega-mcp-"));
		roots.push(root);
		sessions.push(
			await bootstrapWorkspace(
				"m",
				{ provider: "faux", model: "faux", workdir, apps: [app], order: "stable" },
				{ store: envStore(root), cwd: root },
			),
		);
	}
	return sessions;
}

const say = async (ws: Workspace, app: string, input: string) =>
	(await applyAction(ws, { type: "toolCall", id: "t", name: "app", arguments: { app, input } })).note;

const titled = (ws: Workspace, app: string, title: string) =>
	ws.windows.find((win) => win.app === app && win.title === title);

describe("the server as an app", () => {
	test("is reached at the start, so the catalog lists its tools and the front door its instructions", async () => {
		const ws = await workspace("counter");
		const screen = renderWorkspace(ws);
		assert.match(screen, /counter · server/);
		assert.match(screen, /7 tool\(s\), resources/);
		assert.match(screen, /Count things\. Read before you write\./);
		for (const verb of [
			"get_count",
			"get_note <id>",
			"add <by>",
			"set_note <id> <text>",
			"resources",
			"resource <uri>",
			"refresh",
		]) {
			assert.ok(screen.includes(`  ${verb} —`), `catalog lists ${verb}`);
		}
	});

	test("a read-only tool is a look: its answer is a window named after the call", async () => {
		const ws = await workspace("counter");
		assert.match(await say(ws, "counter", "get_count"), /^get_count: 1 line\(s\) — w\d+$/);
		assert.equal(titled(ws, "counter", "get_count")?.lines[0], "count is 0");
		await say(ws, "counter", "get_note n1");
		assert.equal(titled(ws, "counter", "get_note id=n1")?.lines[0], "first note");
	});

	test("an act answers in a line and draws the open windows again", async () => {
		const ws = await workspace("counter");
		await say(ws, "counter", "get_count");
		assert.equal(await say(ws, "counter", "add 2"), "added 2");
		assert.equal(titled(ws, "counter", "get_count")?.lines[0], "count is 2");
	});

	test("a rule names the window, and an act names what it redraws", async () => {
		const ws = await workspace("noted");
		await say(ws, "noted", "get_note n1");
		assert.ok(titled(ws, "noted", "note n1"), "the rule's title");
		await say(ws, "noted", "get_count");
		await say(ws, "noted", "set_note n1 second thoughts");
		assert.equal(titled(ws, "noted", "note n1")?.lines[0], "second thoughts");
	});

	test("a resource is a window, and the server's word that it changed lands at the next step", async () => {
		const ws = await workspace("counter");
		assert.match(await say(ws, "counter", "resource counter://count"), /^counter:\/\/count: 1 line\(s\)/);
		const win = titled(ws, "counter", "counter://count");
		assert.ok(win);
		const before = win.lines[0];
		await say(ws, "counter", "add 1");
		// The notification arrives on the connection; give it a moment, then step.
		await new Promise((done) => setTimeout(done, 200));
		await getApp("counter").onStep?.(
			win,
			{ step: 1, text: "", thinking: "", actions: [] },
			ctxOf(ws, "agent", getApp("counter")),
		);
		assert.notEqual(win.lines[0], before);
		assert.match(win.lines[0] ?? "", /^resource says \d+$/);
	});

	test("a prefix every tool shares is left off the verbs, and a rule may name the verb", async () => {
		const ws = await workspace("prefixed");
		const screen = renderWorkspace(ws);
		assert.ok(screen.includes("  get_count —"), "the verb without its prefix");
		assert.ok(!screen.includes("ctr-get_count"), "and not with it");
		await say(ws, "prefixed", "get_note n1");
		assert.ok(titled(ws, "prefixed", "note n1"), "the rule, spelled by the verb");
		assert.equal(await say(ws, "prefixed", "add 3"), "added 3");
	});

	test("offered only what the manifest lists, when it says so, and a listed tool may have nothing said of it", async () => {
		const ws = await workspace("few");
		const screen = renderWorkspace(ws);
		assert.ok(screen.includes("  get_note "), "a listed tool with a window");
		assert.ok(screen.includes("  add "), "a listed tool with nothing said of it");
		assert.ok(!screen.includes("  get_count —"), "a tool the server has and the manifest does not list");
		assert.equal(await say(ws, "few", "add 2"), "added 2");
		assert.match(await say(ws, "few", "get_count"), /has no verb 'get_count'/);
	});

	test("describe opens what a verb takes, and a line of JSON is the arguments by name", async () => {
		const ws = await workspace("counter");
		assert.match(await say(ws, "counter", "describe set_note"), /^describe set_note — w\d+$/);
		const text = titled(ws, "counter", "describe set_note")?.lines.join("\n") ?? "";
		assert.match(text, /Write a note\./);
		assert.match(text, /id: string/);
		assert.match(text, /text: string/);
		assert.equal(await say(ws, "counter", 'set_note {"id": "n2", "text": "from json"}'), "n2 written");
		await say(ws, "counter", "get_note n2");
		assert.equal(titled(ws, "counter", "get_note id=n2")?.lines[0], "from json");
	});

	test("a tool that fails is a refusal with the server's words", async () => {
		const ws = await workspace("counter");
		assert.match(await say(ws, "counter", "get_note n9"), /no note n9/);
	});

	test("a manifest is checked for what it needs", () => {
		assert.ok(isMcpSpec(counter));
		assert.ok(isMcpSpec({ name: "x", summary: "y", mcp: { url: "https://example.com/mcp" } }));
		assert.ok(!isMcpSpec({ name: "x", summary: "y" }));
	});
});

describe("an answer with a picture in it", () => {
	test("is a window whose picture rides beside the screen, and leaves with the window", async () => {
		const ws = await workspace("counter");
		await say(ws, "counter", "chart");
		assert.deepEqual(
			imagesOf(ws).map((image) => [image.mimeType, image.data.slice(0, 8)]),
			[["image/png", "iVBORw0K"]],
		);
		assert.match(renderWorkspace(ws), /a chart of 0\n\[image image\/png — beside the screen/);
		// A look that answers in words alone takes the picture down with it.
		const win = ws.windows.find((entry) => entry.title.startsWith("chart"));
		assert.ok(win);
		ws.remove(win.id);
		assert.deepEqual(imagesOf(ws), []);
	});
});

describe("a server that goes away", () => {
	test("is reached again by the next verb, as a new server", async () => {
		const ws = await workspace("counter");
		await say(ws, "counter", "add 5");
		await say(ws, "counter", "get_count");
		const count = () => ws.windows.find((win) => win.title.startsWith("get_count"))?.lines[0];
		assert.equal(count(), "count is 5");
		await say(ws, "counter", "crash");
		await new Promise((done) => setTimeout(done, 300));
		// Not "cannot be reached" for the rest of the session: a fresh server, counting from nothing.
		await say(ws, "counter", "get_count");
		assert.equal(count(), "count is 0");
	});
});

describe("a server started here", () => {
	test("runs in the working directory and is told it is the root, one connection to a project", async () => {
		const one = await workspace("counter");
		const two = await workspace("counter");
		for (const ws of [one, two]) {
			await say(ws, "counter", "where");
			const lines = ws.windows.find((win) => win.title.startsWith("where"))?.lines ?? [];
			const workdir = realpathSync(ws.data.config.workdir);
			assert.equal(realpathSync((lines[0] ?? "").replace(/^cwd /, "")), workdir);
			assert.equal(realpathSync(fileURLToPath((lines[1] ?? "").replace(/^roots /, ""))), workdir);
		}
	});
});

describe("two sessions in one project", () => {
	test("share one server, and each is drawn again when it says a resource changed", async () => {
		const sessions = await sharing("counter", 2);
		for (const ws of sessions) await say(ws, "counter", "resource counter://count");
		// The first session acts, which draws its own windows again, and is the
		// first to step after it; the second hears of the change only from the server.
		await say(sessions[0] as Workspace, "counter", "add 4");
		await new Promise((done) => setTimeout(done, 200));
		for (const ws of sessions) {
			const win = titled(ws, "counter", "counter://count");
			assert.ok(win);
			await getApp("counter").onStep?.(
				win,
				{ step: 1, text: "", thinking: "", actions: [] },
				ctxOf(ws, "agent", getApp("counter")),
			);
		}
		for (const ws of sessions) assert.match(renderWorkspace(ws), /\nresource says 4\n/);
	});
});

describe("a resource the server says changed", () => {
	test("is drawn again before the next step's screen, saying nothing, by default", async () => {
		const [ws, other] = (await sharing("counter", 2)) as [Workspace, Workspace];
		await say(ws, "counter", "resource counter://count");
		// Changed behind the session's back: by the other session, on the same server.
		await say(other, "counter", "add 3");
		await new Promise((done) => setTimeout(done, 200));
		beginStep(ws);
		const screen = renderWorkspace(ws);
		assert.match(screen, /\nresource says 3\n/);
		assert.doesNotMatch(screen, /counter:\/\/count changed/);
		assert.deepEqual(waking(ws), []);
	});

	test("is pointed at from the turn window, and wakes the session, when the manifest says so", async () => {
		const ws = await workspace("loud");
		await say(ws, "loud", "resource counter://count");
		const win = titled(ws, "loud", "counter://count");
		assert.ok(win);
		await say(ws, "loud", "add 2");
		await new Promise((done) => setTimeout(done, 200));
		assert.match(renderWorkspace(ws), new RegExp(`\nloud: counter://count changed — ${win.id}\n`));
		assert.deepEqual(
			waking(ws).map((event) => [event.app, event.subject, event.refresh]),
			[["loud", "counter://count", [win.id]]],
		);
	});
});

describe("a remote server from before streamable HTTP", () => {
	test("answers the new transport with 405, and is reached the older way", async () => {
		const old = new McpServer({ name: "old", version: "1.0.0" });
		old.registerTool(
			"hello",
			{ description: "Say hello.", inputSchema: {}, annotations: { readOnlyHint: true } },
			async () => ({ content: [{ type: "text", text: "hello over sse" }] }),
		);
		const open = new Map<string, SSEServerTransport>();
		const server = createServer(async (request, response) => {
			const url = new URL(request.url ?? "/", "http://x");
			if (request.method === "GET" && url.pathname === "/sse") {
				const transport = new SSEServerTransport("/messages", response);
				open.set(transport.sessionId, transport);
				await old.connect(transport);
			} else if (request.method === "POST" && url.pathname === "/messages") {
				await open.get(url.searchParams.get("sessionId") ?? "")?.handlePostMessage(request, response);
			} else response.writeHead(405).end();
		});
		await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
		const { port } = server.address() as AddressInfo;
		try {
			registerApps(mcpApp({ name: "old", summary: "an older server", mcp: { url: `http://127.0.0.1:${port}/sse` } }));
			const ws = await workspace("old");
			await say(ws, "old", "hello");
			assert.deepEqual(ws.windows.find((win) => win.title.startsWith("hello"))?.lines, ["hello over sse"]);
		} finally {
			await disconnect("old");
			server.closeAllConnections();
			server.close();
		}
	});
});

describe("a remote server that takes a key", () => {
	test("is sent the person's settings as headers, and one with no setting behind it is not sent", () => {
		const templates = {
			Authorization: "Bearer {token}",
			"X-Workspace": "{workspace}",
			"X-Spaced": "hello  {note}",
		};
		assert.deepEqual(headersOf(templates, { token: "k-123" }), { Authorization: "Bearer k-123" });
		assert.deepEqual(headersOf(templates, { token: "k-123", workspace: null, note: "two  spaces" }), {
			Authorization: "Bearer k-123",
			"X-Spaced": "hello  two  spaces",
		});
		assert.deepEqual(headersOf(templates, { token: "k-123", workspace: "acme" }), {
			Authorization: "Bearer k-123",
			"X-Workspace": "acme",
		});
		assert.deepEqual(headersOf(undefined, { token: "k-123" }), {});
		assert.deepEqual(headersOf({ Value: "{value}" }, { value: "" }), {});
	});

	test("stdio mcp.env omits variables whose config setting is absent per spec §6.2", async () => {
		registerApps(
			mcpApp({
				name: "env-omitted",
				summary: "stdio server with optional env template",
				mcp: { command: "node", args: [SERVER], env: { PREFIX: "alt {prefix}" } },
				config: Type.Object({
					prefix: Type.Optional(Type.String({ title: "Prefix", description: "Optional prefix." })),
				}),
			}),
		);
		try {
			const ws = await workspace("env-omitted");
			assert.match(await say(ws, "env-omitted", "get_count"), /^get_count: 1 line\(s\)/);
		} finally {
			await disconnect("env-omitted");
		}
	});

	test("stdio mcp.env omits a template key inherited from the parent environment", async () => {
		const inherited = process.env.PREFIX;
		process.env.PREFIX = "inherited";
		registerApps(
			mcpApp({
				name: "env-inherited",
				summary: "stdio server with an inherited optional env template",
				mcp: { command: "node", args: [SERVER], env: { PREFIX: "alt {prefix}" } },
				config: Type.Object({
					prefix: Type.Optional(Type.String({ title: "Prefix", description: "Optional prefix." })),
				}),
			}),
		);
		try {
			const ws = await workspace("env-inherited");
			assert.match(await say(ws, "env-inherited", "get_count"), /^get_count: 1 line\(s\)/);
		} finally {
			if (inherited === undefined) delete process.env.PREFIX;
			else process.env.PREFIX = inherited;
			await disconnect("env-inherited");
		}
	});

	test("stdio mcp.env expands a defined setting over an inherited variable", async () => {
		const inherited = process.env.PREFIX;
		const configured = process.env.BOTTEGA_ENV_DEFINED_PREFIX;
		process.env.PREFIX = "inherited";
		process.env.BOTTEGA_ENV_DEFINED_PREFIX = "configured-";
		registerApps(
			mcpApp({
				name: "env-defined",
				summary: "stdio server with a configured env template",
				mcp: { command: "node", args: [SERVER], env: { PREFIX: "{prefix}" } },
				config: Type.Object({
					prefix: Type.String({ title: "Prefix", description: "Required prefix." }),
				}),
			}),
		);
		try {
			const ws = await workspace("env-defined");
			assert.match(await say(ws, "env-defined", "get_count"), /^configured-get_count: 1 line\(s\)/);
		} finally {
			if (inherited === undefined) delete process.env.PREFIX;
			else process.env.PREFIX = inherited;
			if (configured === undefined) delete process.env.BOTTEGA_ENV_DEFINED_PREFIX;
			else process.env.BOTTEGA_ENV_DEFINED_PREFIX = configured;
			await disconnect("env-defined");
		}
	});

	test("the key is on the wire, and a refusal is the key's to answer for — no consent page opens", async () => {
		const seen: (string | undefined)[] = [];
		const server = createServer((request, response) => {
			seen.push(request.headers.authorization);
			response.writeHead(401).end();
		});
		await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
		const { port } = server.address() as AddressInfo;
		try {
			registerApps(
				mcpApp({
					name: "keyed",
					summary: "a service behind a key",
					mcp: { url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: "Bearer {token}" } },
					config: Type.Object({ token: Type.String({ title: "Token", description: "The key.", secret: true }) }),
				}),
			);
			process.env.BOTTEGA_KEY_KEYED_TOKEN = "k-123";
			const ws = await workspace("keyed");
			const note = await say(ws, "keyed", "refresh");
			assert.equal(seen[0], "Bearer k-123");
			assert.doesNotMatch(note, /sign in|authoriz(e|ation) (page|in your browser)/i);
		} finally {
			delete process.env.BOTTEGA_KEY_KEYED_TOKEN;
			server.close();
		}
	});
});
