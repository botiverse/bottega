/** A session's doorbell: a push from outside rings its inbox over a local port, and carries nothing of what it is about.
 *
 *     node --test src/doorbell.test.ts
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { doorbell } from "./doorbell.ts";

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A session's directory with a doorbell on it, and what has rung there. */
async function session(token?: string) {
	const root = mkdtempSync(join(tmpdir(), "doorbell-"));
	roots.push(root);
	const bell = await doorbell({ root, session: "work-1", ...(token ? { token } : {}) });
	const rung = () =>
		existsSync(join(root, "inbox.jsonl"))
			? readFileSync(join(root, "inbox.jsonl"), "utf8")
					.split("\n")
					.filter((line) => line.trim())
					.map((line) => JSON.parse(line) as Record<string, unknown>)
			: [];
	const send = (path: string, body: unknown, headers: Record<string, string> = {}) =>
		fetch(`${bell.url}${path}`, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: typeof body === "string" ? body : JSON.stringify(body),
		});
	return { bell, rung, send };
}

/** What Raft's bridge posts to a runtime's wake endpoint (`raft-channel-wake.v1`). */
const wake = (more: Record<string, string> = {}) => ({
	schema: "raft-channel-wake.v1",
	attemptId: "a1",
	eventId: "e1",
	messageId: "m1",
	agentId: "agent-1",
	profile: "bottega",
	coreSessionId: "c1",
	adapterInstance: "default",
	occurredAt: "2026-11-11T01:00:00.000Z",
	...more,
});

test("a Raft wake rings the inbox, one id a message, and is answered with the session it reached", async () => {
	const { bell, rung, send } = await session("s3cret");
	try {
		assert.match(bell.url, /^http:\/\/127\.0\.0\.1:\d+$/, "this machine only");
		const bridge = { "x-raft-bridge-token": "s3cret" };
		const reached = await send("/raft/wake", wake(), bridge);
		assert.equal(reached.status, 200);
		assert.deepEqual(await reached.json(), { ok: true, runtimeSession: "work-1" });
		// The bridge sends a hint again until it is consumed: the attempt changes, the message does not.
		await send("/raft/wake", wake({ attemptId: "a2", eventId: "e2" }), bridge);
		await send("/raft/wake", wake({ attemptId: "a3", eventId: "e3", messageId: "m2" }), bridge);
		const events = rung();
		assert.deepEqual(
			events.map((event) => [event.app, event.subject, event.urgency, event.id]),
			[
				["raft", "inbox", "wake", "raft:m1"],
				["raft", "inbox", "wake", "raft:m1"],
				["raft", "inbox", "wake", "raft:m2"],
			],
		);
		assert.equal(new Set(events.map((event) => event.line)).size, 1, "a doorbell: every ring says the same");
		assert.match(String(events[0]?.line), /raft inbox check/);
	} finally {
		await bell.close();
	}
});

test("what is to be ready before a Raft wake rings is done first, and its failure does not stop the ring", async () => {
	const root = mkdtempSync(join(tmpdir(), "doorbell-"));
	roots.push(root);
	const order: string[] = [];
	const bell = await doorbell({
		root,
		session: "work-1",
		beforeRaftWake: async () => {
			order.push(existsSync(join(root, "inbox.jsonl")) ? "rung already" : "not rung yet");
			if (order.length > 1) throw new Error("Raft is away");
		},
	});
	try {
		const ring = (messageId: string) =>
			fetch(`${bell.url}/raft/wake`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(wake({ messageId })),
			});
		assert.equal((await ring("m1")).status, 200);
		assert.equal((await ring("m2")).status, 200, "the list could not be asked for; the wake still rings");
		assert.deepEqual(order, ["not rung yet", "rung already"]);
		assert.equal(readFileSync(join(root, "inbox.jsonl"), "utf8").trim().split("\n").length, 2);
	} finally {
		await bell.close();
	}
});

test("a ring without the token, or in words it does not know, reaches nothing and says why in the bridge's terms", async () => {
	const { bell, rung, send } = await session("s3cret");
	try {
		const stranger = await send("/raft/wake", wake());
		assert.equal(stranger.status, 401);
		assert.equal(((await stranger.json()) as { failureClass: string }).failureClass, "auth_revoked");
		const wrong = await send("/raft/wake", wake(), { "x-raft-bridge-token": "guess" });
		assert.equal(wrong.status, 401);
		const other = await send("/raft/wake", wake({ schema: "raft-channel-wake.v9" }), {
			"x-raft-bridge-token": "s3cret",
		});
		assert.equal(other.status, 426);
		assert.deepEqual(
			[((await other.json()) as { ok: boolean; failureClass: string }).failureClass],
			["protocol_mismatch"],
		);
		assert.equal((await send("/raft/wake", "{not json", { "x-raft-bridge-token": "s3cret" })).status, 400);
		assert.equal((await send("/elsewhere", wake(), { "x-raft-bridge-token": "s3cret" })).status, 404);
		assert.deepEqual(rung(), []);
	} finally {
		await bell.close();
	}
});

test("anything else rings it as `bottega notify` does, and the bridge's activity drain finds nothing to take", async () => {
	const { bell, rung, send } = await session();
	try {
		const rang = await send("/notify", {
			line: "run 4812 failed",
			app: "ci",
			subject: "run 4812",
			urgency: "wake",
			id: "r1",
		});
		assert.equal(rang.status, 200);
		assert.deepEqual(await rang.json(), { ok: true });
		await send("/notify", { line: "deploy at five" });
		assert.deepEqual(
			rung().map((event) => [event.app, event.subject, event.line, event.urgency, event.id]),
			[
				["ci", "run 4812", "run 4812 failed", "wake", "r1"],
				["notify", "notify", "deploy at five", "notice", undefined],
			],
		);
		assert.equal((await send("/notify", { app: "ci" })).status, 400, "nothing to say");
		assert.equal((await send("/notify", { line: "x", urgency: "loud" })).status, 400);
		const drain = await fetch(`${bell.url}/activity/drain?max=20`);
		assert.deepEqual(await drain.json(), { schema: "raft-activity-drain.v1", events: [] });
		assert.equal((await fetch(`${bell.url}/raft/wake`)).status, 405);
	} finally {
		await bell.close();
	}
});
