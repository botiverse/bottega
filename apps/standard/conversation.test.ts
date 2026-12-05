/** The conversation store: append-only, and the window is a view of it.
 *
 * These are the properties the move was made for, so they are the ones that have
 * to keep holding: a message costs one line and rewrites nothing, a session that
 * predates the log does not lose what was said, and a read never writes.
 *
 *     node --test conversation.test.ts
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { AGENT } from "@bottega/app-chat/index.ts";
import { append, conversation } from "@bottega/app-chat/log.ts";
import { pinRoom } from "@bottega/core/app.ts";
import { estimateTokens, renderWindow, renderWorkspace } from "@bottega/core/render.ts";
import { personSays } from "@bottega/core/roles.ts";
import { Workspace } from "@bottega/core/workspace.ts";
import { act, block, fixture, windowOf } from "./testing.ts";

const APPS = ["chat", "journal"];

const logOf = (ws: Workspace) => join(ws.root, "conversation.jsonl");

describe("the conversation store", () => {
	test("a message costs one appended line and rewrites nothing before it", async () => {
		const { ws } = await fixture({ apps: APPS });
		personSays(ws, "first", 1);
		const afterOne = readFileSync(logOf(ws), "utf8");
		append(ws, "agent", "second", 1);
		const afterTwo = readFileSync(logOf(ws), "utf8");
		// The whole point of the move: what was written stays written, byte for byte.
		assert.ok(afterTwo.startsWith(afterOne), "an append must not rewrite the lines before it");
		assert.equal(afterTwo.trimEnd().split("\n").length, 2);
	});

	test("ids keep counting across a reopen, because they count the log", async () => {
		const { ws, workdir } = await fixture({ apps: APPS });
		personSays(ws, "one", 1);
		append(ws, "agent", "two", 1);
		ws.save();
		const again = Workspace.open(ws.store, ws.name, workdir);
		assert.deepEqual(
			conversation(again).map((turn) => turn.id),
			["m1", "m2"],
		);
		append(again, "user", "three", 2);
		assert.equal(conversation(again).at(-1)?.id, "m3");
	});

	test("reading never creates the log", async () => {
		const { ws } = await fixture({ apps: APPS });
		assert.deepEqual(conversation(ws), []);
		assert.equal(existsSync(logOf(ws)), false, "`bottega list` opens every session in a project to read one line");
	});

	test("a torn last line loses itself and nothing else after reopening", async () => {
		const { ws, workdir } = await fixture({ apps: APPS });
		personSays(ws, "survives", 1);
		ws.save();
		// A process killed mid-append. The bytes before it are still a record.
		const torn = `${readFileSync(logOf(ws), "utf8")}{"id":"m2","who":"ag`;
		writeFileSync(logOf(ws), torn);
		const again = Workspace.open(ws.store, ws.name, workdir);
		assert.deepEqual(
			conversation(again).map((turn) => turn.text),
			["survives"],
		);
		personSays(again, "asks after reopening", 2);
		append(again, "agent", "answers after reopening", 2);
		assert.deepEqual(
			conversation(again).map(({ id, text }) => [id, text]),
			[
				["m1", "survives"],
				["m2", "asks after reopening"],
				["m3", "answers after reopening"],
			],
		);
		assert.ok(readFileSync(logOf(ws), "utf8").startsWith(`${torn}\n`));
	});

	test("an intact turn with no final newline is still kept", async () => {
		const { ws } = await fixture({ apps: APPS });
		personSays(ws, "complete", 1);
		const complete = readFileSync(logOf(ws), "utf8").trimEnd();
		writeFileSync(logOf(ws), complete);
		append(ws, "agent", "next", 2);
		assert.deepEqual(
			conversation(ws).map(({ id, text }) => [id, text]),
			[
				["m1", "complete"],
				["m2", "next"],
			],
		);
		assert.ok(readFileSync(logOf(ws), "utf8").startsWith(`${complete}\n`));
	});

	test("the window is a rendering of the log, not the place it is kept", async () => {
		const { ws } = await fixture({ apps: APPS });
		await act(ws, "chat_post", { text: "on it" });
		personSays(ws, "and you?", 1);
		const screen = renderWorkspace(ws);
		assert.ok(screen.includes(`${AGENT}: on it`), screen);
		assert.match(screen, /user: and you\?/);
	});

	test("the workspace file stops growing with the conversation", async () => {
		const { ws } = await fixture({ apps: APPS });
		const long = "x".repeat(2_000);
		// Well past what the window can ever render, so the tail is doing the work.
		for (let n = 0; n < 60; n += 1)
			append(ws, n % 2 ? "agent" : "user", `turn-${String(n).padStart(3, "0")} ${long}`, n);
		windowOf(ws, "chat");
		personSays(ws, "the latest thing anyone said", 61);
		ws.save();

		const saved = readFileSync(ws.dataPath, "utf8");
		const log = readFileSync(logOf(ws), "utf8");
		assert.ok(log.includes("turn-001"), "the log keeps everything — that is what it is for");
		// The opening message is kept, once, for the window to pin; nothing after it.
		assert.ok(!saved.includes("turn-001"), "and the workspace file must not keep a second copy of it");
		// Bounded, not merely smaller: the buffer holds about what the window could
		// be asked to show and no more, however long the conversation runs.
		assert.ok(saved.length < log.length, `workspace.json ${saved.length} vs log ${log.length}`);

		const screen = renderWorkspace(ws);
		assert.match(screen, /the latest thing anyone said/);
		// And the agent is told the conversation starts in the middle, rather than
		// being left to think it started there.
		assert.match(screen, /⋯ earlier messages before \[1\] — `chat_find` reaches them/);
	});
});

describe("what the conversation keeps pinned", () => {
	const RULE = "One ground rule for the whole day: don't modify anything under tests/.";
	const chatOf = (ws: Workspace) => {
		const screen = renderWorkspace(ws);
		const start = screen.indexOf(`─── ${windowOf(ws, "chat").id} `);
		const next = screen.indexOf("\n─── ", start + 1);
		return screen.slice(start, next === -1 ? undefined : next);
	};
	const busyDay = async (ws: Workspace) => {
		for (let n = 0; n < 30; n += 1) {
			if (n % 2) personSays(ws, `request ${n}: ${"please do this and that ".repeat(4)}`, n + 2);
			else await act(ws, "chat_post", { text: `done with ${n}: ${"it went fine and here is how ".repeat(4)}` });
		}
	};

	test("while the conversation fits, the opening message is read where it was said, once", async () => {
		const { ws } = await fixture({ apps: APPS, budget: 8_000 });
		personSays(ws, `Good morning! ${RULE}`, 1);
		await act(ws, "chat_post", { text: "understood" });
		const chat = chatOf(ws);
		assert.doesNotMatch(chat, /^pinned · /m);
		assert.match(chat, /^\[1\] \d\d:\d\d user: Good morning! One ground rule/m);
		assert.equal(chat.split(RULE).length - 1, 1, chat);
	});

	test("it stays in sight once the conversation outgrows the window", async () => {
		const { ws } = await fixture({ apps: APPS, budget: 1_000 });
		personSays(ws, `Good morning! ${RULE} First, run the tests.`, 1);
		await busyDay(ws);
		const chat = chatOf(ws);
		assert.match(chat, /line\(s\) above/, "the test needs a conversation the window cannot hold");
		assert.match(chat, /pinned · \d\d:\d\d user: Good morning! One ground rule/);
	});

	test("it outlives the page of messages the window holds", async () => {
		const { ws } = await fixture({ apps: APPS, budget: 2_000 });
		personSays(ws, `Good morning! ${RULE}`, 1);
		for (let n = 0; n < 60; n += 1) await act(ws, "chat_post", { text: `note ${n}` });
		const chat = chatOf(ws);
		assert.match(chat, /pinned · \d\d:\d\d user: Good morning! One ground rule/);
		assert.match(chat, /⋯ earlier messages before \[1\]/);
	});

	test("it is drawn when the window stands down, and paid for before the screen is divided", async () => {
		const { ws } = await fixture({ apps: APPS, budget: 3_000 });
		personSays(ws, `Good morning! ${RULE}`, 1);
		await busyDay(ws);
		await busyDay(ws);
		const chat = windowOf(ws, "chat");
		chat.collapsed = true;
		assert.match(chatOf(ws), /pinned · .*One ground rule[\s\S]*no room to show it/);
		chat.collapsed = false;
		ws.allocateBudgets();
		const drawn = renderWindow(ws, chat);
		const pins = drawn.slice(
			1,
			drawn.findIndex((line) => /^(⋯ earlier|\[\d+\]|── \d|⋮)/.test(line)),
		);
		const divided = ws.windows.reduce((sum, win) => sum + win.budget, 0);
		assert.ok(pins.length > 1, drawn.join("\n"));
		assert.ok(divided <= ws.data.viewport.budget - estimateTokens(pins.join("\n")), `${divided}`);
	});

	test("a long one is cut, and says how to reach the rest", async () => {
		const { ws } = await fixture({ apps: APPS, budget: 2_000 });
		personSays(ws, `${RULE}\n${Array.from({ length: 400 }, (_, n) => `detail line ${n}`).join("\n")}`, 1);
		await busyDay(ws);
		const chat = chatOf(ws);
		assert.match(chat, /pinned · \d\d:\d\d user: One ground rule/);
		assert.match(chat, /⋯ cut — `chat_find` reaches the rest/);
		assert.doesNotMatch(chat, /detail line 399/);
	});

	test("every line the person wrote stays, and the agent's own scroll", async () => {
		const { ws } = await fixture({ apps: APPS, budget: 3_000 });
		personSays(ws, `Good morning! ${RULE}`, 1);
		await busyDay(ws);
		await busyDay(ws);
		const chat = chatOf(ws);
		for (const n of [1, 3]) assert.match(chat, new RegExp(`pinned · \\d\\d:\\d\\d user: request ${n}:`));
		assert.match(chat, /^\[\d+\] \d\d:\d\d user: request 29:/m, "the newest request is read where it was said");
		assert.equal(chat.split("request 29:").length - 1, 2, "and only there, once a day");
		assert.equal(
			chat.split("done with 0:").length - 1,
			1,
			"the agent's first reply of the day before has scrolled off",
		);
	});

	test("the pins are drawn once, in the conversation's window, however many searches are open", async () => {
		const { ws } = await fixture({ apps: APPS, budget: 2_000 });
		personSays(ws, `Good morning! ${RULE}`, 1);
		await busyDay(ws);
		const room = pinRoom(ws);
		await act(ws, "chat_find", { query: "request 3" });
		await act(ws, "chat_find", { query: "done with" });
		await act(ws, "chat_refresh", {});
		// Back in the conversation, so no search holds the focus and the floor it is owed.
		await act(ws, "chat_post", { text: "found them" });
		const screen = renderWorkspace(ws);
		assert.equal((screen.match(/^pinned · .*Good morning/gm) ?? []).length, 1, screen);
		assert.equal(pinRoom(ws), room, "an open search does not take a share of the pins' room");
		const search = ws.windows.find((win) => win.app === "chat" && win.result?.includes("request 3"));
		assert.ok(search, "the search has a window");
		assert.match(block(screen, search.id), /request 3:/, "and a refresh leaves its answer in it");
		assert.doesNotMatch(block(screen, search.id), /request 29:/, "rather than a copy of the conversation");
	});

	test("on a small, full screen the pins and every window together stay within the budget", async () => {
		const { ws } = await fixture({ budget: 1_500 });
		personSays(ws, `Good morning! ${RULE}`, 1);
		for (let n = 0; n < 8; n += 1)
			await act(ws, "notes_add", { text: `finding ${n}: ${"the config lives in settings ".repeat(6)}` });
		for (let n = 0; n < 6; n += 1)
			await act(ws, "tasks_add", { text: `task ${n} ${"do the thing ".repeat(5)}`, acceptance: "tests pass" });
		for (let n = 0; n < 60; n += 1) {
			personSays(ws, `note ${n}: ${"a thing the person said in passing and the agent should keep ".repeat(3)}`, n + 2);
			await act(ws, "chat_post", { text: `ok ${n}` });
		}
		for (let n = 0; n < 3; n += 1) await act(ws, "sh", { command: `seq 1 ${300 + n}` });
		ws.allocateBudgets();
		const drawn = ws.windows.reduce((sum, win) => sum + estimateTokens(renderWindow(ws, win).join("\n")), 0);
		const chat = renderWindow(ws, windowOf(ws, "chat"));
		const pins = chat.slice(
			1,
			chat.findIndex((line, i) => i > 0 && !line.startsWith("pinned · ") && !line.startsWith(" ")),
		);
		// The floors of the windows that may not stand down leave the pins no room:
		// everything that may yield has, and the opening, which may not, is all that is left.
		assert.equal(pinRoom(ws), 0);
		assert.match(pins[0] ?? "", /^pinned · \d\d:\d\d user: Good morning!/, "the opening never yields");
		assert.ok(!pins.some((line) => /note \d+:/.test(line)), pins.join("\n"));
		// Without the floors left out of the pins' room this screen drew 1,613 of its 1,500.
		assert.ok(drawn <= ws.data.viewport.budget, `the windows drew ${drawn} of ${ws.data.viewport.budget}`);
	});

	test("on a small screen the person's lines take half of it at most, the oldest yield first, and the window still draws", async () => {
		const { ws } = await fixture({ apps: APPS, budget: 800 });
		personSays(ws, `Good morning! ${RULE}`, 1);
		for (let n = 0; n < 40; n += 1) {
			personSays(ws, `note ${n}: ${"a thing the person said in passing and the agent should keep ".repeat(2)}`, n + 2);
			await act(ws, "chat_post", { text: `ok ${n}` });
		}
		const chat = windowOf(ws, "chat");
		ws.allocateBudgets();
		const drawn = renderWindow(ws, chat);
		const end = drawn.findIndex((line, i) => i > 0 && !line.startsWith("pinned · ") && !line.startsWith(" "));
		const pins = drawn.slice(1, end);
		const cost = pins.reduce((sum, line) => sum + estimateTokens(`${line}\n`), 0);
		assert.ok(cost <= ws.data.viewport.budget / 2, `pins took ${cost} of ${ws.data.viewport.budget}`);
		assert.match(pins[0] ?? "", /^pinned · \d\d:\d\d user: Good morning! One ground rule/, "the opening never yields");
		assert.ok(!pins.some((line) => line.includes("note 0:")), "the oldest of the rest has yielded");
		assert.match(drawn.join("\n"), /ok 39/, "the conversation's tail is still drawn");
		assert.match(await act(ws, "chat_find", { query: "note 0:" }), /match/, "and what yielded is still found");
	});
});
