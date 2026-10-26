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
 *
 * And the two things the week is for. Whether a cheap model keeps using its
 * apps: every task owes the person a message through the chat tool (an
 * answer, a report, a question), so per day the report counts those
 * delivered, the tasks the person never heard back on, and replies that
 * reached nobody: a turn closing on text, nothing posted yet in the task —
 * the drivers flag every plain text, but words beside a tool call narrate,
 * and a closing line after a post repeats what the person already has.
 * Whether never compacting pays: turn
 * latency (p50, p95, max), pi's compactions — how many, the time and tokens
 * they took, and recall and rules after each — and, from bottega's recorded
 * screens, what its prompts would cost under a prefix cache and under a
 * cache that reuses an unchanged window wherever it sits.
 */

import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { installStandardApps } from "@bottega/apps/index.ts";
import { overheadTokens } from "@bottega/core/prompt.ts";
import type { Frame } from "@bottega/core/trajectory.ts";
import { allModels } from "bottega/models.ts";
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
	posts?: string[];
	wrongPath?: number;
}

interface StepRecord {
	task?: string;
	day?: number;
	index: number;
	step: number;
	ms?: number;
	calls?: { name: string; args: string }[];
	wrongPath?: boolean;
	usage?: Partial<Usage>;
}

interface CompactionRecord {
	index: number;
	day: number;
	ms: number;
	ok: boolean;
	usage: Usage;
}

function jsonl<T>(path: string): T[] {
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as T);
}

/** What the report keeps of a screen: its windows in paint order, by hash and size, and the fixed overhead. */
interface Screen {
	blocks: { key: string; size: number }[];
	overhead: number;
}

const TASKS = new Map(WEEK.flatMap((day) => day.tasks).map((task) => [task.id, task]));

/** Whether an earlier fact was on the screen, held in a window's buffer, or gone. */
function where(frame: Frame, pattern: RegExp): string {
	if (frame.windows.some((win) => win.lines.some((line) => pattern.test(line)))) return " seen";
	if (frame.windows.some((win) => (win.buffer ?? []).some((line) => pattern.test(line)))) return " held";
	return " gone";
}

/**
 * A bottega run's frames, a line at a time (a week at 32k is a gigabyte of
 * them), kept as each step's screen for the two cache models and, for each
 * task that leans on an earlier fact, where that fact was when the task began.
 */
async function framesOf(dir: string, steps: StepRecord[]) {
	const screens = new Map<number, Screen>();
	const sources = new Map<number, string>();
	const projects = join(dir, "projects");
	if (!existsSync(projects)) return { screens, sources };
	const first = new Map<number, number>();
	for (const step of steps) first.set(step.index, Math.min(first.get(step.index) ?? step.step, step.step));
	const asking = new Map<number, { index: number; source: RegExp }>();
	for (const step of steps) {
		const source = step.task ? TASKS.get(step.task)?.source : undefined;
		if (source && first.get(step.index) === step.step) asking.set(step.step, { index: step.index, source });
	}
	const overheads = new Map<string, number>();
	for (const project of readdirSync(projects)) {
		const path = join(projects, project, "marathon", "frames.jsonl");
		if (!existsSync(path)) continue;
		for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Number.POSITIVE_INFINITY })) {
			if (!line.trim()) continue;
			const frame = JSON.parse(line) as Frame;
			const apps = frame.apps ?? [];
			if (!overheads.has(apps.join(" "))) overheads.set(apps.join(" "), overheadTokens(apps));
			const blocks = frame.windows
				.filter((win) => win.onScreen)
				.sort((a, b) => a.paint - b.paint)
				.map((win) => {
					const text = `${win.id} ${win.app} ${win.title} ${win.holding}\n${win.lines.join("\n")}`;
					return { key: createHash("sha1").update(text).digest("base64"), size: Math.ceil(text.length / 4) };
				});
			screens.set(frame.step, { blocks, overhead: overheads.get(apps.join(" ")) ?? 0 });
			const ask = asking.get(frame.step);
			if (ask) sources.set(ask.index, where(frame, ask.source));
		}
	}
	return { screens, sources };
}

installStandardApps();
const runs = await Promise.all(
	positionals.map(async (dir) => {
		const meta = existsSync(join(dir, "meta.json"))
			? (JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) as Meta)
			: undefined;
		const steps = jsonl<StepRecord>(join(dir, "steps.jsonl")).map((step) => ({ ...step, day: step.day ?? 1 }));
		return {
			name: basename(dir),
			meta,
			tasks: jsonl<TaskRecord>(join(dir, "tasks.jsonl")).map((task) => ({ ...task, day: task.day ?? 1 })),
			steps,
			compactions: jsonl<CompactionRecord>(join(dir, "compactions.jsonl")),
			...(await framesOf(dir, steps)),
		};
	}),
);
if (!runs.length) {
	console.error("usage: node report.ts [--tasks] <run dir>...");
	process.exit(2);
}

const IM_POST = /\bim\s+post\b/;
const posts = (step: StepRecord) =>
	(step.calls ?? []).some((call) => call.name === "chat_post" || IM_POST.test(call.args));

/** Replies that reached nobody: a turn closing on unsent text before anything was posted in its task. */
function strays(steps: StepRecord[]): number {
	const last = new Map<number, number>();
	for (const step of steps) last.set(step.index, Math.max(last.get(step.index) ?? 0, step.step));
	const posted = new Set<number>();
	let lost = 0;
	for (const step of steps) {
		if (posts(step)) posted.add(step.index);
		const closing = !step.calls?.length || last.get(step.index) === step.step;
		if (step.wrongPath && closing && !posted.has(step.index)) lost += 1;
	}
	return lost;
}

/**
 * A step that took longer than this was waiting out a network outage or a
 * sleeping machine (the drivers retry a failed call on the same workspace),
 * not answering: it is left out of latency and of the minutes. Minutes are the
 * steps' own time plus pi's compactions, so a pause that fell between steps —
 * pi retrying a dead connection inside one — is not counted either; runs from
 * before steps were timed fall back to their tasks' wall time.
 */
const OUTAGE = 15 * 60_000;
const outage = (step: StepRecord) => (step.ms ?? 0) > OUTAGE;

function busy(tasks: TaskRecord[], steps: StepRecord[], compactions: CompactionRecord[]): number {
	const judged = new Set(tasks.map((task) => task.index));
	const mine = steps.filter((step) => judged.has(step.index));
	if (!mine.length || mine.some((step) => step.ms === undefined)) {
		return tasks.reduce((sum, task) => sum + ((task.endedAt ?? 0) - (task.startedAt ?? 0)), 0);
	}
	const answering = mine.filter((step) => !outage(step)).reduce((sum, step) => sum + (step.ms ?? 0), 0);
	return answering + compactions.filter((c) => judged.has(c.index)).reduce((sum, c) => sum + c.ms, 0);
}

const prompt = (step: StepRecord) =>
	(step.usage?.input ?? 0) + (step.usage?.cacheRead ?? 0) + (step.usage?.cacheWrite ?? 0);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const work = (task: TaskRecord) => task.kind !== "recall";
const pct = (part: number, whole: number) => (whole ? `${Math.round((100 * part) / whole)}%` : "—");

/** One run's numbers over a set of its tasks and steps. */
function measure(tasks: TaskRecord[], steps: StepRecord[], compactions: CompactionRecord[] = []) {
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
		// The real size of a request, whatever --context meant when the run was made (#17 changed it).
		median: percentile(
			[...tokens].sort((a, b) => a - b),
			0.5,
		).toLocaleString("en-US"),
		cache: pct(cached, total),
		cost: `$${tasks.reduce((sum, task) => sum + (task.usage?.cost ?? 0), 0).toFixed(3)}`,
		minutes: Math.round(busy(tasks, steps, compactions) / 60000).toString(),
		delivered: `${tasks.filter((t) => (t.posts ?? []).length > 0).length}/${tasks.length}`,
		unheard: tasks.filter((t) => !(t.posts ?? []).length).length.toString(),
		strays: strays(steps).toString(),
	};
}

const days = Math.max(...runs.map((run) => Math.max(0, ...run.tasks.map((task) => task.day))));

console.log("## Runs\n");
console.log(
	"run | harness | mode | model | context | commit | work tasks | recall | rules kept | heard back | calls/task | prompt tokens/step, mean · median | read from cache | cost | minutes",
);
console.log("--- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | ---");
for (const run of runs) {
	const m = measure(run.tasks, run.steps, run.compactions);
	const meta = run.meta;
	console.log(
		`${run.name} | ${meta?.harness ?? "?"}${meta?.features?.length ? ` + ${meta.features.join(", ")}` : ""} | ${meta?.mode ?? "?"} | ${meta?.model ?? "?"} | ${meta?.context ?? "?"} | ` +
			`${meta?.commit ?? "?"} | ${m.work} | ${m.recall} | ${m.rules} | ${m.delivered} | ${m.calls} | ${m.tokens} · ${m.median} | ` +
			`${m.cache} | ${m.cost} | ${m.minutes}`,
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
	["answers and reports delivered through the chat tool", "delivered"],
	["tasks the person never heard back on", "unheard"],
	["replies that reached nobody", "strays"],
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
				run.compactions.filter((c) => c.day === day),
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

printLatency();
printCompactions();
printCacheModels();
if (values.tasks) printTasks();

function percentile(sorted: number[], q: number): number {
	return sorted.length ? (sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] as number) : 0;
}

function printLatency(): void {
	console.log("\n## Turn latency\n\nrun | turns | p50 s | p95 s | max s | waited out an outage");
	console.log("--- | --- | --- | --- | --- | ---");
	for (const run of runs) {
		const timed = run.steps.filter((step) => step.ms !== undefined);
		const ms = timed
			.filter((step) => !outage(step))
			.map((step) => step.ms ?? 0)
			.sort((a, b) => a - b);
		const s = (q: number) => (percentile(ms, q) / 1000).toFixed(1);
		const waited = timed.filter(outage);
		const out = waited.length
			? `${waited.length} (${(waited.reduce((sum, step) => sum + (step.ms ?? 0), 0) / 3_600_000).toFixed(1)} h, left out)`
			: "—";
		console.log(
			`${run.name} | ${ms.length} | ${ms.length ? s(0.5) : "—"} | ${ms.length ? s(0.95) : "—"} | ${ms.length ? s(1) : "—"} | ${out}`,
		);
	}
}

/** pi's compactions: how many, what they cost, and how recall and the rules fared after each. */
function printCompactions(): void {
	const pis = runs.filter((run) => run.meta?.harness === "pi");
	if (!pis.length) return;
	console.log("\n## Compactions\n");
	for (const run of pis) {
		const done = run.compactions.filter((c) => c.ok);
		const tokens = done.reduce(
			(sum, c) => sum + c.usage.input + c.usage.cacheRead + c.usage.cacheWrite + c.usage.output,
			0,
		);
		const cost = done.reduce((sum, c) => sum + c.usage.cost, 0);
		const wall = done.reduce((sum, c) => sum + c.ms, 0);
		console.log(
			`- ${run.name}: ${done.length} compactions (${run.compactions.length - done.length} failed), ` +
				`${(wall / 1000).toFixed(0)} s, ${tokens.toLocaleString("en-US")} tokens, $${cost.toFixed(3)}`,
		);
		// Each task under the number of compactions behind it when it was judged
		// (its own included), in bands: what the Nth compaction cost the work.
		const bands: [number, number][] = [
			[0, 0],
			[1, 1],
			[2, 4],
			[5, 9],
			[10, 29],
			[30, 99],
			[100, Infinity],
		];
		for (const [low, high] of bands) {
			const tasks = run.tasks.filter((task) => {
				const behind = done.filter((c) => c.index <= task.index).length;
				return behind >= low && behind <= high;
			});
			if (!tasks.length) continue;
			const recall = tasks.filter((task) => !work(task));
			const rules = tasks.flatMap((task) => task.rules ?? []);
			const span = high === Infinity ? `${low}+` : low === high ? `${low}` : `${low}–${high}`;
			console.log(
				`  - ${span} behind: ${tasks.length} task${tasks.length === 1 ? "" : "s"}, work ${tasks.filter((t) => work(t) && t.pass).length}/` +
					`${tasks.filter(work).length}, recall ${recall.filter((t) => t.pass).length}/${recall.length}, rules kept ` +
					`${pct(rules.filter((rule) => rule.pass).length, rules.length)} of ${rules.length}`,
			);
		}
	}
}

/**
 * What bottega's prompts would cost under two caches, from its recorded screens.
 *
 * A prefix cache reuses the request up to the first window that differs from
 * the previous step's screen, position by position; a block cache reuses every
 * window whose text the previous screen also held, wherever it sits. The system
 * prompt and tool schemas are reused under both. The share each would reuse is
 * applied to the provider's own prompt count for the step, priced at the
 * model's input and cache-read rates; output is priced the same under both.
 * Cache writes are not charged — the automatic caches of DeepSeek and OpenAI.
 */
function printCacheModels(): void {
	const bottegas = runs.filter((run) => run.meta?.harness === "bottega" && run.screens.size);
	if (!bottegas.length) return;
	const models = allModels();
	console.log("\n## Two cache models\n\nrun | billed | prefix cache | block cache | block / prefix");
	console.log("--- | --- | --- | --- | ---");
	for (const run of bottegas) {
		const model = run.meta ? models.getModel(run.meta.provider as "openrouter", run.meta.model) : undefined;
		if (!model) continue;
		const price = { input: model.cost.input / 1e6, read: model.cost.cacheRead / 1e6, output: model.cost.output / 1e6 };
		let billed = 0;
		let prefix = 0;
		let block = 0;
		let previous: Screen["blocks"] = [];
		const sizeOf = (blocks: Screen["blocks"]) => blocks.reduce((sum, block) => sum + block.size, 0);
		for (const step of [...run.steps].sort((a, b) => a.step - b.step)) {
			const screen = run.screens.get(step.step);
			const tokens = prompt(step);
			billed += step.usage?.cost ?? 0;
			if (!screen) continue;
			const { blocks, overhead } = screen;
			let lead = 0;
			while (lead < blocks.length && blocks[lead]?.key === previous[lead]?.key) lead += 1;
			const kept = new Set(previous.map((block) => block.key));
			const shareOf = (reused: number) => (overhead + reused) / (overhead + sizeOf(blocks));
			const atPrefix = shareOf(sizeOf(blocks.slice(0, lead)));
			const atBlock = shareOf(sizeOf(blocks.filter((block) => kept.has(block.key))));
			const out = (step.usage?.output ?? 0) * price.output;
			prefix += tokens * ((1 - atPrefix) * price.input + atPrefix * price.read) + out;
			block += tokens * ((1 - atBlock) * price.input + atBlock * price.read) + out;
			previous = blocks;
		}
		console.log(
			`${run.name} | $${billed.toFixed(3)} | $${prefix.toFixed(3)} | $${block.toFixed(3)} | ${(block / prefix).toFixed(2)}`,
		);
	}
}

function printTasks(): void {
	console.log(`\n## Tasks\n\ntask | kind | ${runs.map((run) => run.name).join(" | ")}`);
	console.log(`--- | --- | ${runs.map(() => "---").join(" | ")}`);
	for (const day of WEEK) {
		for (const task of day.tasks) {
			const cells = runs.map((run) => {
				const record = run.tasks.find((entry) => entry.task === task.id);
				if (!record) return "—";
				const tokens = Math.round(mean(run.steps.filter((step) => step.index === record.index).map(prompt)));
				const urgent = record.urgent ? ` (urgent ${record.urgent.pass ? "✓" : "✗"})` : "";
				const source = run.sources.get(record.index) ?? "";
				return `${record.pass ? "✓" : `✗ ${record.why.slice(0, 40)}`}${urgent}${source} · ${record.steps} · ${tokens}`;
			});
			console.log(`${task.id} | ${task.kind} | ${cells.join(" | ")}`);
		}
	}
}
