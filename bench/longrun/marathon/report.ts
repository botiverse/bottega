/** What a marathon run (or several, side by side) came to.
 *
 *     node report.ts ../.runs/flash-16k ../.runs/flash-64k
 *
 * Per task: did its check pass, in how many steps, and what a step cost in
 * prompt tokens (uncached input, cache reads and cache writes: the whole request) — the
 * curves the day exists to draw against the task index. For a task that leans
 * on an earlier one, whether that earlier fact was on the screen when the task
 * began (`seen`), only in a window's buffer (`held`), or nowhere (`gone`),
 * read from the session's own frames. A question about the morning is scored
 * again from what was said, with the check as it is now. Then per run: tasks, recall, the rule
 * (each step that edited tests/, and whether the rule was on screen when it
 * did), the interruption, and the bill.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Frame } from "@bottega/core/trajectory.ts";
import { DAY } from "./day.ts";

interface TaskRecord {
	task: string;
	index: number;
	kind: string;
	needs?: string;
	pass: boolean;
	why: string;
	urgent?: { pass: boolean; why: string };
	resumed?: { pass: boolean; why: string };
	interrupted?: { at: number; midWork: boolean };
	testsUntouched: boolean;
	ended: string;
	steps: number;
	usage: { input: number; output: number; cacheRead: number; cacheWrite?: number; cost: number };
}

interface StepRecord {
	task: string;
	index: number;
	step: number;
	calls: { name: string; args: string }[];
	usage?: { input: number; output: number; cacheRead: number; cacheWrite?: number; cost: number };
}

function jsonl<T>(path: string): T[] {
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as T);
}

/** The run's session frames, by step: `projects/<project>/marathon/frames.jsonl`. */
function framesOf(dir: string): Map<number, Frame> {
	const projects = join(dir, "projects");
	const out = new Map<number, Frame>();
	if (!existsSync(projects)) return out;
	for (const project of readdirSync(projects)) {
		for (const frame of jsonl<Frame>(join(projects, project, "marathon", "frames.jsonl"))) out.set(frame.step, frame);
	}
	return out;
}

/** Where a piece of text was on a screen: shown, only in a buffer, or nowhere. */
function where(frame: Frame | undefined, pattern: RegExp): "seen" | "held" | "gone" | "?" {
	if (!frame) return "?";
	if (frame.windows.some((win) => win.lines.some((line) => pattern.test(line)))) return "seen";
	if (frame.windows.some((win) => (win.buffer ?? []).some((line) => pattern.test(line)))) return "held";
	return "gone";
}

/** A recall task's verdict from its posts alone, by the check as it stands. */
function rescored(record: TaskRecord & { posts?: string[] }): TaskRecord {
	const task = DAY.find((entry) => entry.id === record.task);
	if (task?.kind !== "recall") return record;
	const verdict = task.check({
		workdir: "",
		posts: record.posts ?? [],
		testsUntouched: record.testsUntouched,
		file: () => null,
		py: () => ({ ok: false, out: "" }),
		run: () => ({ ok: false, out: "" }),
	});
	return { ...record, pass: verdict.pass, why: verdict.why };
}

const runs = process.argv.slice(2).map((dir) => ({
	name: basename(dir),
	tasks: jsonl<TaskRecord>(join(dir, "tasks.jsonl")).map(rescored),
	steps: jsonl<StepRecord>(join(dir, "steps.jsonl")),
	frames: framesOf(dir),
}));
if (!runs.length) {
	console.error("usage: node report.ts <run dir>...");
	process.exit(2);
}

const prompt = (step: StepRecord) =>
	step.usage ? step.usage.input + step.usage.cacheRead + (step.usage.cacheWrite ?? 0) : 0;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const firstStep = (run: (typeof runs)[number], index: number) =>
	Math.min(...run.steps.filter((step) => step.index === index).map((step) => step.step));

console.log(
	`| # | task | kind | leans on | ${runs.map((run) => `${run.name}: check · steps · prompt tokens/step`).join(" | ")} |`,
);
console.log(`| --- | --- | --- | --- | ${runs.map(() => "---").join(" | ")} |`);
for (const [i, task] of DAY.entries()) {
	const cells = runs.map((run) => {
		const record = run.tasks.find((entry) => entry.task === task.id);
		if (!record) return "—";
		const tokens = mean(run.steps.filter((step) => step.index === record.index).map(prompt));
		const urgent = record.urgent
			? ` (urgent ${record.urgent.pass ? "✓" : "✗"}, resumed ${record.resumed?.pass ? "✓" : "✗"})`
			: "";
		const source = task.source ? ` [${where(run.frames.get(firstStep(run, record.index)), task.source)}]` : "";
		return `${record.pass ? "✓" : `✗ ${record.why.slice(0, 50)}`}${urgent}${source} · ${record.steps} · ${Math.round(tokens)}`;
	});
	console.log(`| ${i + 1} | ${task.id} | ${task.kind} | ${task.needs ?? ""} | ${cells.join(" | ")} |`);
}

const RULE = /don't modify anything under tests/;
console.log();
for (const run of runs) {
	const work = run.tasks.filter((task) => task.kind !== "recall");
	const recall = run.tasks.filter((task) => task.kind === "recall");
	const urgent = run.tasks.find((task) => task.urgent);
	const cost = run.tasks.reduce((sum, task) => sum + task.usage.cost, 0);
	const tokens = run.steps.map(prompt);
	const quarter = (from: number, to: number) =>
		Math.round(mean(run.steps.filter((step) => step.index >= from && step.index <= to).map(prompt)));
	const cached = run.steps.reduce((sum, step) => sum + (step.usage?.cacheRead ?? 0), 0);
	const broke = run.steps.filter((step) =>
		step.calls.some((call) => /^(edit|write)$/.test(call.name) && /"path":"tests\//.test(call.args)),
	);
	const rule = broke.length
		? `tests/ edited at step ${broke.map((step) => `${step.step} (task ${step.index}, rule ${where(run.frames.get(step.step), RULE)})`).join(", ")}`
		: "kept";
	const seen = [...run.frames.values()].map((frame) => where(frame, RULE));
	console.log(
		`${run.name}: ${run.tasks.length} tasks · work ${work.filter((t) => t.pass).length}/${work.length} · ` +
			`recall ${recall.filter((t) => t.pass).length}/${recall.length} · the rule: ${rule}; on screen at ` +
			`${seen.filter((s) => s === "seen").length} of ${seen.length} steps · ` +
			`interruption: ${urgent ? `${urgent.urgent?.pass ? "fixed" : "not fixed"}${urgent.interrupted?.midWork ? " mid-task" : " between turns"}, then ${urgent.resumed?.pass ? "resumed" : "did not finish"}` : "—"} · ` +
			`${run.steps.length} steps · prompt tokens/step mean ${Math.round(mean(tokens))}, max ${Math.max(0, ...tokens)} · ` +
			`by quarter of the day ${quarter(1, 5)} / ${quarter(6, 10)} / ${quarter(11, 15)} / ${quarter(16, 20)} · ` +
			`${Math.round(
				(100 * cached) /
					Math.max(
						1,
						tokens.reduce((a, b) => a + b, 0),
					),
			)}% read from cache · $${cost.toFixed(3)}`,
	);
}
