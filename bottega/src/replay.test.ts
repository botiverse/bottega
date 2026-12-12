/** Record a run, then replay it and check the screens come back identical.
 *
 * This is the property the whole tracing design rests on: because the context is
 * a pure function of the workspace and the working directory, the same turns fed
 * back through the offline provider must reproduce the same screens, byte for
 * byte. If that ever stops being true, a trajectory stops being a fixture and
 * every "did my change alter the render?" answer becomes noise.
 *
 *     node --test src/replay.test.ts
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { installStandardApps } from "@bottega/apps/index.ts";
import { bootstrapWorkspace } from "@bottega/core/actions.ts";
import { TRACE_META, TRACE_SCRIPT, traceMeta } from "@bottega/core/record.ts";
import { personSays } from "@bottega/core/roles.ts";
import type { WorkspaceConfig } from "@bottega/core/workspace.ts";
import { bottegaStore } from "@bottega/host/store.ts";
import { step } from "./loop.ts";
import { replayTrace } from "./replay.ts";

installStandardApps();

const TASK = "fix the line total";
const APPS = ["chat", "files", "editor", "terminal", "tasks", "journal"];

/** Turns that read, mutate, shell out and finish — the whole surface replay must carry. */
const TURNS = [
	'think: start by reading it\naction: read {"path": "data.py"}',
	'text: the operator is wrong\naction: edit {"path": "data.py", "old": "return q + p", "new": "return q * p"}',
	'action: sh {"command": "grep -c return data.py"}',
	'action: chat_post {"text": "multiplied instead of added"}',
	// A turn ends with a step that calls nothing. Speaking is not that step —
	// saying something and carrying on is the point of it being an action.
	"text: nothing left to do",
];

const roots: string[] = [];

// Sessions live under a home directory, and a test's must not be the person's:
// without this every temporary workspace leaves a project directory behind in
// ~/.bottega, and a suite that has run a few hundred times leaves a few hundred.
process.env.BOTTEGA_HOME = mkdtempSync(join(tmpdir(), "bottega-home-"));

function scratch(label: string): string {
	const root = mkdtempSync(join(tmpdir(), `viewport-${label}-`));
	roots.push(root);
	return root;
}

function project(root: string): string {
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	writeFileSync(join(workdir, "data.py"), "def line_total(q, p):\n    return q + p\n");
	writeFileSync(join(workdir, "SPEC.md"), "# spec\n\nA line total is quantity times price.\n");
	return workdir;
}

/** Run the scripted turns with recording on, exactly as `bottega solve` does. */
async function record(turns: string[]): Promise<{ dir: string; pristine: string }> {
	const root = scratch("record");
	const workdir = project(root);
	const pristine = join(root, "pristine");
	mkdirSync(pristine, { recursive: true });
	writeFileSync(join(pristine, "data.py"), readFileSync(join(workdir, "data.py")));
	writeFileSync(join(pristine, "SPEC.md"), readFileSync(join(workdir, "SPEC.md")));

	const dir = join(root, "trajectory");
	const config: WorkspaceConfig = {
		provider: "faux",
		model: "faux",
		workdir,
		apps: APPS,
		order: "stable",
	};
	const ws = await bootstrapWorkspace("rec", config, { store: bottegaStore(), budget: 8000, cwd: root });
	const chat = ws.windows.find((win) => win.app === "chat");
	assert.ok(chat, "the workspace has no chat window");
	// Through the app: a line pushed into the buffer is wiped the moment the
	// window renders, because the buffer is a rendering of the conversation and
	// not the conversation itself.
	personSays(ws, TASK, 0);
	chat.scroll = 0;
	ws.save();

	process.env.BOTTEGA_TRACE_DIR = dir;
	try {
		traceMeta(ws, TASK);
		for (const turn of turns) ws.pushScript(turn);
		for (let i = 0; i < turns.length; i += 1) {
			const report = await step(ws);
			if (report.idle) break;
		}
	} finally {
		delete process.env.BOTTEGA_TRACE_DIR;
	}
	return { dir, pristine };
}

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("replay", () => {
	test("a recording carries everything needed to re-run it", async () => {
		const { dir } = await record(TURNS);

		const meta = JSON.parse(readFileSync(join(dir, TRACE_META), "utf8"));
		assert.equal(meta.task, TASK);
		assert.deepEqual(meta.apps, APPS);
		assert.equal(meta.screenBudget, 8000);

		// One line per step, and each line is the lossless `json:` form.
		const script = readFileSync(join(dir, TRACE_SCRIPT), "utf8").trim().split("\n");
		assert.equal(script.length, TURNS.length);
		for (const line of script) assert.match(line, /^json: \{/);
		assert.match(script[1] as string, /"name":"edit"/);
	});

	test("replaying a recording reproduces every screen byte for byte", async () => {
		const { dir, pristine } = await record(TURNS);
		const report = await replayTrace({ dir, from: pristine });

		assert.equal(report.steps.length, TURNS.length);
		assert.equal(report.outcome, "done");
		assert.equal(
			report.firstDivergence,
			null,
			`step ${report.firstDivergence} diverged; diff ${join(dir, "steps")} ${join(report.out, "steps")}`,
		);
		for (const result of report.steps) {
			assert.ok(result.identical, `step ${result.step} differs at line ${result.line}`);
		}
		// The actions really ran: the replay's own workdir carries the edit.
		assert.match(readFileSync(join(report.workdir, "data.py"), "utf8"), /return q \* p/);
		// ...and the replay left a trajectory of its own, in the same shape.
		assert.ok(existsSync(join(report.out, "steps", "0001.prompt.txt")));
	});

	test("the CLI summary does not count unchecked steps as exact", async () => {
		const { dir, pristine } = await record(TURNS);
		const temp = scratch("cli-replay");
		const replay = (...args: string[]) =>
			spawnSync(process.execPath, [join(import.meta.dirname, "cli.ts"), "replay", dir, "--from", pristine, ...args], {
				encoding: "utf8",
				env: { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp },
			});

		const intact = replay();
		assert.equal(intact.status, 0, intact.stderr);
		assert.match(intact.stdout, /5 step\(s\) reproduced exactly \(done\)/);

		rmSync(join(dir, "steps", "0002.prompt.txt"));
		const incomplete = replay();
		assert.equal(incomplete.status, 0, incomplete.stderr);
		assert.match(incomplete.stdout, /step\s+2\s+· not in the recording/);
		assert.match(incomplete.stdout, /4 step\(s\) reproduced exactly; 1 of 5 step\(s\) unchecked \(done\)/);

		const prefix = replay("--steps", "1");
		assert.equal(prefix.status, 0, prefix.stderr);
		assert.match(prefix.stdout, /1 step\(s\) reproduced exactly \(steps\)/);
		assert.doesNotMatch(prefix.stdout, /unchecked/);

		const changed = join(dir, "steps", "0003.prompt.txt");
		writeFileSync(changed, `changed screen\n${readFileSync(changed, "utf8")}`);
		const diverged = replay();
		assert.equal(diverged.status, 1, diverged.stderr);
		assert.match(diverged.stdout, /1 of 4 checked step\(s\) diverged, first at step 3; 1 of 5 step\(s\) unchecked/);
	});

	test("a changed screen is reported as a divergence at the step it first differs", async () => {
		const { dir, pristine } = await record(TURNS);
		// Stand in for a render change: one recorded screen no longer matches what
		// the current code produces.
		const doctored = join(dir, "steps", "0002.prompt.txt");
		const lines = readFileSync(doctored, "utf8").split("\n");
		lines[3] = `${lines[3]} (a render change)`;
		writeFileSync(doctored, lines.join("\n"));

		const report = await replayTrace({ dir, from: pristine });
		assert.equal(report.firstDivergence, 2);
		assert.equal(report.steps[1]?.line, 4);
		assert.ok((report.steps[1]?.sharedShare ?? 0) > 0, "the shared prefix should be measured, not zero");
		// The divergence is confined to the doctored step: replay does not compound.
		assert.ok(report.steps[0]?.identical);
		assert.ok(report.steps[2]?.identical);
	});
});
