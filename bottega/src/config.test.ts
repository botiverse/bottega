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
import { DEFAULT_CONTEXT_BUDGET } from "@bottega/core/workspace.ts";
import { cachePricesOf, fitScreen, newWorkspaceConfig, screenFor } from "./config.ts";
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

test("the room is the screen the session would draw whole every step, and the windows get half of it", async () => {
	const fresh = await sized(["fresh-screen"]);
	assert.equal(fresh.data.viewport.room, undefined, "a host's fresh screen has no room of its own");
	const record = await sized([]);
	const room = record.data.viewport.room ?? 0;
	// Its own system prompt says how the context works in more words, so its screen is a little smaller.
	const whole = screenFor(fresh.data.config, null);
	assert.ok(room <= whole && room > whole * 0.99, `the room ${room} is not the ${whole} the session would draw`);
	assert.equal(record.data.viewport.budget, Math.floor(room / 2), "the windows do not get half the room");
});

test("the windows get a small screen whatever the context, and the room stays the context's", async () => {
	const wide = await sized([], 256_000);
	assert.equal(wide.data.viewport.budget, COMPACT_SCREEN);
	assert.ok((wide.data.viewport.room ?? 0) > 4 * COMPACT_SCREEN, "the history has the rest");
	// A context whose half is under the cap keeps its half.
	const narrow = await sized([], 24_000);
	assert.equal(narrow.data.viewport.budget, Math.floor((narrow.data.viewport.room ?? 0) / 2));
	assert.ok(narrow.data.viewport.budget < COMPACT_SCREEN);
});

test("the prices are the catalog's, a token: its cache read price, its write price or else its input price, and its output price", async () => {
	const all = allModels()
		.getProviders()
		.flatMap((provider) => provider.getModels().map((model) => ({ provider: String(provider.id), model })));
	const plain = (await sized([])).data.config;
	const priced = all.find(({ model }) => model.cost.cacheRead > 0 && model.cost.cacheWrite > 0);
	assert.ok(priced, "the catalog has no model with cache prices");
	assert.deepEqual(cachePricesOf({ ...plain, provider: priced.provider, model: priced.model.id }), {
		read: priced.model.cost.cacheRead / 1e6,
		write: priced.model.cost.cacheWrite / 1e6,
		output: priced.model.cost.output / 1e6,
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
	// Kept on the viewport, where the context strategy reads them: none for the offline model.
	assert.equal((await sized([])).data.viewport.cache, undefined);
});

test("a session's context is the one chosen for it, else its home's settings', else the front end's own, else its model's whole window", () => {
	const window = allModels().getModel("openrouter", "qwen/qwen3.8-27b")?.contextWindow;
	assert.ok(window, "the catalog knows qwen3.8-27b's window");
	const open = (contextBudget: number | undefined, defaults: { context?: number }, own?: number) =>
		newWorkspaceConfig(
			{ provider: "openrouter", model: "qwen/qwen3.8-27b", workdir: "/tmp", contextBudget },
			{ endpoints: [], services: {}, defaults },
			{ thinking: "off", contextBudget: own },
		).contextBudget;
	assert.equal(open(undefined, {}), window, "nothing chose a size: the model's whole window, as pi gives one");
	assert.equal(open(undefined, {}, 64_000), 64_000, "a front end's own size beats the window");
	assert.equal(
		open(undefined, { context: 128_000 }, 64_000),
		128_000,
		"the settings' context beats the front end's own",
	);
	assert.equal(open(32_000, { context: 128_000 }, 64_000), 32_000, "a size chosen for the session beats both");
	const unknown = newWorkspaceConfig(
		{ provider: "faux", workdir: "/tmp" },
		{ endpoints: [], services: {}, defaults: {} },
		{ thinking: "off" },
	);
	assert.equal(unknown.contextBudget, DEFAULT_CONTEXT_BUDGET, "a model with no known window gets the default");
});
