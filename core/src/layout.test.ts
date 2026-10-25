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
		// Freed and handed on it is about 1,660; cut, it is drawn at the power of two below.
		assert.ok(big.budget >= 1024, `the cut window got ${big.budget} of what was freed`);
	});
});

describe("the floor every window is given", () => {
	test("is paid for by standing the oldest windows down, not by running past the screen", () => {
		// Seventy windows of 120 lines on a screen that holds twenty-one of them
		// at the floor: each share is under a hundred, the floor three hundred.
		const windows = Array.from({ length: 70 }, (_, i) => window(`w${i + 1}`, "plain", 120, i + 1));
		const ws = workspace(6400, windows);
		ws.allocateBudgets();
		const drawn = windows.reduce((sum, win) => sum + (win.collapsed ? 40 : win.budget), 0);
		assert.ok(drawn <= 6400, `the screen came to ${drawn} of 6400`);
		const open = windows.filter((win) => !win.collapsed);
		assert.ok(open.length > 1, `only ${open.length} windows were left open`);
		assert.ok(
			open.every((win) => win.budget >= 300),
			"a window left open was given less than the floor",
		);
		assert.ok(
			open.every((win) => win.changedAt > Math.max(...windows.filter((w) => w.collapsed).map((w) => w.changedAt))),
			"the windows that stood down are the least recently changed",
		);
	});

	test("never stands down a locked window or the one in focus", () => {
		const windows = Array.from({ length: 40 }, (_, i) => window(`w${i + 1}`, "plain", 120, i + 1));
		const memory = windows[0] as WindowState;
		memory.locked = true;
		const ws = workspace(3000, windows);
		ws.data.focus = "w2";
		ws.allocateBudgets();
		assert.ok(!memory.collapsed, "a locked window stood down");
		assert.ok(!windows[1]?.collapsed, "the focused window stood down");
	});
});

describe("a cut window", () => {
	test("keeps its cut while a neighbour grows, until its share halves or doubles", () => {
		const big = window("w1", "plain", 1000, 1);
		const growing = window("w2", "plain", 40, 2);
		const ws = workspace(4000, [big, growing]);
		ws.allocateBudgets();
		const before = big.budget;
		growing.lines.push(...Array.from({ length: 20 }, (_, i) => `w2 new line ${i} with some words on it`));
		ws.allocateBudgets();
		assert.equal(big.budget, before, "the cut window was re-cut by a neighbour's growth");
		assert.equal(Math.log2(before) % 1, 0, `a cut of ${before} is not a power of two`);
	});

	test("in focus, takes its whole share: it is the one being worked on", () => {
		const big = window("w1", "plain", 1000, 1);
		const other = window("w2", "plain", 40, 2);
		const ws = workspace(4000, [big, other]);
		ws.data.focus = "w1";
		ws.allocateBudgets();
		assert.ok(big.budget > 2048, `the focused window was cut to ${big.budget}`);
	});
});
