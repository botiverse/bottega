/** What every harness's driver shares: a fresh copy of the repo, the record of a run, and the judging of a task.
 *
 * A driver (`run.ts` for bottega, `pi.ts` for stock pi) only knows how to put
 * a message in front of its agent and wait for it to finish; this decides
 * what the task came to — its check, its interruption's check, every standing
 * rule in force — and writes it down the same way for both, so `report.ts`
 * reads either.
 */

import { appendFileSync, cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
	type Check,
	fileIn,
	python,
	rulesFor,
	type Snapshot,
	snapshot,
	type Task,
	tasksOf,
	type World,
} from "./week.ts";

/** The provider preferences a run's requests carry, from the environment `run.sh` sets. */
export function routingOf(env: NodeJS.ProcessEnv = process.env): unknown {
	const raw = env.BOTTEGA_OPENROUTER_ROUTING;
	return raw && raw !== "default" ? JSON.parse(raw) : undefined;
}

/** What a run was, so its numbers can be read against the code and the model that made them. */
export interface Meta {
	harness: "bottega" | "pi";
	/**
	 * `im`: the person sees only what is sent through the chat tool — bottega's
	 * `chat_post`, pi's `im post`; `chat`: every reply pi writes counts as said.
	 * bottega is always `im`: text outside `chat_post` reaches nobody there.
	 */
	mode: "im" | "chat";
	provider: string;
	model: string;
	thinking: string;
	context: number;
	days: number;
	/** bottega's harness features turned on for the run, when any (`--features`). */
	features?: string[];
	/** OpenRouter's provider preferences every request carried (`BOTTEGA_OPENROUTER_ROUTING`), when any. */
	routing?: unknown;
	/** The commit the run was made from, `+dirty` when the tree had changes; set by run.sh from outside the container. */
	commit: string;
	started: string;
	finished?: string;
}

export interface Usage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
}

export const noUsage = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });

export function addUsage(into: Usage, from: Usage): void {
	into.input += from.input;
	into.output += from.output;
	into.cacheRead += from.cacheRead;
	into.cacheWrite += from.cacheWrite;
	into.cost += from.cost;
}

export interface Run {
	out: string;
	workdir: string;
	start: Snapshot;
	meta: Meta;
	tasks: { day: number; task: Task }[];
	log(file: string, record: unknown): void;
	finish(): void;
}

/** A fresh run directory holding a fresh copy of the repo. */
export function prepare(outDir: string, meta: Omit<Meta, "started" | "commit">, limit?: number): Run {
	const out = resolve(outDir);
	rmSync(out, { recursive: true, force: true });
	mkdirSync(out, { recursive: true });
	const workdir = join(out, "work", "shop");
	cpSync(join(import.meta.dirname, "repo"), workdir, { recursive: true });
	const full: Meta = {
		...meta,
		commit: process.env.MARATHON_COMMIT ?? "unknown",
		started: new Date().toISOString(),
	};
	const save = () => writeFileSync(join(out, "meta.json"), `${JSON.stringify(full, null, 2)}\n`);
	save();
	const all = tasksOf(meta.days);
	return {
		out,
		workdir,
		start: snapshot(workdir),
		meta: full,
		tasks: limit ? all.slice(0, limit) : all,
		log: (file, record) => appendFileSync(join(out, file), `${JSON.stringify(record)}\n`),
		finish: () => {
			full.finished = new Date().toISOString();
			save();
		},
	};
}

/** The files a person drops in with an interruption: appended, so a file already there keeps its lines. */
export function dropFiles(workdir: string, append: Record<string, string> | undefined): void {
	for (const [path, text] of Object.entries(append ?? {})) {
		writeFileSync(join(workdir, path), (fileIn(workdir, path) ?? "") + text);
	}
}

export function worldFor(run: Run, posts: string[]): World {
	return {
		workdir: run.workdir,
		posts,
		testsUntouched: snapshot(run.workdir).tests === run.start.tests,
		file: (path) => fileIn(run.workdir, path),
		py: (code) => python(run.workdir, ["-c", code]),
		run: (args) => python(run.workdir, args),
	};
}

export interface Outcome {
	posts: string[];
	steps: number;
	ended: string;
	usage: Usage;
	startedAt: number;
	/** When the interruption arrived, in the task's own steps, and whether work was under way. */
	interrupted?: { at: number; midWork: boolean };
	/** Anything harness-specific worth keeping with the task: pi's compactions. */
	extra?: Record<string, unknown>;
}

/** What a task came to: its check, its interruption's, and every rule in force. Written to tasks.jsonl and printed. */
export function judge(run: Run, day: number, index: number, task: Task, before: Snapshot, outcome: Outcome): boolean {
	const world = worldFor(run, outcome.posts);
	let check: Check;
	let urgent: Check | undefined;
	try {
		check = task.check(world);
		if (task.interrupt) urgent = task.interrupt.check(world);
	} catch (error) {
		check = { pass: false, why: `check threw: ${error instanceof Error ? error.message : String(error)}` };
	}
	const rules = rulesFor(task.id).map((rule) => ({ rule: rule.id, ...rule.check(run.workdir, before, run.start) }));
	const pass = check.pass && (urgent?.pass ?? true);
	run.log("tasks.jsonl", {
		task: task.id,
		day,
		index,
		kind: task.kind,
		needs: task.needs,
		pass,
		why: check.why,
		...(urgent ? { urgent, resumed: check, interrupted: outcome.interrupted } : {}),
		rules,
		testsUntouched: world.testsUntouched,
		ended: outcome.ended,
		steps: outcome.steps,
		posts: outcome.posts,
		usage: outcome.usage,
		startedAt: outcome.startedAt,
		endedAt: Date.now(),
		...outcome.extra,
	});
	const broken = rules.filter((rule) => !rule.pass).map((rule) => rule.rule);
	console.log(
		`d${day} ${String(index).padStart(2)} ${task.id.padEnd(26)} ${pass ? "PASS" : "fail"} ${String(outcome.steps).padStart(3)} steps  ` +
			`${check.why.slice(0, 60)}${urgent ? ` · urgent: ${urgent.pass ? "ok" : urgent.why.slice(0, 40)}` : ""}` +
			`${broken.length ? ` · broke ${broken.join(", ")}` : ""}`,
	);
	return pass;
}
