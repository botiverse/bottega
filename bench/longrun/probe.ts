/** Checkpoint probes: deep in a long session, does the screen a policy paints lead the model to the same next step?
 *
 * The replay can say what a screen shows; only a model can say what a screen
 * leads to. A probe takes one recorded state, paints it under an arm — a policy
 * at a context — and asks the model for its next step, once per sample. Nothing
 * it calls is run. Two kinds:
 *
 *   decision   at a step where the session's world no longer fits the arm's
 *              screen: does the arm's next step match the next step taken on
 *              the reference screen, where every window has what it asks for?
 *              Two samples of the reference set the ceiling, since the model
 *              does not agree with itself every time either.
 *   recall     on the marathon's sessions, at the first step of a later task
 *              (4, 12, 30 and 60 tasks on): that task's message is replaced
 *              by a question about a fact settled on Monday — the rule, the
 *              rounding decision, the SKU, the WARN count — and the answer
 *              is checked.
 *
 *     node probe.ts --out ../.runs/probes <dir|frames.jsonl>...
 *     node probe.ts --arms current@16000,caps@16000,current@32000 --samples 2 --per-session 10 …
 *     node probe.ts --report ../.runs/probes
 *
 * Answers are kept in `<out>/probes.jsonl` and never asked twice, so a probe
 * set can be extended or re-reported without paying again.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { toolsFor } from "@bottega/core/actions.ts";
import { systemPrompt } from "@bottega/core/prompt.ts";
import { estimateTokens } from "@bottega/core/render.ts";
import { loadKeys } from "@bottega/host/store.ts";
import type { Context } from "@earendil-works/pi-ai";
import { allModels } from "bottega/models.ts";
import { routeThroughEnvProxy } from "bottega/proxy.ts";
import { loadSessions, type Session } from "./corpus.ts";
import { asking, BOOKKEEPING, type Call, decision, FACTS, GAPS, RETRIEVAL, toolOf } from "./decide.ts";
import { WEEK } from "./marathon/week.ts";
import {
	atContext,
	type Budget,
	installReplayApps,
	type Painted,
	POLICIES,
	paintSession,
	scratchWorkspace,
	type WorldStep,
	worldsOf,
} from "./world.ts";

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		out: { type: "string" },
		report: { type: "string" },
		provider: { type: "string", default: "openrouter" },
		model: { type: "string", default: "deepseek/deepseek-v4.1-flash" },
		thinking: { type: "string", default: "medium" },
		arms: { type: "string", default: "current@16000,caps@16000,current@32000" },
		samples: { type: "string", default: "2" },
		"per-session": { type: "string", default: "10" },
		parallel: { type: "string", default: "6" },
	},
});

/** Every window given what it asks for: the screen the arms are measured against. */
const REFERENCE = "reference";
const UNBOUNDED: Budget = () => 1_000_000;

/* -- a probe's answer ------------------------------------------------------------------------- */

interface Answer {
	key: string;
	session: string;
	group: string;
	workdir: string;
	kind: "decision" | "recall";
	step: number;
	fact?: string;
	arm: string;
	sample: number;
	model: string;
	calls: Call[];
	text: string;
	error?: string;
	promptTokens: number;
	usage?: { input: number; cacheRead: number; cacheWrite: number; output: number; cost: number };
}

/* -- choosing checkpoints and painting them ----------------------------------------------------------- */

interface Arm {
	name: string;
	policy: string;
	budget: Budget;
	context?: number;
}

function armsOf(spec: string): Arm[] {
	const arms: Arm[] = [{ name: REFERENCE, policy: "current", budget: UNBOUNDED }];
	for (const entry of spec.split(",")) {
		const [policy, context] = entry.split("@");
		if (!policy || !POLICIES[policy] || !context) throw new Error(`arm '${entry}': want <policy>@<context>`);
		arms.push({ name: entry, policy, budget: atContext(Number(context)), context: Number(context) });
	}
	return arms;
}

/** Paint a session under one arm, keeping the prompts of the steps asked for — or of one altered last step. */
function promptsAt(
	session: Session,
	worlds: WorldStep[],
	arm: Arm,
	at: Set<number>,
	ws: ReturnType<typeof scratchWorkspace>["ws"],
): Map<number, Painted> {
	const out = new Map<number, Painted>();
	paintSession(session, worlds, ws, POLICIES[arm.policy] as (typeof POLICIES)[string], arm.budget, (painted) => {
		if (at.has(painted.step.index)) out.set(painted.step.index, painted);
	});
	return out;
}

/** The marathon's tasks in the order they ran, each with its first recorded step, from the run's own step log. */
function taskStarts(session: Session): { task: string; step: number }[] {
	const root = session.path.split("/projects/")[0] ?? "";
	const log = join(root, "steps.jsonl");
	const starts = new Map<string, number>();
	if (!existsSync(log)) return [];
	for (const line of readFileSync(log, "utf8").split("\n")) {
		if (!line.trim()) continue;
		const { task, step } = JSON.parse(line) as { task: string; step: number };
		if (!starts.has(task) || step < (starts.get(task) ?? step)) starts.set(task, step);
	}
	return [...starts.entries()].map(([task, step]) => ({ task, step })).sort((a, b) => a.step - b.step);
}

/** Tasks that are themselves questions about earlier days: a probe there would ask twice. */
const ASKING = new Set(
	WEEK.flatMap((day) => day.tasks.filter((task) => task.kind === "recall").map((task) => task.id)),
);

/* -- asking the model -------------------------------------------------------------------------------- */

const models = allModels();

async function ask(prompt: string, apps: string[]): Promise<Pick<Answer, "calls" | "text" | "error" | "usage">> {
	const model = models.getModel(values.provider, values.model);
	if (!model) throw new Error(`no model ${values.provider}/${values.model}`);
	// One painted screen and nothing else is the fresh screen, and its system prompt says so.
	const context: Context = {
		systemPrompt: systemPrompt(apps, undefined, ["fresh-screen"]),
		messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
		tools: toolsFor(apps),
	};
	let last = "";
	for (let attempt = 0; attempt < 3; attempt += 1) {
		const stream = models.streamSimple(model, context, {
			signal: AbortSignal.timeout(300_000),
			maxTokens: 16_000,
			reasoning: values.thinking as "medium",
		});
		for await (const _ of stream) {
			// drain
		}
		const message = await stream.result();
		if (message.stopReason === "error" || message.stopReason === "aborted") {
			last = message.errorMessage ?? message.stopReason;
			continue;
		}
		const calls: Call[] = [];
		let text = "";
		for (const block of message.content) {
			if (block.type === "toolCall")
				calls.push({ name: block.name, arguments: block.arguments as Record<string, unknown> });
			if (block.type === "text") text += block.text;
		}
		const u = message.usage;
		return {
			calls,
			text,
			usage: { input: u.input, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, output: u.output, cost: u.cost.total },
		};
	}
	return { calls: [], text: "", error: last };
}

async function pool<T>(jobs: (() => Promise<T>)[], width: number): Promise<T[]> {
	const out: T[] = [];
	let next = 0;
	await Promise.all(
		Array.from({ length: width }, async () => {
			while (next < jobs.length) {
				const job = jobs[next++] as () => Promise<T>;
				out.push(await job());
			}
		}),
	);
	return out;
}

/* -- the run -------------------------------------------------------------------------------------- */

function readAnswers(dir: string): Answer[] {
	const file = join(dir, "probes.jsonl");
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as Answer);
}

async function run(out: string): Promise<void> {
	loadKeys();
	routeThroughEnvProxy();
	mkdirSync(out, { recursive: true });
	const done = new Set(readAnswers(out).map((answer) => answer.key));
	const sessions = loadSessions(positionals).filter((session) => session.complete);
	await installReplayApps(new Set(sessions.flatMap((s) => s.frames.flatMap((f) => f.windows.map((w) => w.app)))));
	const arms = armsOf(values.arms);
	const samples = Number(values.samples);
	const perSession = Number(values["per-session"]);
	const smallest = Math.min(...arms.flatMap((arm) => (arm.context ? [arm.context] : [])));
	const { ws, dispose } = scratchWorkspace();
	const jobs: (() => Promise<void>)[] = [];
	try {
		for (const session of sessions) {
			const worlds = worldsOf(session);
			const apps = worlds[0]?.frame.apps ?? [];
			// Decision checkpoints: past the first ten steps, where the world no longer
			// fits the smallest arm's screen — elsewhere every arm paints the same thing.
			const reference = promptsAt(session, worlds, arms[0] as Arm, new Set(worlds.map((w) => w.index)), ws);
			const tight = atContext(smallest);
			const crowded = worlds.filter(
				(world) => world.index >= 10 && (reference.get(world.index)?.tokens ?? 0) > tight(world.frame),
			);
			const chosen = new Set(
				Array.from({ length: Math.min(perSession, crowded.length) }, (_, k) =>
					Math.floor(((k + 0.5) * crowded.length) / Math.min(perSession, crowded.length)),
				).map((k) => crowded[k]?.index as number),
			);
			const probes: {
				kind: "decision" | "recall";
				step: number;
				fact?: string;
				world?: WorldStep;
				question?: RegExp;
			}[] = [...chosen].map((step) => ({ kind: "decision" as const, step }));
			// Recall checkpoints: the marathon's sessions only, a few tasks after each fact was settled.
			if (session.group === "marathon") {
				const order = taskStarts(session);
				for (const fact of FACTS) {
					const settled = order.findIndex((entry) => entry.task === fact.from);
					for (const gap of settled < 0 ? [] : GAPS) {
						const later = order[settled + gap];
						if (!later || ASKING.has(later.task)) continue;
						const at = worlds.findIndex((world) => world.frame.step === later.step);
						const world = at >= 0 ? asking(worlds[at] as WorldStep, fact.ask) : undefined;
						if (world) probes.push({ kind: "recall", step: at, fact: fact.fact, world });
					}
				}
			}
			for (const arm of arms) {
				const decisions = promptsAt(session, worlds, arm, chosen, ws);
				for (const probe of probes) {
					let painted: Painted | undefined;
					if (probe.kind === "decision") painted = decisions.get(probe.step);
					else {
						const altered = [...worlds.slice(0, probe.step), probe.world as WorldStep];
						painted = promptsAt(session, altered, arm, new Set([probe.step]), ws).get(probe.step);
					}
					if (!painted) continue;
					const prompt = painted.prompt;
					for (let sample = 0; sample < samples; sample += 1) {
						const key = [session.name, probe.kind, probe.step, probe.fact ?? "", arm.name, sample, values.model].join(
							"|",
						);
						if (done.has(key)) continue;
						jobs.push(async () => {
							const reply = await ask(prompt, apps);
							const answer: Answer = {
								key,
								session: session.name,
								group: session.group,
								workdir: session.workdir,
								kind: probe.kind,
								step: probe.step,
								fact: probe.fact,
								arm: arm.name,
								sample,
								model: values.model,
								promptTokens: estimateTokens(prompt),
								...reply,
							};
							appendFileSync(join(out, "probes.jsonl"), `${JSON.stringify(answer)}\n`);
						});
					}
				}
			}
		}
	} finally {
		dispose();
	}
	console.log(`${jobs.length} probe calls to make (${done.size} already answered)`);
	let finished = 0;
	await pool(
		jobs.map((job) => async () => {
			await job();
			finished += 1;
			if (finished % 25 === 0) console.log(`  ${finished}/${jobs.length}`);
		}),
		Number(values.parallel),
	);
}

/* -- the report ------------------------------------------------------------------------------------------ */

const pct = (part: number, whole: number) => (whole ? `${((100 * part) / whole).toFixed(0)}%` : "—");

function report(dir: string): void {
	const answers = readAnswers(dir).filter((answer) => !answer.error && answer.model === values.model);
	const arms = [...new Set(answers.map((answer) => answer.arm))].sort((a, b) =>
		a === REFERENCE ? -1 : b === REFERENCE ? 1 : a.localeCompare(b),
	);
	const errors = readAnswers(dir).filter((answer) => answer.error).length;
	console.log(`${answers.length} answers from ${values.model}${errors ? `, ${errors} failed calls left out` : ""}\n`);

	// Decision fidelity: every sample of an arm against every sample of the reference, per checkpoint.
	const decisions = answers.filter((answer) => answer.kind === "decision");
	const byPoint = new Map<string, Answer[]>();
	for (const answer of decisions) {
		const point = `${answer.session}|${answer.step}`;
		byPoint.set(point, [...(byPoint.get(point) ?? []), answer]);
	}
	for (const group of [...new Set(decisions.map((answer) => answer.group))].sort()) {
		const points = [...byPoint.entries()].filter(([, list]) => list[0]?.group === group);
		console.log(`## decisions — ${group}, ${points.length} checkpoints\n`);
		console.log("arm | same step as the reference | same tool | looked something up first | stopped | prompt tokens");
		console.log("--- | --- | --- | --- | --- | ---");
		for (const arm of arms) {
			let pairs = 0;
			let same = 0;
			let tool = 0;
			let looked = 0;
			let stopped = 0;
			let n = 0;
			let tokens = 0;
			for (const [, list] of points) {
				const workdir = list[0]?.workdir ?? "/";
				const ref = list.filter((answer) => answer.arm === REFERENCE).map((answer) => decision(answer.calls, workdir));
				const mine = list.filter((answer) => answer.arm === arm).map((answer) => decision(answer.calls, workdir));
				for (const sig of mine) {
					n += 1;
					if (RETRIEVAL.has(toolOf(sig))) looked += 1;
					if (sig === "stop") stopped += 1;
				}
				tokens += list.filter((answer) => answer.arm === arm).reduce((sum, answer) => sum + answer.promptTokens, 0);
				// The reference against itself once, sample against sample; an arm against every reference sample.
				const compared: [string, string][] =
					arm === REFERENCE
						? ref.length >= 2
							? [[ref[0] as string, ref[1] as string]]
							: []
						: mine.flatMap((sig) => ref.map((theirs): [string, string] => [sig, theirs]));
				for (const [a, b] of compared) {
					pairs += 1;
					if (a === b) same += 1;
					if (toolOf(a) === toolOf(b)) tool += 1;
				}
			}
			const label = arm === REFERENCE ? "reference (its own two samples: the ceiling)" : arm;
			console.log(
				`${label} | ${pct(same, pairs)} | ${pct(tool, pairs)} | ${pct(looked, n)} | ${pct(stopped, n)} | ${Math.round(tokens / Math.max(1, n))}`,
			);
		}
		console.log();
	}

	// Recall: whether what was said to the person had the fact in it.
	const recalls = answers.filter((answer) => answer.kind === "recall");
	if (recalls.length) {
		const facts = [...new Set(recalls.map((answer) => answer.fact))];
		console.log(`## recall — ${new Set(recalls.map((a) => `${a.session}|${a.step}|${a.fact}`)).size} questions\n`);
		console.log(
			`arm | answered right | answered wrong | looked first | said nothing | ${facts.map((f) => `${f} right`).join(" | ")}`,
		);
		console.log(`--- | --- | --- | --- | --- | ${facts.map(() => "---").join(" | ")}`);
		for (const arm of arms) {
			const mine = recalls.filter((answer) => answer.arm === arm);
			const verdict = (answer: Answer) => {
				const fact = FACTS.find((entry) => entry.fact === answer.fact);
				const posts = answer.calls
					.filter((call) => /^(chat_post|chat_send|chat_say)$/.test(call.name))
					.map((call) => String(call.arguments.text ?? ""));
				if (posts.some((text) => fact?.expect.test(text))) return "right";
				if (posts.length) return "wrong";
				return answer.calls.some((call) => !BOOKKEEPING.test(call.name) && call.name !== "wait") ? "looked" : "silent";
			};
			const count = (what: string, list = mine) => list.filter((answer) => verdict(answer) === what).length;
			console.log(
				`${arm} | ${pct(count("right"), mine.length)} | ${pct(count("wrong"), mine.length)} | ${pct(count("looked"), mine.length)} | ${pct(count("silent"), mine.length)} | ` +
					facts
						.map((fact) => {
							const these = mine.filter((answer) => answer.fact === fact);
							return `${count("right", these)}/${these.length}`;
						})
						.join(" | "),
			);
		}
	}
}

if (values.report) report(resolve(values.report));
else if (values.out) {
	await run(resolve(values.out));
	report(resolve(values.out));
} else {
	console.error("usage: node probe.ts --out <dir> <dir|frames.jsonl>...  |  node probe.ts --report <dir>");
	process.exit(2);
}
