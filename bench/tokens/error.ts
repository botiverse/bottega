/** How far the token estimate is from what providers count, before and after learning it.
 *
 * Reads every recorded session under the directories given — a session being a
 * directory with `workspace.json`, `frames.jsonl` and `usage.jsonl` — and
 * replays its steps in order through core's learner, as a session counting
 * from its first step would have: each step's request is predicted from what
 * the steps before it taught, then the step is observed. Nothing is called;
 * it costs nothing.
 *
 *     node bench/tokens/error.ts ~/.bottega/projects bench/tasks/.runs ...
 *
 * A step's request is estimated as the frame recorded it — the system prompt,
 * and the messages — plus the tool schemas of the session's apps as they are
 * now. What the provider counted is input, cache reads and cache writes from
 * `usage.jsonl`, which unlike older frames has all three.
 */

import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { installStandardApps } from "@bottega/apps/index.ts";
import { toolsFor } from "@bottega/core/actions.ts";
import { estimateTokens } from "@bottega/core/render.ts";
import { counted, ESTIMATED, observe, scaleOf, startCount, type TokenRatios } from "@bottega/core/tokens.ts";
import type { Frame } from "@bottega/core/trajectory.ts";
import type { WorkspaceConfig } from "@bottega/core/workspace.ts";
import { FAMILIES, familyRatios, UNKNOWN_FAMILY } from "@bottega/host/tokens.ts";

installStandardApps();

interface Step {
	overhead: number;
	screen: number;
	counted: number;
	/** The screen was at least four fifths of its budget: the step a budget is about. */
	full: boolean;
}

function sessions(root: string, out: string[] = []): string[] {
	for (const name of readdirSync(root)) {
		if (name === "node_modules" || name === ".git") continue;
		const path = join(root, name);
		let directory = false;
		try {
			directory = statSync(path).isDirectory();
		} catch {
			continue;
		}
		if (directory) sessions(path, out);
		else if (name === "frames.jsonl" && existsSync(join(root, "usage.jsonl"))) out.push(root);
	}
	return out;
}

async function stepsOf(dir: string, config: WorkspaceConfig): Promise<Step[]> {
	const usage = new Map<number, { input: number; cacheRead: number; cacheWrite?: number }>();
	for (const line of readFileSync(join(dir, "usage.jsonl"), "utf8").split("\n")) {
		if (line) {
			const row = JSON.parse(line);
			usage.set(row.step, row);
		}
	}
	let schemas: number;
	try {
		schemas = estimateTokens(JSON.stringify(toolsFor(config.apps)));
	} catch {
		return []; // an app that no longer exists: its schemas cannot be estimated
	}
	const steps: Step[] = [];
	for await (const line of createInterface({ input: createReadStream(join(dir, "frames.jsonl")) })) {
		if (!line) continue;
		const frame = JSON.parse(line) as Frame;
		const used = usage.get(frame.step);
		if (!used || !frame.systemTokens) continue;
		const total = used.input + used.cacheRead + (used.cacheWrite ?? 0);
		if (total > 0) {
			steps.push({
				overhead: frame.systemTokens + schemas,
				screen: frame.promptTokens,
				counted: total,
				full: frame.promptTokens >= 0.8 * frame.viewport.budget,
			});
		}
	}
	return steps;
}

/** Each step's error, (predicted − counted) / counted, predicting from the steps before it. */
function errors(steps: Step[], prior: TokenRatios | null): number[] {
	let count = startCount("replay", prior ?? ESTIMATED);
	return steps.map((step) => {
		const predicted = counted(prior ? scaleOf(count) : ESTIMATED, step.overhead, step.screen);
		count = observe(count, step);
		return (predicted - step.counted) / step.counted;
	});
}

/**
 * The alternative not taken: one ratio for the whole request, the same memory,
 * starting where the two-part prior would put the first step.
 */
function oneRatio(steps: Step[], prior: TokenRatios): number[] {
	let ratio = 0;
	return steps.map((step, at) => {
		const estimated = step.overhead + step.screen;
		if (at === 0) ratio = counted(prior, step.overhead, step.screen) / estimated;
		const predicted = ratio * estimated;
		ratio = 0.7 * ratio + 0.3 * (step.counted / estimated);
		return (predicted - step.counted) / step.counted;
	});
}

function quantile(sorted: number[], q: number): number {
	return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
}

function row(errs: number[]): string {
	if (!errs.length) return "| – | – | – |";
	const size = errs.map(Math.abs).sort((a, b) => a - b);
	const under = Math.max(0, -Math.min(...errs));
	const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
	return `| ${pct(quantile(size, 0.5))} | ${pct(quantile(size, 0.95))} | ${pct(under)} |`;
}

const roots = process.argv.slice(2);
if (!roots.length) {
	console.error("usage: node bench/tokens/error.ts <dir with recorded sessions>...");
	process.exit(2);
}
const byFamily = new Map<string, { sessions: number; steps: Step[][] }>();
for (const dir of roots.flatMap((root) => sessions(root))) {
	let config: WorkspaceConfig;
	try {
		config = JSON.parse(readFileSync(join(dir, "workspace.json"), "utf8")).config;
	} catch {
		continue;
	}
	if (config.provider === "faux" || !config.model) continue;
	const steps = await stepsOf(dir, config);
	if (!steps.length) continue;
	const model = `${config.provider}/${config.model}`;
	const family = FAMILIES.find((entry) => entry.match.test(model))?.family ?? "other";
	const held = byFamily.get(family) ?? { sessions: 0, steps: [] };
	held.sessions += 1;
	held.steps.push(steps);
	byFamily.set(family, held);
}

const ARMS: [string, (steps: Step[], family: string) => number[]][] = [
	["chars/4, as before", (steps) => errors(steps, null)],
	["learned, from the family prior", (steps, family) => errors(steps, familyRatios(family))],
	["learned, from no family", (steps) => errors(steps, UNKNOWN_FAMILY)],
	["one ratio, from the family prior", (steps, family) => oneRatio(steps, familyRatios(family))],
];
console.log("Error of the predicted prompt against the provider's count: median |e|, p95 |e|, worst undercount.\n");
console.log("| family | sessions | steps | arm | all: med | p95 | under | full screen: med | p95 | under |");
console.log("| --- | --: | --: | --- | --: | --: | --: | --: | --: | --: |");
for (const [family, { sessions: n, steps }] of [...byFamily].sort()) {
	const total = steps.reduce((sum, s) => sum + s.length, 0);
	for (const [arm, replay] of ARMS) {
		const all: number[] = [];
		const full: number[] = [];
		for (const session of steps) {
			const errs = replay(session, family);
			all.push(...errs);
			full.push(...errs.filter((_, at) => session[at]?.full));
		}
		console.log(`| ${family} | ${n} | ${total} | ${arm} ${row(all)}${row(full).slice(1)}`);
	}
}
