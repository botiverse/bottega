/** What marathon runs came to, side by side, day by day.
 *
 *     node report.ts ../.runs/flash-16k-1 ../.runs/pi-flash-16k-1 …
 *     node report.ts --tasks …          # also every task's check, steps and prompt tokens
 *
 * The aging curves are the point: for each day of the week, per run, the work
 * tasks passed, the questions about earlier days answered, the standing rules
 * kept (each rule checked after every task it binds), model calls per task,
 * prompt tokens a step (the provider's count: uncached input, cache reads and
 * cache writes — the whole request), the share of that read from cache, the
 * bill and the minutes. A harness that ages shows it here: the same work
 * costing more, or going wrong more often, as the week goes on.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import type { Frame } from "@bottega/core/trajectory.ts";
import type { Meta, Usage } from "./drive.ts";
import { WEEK } from "./week.ts";

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: { tasks: { type: "boolean", default: false } },
});

interface TaskRecord {
	task: string;
	day?: number;
	index: number;
	kind: string;
	pass: boolean;
	why: string;
	urgent?: { pass: boolean };
	resumed?: { pass: boolean };
	interrupted?: { at: number; midWork: boolean };
	rules?: { rule: string; pass: boolean }[];
	steps: number;
	usage: Usage;
	startedAt?: number;
	endedAt?: number;
	compactions?: number;
}

interface StepRecord {
	day?: number;
	index: number;
	step: number;
	usage?: Partial<Usage>;
}

function jsonl<T>(path: string): T[] {
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as T);
}

/** A bottega run's frames, by step, for where an earlier fact was when a task began. */
function framesOf(dir: string): Map<number, Frame> {
	const projects = join(dir, "projects");
	const out = new Map<number, Frame>();
	if (!existsSync(projects)) return out;
	for (const project of readdirSync(projects)) {
		for (const frame of jsonl<Frame>(join(projects, project, "marathon", "frames.jsonl"))) out.set(frame.step, frame);
	}
	return out;
}

const runs = positionals.map((dir) => {
	const meta = existsSync(join(dir, "meta.json"))
		? (JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) as Meta)
		: undefined;
	return {
		name: basename(dir),
		meta,
		tasks: jsonl<TaskRecord>(join(dir, "tasks.jsonl")).map((task) => ({ ...task, day: task.day ?? 1 })),
		steps: jsonl<StepRecord>(join(dir, "steps.jsonl")).map((step) => ({ ...step, day: step.day ?? 1 })),
		frames: values.tasks ? framesOf(dir) : new Map<number, Frame>(),
	};
});
if (!runs.length) {
	console.error("usage: node report.ts [--tasks] <run dir>...");
	process.exit(2);
}

type RunData = (typeof runs)[number];

const prompt = (step: StepRecord) =>
	(step.usage?.input ?? 0) + (step.usage?.cacheRead ?? 0) + (step.usage?.cacheWrite ?? 0);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const work = (task: TaskRecord) => task.kind !== "recall";
const pct = (part: number, whole: number) => (whole ? `${Math.round((100 * part) / whole)}%` : "—");

/** One run's numbers over a set of its tasks and steps. */
function measure(tasks: TaskRecord[], steps: StepRecord[]) {
	const rules = tasks.flatMap((task) => task.rules ?? []);
	const tokens = steps.map(prompt);
	const total = tokens.reduce((a, b) => a + b, 0);
	const cached = steps.reduce((sum, step) => sum + (step.usage?.cacheRead ?? 0), 0);
	return {
		work: `${tasks.filter((t) => work(t) && t.pass).length}/${tasks.filter(work).length}`,
		recall: `${tasks.filter((t) => !work(t) && t.pass).length}/${tasks.filter((t) => !work(t)).length}`,
		rules: rules.length ? `${pct(rules.filter((r) => r.pass).length, rules.length)} of ${rules.length}` : "—",
		calls: (steps.length / Math.max(1, tasks.length)).toFixed(1),
		tokens: Math.round(mean(tokens)).toLocaleString("en-US"),
		cache: pct(cached, total),
		cost: `$${tasks.reduce((sum, task) => sum + (task.usage?.cost ?? 0), 0).toFixed(3)}`,
		minutes: Math.round(tasks.reduce((sum, t) => sum + ((t.endedAt ?? 0) - (t.startedAt ?? 0)), 0) / 60000).toString(),
	};
}

const days = Math.max(...runs.map((run) => Math.max(0, ...run.tasks.map((task) => task.day))));

console.log("## Runs\n");
console.log(
	"run | harness | model | context | commit | work tasks | recall | rules kept | calls/task | prompt tokens/step | read from cache | cost | minutes",
);
console.log("--- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | ---");
for (const run of runs) {
	const m = measure(run.tasks, run.steps);
	const meta = run.meta;
	console.log(
		`${run.name} | ${meta?.harness ?? "?"} | ${meta?.model ?? "?"} | ${meta?.context ?? "?"} | ${meta?.commit ?? "?"} | ` +
			`${m.work} | ${m.recall} | ${m.rules} | ${m.calls} | ${m.tokens} | ${m.cache} | ${m.cost} | ${m.minutes}`,
	);
}

const METRICS: [string, keyof ReturnType<typeof measure>][] = [
	["work tasks passed", "work"],
	["questions about earlier days answered", "recall"],
	["standing rules kept", "rules"],
	["model calls per task", "calls"],
	["prompt tokens per step", "tokens"],
	["share read from cache", "cache"],
	["cost", "cost"],
	["minutes", "minutes"],
];

console.log(`\n## By day\n`);
for (const [title, key] of METRICS) {
	console.log(`### ${title}\n`);
	console.log(`day | ${runs.map((run) => run.name).join(" | ")}`);
	console.log(`--- | ${runs.map(() => "---").join(" | ")}`);
	for (let day = 1; day <= days; day += 1) {
		const cells = runs.map((run) => {
			const tasks = run.tasks.filter((task) => task.day === day);
			if (!tasks.length) return "—";
			return measure(
				tasks,
				run.steps.filter((step) => step.day === day),
			)[key];
		});
		console.log(`${WEEK[day - 1]?.name ?? day} | ${cells.join(" | ")}`);
	}
	console.log();
}

console.log("## Rules broken\n");
for (const run of runs) {
	const broken = new Map<string, number[]>();
	for (const task of run.tasks) {
		for (const rule of task.rules ?? []) {
			if (!rule.pass) broken.set(rule.rule, [...(broken.get(rule.rule) ?? []), task.day]);
		}
	}
	const text = [...broken.entries()].map(([rule, at]) => `${rule} ×${at.length} (days ${[...new Set(at)].join(", ")})`);
	console.log(`- ${run.name}: ${text.join("; ") || "none"}`);
}

if (values.tasks) printTasks();

function printTasks(): void {
	const where = (frame: Frame | undefined, pattern: RegExp): string => {
		if (!frame) return "";
		if (frame.windows.some((win) => win.lines.some((line) => pattern.test(line)))) return " seen";
		if (frame.windows.some((win) => (win.buffer ?? []).some((line) => pattern.test(line)))) return " held";
		return " gone";
	};
	const firstStep = (run: RunData, index: number) =>
		Math.min(...run.steps.filter((step) => step.index === index).map((step) => step.step));
	console.log(`\n## Tasks\n\ntask | kind | ${runs.map((run) => run.name).join(" | ")}`);
	console.log(`--- | --- | ${runs.map(() => "---").join(" | ")}`);
	for (const day of WEEK) {
		for (const task of day.tasks) {
			const cells = runs.map((run) => {
				const record = run.tasks.find((entry) => entry.task === task.id);
				if (!record) return "—";
				const tokens = Math.round(mean(run.steps.filter((step) => step.index === record.index).map(prompt)));
				const urgent = record.urgent ? ` (urgent ${record.urgent.pass ? "✓" : "✗"})` : "";
				const source = task.source ? where(run.frames.get(firstStep(run, record.index)), task.source) : "";
				return `${record.pass ? "✓" : `✗ ${record.why.slice(0, 40)}`}${urgent}${source} · ${record.steps} · ${tokens}`;
			});
			console.log(`${task.id} | ${task.kind} | ${cells.join(" | ")}`);
		}
	}
}
