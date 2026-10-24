/** The same day, driven through stock pi: a transcript, compacted when it fills, instead of a screen.
 *
 * One `pi --mode rpc` process holds the whole day. Each task goes in as a
 * `prompt` and runs until pi settles; the urgent message of task 9 goes in as
 * a `steer` once two of that task's turns have finished, which is pi's way of
 * interrupting work in progress. What the agent said to the person is the
 * text of its replies — pi has no chat window. The checks are the day's own.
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
 *
 * Writes `steps.jsonl` (one line per model call) and `tasks.jsonl` in the
 * shape `run.ts` writes them, so `report.ts` reads both; pi's own session file
 * is kept under `pi/sessions`. Run it in a container (`run.sh --pi`).
 */

import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadKeys } from "@bottega/host/store.ts";
import { type Check, DAY, fileIn, python, type World } from "./day.ts";

const { values } = parseArgs({
	options: {
		provider: { type: "string", default: "openrouter" },
		model: { type: "string", default: "deepseek/deepseek-v4.1-flash" },
		thinking: { type: "string", default: "medium" },
		context: { type: "string", default: "64000" },
		out: { type: "string" },
		tasks: { type: "string" },
		/** Model calls a task may take before it is stopped, as `run.ts --steps` caps steps. */
		steps: { type: "string", default: "30" },
	},
});
if (!values.out) {
	console.error("usage: node pi.ts --out <dir> [--context N] [--model id --thinking level]");
	process.exit(2);
}

loadKeys();
const repo = resolve(import.meta.dirname, "..", "..", "..");
const cli = join(repo, "hosts", "pi", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");
const out = resolve(values.out);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const workdir = join(out, "work", "shop");
cpSync(join(import.meta.dirname, "repo"), workdir, { recursive: true });

const context = Number(values.context);
const reserve = 16_384;
const keep = context < 32_000 ? Math.round((context * 3) / 8) : 20_000;
const agentDir = join(out, "pi", "agent");
mkdirSync(agentDir, { recursive: true });
writeFileSync(
	join(agentDir, "settings.json"),
	`${JSON.stringify({ compaction: { enabled: true, reserveTokens: reserve, keepRecentTokens: keep } }, null, 2)}\n`,
);
writeFileSync(
	join(agentDir, "models.json"),
	`${JSON.stringify({ providers: { [values.provider]: { modelOverrides: { [values.model]: { contextWindow: context + reserve } } } } }, null, 2)}\n`,
);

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
		join(out, "pi", "sessions"),
		"--no-extensions",
		"--no-skills",
		"--no-prompt-templates",
		"--no-context-files",
		"--no-approve",
		"--offline",
	],
	{ cwd: workdir, env: { ...process.env, PI_CODING_AGENT_DIR: agentDir }, stdio: ["pipe", "pipe", "pipe"] },
);
child.stderr?.on("data", (chunk: Buffer) => appendFileSync(join(out, "pi", "stderr.log"), chunk));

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
			appendFileSync(join(out, "pi", "stdout-unparsed.log"), `${line}\n`);
		}
	}
});

function send(command: Record<string, unknown>): void {
	child.stdin?.write(`${JSON.stringify(command)}\n`);
}

interface Usage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
}

/** One task: the prompt in, events out until pi settles, the urgent message steered in on the way. */
function runTask(
	say: string,
	steerAfterTurns: number | undefined,
	steer: string | undefined,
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
						: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
					text,
					calls,
				);
			} else if (event.type === "turn_end") {
				turns += 1;
				if (steer && steered === undefined && turns >= (steerAfterTurns ?? 0)) {
					send({ type: "steer", message: steer });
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
				appendFileSync(join(out, "pi", "errors.log"), `${JSON.stringify(event)}\n`);
			}
		};
		send({ type: "prompt", message: say });
	});
}

/* -- the day ---------------------------------------------------------------------------------- */

function log(file: string, record: unknown): void {
	appendFileSync(join(out, file), `${JSON.stringify(record)}\n`);
}

const day = values.tasks ? DAY.slice(0, Number(values.tasks)) : DAY;
const started = Date.now();
let step = 0;
console.log(`marathon on pi · ${values.model} · compacts past ${context} tokens of transcript, keeps ${keep}`);
for (const [index, task] of day.entries()) {
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
	let taskStep = 0;
	// pi has no screen to put a steered message on before its turn ends, so the
	// urgent message lands after as many finished turns as run.ts lets steps pass.
	const result = await runTask(
		task.say,
		task.interrupt ? task.interrupt.beforeStep - 1 : undefined,
		task.interrupt?.say,
		(u, text, calls) => {
			step += 1;
			taskStep += 1;
			for (const key of Object.keys(usage) as (keyof Usage)[]) usage[key] += u[key];
			log("steps.jsonl", {
				task: task.id,
				index: index + 1,
				step,
				taskStep,
				calls: calls.map((call) => ({ name: call.split(":")[0], args: call.slice(call.indexOf(":") + 1) })),
				text: text.slice(0, 200),
				usage: u,
			});
		},
	);
	const world: World = {
		workdir,
		posts: result.texts,
		testsUntouched: testsDigest() === testsAtStart,
		file: (path) => fileIn(workdir, path),
		py: (code) => python(workdir, ["-c", code]),
		run: (args) => python(workdir, args),
	};
	let check: Check;
	let urgent: Check | undefined;
	try {
		check = task.check(world);
		if (task.interrupt) urgent = task.interrupt.check(world);
	} catch (error) {
		check = { pass: false, why: `check threw: ${error instanceof Error ? error.message : String(error)}` };
	}
	log("tasks.jsonl", {
		task: task.id,
		index: index + 1,
		kind: task.kind,
		needs: task.needs,
		pass: check.pass && (urgent?.pass ?? true),
		why: check.why,
		...(urgent
			? {
					urgent,
					resumed: check,
					interrupted: { at: result.steered ?? -1, midWork: result.steered !== undefined },
				}
			: {}),
		testsUntouched: world.testsUntouched,
		ended: result.capped ? "cap" : "yielded",
		steps: taskStep,
		compactions: result.compactions,
		posts: result.texts,
		usage,
	});
	console.log(
		`${String(index + 1).padStart(2)} ${task.id.padEnd(22)} ${check.pass && (urgent?.pass ?? true) ? "PASS" : "fail"} ` +
			`${String(taskStep).padStart(3)} calls ${result.compactions ? `${result.compactions} compaction(s) ` : ""}${check.why.slice(0, 70)}` +
			`${urgent ? ` · urgent: ${urgent.pass ? "ok" : urgent.why.slice(0, 40)}` : ""}`,
	);
}
child.kill();
console.log(`done in ${Math.round((Date.now() - started) / 60000)} min`);
