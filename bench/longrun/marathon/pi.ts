/** The same week, driven through stock pi: a transcript, compacted when it fills, instead of a screen.
 *
 * One `pi --mode rpc` process holds the whole week. Each task goes in as a
 * `prompt` and runs until pi settles; a day's interruption goes in as a
 * `steer` once as many of that task's turns have finished as `run.ts` lets
 * steps pass, which is pi's way of interrupting work in progress (if the task
 * settles first, it arrives as the next prompt, as it does on bottega). What
 * the agent said to the person is the text of its replies — pi has no chat
 * window. The task is judged by `drive.ts`, as bottega's are.
 *
 * pi counts its reply inside the model's window and bottega does not — a
 * screen is the prompt, and the reply is thrown away — so the same `--context`
 * means the same prompt only if pi's window is the context plus room to
 * answer. That room is pi's own reserve, 16,384 tokens: the window is written
 * into a private agent directory as `context + 16,384`, and pi compacts when
 * the transcript passes the context, keeping its last `keepRecentTokens` whole
 * (pi's 20,000, or three eighths of a context under 32,000). Given a window of
 * just the context, pi left itself one token to answer in once the transcript
 * neared it, and stopped answering.
 *
 *     node pi.ts --context 16000 --out ../.runs/pi-flash-16k
 *     node pi.ts --context 16000 --days 1 --out ../.runs/pi-smoke
 *
 * Writes `meta.json`, `steps.jsonl` (one line per model call) and
 * `tasks.jsonl` in the shape `run.ts` writes them; pi's own session file is
 * kept under `pi/sessions`. Run it in a container (`run.sh --pi`).
 */

import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadKeys } from "@bottega/host/store.ts";
import { addUsage, dropFiles, judge, noUsage, prepare, type Usage } from "./drive.ts";
import { snapshot } from "./week.ts";

const { values } = parseArgs({
	options: {
		provider: { type: "string", default: "openrouter" },
		model: { type: "string", default: "deepseek/deepseek-v4.1-flash" },
		thinking: { type: "string", default: "medium" },
		context: { type: "string", default: "32000" },
		days: { type: "string", default: "5" },
		out: { type: "string" },
		tasks: { type: "string" },
		/** Model calls a task may take before it is stopped, as `run.ts --steps` caps steps. */
		steps: { type: "string", default: "30" },
	},
});
if (!values.out) {
	console.error("usage: node pi.ts --out <dir> [--context N] [--days N] [--model id --thinking level]");
	process.exit(2);
}

loadKeys();
const run = prepare(
	values.out,
	{
		harness: "pi",
		provider: values.provider,
		model: values.model,
		thinking: values.thinking,
		context: Number(values.context),
		days: Number(values.days),
	},
	values.tasks ? Number(values.tasks) : undefined,
);
const repo = resolve(import.meta.dirname, "..", "..", "..");
const cli = join(repo, "hosts", "pi", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");

const context = Number(values.context);
const reserve = 16_384;
const keep = context < 32_000 ? Math.round((context * 3) / 8) : 20_000;
const agentDir = join(run.out, "pi", "agent");
mkdirSync(agentDir, { recursive: true });
writeFileSync(
	join(agentDir, "settings.json"),
	`${JSON.stringify({ compaction: { enabled: true, reserveTokens: reserve, keepRecentTokens: keep } }, null, 2)}\n`,
);
writeFileSync(
	join(agentDir, "models.json"),
	`${JSON.stringify({ providers: { [values.provider]: { modelOverrides: { [values.model]: { contextWindow: context + reserve } } } } }, null, 2)}\n`,
);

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
		"--no-context-files",
		"--no-approve",
		"--offline",
	],
	{ cwd: run.workdir, env: { ...process.env, PI_CODING_AGENT_DIR: agentDir }, stdio: ["pipe", "pipe", "pipe"] },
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

/** One prompt: in, events out until pi settles, with a message steered in on the way when one is due. */
function prompt(
	say: string,
	steer: Steer | undefined,
	onCall: (usage: Usage, text: string, calls: string[]) => void,
): Promise<{ texts: string[]; turns: number; compactions: number; steered: number | undefined; capped: boolean }> {
	return new Promise((done) => {
		const texts: string[] = [];
		let turns = 0;
		let compactions = 0;
		let steered: number | undefined;
		let capped = false;
		listener = (event) => {
			if (event.type === "message_end") {
				const message = event.message as {
					role: string;
					content: { type: string; text?: string; name?: string; arguments?: unknown }[];
					usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: { total: number } };
				};
				if (message.role !== "assistant") return;
				const text = message.content.flatMap((block) => (block.type === "text" ? [block.text ?? ""] : [])).join("");
				const calls = message.content.flatMap((block) =>
					block.type === "toolCall" ? [`${block.name}:${JSON.stringify(block.arguments ?? {}).slice(0, 160)}`] : [],
				);
				if (text.trim()) texts.push(text);
				const u = message.usage;
				onCall(
					u
						? { input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, cost: u.cost.total }
						: noUsage(),
					text,
					calls,
				);
			} else if (event.type === "turn_end") {
				turns += 1;
				if (steer && steered === undefined && turns >= steer.afterTurns) {
					steer.before();
					send({ type: "steer", message: steer.say });
					steered = turns;
				}
				if (turns >= Number(values.steps) && !capped) {
					capped = true;
					send({ type: "abort" });
				}
			} else if (event.type === "compaction_end") {
				compactions += 1;
			} else if (event.type === "agent_settled") {
				listener = undefined;
				done({ texts, turns, compactions, steered, capped });
			} else if (event.type === "response" && event.success === false) {
				appendFileSync(join(run.out, "pi", "errors.log"), `${JSON.stringify(event)}\n`);
			}
		};
		send({ type: "prompt", message: say });
	});
}

/* -- the week ---------------------------------------------------------------------------------- */

let step = 0;
const started = Date.now();
console.log(
	`marathon on pi · ${values.model} · compacts past ${context} tokens of transcript, keeps ${keep} · ` +
		`${run.tasks.length} tasks · ${run.meta.commit}`,
);
for (const [at, { day, task }] of run.tasks.entries()) {
	const before = snapshot(run.workdir);
	const startedAt = Date.now();
	const usage = noUsage();
	let taskStep = 0;
	const onCall = (u: Usage, text: string, calls: string[]) => {
		step += 1;
		taskStep += 1;
		addUsage(usage, u);
		run.log("steps.jsonl", {
			task: task.id,
			day,
			index: at + 1,
			step,
			taskStep,
			calls: calls.map((call) => ({ name: call.split(":")[0], args: call.slice(call.indexOf(":") + 1) })),
			text: text.slice(0, 200),
			usage: u,
		});
	};
	const urgent = task.interrupt;
	const first = await prompt(
		task.say,
		urgent && {
			afterTurns: urgent.beforeStep - 1,
			say: urgent.say,
			before: () => dropFiles(run.workdir, urgent.append),
		},
		onCall,
	);
	const texts = [...first.texts];
	let compactions = first.compactions;
	let interrupted = urgent && first.steered !== undefined ? { at: first.steered, midWork: true } : undefined;
	// Settled before the interruption was due: it arrives as the next word instead.
	if (urgent && !interrupted) {
		dropFiles(run.workdir, urgent.append);
		interrupted = { at: taskStep, midWork: false };
		const second = await prompt(urgent.say, undefined, onCall);
		texts.push(...second.texts);
		compactions += second.compactions;
	}
	judge(run, day, at + 1, task, before, {
		posts: texts,
		steps: taskStep,
		ended: first.capped ? "cap" : "yielded",
		usage,
		startedAt,
		interrupted,
		extra: { compactions },
	});
}
child.kill();
run.finish();
console.log(`done in ${Math.round((Date.now() - started) / 60000)} min`);
