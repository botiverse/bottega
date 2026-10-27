/** The dogfood host, end to end on the offline provider: the person says, the agent answers, the host idles, wakes and stops.
 *
 *     node --test dogfood/host.test.ts
 *
 * The host runs as it does in its container — its own process, its state in a
 * folder — and the test speaks to it the way `df.ts` does, through that folder.
 * The model is `faux`, so each turn the agent takes is one the test queued.
 */

import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { notify } from "@bottega/core/inbox.ts";
import { post, readNew, status, waitIdle } from "./df.ts";

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A host on the offline provider, in a fresh state folder. */
function host(extra: string[] = []): { state: string; child: ChildProcess; exited: Promise<number | null> } {
	const root = mkdtempSync(join(tmpdir(), "dogfood-"));
	roots.push(root);
	const state = join(root, "state");
	mkdirSync(join(state, "home"), { recursive: true });
	mkdirSync(join(root, "project"));
	const child = spawn(
		process.execPath,
		[
			join(import.meta.dirname, "host.ts"),
			"--state",
			state,
			"--workdir",
			join(root, "project"),
			"--provider",
			"faux",
			...extra,
		],
		{ env: { ...process.env, BOTTEGA_HOME: join(state, "home") }, stdio: ["ignore", "ignore", "pipe"] },
	);
	const exited = new Promise<number | null>((done) => child.on("exit", (code) => done(code)));
	return { state, child, exited };
}

/** One scripted turn: say this to the person, then wait. */
const reply = (text: string) =>
	`json: ${JSON.stringify({
		calls: [
			{ name: "chat_post", arguments: { text } },
			{ name: "wait", arguments: {} },
		],
	})}`;

const up = async (state: string) => {
	for (let tries = 0; tries < 100 && !status(state); tries += 1) await new Promise((done) => setTimeout(done, 100));
	assert.ok(status(state), "the host wrote its status");
};

test("the person says, the agent answers, the host idles, is woken twice and stops", async () => {
	const { state, child, exited } = host();
	let alive = true;
	child.on("exit", () => {
		alive = false;
	});
	await up(state);

	post(state, { say: "hello", script: [reply("hello back")] });
	let s = await waitIdle(state, 30, () => alive);
	assert.equal(s?.state, "idle");
	assert.deepEqual(
		readNew(state).filter((line) => line.startsWith("agent")),
		["agent (step 1): hello back"],
	);

	// Idle, then spoken to again: the loop wakes for the person.
	post(state, { say: "and again", script: [reply("again back")] });
	s = await waitIdle(state, 30, () => alive);
	assert.deepEqual(
		readNew(state).filter((line) => line.startsWith("agent")),
		["agent (step 2): again back"],
	);

	// Idle, then the world says something: the inbox wakes it without the person.
	post(state, { script: [reply("saw the build")] });
	await new Promise((done) => setTimeout(done, 600));
	const { root } = JSON.parse(readFileSync(join(state, "session.json"), "utf8")) as { root: string };
	notify(root, "ci", { subject: "build", line: "build 42 failed", urgency: "wake" });
	await new Promise((done) => setTimeout(done, 2000));
	s = await waitIdle(state, 30, () => alive);
	assert.deepEqual(
		readNew(state).filter((line) => line.startsWith("agent")),
		["agent (step 3): saw the build"],
	);

	post(state, { stop: true });
	assert.equal(await exited, 0);
	assert.equal(status(state)?.state, "stopped");
	assert.ok(readNew(state).includes("(stopped by the person)"));
});

test("a cost cap stops the host as the first step past it begins", async () => {
	const { state, exited } = host(["--cap", "0"]);
	await up(state);
	post(state, { say: "hello", script: [reply("never said")] });
	assert.equal(await exited, 0);
	assert.equal(status(state)?.state, "capped");
	const said = readNew(state);
	assert.ok(!said.some((line) => line.includes("never said")), said.join("\n"));
	assert.ok(
		said.some((line) => line.includes("cap")),
		said.join("\n"),
	);
});
