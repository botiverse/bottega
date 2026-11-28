/** How a session's screen is sized from its settings. */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { bootstrapWorkspace } from "@bottega/core/actions.ts";
import { COMPACT_SCREEN } from "@bottega/core/context.ts";
import type { Feature } from "@bottega/core/features.ts";
import { envStore } from "@bottega/core/store.ts";
import { cachePricesOf, fitScreen, screenFor } from "./config.ts";
import { allModels } from "./models.ts";

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function sized(features: Feature[], contextBudget = 32_000) {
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
		contextBudget,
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

test("under compact-on-cost the windows get a small screen whatever the context, and the room stays the context's", async () => {
	const wide = await sized(["screen-compaction"], 256_000);
	const capped = await sized(["screen-compaction", "compact-on-cost"], 256_000);
	assert.ok(wide.data.viewport.budget > 100_000, "half of a 256k room");
	assert.equal(capped.data.viewport.budget, COMPACT_SCREEN);
	assert.ok(
		Math.abs((capped.data.viewport.room ?? 0) - (wide.data.viewport.room ?? 0)) < 2_000,
		"the history has the rest",
	);
	// A context whose half is under the cap keeps its half.
	const narrow = await sized(["screen-compaction", "compact-on-cost"], 24_000);
	assert.equal(narrow.data.viewport.budget, Math.floor((narrow.data.viewport.room ?? 0) / 2));
	assert.ok(narrow.data.viewport.budget < COMPACT_SCREEN);
});

test("the cache's prices are the catalog's, a token: its read price, and its write price or else its input price", async () => {
	const all = allModels()
		.getProviders()
		.flatMap((provider) => provider.getModels().map((model) => ({ provider: String(provider.id), model })));
	const plain = (await sized([])).data.config;
	const priced = all.find(({ model }) => model.cost.cacheRead > 0 && model.cost.cacheWrite > 0);
	assert.ok(priced, "the catalog has no model with cache prices");
	assert.deepEqual(cachePricesOf({ ...plain, provider: priced.provider, model: priced.model.id }), {
		read: priced.model.cost.cacheRead / 1e6,
		write: priced.model.cost.cacheWrite / 1e6,
	});
	const unpaid = all.find(
		({ model }) => model.cost.cacheRead > 0 && model.cost.cacheWrite === 0 && model.cost.input > 0,
	);
	if (unpaid) {
		assert.equal(
			cachePricesOf({ ...plain, provider: unpaid.provider, model: unpaid.model.id })?.write,
			unpaid.model.cost.input / 1e6,
		);
	}
	assert.equal(cachePricesOf(plain), undefined, "the offline model has no prices");
	// Kept on the viewport only under the feature, where the context strategy reads them.
	assert.equal((await sized(["screen-compaction", "compact-on-cost"])).data.viewport.cache, undefined);
});
