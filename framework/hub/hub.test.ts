/** The hub: who is told what when something is said, and what keeps agents in bounds.
 *
 * What a session is told lands in its inbox, so these read the inbox each
 * session would; the screens that come of it are bottega's crew tests.
 *
 *     node --test hub.test.ts
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { HOP_LIMIT, Hub, MAX_AGENTS, PERSON } from "./index.ts";

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A project with an agent per name, each in a session of its own. */
function project(...names: string[]): Hub {
	const dir = mkdtempSync(join(tmpdir(), "bottega-hub-"));
	roots.push(dir);
	const hub = new Hub(dir);
	for (const name of names) {
		hub.addAgent(name, `Own ${name}.`, PERSON);
		mkdirSync(join(dir, `agent-${name}`), { recursive: true });
		writeFileSync(join(dir, `agent-${name}`, "workspace.json"), "{}");
		hub.setAgent(name, { session: `agent-${name}` });
	}
	return hub;
}

/** What an agent's session has been told, as `[urgency, line]`. */
function told(hub: Hub, name: string): [string, string][] {
	const path = join(hub.project, `agent-${name}`, "inbox.jsonl");
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as { urgency: string; line: string })
		.map((event) => [event.urgency, event.line]);
}

describe("a message", () => {
	test("wakes whom it mentions, draws itself in for members who are looking, and leaves the rest alone", () => {
		const hub = project("lead", "ci", "docs", "ops");
		const eng = hub.create("eng", PERSON, ["lead", "ci", "docs"]);
		hub.watch(eng.id, join(hub.project, "agent-docs"), "w7");
		hub.post(eng.id, PERSON, "@ci the build is red");
		assert.deepEqual(told(hub, "ci"), [["wake", "#eng: @user mentioned you — topics_open #eng"]]);
		assert.deepEqual(told(hub, "docs"), [["ambient", "#eng: @user wrote"]]);
		assert.deepEqual(told(hub, "lead"), [], "a member who is not looking is not told");
		assert.deepEqual(told(hub, "ops"), [], "nor is anyone outside the topic");
	});

	test("in a direct topic wakes the other side, and never the one who wrote it", () => {
		const hub = project("lead", "ci");
		const direct = hub.direct("lead", "ci");
		hub.post(direct.id, "lead", "run the suite", 1);
		assert.deepEqual(told(hub, "ci"), [["wake", "@lead wrote to you — topics_open @lead"]]);
		assert.deepEqual(told(hub, "lead"), []);
		assert.throws(() => hub.post(direct.id, "docs", "me too"), /not yours to write in/);
	});

	test("to @all wakes every agent in the topic but its writer, and a mention brings an outsider in", () => {
		const hub = project("lead", "ci", "docs");
		const eng = hub.create("eng", PERSON, ["lead", "ci"]);
		hub.post(eng.id, "lead", "@all freeze merges");
		assert.equal(told(hub, "ci")[0]?.[0], "wake");
		assert.deepEqual(told(hub, "lead"), []);
		hub.post(eng.id, "lead", "@docs the changelog too");
		assert.deepEqual(told(hub, "docs"), [["wake", "#eng: @lead mentioned you — topics_open #eng"]]);
		assert.ok(hub.topic(eng.id)?.members.includes("docs"));
	});

	test("too many hops from the person points without waking", () => {
		const hub = project("ping", "pong");
		const direct = hub.direct("ping", "pong");
		hub.post(direct.id, "ping", "again", HOP_LIMIT - 1);
		hub.post(direct.id, "ping", "and again", HOP_LIMIT);
		assert.deepEqual(
			told(hub, "pong").map(([urgency]) => urgency),
			["wake", "notice"],
		);
		assert.match(told(hub, "pong")[1]?.[1] ?? "", /6 hops from the person, so it did not wake you/);
	});
});

describe("an agent", () => {
	test("is told, once a host opens its session, what was addressed to it while it had none", () => {
		const hub = project("lead");
		hub.addAgent("ci", "Keep the suite green.", "lead");
		const direct = hub.direct("lead", "ci");
		hub.post(direct.id, "lead", "first", 1);
		hub.post(direct.id, "lead", "second", 1);
		mkdirSync(join(hub.project, "agent-ci"), { recursive: true });
		writeFileSync(join(hub.project, "agent-ci", "workspace.json"), "{}");
		hub.attach("ci", "agent-ci");
		assert.deepEqual(told(hub, "ci"), [["wake", "@lead wrote to you — topics_open @lead"]]);
		assert.equal(hub.identityOf("agent-ci"), "ci");
	});

	test("has a name nobody else has or may take, and a charter, and a project has only so many", () => {
		const hub = project("lead");
		assert.throws(() => hub.addAgent("lead", "again", PERSON), /exists already/);
		assert.throws(() => hub.addAgent("user", "me", PERSON), /reserved/);
		assert.throws(() => hub.addAgent("Has Space", "x", PERSON), /not a name/);
		assert.throws(() => hub.addAgent("quiet", "  ", PERSON), /needs a charter/);
		for (let n = 1; n < MAX_AGENTS; n += 1) hub.addAgent(`a${n}`, "work", PERSON);
		assert.throws(() => hub.addAgent("one-more", "work", PERSON), /the most a project has/);
		hub.setAgent("a1", { stopped: true });
		assert.ok(hub.addAgent("one-more", "work", PERSON), "a stopped agent frees its place");
	});
});
