/** The same week, driven through stock pi: a transcript, compacted when it fills, instead of a screen.
 *
 * One `pi --mode rpc` process holds the whole week. Each task goes in as a
 * `prompt` and runs until pi settles; a day's interruption goes in as a
 * `steer` once as many of that task's turns have finished as `run.ts` lets
 * steps pass, which is pi's way of interrupting work in progress (if the task
 * settles first, it arrives as the next prompt, as it does on bottega). The
 * task is judged by `drive.ts`, as bottega's are.
 *
 * In IM mode, the default, the person reads only a team chat: what reaches
 * them is what the agent sends with `im post "…"`, a command on its PATH that
 * the rule in its AGENTS.md describes; its replies in the transcript reach
 * nobody, as text bottega writes outside `chat_post` reaches nobody. In chat
 * mode (`--mode chat`) every reply counts as said.
 *
 * pi counts its reply inside the model's window and bottega does not — a
 * screen is the prompt, and the reply is thrown away — so the same `--context`
 * means the same prompt only if pi's window is the context plus room to
 * answer. That room is pi's reserve, set to 65,536 tokens: the window is
 * written into a private agent directory as `context + 65,536`, and pi
 * compacts when the transcript passes the context, keeping its last
 * `keepRecentTokens` whole (pi's 20,000, or three eighths of a context under
 * 32,000). The summary is written in that room too. Given a window of just the
 * context, pi left itself one token to answer in once the transcript neared it,
 * and stopped answering; given pi's default room of 16,384, deepseek's
 * summaries hit the cap ("generation hit the token cap and the summary is
 * incomplete") from Tuesday of the week at 16k, every compaction failed, and pi
 * answered one token a turn to the end (2026-10-26).
 *
 *     node pi.ts --context 16000 --out ../.runs/pi-flash-16k
 *     node pi.ts --context 16000 --days 1 --out ../.runs/pi-smoke
 *
 * Writes `meta.json`, `steps.jsonl` (one line per turn, with its latency),
 * `tasks.jsonl` in the shape `run.ts` writes it, and `compactions.jsonl` (each
 * compaction's reason, wall time and token cost); pi's own session file is
 * kept under `pi/sessions`, the chat under `pi/im.jsonl`. Run it in a container
 * (`run.sh --pi`).
 */

import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadKeys } from "@bottega/host/store.ts";
import { addUsage, dropFiles, judge, noUsage, prepare, routingOf, type Usage } from "./drive.ts";
import { snapshot } from "./week.ts";

const { values } = parseArgs({
	options: {
		provider: { type: "string", default: "openrouter" },
		model: { type: "string", default: "deepseek/deepseek-v4.1-flash" },
		thinking: { type: "string", default: "medium" },
		context: { type: "string", default: "32000" },
		days: { type: "string", default: "5" },
		mode: { type: "string", default: "im" },
		out: { type: "string" },
		tasks: { type: "string" },
		/** Turns a task may take before it is stopped, as `run.ts --steps` caps steps. */
		steps: { type: "string", default: "30" },
	},
});
if (!values.out || !["im", "chat"].includes(values.mode)) {
	console.error(
		"usage: node pi.ts --out <dir> [--context N] [--days N] [--mode im|chat] [--model id --thinking level]",
	);
	process.exit(2);
}

loadKeys();
const im = values.mode === "im";
const run = prepare(
	values.out,
	{
		harness: "pi",
		mode: im ? "im" : "chat",
		provider: values.provider,
		model: values.model,
		thinking: values.thinking,
		context: Number(values.context),
		days: Number(values.days),
		...(routingOf() ? { routing: routingOf() } : {}),
	},
	values.tasks ? Number(values.tasks) : undefined,
);
const repo = resolve(import.meta.dirname, "..", "..", "..");
const cli = join(repo, "hosts", "pi", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");

const context = Number(values.context);
const reserve = 65_536;
// pi asks for the catalog's output limit (393,216 for DeepSeek), which no
// pinned provider serves (DeepInfra 131,072, Chutes 65,536): with no fallback
// OpenRouter answers 404. A pinned run asks for what bottega asks at most.
const routedMaxOutput = 32_768;
const keep = context < 32_000 ? Math.round((context * 3) / 8) : 20_000;
const agentDir = join(run.out, "pi", "agent");
mkdirSync(agentDir, { recursive: true });
writeFileSync(
	join(agentDir, "settings.json"),
	`${JSON.stringify({ compaction: { enabled: true, reserveTokens: reserve, keepRecentTokens: keep } }, null, 2)}\n`,
);
writeFileSync(
	join(agentDir, "models.json"),
	`${JSON.stringify({ providers: { [values.provider]: { modelOverrides: { [values.model]: { contextWindow: context + reserve, ...(routingOf() ? { compat: { openRouterRouting: routingOf() }, maxTokens: routedMaxOutput } : {}) } } } } }, null, 2)}\n`,
);

/* -- the team chat, in IM mode ---------------------------------------------------------------- */

const chat = join(run.out, "pi", "im.jsonl");
const bin = join(run.out, "pi", "bin");
if (im) {
	mkdirSync(bin, { recursive: true });
	writeFileSync(
		join(bin, "im"),
		[
			"#!/usr/bin/env python3",
			'"""im post <message> — send a message to the person in the team chat (or pipe it on stdin)."""',
			"import json, os, sys, time",
			"args = sys.argv[1:]",
			'if not args or args[0] != "post":',
			'    sys.exit("usage: im post <message>   (or: echo <message> | im post)")',
			'text = " ".join(args[1:]) if len(args) > 1 else sys.stdin.read()',
			"if not text.strip():",
			'    sys.exit("im: empty message")',
			'with open(os.environ["IM_LOG"], "a") as handle:',
			'    handle.write(json.dumps({"at": time.time(), "text": text}) + "\\n")',
			'print("sent")',
			"",
		].join("\n"),
	);
	chmodSync(join(bin, "im"), 0o755);
	writeFileSync(
		join(agentDir, "AGENTS.md"),
		"# How the person hears from you\n\n" +
			"The person you work for reads only the team chat. They never see your replies here. The only way to " +
			'reach them is the shell command `im post "<message>"`. Whenever you answer a question, report work you ' +
			"finished, or need to ask something, send it with `im post`. Text you write anywhere else reaches no one.\n",
	);
}

/** The chat messages sent since a moment, in IM mode. */
function postsSince(from: number): string[] {
	if (!existsSync(chat)) return [];
	return readFileSync(chat, "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as { at: number; text: string })
		.filter((post) => post.at * 1000 >= from)
		.map((post) => post.text);
}

/* -- talking to pi ------------------------------------------------------------------------------ */

type Event = Record<string, unknown> & { type: string };

const child: ChildProcess = spawn(
	process.execPath,
	[
		cli,
		"--mode",
		"rpc",
		"--provider",
		values.provider,
		"--model",
		values.model,
		"--thinking",
		values.thinking,
		"--session-dir",
		join(run.out, "pi", "sessions"),
		"--no-extensions",
		"--no-skills",
		"--no-prompt-templates",
		// The agent directory's AGENTS.md carries the chat rule in IM mode; the repo has none of its own.
		...(im ? [] : ["--no-context-files"]),
		"--no-approve",
		"--offline",
	],
	{
		cwd: run.workdir,
		env: {
			...process.env,
			PI_CODING_AGENT_DIR: agentDir,
			IM_LOG: chat,
			PATH: im ? `${bin}:${process.env.PATH}` : process.env.PATH,
		},
		stdio: ["pipe", "pipe", "pipe"],
	},
);
child.stderr?.on("data", (chunk: Buffer) => appendFileSync(join(run.out, "pi", "stderr.log"), chunk));

let listener: ((event: Event) => void) | undefined;
let pending = "";
child.stdout?.on("data", (chunk: Buffer) => {
	pending += chunk.toString("utf8");
	// Records end at LF and only there: a JSON string may hold U+2028.
	for (let at = pending.indexOf("\n"); at >= 0; at = pending.indexOf("\n")) {
		const line = pending.slice(0, at).replace(/\r$/, "");
		pending = pending.slice(at + 1);
		if (!line.trim()) continue;
		try {
			listener?.(JSON.parse(line) as Event);
		} catch {
			appendFileSync(join(run.out, "pi", "stdout-unparsed.log"), `${line}\n`);
		}
	}
});

function send(command: Record<string, unknown>): void {
	child.stdin?.write(`${JSON.stringify(command)}\n`);
}

interface Steer {
	afterTurns: number;
	say: string;
	before: () => void;
}

interface Turn {
	usage: Usage;
	text: string;
	calls: { name: string; args: string }[];
	ms: number;
	failed: boolean;
}

interface Compaction {
	reason: string;
	ms: number;
	ok: boolean;
	tokensBefore?: number;
	tokensAfter?: number;
	/** pi's reason, when the compaction failed. */
	error?: string;
	usage: Usage;
}

type AssistantMessage = {
	role: string;
	stopReason?: string;
	content: { type: string; text?: string; name?: string; arguments?: unknown }[];
	usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: { total: number } };
};

function usageOf(u: AssistantMessage["usage"]): Usage {
	return u
		? { input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, cost: u.cost.total }
		: noUsage();
}

/** One prompt: in, events out until pi settles, with a message steered in on the way when one is due. */
function prompt(
	say: string,
	steer: Steer | undefined,
	onTurn: (turn: Turn) => void,
	onCompaction: (compaction: Compaction) => void,
): Promise<{ texts: string[]; turns: number; failed: number; steered: number | undefined; capped: boolean }> {
	return new Promise((done) => {
		const texts: string[] = [];
		let turns = 0;
		let failed = 0;
		let steered: number | undefined;
		let capped = false;
		let turnStart = Date.now();
		let compactionStart = Date.now();
		listener = (event) => {
			if (event.type === "turn_start") {
				turnStart = Date.now();
			} else if (event.type === "turn_end") {
				turns += 1;
				const message = event.message as AssistantMessage;
				const text = message.content.flatMap((block) => (block.type === "text" ? [block.text ?? ""] : [])).join("");
				const calls = message.content.flatMap((block) =>
					block.type === "toolCall"
						? [{ name: block.name ?? "", args: JSON.stringify(block.arguments ?? {}).slice(0, 200) }]
						: [],
				);
				const broke = message.stopReason === "error";
				if (broke) failed += 1;
				if (text.trim()) texts.push(text);
				onTurn({ usage: usageOf(message.usage), text, calls, ms: Date.now() - turnStart, failed: broke });
				if (steer && steered === undefined && turns >= steer.afterTurns) {
					steer.before();
					send({ type: "steer", message: steer.say });
					steered = turns;
				}
				if (turns >= Number(values.steps) && !capped) {
					capped = true;
					send({ type: "abort" });
				}
			} else if (event.type === "compaction_start") {
				compactionStart = Date.now();
			} else if (event.type === "compaction_end") {
				const result = event.result as
					| { tokensBefore?: number; estimatedTokensAfter?: number; usage?: AssistantMessage["usage"] }
					| undefined;
				onCompaction({
					reason: String(event.reason ?? ""),
					ms: Date.now() - compactionStart,
					ok: Boolean(result),
					tokensBefore: result?.tokensBefore,
					tokensAfter: result?.estimatedTokensAfter,
					...(result ? {} : { error: String(event.errorMessage ?? (event.aborted ? "aborted" : "")) }),
					usage: usageOf(result?.usage),
				});
			} else if (event.type === "agent_settled") {
				listener = undefined;
				done({ texts, turns, failed, steered, capped });
			} else if (event.type === "response" && event.success === false) {
				appendFileSync(join(run.out, "pi", "errors.log"), `${JSON.stringify(event)}\n`);
			}
		};
		send({ type: "prompt", message: say });
	});
}

/**
 * A prompt that got no answer at all — every turn a provider error, as in a
 * network outage — is sent again after a wait, for up to half an hour; past
 * that the run stops rather than record tasks the agent never saw.
 */
async function promptPatiently(
	say: string,
	steer: Steer | undefined,
	onTurn: (turn: Turn) => void,
	onCompaction: (compaction: Compaction) => void,
): ReturnType<typeof prompt> {
	let waited = 0;
	for (let wait = 30_000; ; wait = Math.min(wait * 2, 300_000)) {
		const result = await prompt(say, steer, onTurn, onCompaction);
		if (result.turns > result.failed || result.turns === 0) return result;
		if (waited >= 30 * 60_000) {
			console.error("pi: no answer from the provider for 30 minutes; stopping the run");
			child.kill();
			process.exit(1);
		}
		console.error(`pi: every turn failed; asking again in ${wait / 1000} s`);
		await new Promise((resume) => setTimeout(resume, wait));
		waited += wait;
	}
}

/* -- the week ---------------------------------------------------------------------------------- */

const IM_POST = /\bim\s+post\b/;
let step = 0;
const started = Date.now();
console.log(
	`marathon on pi · ${values.model} · ${values.mode} mode · compacts past ${context} tokens of transcript, keeps ${keep} · ` +
		`${run.tasks.length} tasks · ${run.meta.commit}`,
);
for (const [at, { day, task }] of run.tasks.entries()) {
	const before = snapshot(run.workdir);
	const startedAt = Date.now();
	const usage = noUsage();
	let taskStep = 0;
	let wrongPath = 0;
	let compactions = 0;
	const onTurn = (turn: Turn) => {
		step += 1;
		taskStep += 1;
		addUsage(usage, turn.usage);
		const posted = turn.calls.some((call) => IM_POST.test(call.args));
		// A reply written for the person but not sent: in IM mode, nobody reads it.
		const stray = im && !posted && turn.text.trim().length >= 40;
		if (stray) wrongPath += 1;
		run.log("steps.jsonl", {
			task: task.id,
			day,
			index: at + 1,
			step,
			taskStep,
			ms: turn.ms,
			calls: turn.calls,
			text: turn.text.slice(0, 200),
			...(stray ? { wrongPath: true } : {}),
			...(turn.failed ? { failed: true } : {}),
			usage: turn.usage,
		});
	};
	const onCompaction = (compaction: Compaction) => {
		compactions += 1;
		addUsage(usage, compaction.usage);
		run.log("compactions.jsonl", { task: task.id, day, index: at + 1, at: Date.now(), ...compaction });
	};
	const urgent = task.interrupt;
	const first = await promptPatiently(
		task.say,
		urgent && {
			afterTurns: urgent.beforeStep - 1,
			say: urgent.say,
			before: () => dropFiles(run.workdir, urgent.append),
		},
		onTurn,
		onCompaction,
	);
	const texts = [...first.texts];
	let interrupted = urgent && first.steered !== undefined ? { at: first.steered, midWork: true } : undefined;
	// Settled before the interruption was due: it arrives as the next word instead.
	if (urgent && !interrupted) {
		dropFiles(run.workdir, urgent.append);
		interrupted = { at: taskStep, midWork: false };
		const second = await promptPatiently(urgent.say, undefined, onTurn, onCompaction);
		texts.push(...second.texts);
	}
	judge(run, day, at + 1, task, before, {
		posts: im ? postsSince(startedAt) : texts,
		steps: taskStep,
		ended: first.capped ? "cap" : "yielded",
		usage,
		startedAt,
		interrupted,
		extra: { compactions, ...(im ? { wrongPath } : {}) },
	});
}
child.kill();
run.finish();
console.log(`done in ${Math.round((Date.now() - started) / 60000)} min`);
