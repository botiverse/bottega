/** An agent's own windows: its charter, the roster, and the topics it shares.
 *
 *     node --test agents.test.ts
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { projectDirOf } from "@bottega/core/app.ts";
import { renderWorkspace } from "@bottega/core/render.ts";
import type { Workspace } from "@bottega/core/workspace.ts";
import { Hub, PERSON } from "@bottega/hub/index.ts";
import { AGENT_APPS } from "./index.ts";
import { act, block, fixture, person, windowOf } from "./testing.ts";

/** A session that is the agent `name`, with its charter, in a project of its own. */
async function agent(name: string, charter: string, budget?: number): Promise<{ ws: Workspace; hub: Hub }> {
	const { ws } = await fixture({
		apps: [...AGENT_APPS],
		...(budget ? { budget } : {}),
		files: { "big.txt": Array.from({ length: 600 }, (_, n) => `line ${n} of a file that is too long`).join("\n") },
	});
	const hub = new Hub(projectDirOf(ws));
	hub.addAgent(name, charter, PERSON);
	hub.setAgent(name, { session: ws.name });
	return { ws, hub };
}

describe("the charter", () => {
	test("stays on the screen whole when the budget is too small for everything else", async () => {
		const rules = "Own the release notes.\nNever edit tests/.\nAsk the person before tagging.";
		const { ws } = await agent("notes", rules, 1500);
		await act(ws, "read", { path: "big.txt" });
		const screen = renderWorkspace(ws);
		assert.match(screen, /— no room to show it;/, "something else had to stand down");
		assert.ok(!windowOf(ws, "charter").collapsed);
		assert.match(
			block(screen, windowOf(ws, "charter").id),
			/\nOwn the release notes\.\nNever edit tests\/\.\nAsk the person before tagging\./,
		);
	});

	test("is the hub's, so an edit to it is on the next screen", async () => {
		const { ws, hub } = await agent("notes", "Own the release notes.");
		hub.setAgent("notes", { charter: "Own the release notes and the changelog." });
		assert.match(renderWorkspace(ws), /\nOwn the release notes and the changelog\.\n/);
	});
});

describe("the roster", () => {
	test("starting an agent gives it a direct topic with its starter, and only they or the person may stop it", async () => {
		const { ws, hub } = await agent("lead", "Own the release.");
		assert.match(await act(ws, "agents_start", { name: "ci", charter: "Keep CI green." }), /^@ci started/);
		assert.equal(hub.agent("ci")?.by, "lead");
		assert.ok(hub.topic("dm-ci-lead"));
		const roster = block(renderWorkspace(ws), windowOf(ws, "agents").id);
		assert.match(roster, /\n@lead \(you\) — Own the release\. · idle\n/);
		assert.match(roster, /\n@ci — Keep CI green\. · asleep — no host has opened it\n/);

		hub.addAgent("docs", "Keep the docs true.", PERSON);
		assert.match(await act(ws, "agents_stop", { name: "@docs" }), /started by @user, not you/);
		assert.equal(await person(ws, "agents_stop", { name: "@docs" }), "@docs stopped");
		assert.equal(await act(ws, "agents_stop", { name: "ci" }), "@ci stopped");
		assert.match(block(renderWorkspace(ws), windowOf(ws, "agents").id), /\n@ci — Keep CI green\. · stopped/);
	});
});

describe("topics", () => {
	test("list a direct topic with every agent, and the first word in one makes it", async () => {
		const { ws, hub } = await agent("lead", "Own the release.");
		hub.addAgent("ci", "Keep CI green.", PERSON);
		await act(ws, "topics_list");
		assert.match(block(renderWorkspace(ws), windowOf(ws, "topics").id), /\n@ci — direct, nothing said yet/);
		assert.match(await act(ws, "topics_post", { channel: "@ci", text: "is main green?" }), /^sent to @ci/);
		assert.deepEqual(
			hub.history("dm-ci-lead").map((said) => [said.who, said.text, said.hops]),
			[["lead", "is main green?", 1]],
		);
		const direct = ws.windows.find((win) => win.app === "topics" && win.title === "@ci");
		assert.ok(direct, "the direct topic is a window titled for the agent");
		assert.match(block(renderWorkspace(ws), direct.id), /\[1\] \d\d:\d\d lead \(you\): is main green\?/);
	});

	test("asked to open its own name, an agent is told the call it meant", async () => {
		// Measured in bench/crew: woken by `@api wrote to you — topics_open @api`,
		// three of ten Haiku runs opened their own name instead, were refused with
		// the list of channels, and waited.
		const { ws, hub } = await agent("docs", "Own the docs.");
		hub.addAgent("api", "Own the code.", PERSON);
		hub.post(hub.direct("api", "docs").id, "api", "please update docs/settings.md", 1);
		assert.equal(
			await act(ws, "topics_open", { channel: "@docs" }),
			"topics_open failed: @docs is you; a direct topic is named for the other side — @api wrote to you: topics_open @api",
		);
		assert.match(await act(ws, "topics_post", { channel: "docs", text: "done" }), /@docs is you;/);
	});

	test("a group topic has its maker and the person in it, and the agents named", async () => {
		const { ws, hub } = await agent("lead", "Own the release.");
		hub.addAgent("ci", "Keep CI green.", PERSON);
		assert.equal(
			await act(ws, "topics_create", { name: "release-4", members: "@ci" }),
			"#release-4 started with @user, @ci — topics_open #release-4",
		);
		assert.deepEqual(hub.topic("release-4")?.members, [PERSON, "lead", "ci"]);
		assert.match(await act(ws, "topics_create", { name: "x", members: "@nobody" }), /no agent @nobody/);
	});
});
