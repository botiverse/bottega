/** The replay against a session recorded through the real loop, with the faux provider standing in for the model. */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { DEFAULT_APPS, installStandardApps } from "@bottega/apps/index.ts";
import { bootstrapWorkspace } from "@bottega/core/actions.ts";
import { type FauxTurn, fauxTurnLine } from "@bottega/core/faux.ts";
import { envStore } from "@bottega/core/store.ts";
import type { Workspace } from "@bottega/core/workspace.ts";
import { step } from "bottega/loop.ts";
import { loadSession, type Session } from "./corpus.ts";
import { needsOf, regretOf } from "./needs.ts";
import {
	fidelity,
	installReplayApps,
	type Painted,
	POLICIES,
	paintSession,
	scratchWorkspace,
	type WorldStep,
	worldsOf,
} from "./world.ts";

installStandardApps();

const root = mkdtempSync(join(tmpdir(), "longrun-test-"));
const workdir = join(root, "project");
let session: Session;
let worlds: WorldStep[];
const scratch = scratchWorkspace();

/** A long file whose last function is what the agent edits, and a short one it reads twice. */
const LONG = Array.from({ length: 400 }, (_, i) => `value_${i} = ${i} * 3  # padding line ${i}`).join("\n");
const TAIL = "def settle_account(ledger):\n    return sum(ledger) - FEES";

async function record(turns: FauxTurn[]): Promise<Workspace> {
	mkdirSync(workdir, { recursive: true });
	writeFileSync(join(workdir, "ledger.py"), `${LONG}\n${TAIL}\n`);
	writeFileSync(join(workdir, "notes.txt"), "the fee schedule lives in FEES_2026\n");
	const config = {
		provider: "faux",
		model: "faux",
		workdir,
		apps: [...DEFAULT_APPS],
		order: "stable" as const,
		contextBudget: 64_000,
		runtime: { baseUrl: null, thinking: null, retries: 0 },
	};
	const ws = await bootstrapWorkspace("replay", config, { store: envStore(root), cwd: workdir, budget: 40_000 });
	for (const turn of turns) {
		ws.pushScript(fauxTurnLine(turn));
		await step(ws);
	}
	return ws;
}

before(async () => {
	const ws = await record([
		{ calls: [{ name: "read", arguments: { path: "ledger.py" } }] },
		{ calls: [{ name: "read", arguments: { path: "notes.txt" } }] },
		{ calls: [{ name: "sh", arguments: { command: "seq 1 300" } }] },
		{ calls: [{ name: "read", arguments: { path: "notes.txt" } }] },
		{
			calls: [
				{
					name: "edit",
					arguments: {
						path: "ledger.py",
						old: "    return sum(ledger) - FEES",
						new: "    return sum(ledger) - FEES_2026",
					},
				},
			],
		},
		{ calls: [{ name: "sh", arguments: { command: "echo done" } }] },
	]);
	const loaded = loadSession(ws.framesPath);
	assert.ok(loaded, "the session left frames");
	session = loaded;
	await installReplayApps(new Set(session.frames.flatMap((frame) => frame.windows.map((win) => win.app))));
	worlds = worldsOf(session);
});

after(() => {
	scratch.dispose();
	rmSync(root, { recursive: true, force: true });
});

test("painting a recorded step again, at its own budget, gives back the blocks the model read", () => {
	const result = fidelity(session, worlds, scratch.ws);
	assert.ok(result.windows > 20);
	assert.equal(result.sameBody, result.windows, JSON.stringify(result.differ));
	assert.equal(result.sameBudget, result.windows);
});

test("an edit's old text is a need, held by the file's editor window", () => {
	const needs = needsOf(session, worlds);
	const editStep = worlds.findIndex((world) => world.frame.actions.some((action) => action.name === "edit"));
	const need = needs[editStep]?.find((entry) => entry.kind === "edit-old");
	assert.ok(need, "edit-old found");
	const holder = worlds[editStep]?.windows.find((win) => win.rec.id === need.holders[0]);
	assert.equal(holder?.rec.app, "editor");
	assert.equal(holder?.rec.title, "ledger.py");
	// A name the agent typed that occurs in a window is a reference need; one it invented is not.
	assert.ok(needs[editStep]?.some((entry) => entry.kind === "token" && entry.label === "FEES_2026"));
});

test("the need is visible on a wide screen and only pointed to on a narrow one", () => {
	const needs = needsOf(session, worlds);
	const editStep = worlds.findIndex((world) => world.frame.actions.some((action) => action.name === "edit"));
	const need = needs[editStep]?.find((entry) => entry.kind === "edit-old");
	assert.ok(need);
	const at = (budget: number): Painted => {
		let found: Painted | undefined;
		paintSession(
			session,
			worlds,
			scratch.ws,
			POLICIES.current as (typeof POLICIES)[string],
			() => budget,
			(painted) => {
				if (painted.step.index === editStep) found = painted;
			},
		);
		return found as Painted;
	};
	const wide = at(40_000).blocks.get(need.holders[0] as string);
	assert.ok(wide && need.test(wide.body), "visible at 40k");
	const narrow = at(1_500).blocks.get(need.holders[0] as string);
	assert.ok(narrow && !(!narrow.collapsed && need.test(narrow.body)), "not visible at 1.5k");
});

test("reading an unchanged file again, while it is on screen, is a true re-read of something visible", () => {
	const regret = regretOf(session, worlds);
	assert.equal(regret.reads, 3);
	assert.equal(regret.rereadsOfFile, 1);
	assert.equal(regret.trueRereads, 1);
	assert.equal(regret.rereadVisible, 1);
});
