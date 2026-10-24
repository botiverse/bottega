/** How the screen is divided, on windows built by hand: no app draws anything.
 *
 *     node --test src/layout.test.ts
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { type AppDef, registerApps } from "./app.ts";
import { envStore } from "./store.ts";
import { type WindowState, Workspace } from "./workspace.ts";

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** One app that stands down below a useful size, one that never does. */
const shy: AppDef = { name: "shy", summary: "stands down", defaults: { budget: 300, minContent: 1000 }, verbs: [] };
const plain: AppDef = { name: "plain", summary: "never stands down", defaults: { budget: 300 }, verbs: [] };
registerApps(shy, plain);

function window(id: string, app: string, lines: number, changedAt: number): WindowState {
	return {
		id,
		app,
		title: id,
		budget: 300,
		weight: 300,
		fixed: null,
		anchor: "top",
		scroll: 0,
		locked: false,
		lines: Array.from({ length: lines }, (_, i) => `${id} line ${i} with some words on it`),
		state: {},
		blockHash: "",
		changedAt,
	};
}

function workspace(budget: number, windows: WindowState[]): Workspace {
	const root = mkdtempSync(join(tmpdir(), "bottega-layout-"));
	roots.push(root);
	const ws = Workspace.create(
		envStore(root),
		"layout",
		{ provider: "faux", model: null, workdir: root, apps: ["shy", "plain"], order: "stable" },
		root,
	);
	ws.data.viewport.budget = budget;
	ws.data.windows = windows;
	return ws;
}

describe("what a stand-down frees", () => {
	test("goes to the window still cut, not to the one already whole", () => {
		// The oldest window cannot get what its app calls useful, so it stands down;
		// the large one is cut and the small one has all it can draw.
		const old = window("w1", "shy", 400, 1);
		const big = window("w2", "plain", 400, 5);
		const small = window("w3", "plain", 3, 6);
		const ws = workspace(2000, [old, big, small]);
		ws.allocateBudgets();
		assert.ok(old.collapsed, "the oldest starved window should stand down");
		assert.ok(small.budget <= 300, `the whole window was handed ${small.budget}, more than it can draw`);
		assert.ok(big.budget >= 2000 - 300 - 40 - 2, `the cut window got ${big.budget} of what was freed`);
	});
});
