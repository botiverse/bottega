/** What the render says about the run itself, with no app of the standard set.
 *
 * The status line warns about two shapes of going nowhere: nothing changing,
 * and the same call getting the same answer again. Both are read off the
 * world's own record of actions, so they are pinned here against an app that
 * is nothing but a knob and a way to look at it.
 *
 *     node --test src/render.test.ts
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { bootstrapWorkspace, recordStep } from "./actions.ts";
import { type AppDef, registerApps } from "./app.ts";
import { renderScreen, renderWorkspace } from "./render.ts";
import { envStore } from "./store.ts";
import type { Workspace, WorkspaceConfig } from "./workspace.ts";

const roots: string[] = [];

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A knob: one verb that turns it, one that only looks at it. */
const knob: AppDef<{ n: number }> = {
	name: "knob",
	summary: "a number, turned or looked at",
	defaults: { budget: 100, anchor: "top" },
	openAtStart: "0",
	verbs: [
		{ name: "turn", description: "Turn the knob.", run: () => "done" },
		{ name: "look", description: "Look at the knob.", navigation: true, run: () => "done" },
	],
	open(_arg, win) {
		win.state = { n: 0 };
		win.lines = ["0"];
	},
};

registerApps(knob);

async function workspace(): Promise<Workspace> {
	const root = mkdtempSync(join(tmpdir(), "bottega-render-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	const config: WorkspaceConfig = {
		provider: "faux",
		model: "faux",
		workdir,
		apps: ["knob"],
		order: "stable",
	};
	return bootstrapWorkspace("render", config, { store: envStore(root), cwd: root });
}

describe("the status line", () => {
	test("the idle warning appears only after nothing has changed for a while", async () => {
		const ws = await workspace();
		await recordStep(ws, 1, "", [{ name: "knob_turn", arguments: {}, note: "turned" }]);
		ws.data.step = 2;
		assert.doesNotMatch(renderWorkspace(ws), /nothing has changed/);

		// Looking does not count as something changing.
		for (let i = 2; i <= 6; i += 1) {
			await recordStep(ws, i, "", [{ name: "knob_look", arguments: {}, note: "0" }]);
		}
		ws.data.step = 6;
		assert.match(renderWorkspace(ws), /nothing has changed in 5 steps/);
	});

	test("the stall warning catches a call repeated with the same result", async () => {
		const ws = await workspace();
		// A busy loop: each step turns the knob and it *does* something (idle stays
		// quiet), but it is the same call with the same answer every time.
		for (let i = 1; i <= 2; i += 1) {
			await recordStep(ws, i, "", [{ name: "knob_turn", arguments: { by: 1 }, note: "stuck" }]);
		}
		ws.data.step = 2;
		assert.doesNotMatch(renderWorkspace(ws), /same result/);

		await recordStep(ws, 3, "", [{ name: "knob_turn", arguments: { by: 1 }, note: "stuck" }]);
		ws.data.step = 3;
		const warned = renderWorkspace(ws);
		assert.match(warned, /has run 3 times with the same result/);
		assert.match(warned, /knob_turn/);

		// A repeat that produces a *different* result is progress, not a stall.
		const other = await workspace();
		for (let i = 1; i <= 4; i += 1) {
			await recordStep(other, i, "", [{ name: "knob_turn", arguments: { by: 1 }, note: `now ${i}` }]);
		}
		other.data.step = 4;
		assert.doesNotMatch(renderWorkspace(other), /same result/);
	});

	test("shows context usage in the status line only when handed a ceiling", async () => {
		const ws = await workspace();
		assert.doesNotMatch(renderScreen(ws).text, /context ~/);
		const withUsage = renderScreen(ws, { used: 1200, limit: 10_000 }).text;
		assert.match(withUsage, /· context ~\d+\/10000 tok \(\d+%\) ───/);
	});
});
