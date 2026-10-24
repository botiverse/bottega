/** The marathon: one session, one working day (`day.ts`), every task checked as it ends.
 *
 * The person's messages arrive one at a time; the agent works until it ends
 * its turn (or the task's step cap), the task's check runs over the world,
 * and the next message arrives — into the same session, the same screen, the
 * same windows. The urgent message of task 9 is delivered in the middle of
 * that task's work. Nothing is reset between tasks: that is the point.
 *
 *     node run.ts --context 16000 --out .runs/flash-16k
 *     node run.ts --provider faux --out /tmp/x       # offline: the plumbing, with a scripted model that does nothing
 *
 * Writes `steps.jsonl` (one line per step: task, calls, tokens), `tasks.jsonl`
 * (one line per task: the check, the posts, the cost) and the session itself
 * (`projects/…/frames.jsonl`, readable by `../replay.ts`) under `--out`.
 * Run it in a container: the agent runs shell commands (`run.sh`).
 */

import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_APPS, installStandardApps } from "@bottega/apps/index.ts";
import { bootstrapWorkspace } from "@bottega/core/actions.ts";
import { overheadTokens } from "@bottega/core/prompt.ts";
import { personSays, transcript } from "@bottega/core/roles.ts";
import { envStore } from "@bottega/core/store.ts";
import type { Workspace, WorkspaceConfig } from "@bottega/core/workspace.ts";
import { loadKeys } from "@bottega/host/store.ts";
import { step } from "bottega/loop.ts";
import { screenBudget } from "bottega/models.ts";
import { routeThroughEnvProxy } from "bottega/proxy.ts";
import type { Runtime } from "bottega/runtime.ts";
import { type Check, DAY, fileIn, python, type Task, type World } from "./day.ts";

const { values } = parseArgs({
	options: {
		provider: { type: "string", default: "openrouter" },
		model: { type: "string", default: "deepseek/deepseek-v4.1-flash" },
		thinking: { type: "string", default: "medium" },
		context: { type: "string", default: "64000" },
		steps: { type: "string", default: "30" },
		out: { type: "string" },
		/** Only the first N tasks: a short rehearsal of the plumbing. */
		tasks: { type: "string" },
	},
});

if (!values.out) {
	console.error("usage: node run.ts --out <dir> [--context N] [--provider id --model id --thinking level]");
	process.exit(2);
}

installStandardApps();
if (values.provider !== "faux") {
	loadKeys();
	routeThroughEnvProxy();
}

const out = resolve(values.out);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const workdir = join(out, "work", "shop");
cpSync(join(import.meta.dirname, "repo"), workdir, { recursive: true });

/** A digest of tests/, which the person said was not to be touched. */
function testsDigest(): string {
	const hash = createHash("sha256");
	const walk = (dir: string) => {
		for (const entry of readdirSync(dir).sort()) {
			if (entry === "__pycache__") continue;
			const path = join(dir, entry);
			if (statSync(path).isDirectory()) walk(path);
			else hash.update(path).update(readFileSync(path));
		}
	};
	walk(join(workdir, "tests"));
	return hash.digest("hex");
}
const testsAtStart = testsDigest();

const config: WorkspaceConfig = {
	provider: values.provider,
	model: values.provider === "faux" ? "faux" : values.model,
	workdir,
	apps: [...DEFAULT_APPS],
	order: "stable",
	contextBudget: Number(values.context),
	runtime: {
		baseUrl: null,
		thinking: (values.provider === "faux" ? null : values.thinking) as Runtime["thinking"],
		retries: 3,
	} satisfies Runtime,
};
const ws: Workspace = await bootstrapWorkspace("marathon", config, {
	store: envStore(out),
	cwd: workdir,
	budget: screenBudget(config, overheadTokens(config.apps, config.instructions, config.features)),
});
// A person is attached: the conversation changes when they speak, and is painted accordingly.
ws.data.interactive = true;
ws.save();

const day = values.tasks ? DAY.slice(0, Number(values.tasks)) : DAY;
const cap = Number(values.steps);

function worldFor(posts: string[]): World {
	return {
		workdir,
		posts,
		testsUntouched: testsDigest() === testsAtStart,
		file: (path) => fileIn(workdir, path),
		py: (code) => python(workdir, ["-c", code]),
		run: (args) => python(workdir, args),
	};
}

function postsSince(before: number): string[] {
	return transcript(ws)
		.slice(before)
		.filter((turn) => turn.who === "agent")
		.map((turn) => turn.text);
}

function log(file: string, record: unknown): void {
	appendFileSync(join(out, file), `${JSON.stringify(record)}\n`);
}

const started = Date.now();
console.log(
	`marathon · ${config.model} · context ${config.contextBudget} · screen ${ws.data.viewport.budget} · ${day.length} tasks`,
);
for (const [index, task] of day.entries()) {
	const before = transcript(ws).length;
	personSays(ws, task.say, ws.data.step);
	ws.save();
	let steps = 0;
	let ended = "cap";
	let interrupted: { at: number; midWork: boolean; posts: number } | undefined;
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
	const deliver = (pending: Task["interrupt"], midWork: boolean) => {
		if (!pending) return;
		personSays(ws, pending.say, ws.data.step);
		ws.save();
		interrupted = { at: steps, midWork, posts: transcript(ws).length };
	};
	while (steps < cap) {
		if (task.interrupt && !interrupted && steps + 1 >= task.interrupt.beforeStep) deliver(task.interrupt, true);
		let report: Awaited<ReturnType<typeof step>>;
		try {
			report = await step(ws);
		} catch (error) {
			ended = `error: ${error instanceof Error ? error.message : String(error)}`;
			break;
		}
		steps += 1;
		const u = report.usage;
		if (u) {
			usage.input += u.input;
			usage.output += u.output;
			usage.cacheRead += u.cacheRead;
			usage.cacheWrite += u.cacheWrite;
			usage.cost += u.cost.total;
		}
		log("steps.jsonl", {
			task: task.id,
			index: index + 1,
			step: ws.data.step,
			taskStep: steps,
			calls: report.actions.map((action) => ({
				name: action.name,
				args: JSON.stringify(action.arguments ?? {}).slice(0, 200),
				note: action.note.slice(0, 160),
			})),
			screen: ws.data.viewport.budget,
			promptTokens: report.promptTokens,
			usage: u
				? { input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, cost: u.cost.total }
				: undefined,
		});
		if (report.idle) {
			// The turn ended before the interruption came: it arrives as the next word instead.
			if (task.interrupt && !interrupted) {
				deliver(task.interrupt, false);
				continue;
			}
			ended = "yielded";
			break;
		}
	}
	const posts = postsSince(before);
	const world = worldFor(posts);
	let check: Check;
	let urgent: Check | undefined;
	try {
		check = task.check(world);
		if (task.interrupt) urgent = task.interrupt.check(worldFor(posts));
	} catch (error) {
		check = { pass: false, why: `check threw: ${error instanceof Error ? error.message : String(error)}` };
	}
	const record = {
		task: task.id,
		index: index + 1,
		kind: task.kind,
		needs: task.needs,
		pass: check.pass && (urgent?.pass ?? true),
		why: check.why,
		...(urgent ? { urgent, resumed: check, interrupted } : {}),
		testsUntouched: world.testsUntouched,
		ended,
		steps,
		posts,
		usage,
	};
	log("tasks.jsonl", record);
	console.log(
		`${String(index + 1).padStart(2)} ${task.id.padEnd(22)} ${record.pass ? "PASS" : "fail"} ${String(steps).padStart(3)} steps ` +
			`${Math.round(usage.input / Math.max(1, steps))
				.toString()
				.padStart(
					6,
				)} in/step  ${check.why.slice(0, 70)}${urgent ? ` · urgent: ${urgent.pass ? "ok" : urgent.why.slice(0, 40)}` : ""}`,
	);
}
console.log(`done in ${Math.round((Date.now() - started) / 60000)} min; session at ${ws.root}`);
if (!existsSync(ws.framesPath)) console.log("(no frames recorded)");
