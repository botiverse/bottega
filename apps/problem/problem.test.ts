/** `solved` reads what was done in the order it was done, the calls of its own step included.
 *
 *     node --test problem.test.ts
 *
 * Calls in one step run in order, and models that batch put the check and the
 * `solved` beside each other. The record of the step used to be filed only
 * after the step, so `solved` saw neither: a check beside it was refused as
 * missing, and an edit beside it was let through unchecked.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { applyAction, bootstrapWorkspace, recordStep } from "@bottega/core/actions.ts";
import { type AppDef, type JsonObject, registerApps, Type, verb } from "@bottega/core/app.ts";
import { envStore } from "@bottega/core/store.ts";
import type { Workspace } from "@bottega/core/workspace.ts";
import { problem } from "./index.ts";

/** Stand-ins for the editor and the terminal: `solved` knows them only by their tools' names. */
const world: AppDef = {
	name: "world",
	summary: "edits and commands, by name only",
	verbs: [
		verb({ name: "edit", tool: "edit", description: "change something", params: Type.Object({}), run: () => "edited" }),
		verb({ name: "sh", tool: "sh", description: "run something", params: Type.Object({}), run: () => "exit 0" }),
	],
};
registerApps(problem, world);

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function fixture(): Promise<Workspace> {
	const root = mkdtempSync(join(tmpdir(), "bottega-problem-"));
	roots.push(root);
	const config = {
		provider: "faux",
		model: "faux",
		workdir: root,
		apps: ["problem", "world"],
		order: "stable" as const,
	};
	return bootstrapWorkspace("problem", config, { store: envStore(root), cwd: root });
}

/** One step: the calls in order, then the step filed the way `finishStep` files it. */
async function step(ws: Workspace, ...names: string[]): Promise<string[]> {
	ws.stepSoFar = [];
	const notes: string[] = [];
	const actions = [];
	for (const name of names) {
		const args: JsonObject = name === "solved" ? { checked: "ran it" } : {};
		const { note } = await applyAction(ws, { type: "toolCall", id: name, name, arguments: args });
		notes.push(note);
		actions.push({ name, arguments: args, note });
	}
	ws.data.step += 1;
	await recordStep(ws, ws.data.step, "", actions);
	return notes;
}

describe("solved", () => {
	test("a check in the same step, before it, counts", async () => {
		const ws = await fixture();
		await step(ws, "edit");
		const [, solved] = await step(ws, "sh", "solved");
		assert.match(solved ?? "", /solved; the run is over/);
	});

	test("an edit in the same step, after the last check, is refused", async () => {
		const ws = await fixture();
		await step(ws, "sh");
		const [, solved] = await step(ws, "edit", "solved");
		assert.match(solved ?? "", /not yet: the last thing you did was `edit`/);
	});
});
