/** How a session's screen is sized from its settings. */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { bootstrapWorkspace } from "@bottega/core/actions.ts";
import type { Feature } from "@bottega/core/features.ts";
import { envStore } from "@bottega/core/store.ts";
import { fitScreen, screenFor } from "./config.ts";

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function sized(features: Feature[]) {
	const root = mkdtempSync(join(tmpdir(), "bottega-config-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	const config = {
		provider: "faux",
		model: "faux",
		workdir,
		apps: [],
		order: "stable" as const,
		features,
		contextBudget: 32_000,
	};
	const ws = await bootstrapWorkspace("sized", config, { store: envStore(root), cwd: root });
	fitScreen(ws);
	return ws;
}

test("under snapshot-increment the room is the screen the session would draw, and the windows get half of it", async () => {
	const plain = await sized([]);
	assert.equal(plain.data.viewport.room, undefined, "a session without the switch has no room of its own");
	const snapshot = await sized(["snapshot-increment"]);
	const room = snapshot.data.viewport.room ?? 0;
	// Its own system prompt says how the context works in more words, so its screen is a little smaller.
	const whole = screenFor(plain.data.config, null);
	assert.ok(room <= whole && room > whole * 0.99, `the room ${room} is not the ${whole} the session would draw`);
	assert.equal(snapshot.data.viewport.budget, Math.floor(room / 2), "the windows do not get half the room");
});

test("screen-compaction keeps a room and gives the windows half of it, as snapshot-increment does", async () => {
	const compacting = await sized(["screen-compaction"]);
	const room = compacting.data.viewport.room ?? 0;
	assert.ok(room > 0, "screen-compaction has no room of its own");
	assert.equal(compacting.data.viewport.budget, Math.floor(room / 2));
});
