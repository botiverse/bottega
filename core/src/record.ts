/** Recording a trajectory: one self-contained snapshot per step.
 *
 * Because this harness's context is a single rendered screen each turn, a
 * trajectory is just a sequence of (screen, response, actions, cost) — far
 * simpler to record and replay than an accumulating transcript. Three shapes for
 * three jobs, all under one directory:
 *
 *   meta.json              what this run was: task, config, harness commit
 *   trace.jsonl            one line per step, structured, no prose — for analysis
 *   steps/NNNN.prompt.txt  the whole context that step, i.e. the raw request
 *   steps/NNNN.response.md the model's thinking, text and tool calls
 *   script.txt             one faux-provider turn per line — the replay script
 *
 * `meta.json` + `script.txt` are what make a recording re-runnable: `bottega
 * replay` rebuilds the workspace from the metadata and feeds the script back
 * through the offline provider, so a trajectory becomes a regression fixture
 * that needs no API key. See replay.ts.
 *
 * The diff between one `prompt.txt` and the next *is* the window-manager state
 * change, readable with any `diff`. Plain files are the source of truth; when
 * BOTTEGA_TRACE_GIT=1 a commit per step is layered on for free `git diff` /
 * `git log`, but nothing depends on git being present.
 *
 * Enabled by pointing BOTTEGA_TRACE_DIR at a directory — the benchmark points it
 * at /logs so the trajectory is copied out of the container. Unset, this is a
 * no-op, and it can never fail a run. (This is the recorder; the viewer that
 * turns a recording into an animated page lives in trace.ts.)
 */

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { childEnv } from "./exec.ts";
import { fauxTurnLine } from "./faux.ts";
import type { Workspace } from "./workspace.ts";

/** The file names a recording is made of, shared with the replayer. */
export const TRACE_META = "meta.json";
export const TRACE_STEPS = "steps";
export const TRACE_JSONL = "trace.jsonl";
export const TRACE_SCRIPT = "script.txt";
const TRACE_FRAMES = "frames.jsonl";

/** What a run was, recorded once at its start so a recording is self-describing. */
export interface RunMeta {
	/** The task as it was posted into the chat window. */
	task: string;
	provider: string;
	model: string | null;
	/** The runtime's knobs as the workspace carried them; core does not read inside. */
	runtime: Record<string, unknown> | null;
	apps: string[];
	order: string;
	/** `--context`: the setting a sweep groups by. Null for older recordings. */
	contextBudget: number | null;
	/** What that setting left for windows, after the prompt and tool schemas. */
	screenBudget: number;
	instructions: string | null;
	/** The original working directory — a label; replay is given its own. */
	workdir: string;
	started: string;
	/** The harness commit that produced this recording, when git can say. */
	commit: string | null;
}

export interface StepTrace {
	step: number;
	/** The full rendered screen — everything the model saw this turn. */
	prompt: string;
	thinking: string;
	text: string;
	calls: { name: string; arguments: unknown }[];
	actions: { name: string; note: string }[];
	usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };
	/** The provider's id for the answer, by which what it billed is looked up. */
	responseId?: string;
	/** Wall time of the model call, milliseconds. */
	ms: number;
	/** Window ids whose rendered block moved since the previous screen. */
	damaged: string[];
	/** Fraction of the prompt byte-identical to the previous one. */
	prefixShare: number;
	promptTokens: number;
	/**
	 * The whole window manager at the moment of the decision — every window, on
	 * screen or not, with its geometry, budget and what its app is holding.
	 *
	 * The rendered prompt is only the *projection* of this: the windows that fit,
	 * clipped to what the budget allowed. Watching a run through the projection
	 * alone cannot show a window being pushed off the strip, a buffer growing
	 * behind one, or a budget being reallocated — which is most of what the state
	 * layer actually does.
	 */
	frame?: unknown;
}

/** Dirs already initialised this process, so setup runs once each. */
const ready = new Set<string>();

function git(dir: string, args: string[]): void {
	try {
		execFileSync("git", args, { cwd: dir, stdio: "ignore", env: childEnv() });
	} catch {
		// git is a convenience layer; its absence must not disturb the run.
	}
}

/** The harness's own commit, so a divergence is attributable to a code change. */
function harnessCommit(): string | null {
	// None in a CommonJS bundle (bottega.cjs): git would answer for whatever directory the process is in.
	const here = import.meta.dirname;
	if (!here) return null;
	try {
		return execFileSync("git", ["rev-parse", "HEAD"], {
			cwd: here,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			env: childEnv(),
		}).trim();
	} catch {
		return null;
	}
}

/**
 * Record what this run *is*, once, before the first step. Without it a
 * recording is a pile of screens no one can re-run: replay needs the task, the
 * app set and the screen budget to rebuild the workspace that produced them.
 *
 * Read off the workspace rather than handed in field by field: every runtime
 * spelled out the same ten fields, and a field added to `RunMeta` was a field
 * one of them forgot.
 */
export function traceMeta(ws: Workspace, task: string): void {
	const dir = traceDir();
	if (!dir) return;
	try {
		ensure(dir, traceGit());
		const cfg = ws.data.config;
		const full: RunMeta = {
			task,
			provider: cfg.provider,
			model: cfg.model,
			runtime: cfg.runtime ?? null,
			apps: cfg.apps,
			order: cfg.order,
			// Both: the setting a sweep groups by, and what it actually bought.
			contextBudget: cfg.contextBudget ?? null,
			screenBudget: ws.data.viewport.budget,
			instructions: cfg.instructions ?? null,
			workdir: cfg.workdir,
			started: new Date().toISOString(),
			commit: harnessCommit(),
		};
		writeFileSync(join(dir, TRACE_META), `${JSON.stringify(full, null, 2)}\n`);
	} catch {
		// Same contract as traceStep: a trajectory never fails a run.
	}
}

function ensure(dir: string, useGit: boolean): void {
	if (ready.has(dir)) return;
	ready.add(dir);
	mkdirSync(join(dir, TRACE_STEPS), { recursive: true });
	if (useGit && !existsSync(join(dir, ".git"))) {
		git(dir, ["init", "-q"]);
		git(dir, ["config", "user.email", "trace@bottega"]);
		git(dir, ["config", "user.name", "bottega"]);
	}
}

/** Record one step to the configured trace dir, or do nothing if there is none. */
export function traceStep(t: StepTrace): void {
	const dir = traceDir();
	if (!dir) return;
	const useGit = traceGit();
	try {
		ensure(dir, useGit);
		const pad = String(t.step).padStart(4, "0");
		writeFileSync(join(dir, TRACE_STEPS, `${pad}.prompt.txt`), t.prompt);

		const response =
			(t.thinking ? `## thinking\n\n${t.thinking}\n\n` : "") +
			(t.text ? `## text\n\n${t.text}\n\n` : "") +
			(t.calls.length
				? `## calls\n\n${t.calls.map((c) => `- ${c.name}(${JSON.stringify(c.arguments)})`).join("\n")}\n`
				: "");
		writeFileSync(join(dir, TRACE_STEPS, `${pad}.response.md`), response || "(no output)\n");

		// The same turn in the one shape that can be fed back in. Kept out of
		// trace.jsonl deliberately: that file stays prose-free so it loads as a
		// dataframe, while this one stays a script the faux provider can read.
		appendFileSync(
			join(dir, TRACE_SCRIPT),
			`${fauxTurnLine({ thinking: t.thinking, text: t.text, calls: t.calls })}\n`,
		);

		const record = {
			step: t.step,
			prompt_tokens: t.promptTokens,
			in: t.usage?.input ?? null,
			out: t.usage?.output ?? null,
			cache_read: t.usage?.cacheRead ?? null,
			cache_write: t.usage?.cacheWrite ?? null,
			cost: t.usage?.cost ?? null,
			response_id: t.responseId ?? null,
			ms: t.ms,
			prefix_share: Number(t.prefixShare.toFixed(4)),
			damaged: t.damaged,
			actions: t.actions.map((a) => ({ tool: a.name, note: a.note })),
			calls: t.calls.map((c) => ({ name: c.name, arguments: c.arguments })),
		};
		appendFileSync(join(dir, TRACE_JSONL), `${JSON.stringify(record)}\n`);

		// The full state, in its own file: it is an order of magnitude larger than
		// the analysis line and nobody loading trace.jsonl as a dataframe wants it
		// there. Same directory, so it leaves the container with everything else.
		if (t.frame !== undefined) {
			appendFileSync(join(dir, TRACE_FRAMES), `${JSON.stringify(t.frame)}\n`);
		}

		if (useGit) {
			git(dir, ["add", "-A"]);
			const summary = t.actions.map((a) => a.name).join(" ") || "(no actions)";
			const cost = t.usage ? ` · $${t.usage.cost.toFixed(4)}` : "";
			git(dir, ["commit", "-q", "-m", `step ${t.step} · ${summary}${cost}`]);
		}
	} catch {
		// A trajectory is worth having but never worth crashing a run over.
	}
}

/**
 * Where a run is asked to leave its trajectory, and whether to version it.
 *
 * The names belong to the world, not to one runtime: a bench sets them once and
 * every runtime that takes steps through `finishStep` records to the same place
 * in the same shape.
 */
export function traceDir(): string | undefined {
	return process.env.BOTTEGA_TRACE_DIR || undefined;
}

function traceGit(): boolean {
	return process.env.BOTTEGA_TRACE_GIT === "1";
}

/**
 * What a run came to, in one record — the half of the runtime contract that a
 * benchmark reads. `outcome` is the runtime's own word for how it ended
 * (`done`, `idle`, `steps_exhausted`, `looping: …`, `inference_error: …`,
 * `killed`); the rest is arithmetic over what the workspace recorded.
 */
export interface RunResult {
	outcome: string;
	steps: number;
	input_tokens: number;
	output_tokens: number;
	cache_read: number;
	cache_write: number;
	cost_usd: number;
	peak_prompt_tokens: number;
}

/**
 * The word that opens the line a run leaves on stdout at its end, so a log can
 * tell "stopped" from "was stopped". Printed by `writeResult`, so every runtime
 * that leaves the file leaves the same line.
 */
export const RESULT_MARKER = "BOTTEGA_RESULT";

/**
 * Where a run is asked to leave its `RunResult`, if it is. A runtime that would
 * sum a result only to throw it away asks this first: `summarize` reads every
 * frame the session has recorded, and a session that never stops records
 * without end.
 */
export function resultFile(): string | undefined {
	return process.env.BOTTEGA_RESULT_FILE || undefined;
}

/** Add up what the workspace recorded into a `RunResult`. */
export function summarize(ws: Workspace, outcome: string, steps: number): RunResult {
	const usage = ws.totalUsage();
	const peak = Math.max(0, ...ws.frames<{ promptTokens?: number }>().map((f) => f.promptTokens ?? 0));
	return {
		outcome,
		steps,
		input_tokens: usage ? usage.input + usage.cacheRead + usage.cacheWrite : 0,
		output_tokens: usage?.output ?? 0,
		cache_read: usage?.cacheRead ?? 0,
		cache_write: usage?.cacheWrite ?? 0,
		cost_usd: usage?.cost.total ?? 0,
		peak_prompt_tokens: peak,
	};
}

/**
 * Persist the result where the run was asked to, if it was asked — and say so
 * on stdout, one machine-readable line. stdout reaches a bench through a
 * terminal it captures by scrollback, which truncates on a long or timed-out
 * run; a file survives whatever the pane kept. The line is for the other
 * question, which the file cannot answer: a run that yielded no line at all — a
 * crash, a silent exhaustion, a kill — is indistinguishable in a log from a
 * hang, and the marker tells "the agent stopped" from "something stopped the
 * agent". Never fails the run: the result is for analysis, the work is done.
 */
export function writeResult(result: RunResult): void {
	const file = resultFile();
	if (!file) return;
	console.log(`\n${RESULT_MARKER} ${JSON.stringify(result)}`);
	try {
		writeFileSync(file, JSON.stringify(result));
	} catch {
		// A convenience for analysis; never fail the run over it.
	}
}
