/** A bottega session that stays up for hours: the desktop's loop, headless, with everything it does on one log.
 *
 *     BOTTEGA_HOME=<state>/home node dogfood/host.ts --state <state> --workdir <project>
 *
 * The loop is the desktop's own (`bottega/src/session.ts`): a line from the
 * person, steps until the agent yields, then idle until the person speaks or
 * the inbox wakes it. One session takes task after task, so what it costs can
 * be read against how old it is. The person speaks through `mail/*.json`
 * (`df.ts` writes them); everything else goes to `events.jsonl`, one JSON
 * object a line, append-only, which `df.ts report` reads:
 *
 * - the host: `host_start` (with the versions of the box's tools, null for
 *   one missing, and the session's features), `host_exit`, and `crash` with
 *   its cause when the last host left without a clean end;
 * - the person: `say` (a task's id and round, when it was sent), `verdict`,
 *   `intervene`;
 * - the conversation: `post`, `note`, `action`;
 * - the work: `turn_start`, `turn_end`, `task_round` (when the person spoke,
 *   the first and the last reply, steps), and `step`: the session's age in
 *   steps, the task, its wall time, prompt tokens, cache read, output, recorded
 *   cost, the provider's answer id, refused and failed calls;
 * - trouble: `provider_retry` (and `recovered` once a step completes after
 *   one), `provider_error` (the loop gave up), `cut`, `empty_answer`,
 *   `screen_refused`, `hold` (a turn owing a reply held open), `step_cap` (a
 *   turn the session stopped at its step cap, as its note says, whether or
 *   not the agent had spoken), `hang` and `hang_end` (working, and
 *   no step for `--hang-minutes`), `capped`.
 *
 * `status.json` holds the running totals. Billed cost is OpenRouter's own
 * record of each answer (`billed.jsonl`), looked up behind the run; until a
 * record arrives the answer counts at the run's billed/recorded ratio, and
 * that estimate is what the cap stops on, as each step begins.
 */

import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Turn } from "@bottega/core/app.ts";
import { Workspace } from "@bottega/core/workspace.ts";
import { installApps } from "@bottega/host/apps.ts";
import { bottegaStore, loadKeys } from "@bottega/host/store.ts";
import { createWorkspace, newWorkspaceConfig } from "bottega/config.ts";
import { routeThroughEnvProxy } from "bottega/proxy.ts";
import { type Presenter, Session } from "bottega/session.ts";
import { readSettings } from "bottega/settings.ts";
import { billsOf } from "../longrun/billed.ts";

const { values } = parseArgs({
	options: {
		state: { type: "string" },
		workdir: { type: "string", default: "/work/project" },
		provider: { type: "string", default: "openrouter" },
		model: { type: "string", default: "deepseek/deepseek-v4.1-flash" },
		/** OpenRouter's provider, no fallback (`deepinfra/fp8`), or `default` for bottega's own: fp8 or finer, any provider. */
		route: { type: "string", default: "default" },
		// The desktop's new chat: a 64k working desk, reasoning on.
		thinking: { type: "string", default: "medium" },
		context: { type: "string", default: "64000" },
		/** The desktop's standard set, and git: github needs a token and the browser a Chrome, neither of which the box has. */
		apps: { type: "string", default: "chat,files,editor,terminal,notes,tasks,journal,board,git" },
		/** One more app beside those, as often as needed: an installable one such as `raft`. */
		app: { type: "string", multiple: true },
		/** Dollars billed (or estimated, before OpenRouter's record arrives); the host stops there. */
		cap: { type: "string", default: "1" },
		/** Steps a turn may take before it has to come back, as the desktop allows. */
		"max-steps": { type: "string", default: "30" },
		/**
		 * Turns the world may start in a row while nobody speaks to the agent (`SessionOptions.autoTurns`). Absent,
		 * the session's own default. A bench whose agent lives on events alone (a place it is a member of) sets it,
		 * and its dollar cap is then what stops a pair of agents waking each other.
		 */
		"auto-turns": { type: "string" },
		/** A file of standing instructions for the session: what whoever put the agent to work told it, once. */
		instructions: { type: "string" },
		/** A feature to turn on (`core/src/features.ts`), repeatable: a bench's arm, fixed when the session is made. */
		feature: { type: "string", multiple: true },
		/**
		 * Working, and no step finished for this long: a hang. Ten minutes is past
		 * the loop's own ninety-second watchdog on a silent provider and past a long
		 * test run, so what it catches is a session that has stopped moving.
		 */
		"hang-minutes": { type: "string", default: "10" },
	},
});

// What a process list in the box says of this process: its name, not where it lies or what it was started with.
process.title = "bottega";
if (!values.state) {
	console.error(
		"usage: node host.ts --state <dir> [--workdir <project>] [--model id] [--route provider] [--cap dollars] [--feature name]…",
	);
	process.exit(2);
}
const state = resolve(values.state);
if (resolve(process.env.BOTTEGA_HOME ?? "") !== join(state, "home")) {
	console.error(`BOTTEGA_HOME must be ${join(state, "home")}, so the session lands where the host machine can read it`);
	process.exit(2);
}
const mail = join(state, "mail");
mkdirSync(mail, { recursive: true });
const cap = Number(values.cap);
const hangMs = Number(values["hang-minutes"]) * 60_000;
const maxSteps = Number(values["max-steps"]);
const route =
	values.route && values.route !== "default"
		? values.route.trim().startsWith("{")
			? (JSON.parse(values.route) as Record<string, unknown>)
			: { order: [values.route], allow_fallbacks: false }
		: undefined;
// bottega's own loop reads it at every step (#36).
if (route) process.env.BOTTEGA_OPENROUTER_ROUTING = JSON.stringify(route);

const eventsFile = join(state, "events.jsonl");
type Event = Record<string, unknown> & { kind: string; at: number };
function log(kind: string, record: Record<string, unknown> = {}): void {
	appendFileSync(eventsFile, `${JSON.stringify({ at: Date.now(), kind, ...record })}\n`);
}
function events(): Event[] {
	if (!existsSync(eventsFile)) return [];
	return readFileSync(eventsFile, "utf8")
		.split("\n")
		.filter(Boolean)
		.flatMap((line) => {
			try {
				return [JSON.parse(line) as Event];
			} catch {
				return [];
			}
		});
}

/** The lines of the host's own log that say why it went away: the last error, or the last words. */
function causeOfDeath(): string {
	const file = join(state, "host.log");
	if (!existsSync(file)) return "no host log";
	const lines = readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-40);
	const error = lines.findLastIndex((line) => /error|exception|killed|out of memory|ENO|EPIPE|SIG/i.test(line));
	return (
		(error >= 0 ? lines.slice(error, error + 3) : lines.slice(-3)).join(" | ").slice(0, 600) || "the host log is empty"
	);
}

// The last host's end, as its status left it: anything but a clean end is a crash.
const previous = existsSync(join(state, "status.json"))
	? (JSON.parse(readFileSync(join(state, "status.json"), "utf8")) as { state?: string; age?: number })
	: undefined;
if (previous && !["stopped", "capped"].includes(previous.state ?? "")) {
	log("crash", { lastState: previous.state, lastStep: previous.age, cause: causeOfDeath() });
}

let session: Session | undefined;

// The loop says its retries out loud; each is a line here, and whether it recovered is the next step's to say.
let retries = 0;
const stderr = console.error.bind(console);
console.error = (...args: unknown[]) => {
	const line = args.map(String).join(" ");
	const step = (session?.ws.data.step ?? 0) + 1;
	if (line.startsWith("! inference failed")) {
		retries += 1;
		log("provider_retry", { step, message: line.slice(2, 600) });
	} else if (line.startsWith("! answer cut at the output limit")) log("cut", { step, message: line.slice(2, 300) });
	else if (line.startsWith("! an answer with no call and no text"))
		log("empty_answer", { step, message: line.slice(2, 300) });
	else if (line.startsWith("! the provider refused the screen"))
		log("screen_refused", { step, message: line.slice(2, 300) });
	stderr(...args);
};

await installApps();
if (values.provider !== "faux") {
	loadKeys();
	routeThroughEnvProxy();
}

/** The workspace this host keeps: the one it made before, or a new chat as the desktop makes one. */
async function workspace(): Promise<Workspace> {
	const file = join(state, "session.json");
	const workdir = resolve(values.workdir as string);
	if (existsSync(file)) {
		const { id } = JSON.parse(readFileSync(file, "utf8")) as { id: string };
		return Workspace.open(bottegaStore(), id, workdir);
	}
	const config = newWorkspaceConfig(
		{
			provider: values.provider,
			model: values.model,
			thinking: values.thinking as "medium",
			workdir,
			apps: [
				...(values.apps as string).split(",").map((app) => app.trim()),
				...((values.app as string[] | undefined) ?? []),
			],
			contextBudget: Number(values.context),
			...(values.instructions ? { instructions: readFileSync(values.instructions, "utf8") } : {}),
			features: values.feature,
		},
		readSettings(),
		{ contextBudget: 64_000, thinking: "medium" },
	);
	const ws = await createWorkspace(Workspace.newSessionId(), config);
	writeFileSync(file, `${JSON.stringify({ id: ws.name, root: ws.root, workdir, model: config.model })}\n`);
	return ws;
}

/**
 * What the box gives the agent's shell, asked in the project as the agent
 * would ask: a tool a restart lost shows here, not as the agent's first failed
 * commit. Each is its version, or null.
 */
function tools(): Record<string, string | null> {
	const found: Record<string, string | null> = {};
	for (const tool of ["node", "pnpm", "git", "python3", "rg", "curl"]) {
		const run = spawnSync(tool, ["--version"], { cwd: values.workdir, encoding: "utf8", timeout: 120_000 });
		const line = run.stdout?.split("\n")[0] ?? "";
		found[tool] = run.status === 0 ? (/\d+\.\d+[\w.]*/.exec(line)?.[0] ?? line.trim().slice(0, 40)) : null;
	}
	return found;
}

const ws = await workspace();
const started = Date.now();
log("host_start", {
	pid: process.pid,
	model: ws.data.config.model,
	route: route ?? "default",
	cap,
	maxSteps,
	features: ws.data.config.features ?? [],
	step: ws.data.step,
	tools: tools(),
});

/* -- the running account, rebuilt from the log so a restarted host carries on -------------------- */

interface StepRow {
	step: number;
	task?: string;
	recorded: number;
	id?: string;
	prompt: number;
	cacheRead: number;
	output: number;
}
const past = events();
const totals = {
	firstStart: (past.find((event) => event.kind === "host_start")?.at as number | undefined) ?? started,
	steps: past.filter((event) => event.kind === "step") as unknown as StepRow[],
	workingMs: past.filter((event) => event.kind === "turn_end").reduce((sum, event) => sum + Number(event.ms ?? 0), 0),
	tasks: new Set(past.filter((event) => event.kind === "say").map((event) => String(event.task))),
	bills: new Map<string, number>(),
};
let task = [...past].reverse().find((event) => event.kind === "say") as unknown as
	| { task: string; round: number; sentAt: number }
	| undefined;

/** The ratio OpenRouter has billed against what was recorded, once it has billed a few answers; until then a guess by model. */
function ratio(): number {
	let billed = 0;
	let recorded = 0;
	for (const row of totals.steps) {
		const bill = row.id ? totals.bills.get(row.id) : undefined;
		if (bill === undefined) continue;
		billed += bill;
		recorded += row.recorded;
	}
	if (recorded > 0 && totals.bills.size >= 3) return billed / recorded;
	return /claude/.test(String(ws.data.config.model)) ? 1 : 4;
}

/** Billed so far, and what the answers still waiting for their record come to, at the ratio. */
function billedNow(): { billed: number; pending: number } {
	// Claude answers through Anthropic's API, which gives no OpenRouter generation id, and bills at list price.
	if (!totals.steps.some((row) => row.id?.startsWith("gen-"))) {
		return { billed: totals.steps.reduce((sum, row) => sum + row.recorded, 0), pending: 0 };
	}
	let billed = 0;
	let pendingRecorded = 0;
	for (const row of totals.steps) {
		const bill = row.id ? totals.bills.get(row.id) : undefined;
		if (bill === undefined) pendingRecorded += row.recorded;
		else billed += bill;
	}
	return { billed, pending: pendingRecorded * ratio() };
}

const status: Record<string, unknown> = { state: "idle" };
let working = false;
let turnStarted = 0;

function writeStatus(): void {
	const now = Date.now();
	const sum = (pick: (row: StepRow) => number) => totals.steps.reduce((total, row) => total + pick(row), 0);
	const prompt = sum((row) => row.prompt);
	const bill = billedNow();
	Object.assign(status, {
		age: (session?.ws ?? ws).data.step,
		tasks: totals.tasks.size,
		model: ws.data.config.model,
		route: route ?? "default",
		upMinutes: Math.round((now - totals.firstStart) / 60_000),
		workingMinutes: Math.round((totals.workingMs + (working ? now - turnStarted : 0)) / 60_000),
		prompt,
		cacheShare: prompt ? sum((row) => row.cacheRead) / prompt : 0,
		output: sum((row) => row.output),
		recorded: sum((row) => row.recorded),
		billed: bill.billed,
		billedPending: bill.pending,
		cap,
		session: (session?.ws ?? ws).root,
		updated: now,
	});
	writeFileSync(join(state, "status.json"), `${JSON.stringify(status, null, "\t")}\n`);
}

/* -- the steps, read off the session's frames as they land --------------------------------------- */

let framesOffset = existsSync(ws.framesPath) ? statSync(ws.framesPath).size : 0;
let lastStepAt = Date.now();
let refusedThisStep = 0;
let failedThisStep = 0;
let lastHeld = JSON.stringify(ws.data.held ?? null);
let hangOpen = 0;
let turnSteps = 0;
/** The session said this turn stopped at the step cap. */
let capNoted = false;
let firstReply = 0;
let lastReply = 0;

/** The frames the loop has written since the last look: one a step. */
function newFrames(): Record<string, unknown>[] {
	const path = (session?.ws ?? ws).framesPath;
	if (!existsSync(path)) return [];
	const size = statSync(path).size;
	if (size <= framesOffset) return [];
	const fd = openSync(path, "r");
	const buffer = Buffer.alloc(size - framesOffset);
	readSync(fd, buffer, 0, buffer.length, framesOffset);
	closeSync(fd);
	const end = buffer.lastIndexOf(10);
	if (end < 0) return [];
	framesOffset += end + 1;
	return buffer
		.subarray(0, end)
		.toString("utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

function stepsDone(): void {
	for (const frame of newFrames()) {
		const now = Date.now();
		const usage = (frame.usage ?? {}) as {
			input?: number;
			output?: number;
			cacheRead?: number;
			cacheWrite?: number;
			cost?: number;
		};
		const prompt = (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
		const row: StepRow = {
			step: Number(frame.step ?? 0),
			...(task ? { task: task.task } : {}),
			recorded: usage.cost ?? 0,
			...(frame.responseId ? { id: String(frame.responseId) } : {}),
			prompt,
			cacheRead: usage.cacheRead ?? 0,
			output: usage.output ?? 0,
		};
		totals.steps.push(row);
		turnSteps += 1;
		log("step", {
			...row,
			...(task ? { round: task.round } : {}),
			ms: now - lastStepAt,
			input: usage.input ?? 0,
			cacheWrite: usage.cacheWrite ?? 0,
			cacheShare: prompt ? (usage.cacheRead ?? 0) / prompt : 0,
			refused: refusedThisStep,
			failed: failedThisStep,
		});
		lastStepAt = now;
		refusedThisStep = 0;
		failedThisStep = 0;
		if (retries) {
			log("recovered", { step: row.step, after: retries });
			retries = 0;
		}
		if (hangOpen) {
			log("hang_end", { minutes: Math.round((now - hangOpen) / 60_000) });
			hangOpen = 0;
		}
		const held = JSON.stringify((session?.ws ?? ws).data.held ?? null);
		if (held !== lastHeld && held !== "null") log("hold", { step: row.step, held: JSON.parse(held) });
		lastHeld = held;
	}
}

/* -- the presenter: the desktop's window, as lines on the log ------------------------------------ */

let ending: "stopped" | "capped" | "error" | undefined;
function end(why: "stopped" | "capped" | "error", note?: string): void {
	if (ending) return;
	ending = why;
	if (note) log("note", { text: note });
	session?.leave();
}

const view: Presenter = {
	turn(turn: Turn) {
		log("post", { id: turn.id, who: turn.who, text: turn.text, step: turn.step, ...(task ? { task: task.task } : {}) });
		if (turn.who === "agent") {
			firstReply ||= Date.now();
			lastReply = Date.now();
		}
	},
	note(text) {
		log("note", { text });
		if (text.startsWith("(stopped at ")) capNoted = true;
		if (/the agent hit an error/.test(text)) {
			log("provider_error", { step: session?.ws.data.step, message: text.slice(0, 600), recovered: false });
			retries = 0;
		}
	},
	action(entry) {
		log("action", {
			step: entry.step,
			tool: entry.tool,
			args: entry.args.slice(0, 2000),
			note: entry.note.slice(0, 2000),
		});
		if (entry.note.startsWith("[refused]") || /^\S+ rejected:/.test(entry.note)) refusedThisStep += 1;
		else if (/^\S+ failed:/.test(entry.note)) failedThisStep += 1;
	},
	show(doc) {
		writeFileSync(join(state, `${doc.kind}.txt`), doc.body);
	},
	busy(what) {
		stepsDone();
		const now = Date.now();
		if (what && !working) {
			working = true;
			turnStarted = now;
			turnSteps = 0;
			capNoted = false;
			lastStepAt = now;
			log("turn_start", { step: session?.ws.data.step, ...(task ? { task: task.task, round: task.round } : {}) });
		} else if (!what && working) {
			working = false;
			totals.workingMs += now - turnStarted;
			// The session says when the cap stopped a turn. Counting steps cannot:
			// a turn may run past the cap, and an error past it is not the cap's.
			const capped = capNoted && !ending;
			if (capped) {
				log("step_cap", {
					step: session?.ws.data.step,
					steps: turnSteps,
					...(task ? { task: task.task, round: task.round } : {}),
				});
			}
			log("turn_end", {
				step: session?.ws.data.step,
				steps: turnSteps,
				ms: now - turnStarted,
				capped,
				...(task ? { task: task.task } : {}),
			});
			if (task) {
				log("task_round", {
					task: task.task,
					round: task.round,
					sentAt: task.sentAt,
					firstReplyS: firstReply ? (firstReply - task.sentAt) / 1000 : null,
					finalPostS: lastReply ? (lastReply - task.sentAt) / 1000 : null,
					steps: turnSteps,
					capped,
				});
			}
			firstReply = 0;
			lastReply = 0;
		}
		status.state = what ? "working" : "idle";
		status.doing = what?.text ?? "";
		writeStatus();
		// A step is about to ask the model: past the cap, it is cut off as it goes
		// out. The session's stop is set up after this returns, so leave a tick later.
		if (what?.text.startsWith("thinking")) {
			const bill = billedNow();
			const spent = bill.billed + bill.pending;
			if (spent >= cap) {
				log("capped", { step: session?.ws.data.step, billed: bill.billed, estimated: bill.pending, cap });
				queueMicrotask(() =>
					end("capped", `(the session has cost ~$${spent.toFixed(3)} billed, at its $${cap} cap — host stopped)`),
				);
			}
		}
	},
};

const autoTurns = values["auto-turns"] ? Number(values["auto-turns"]) : undefined;
session = new Session(ws, view, { maxSteps, ...(autoTurns ? { autoTurns } : {}) });
writeStatus();

/* -- the mailbox --------------------------------------------------------------------------------- */

interface Letter {
	say?: string;
	task?: string;
	round?: number;
	sentAt?: number;
	stop?: boolean;
	script?: string[];
	verdict?: { task: string; verdict: string; note?: string };
	intervene?: string;
}

function readMail(): void {
	for (const name of readdirSync(mail).sort()) {
		if (!name.endsWith(".json")) continue;
		const path = join(mail, name);
		let letter: Letter;
		try {
			letter = JSON.parse(readFileSync(path, "utf8"));
		} catch {
			continue; // still being written
		}
		rmSync(path);
		if (letter.verdict) log("verdict", letter.verdict);
		if (letter.intervene) log("intervene", { text: letter.intervene });
		if (letter.stop) {
			end("stopped", "(stopped by the person)");
			return;
		}
		// The offline provider's turns, queued before the line that will call for them.
		for (const turn of letter.script ?? []) session?.ws.pushScript(turn);
		if (letter.say !== undefined) {
			task = {
				task: letter.task ?? `T${totals.tasks.size + 1}`,
				round: letter.round ?? 0,
				sentAt: letter.sentAt ?? Date.now(),
			};
			totals.tasks.add(task.task);
			log("say", { ...task, text: letter.say, whileWorking: working });
			session?.submit(letter.say);
		}
	}
}

/* -- clocks: the mailbox, the bills, a hang ------------------------------------------------------ */

const key = values.provider === "openrouter" ? process.env.OPENROUTER_API_KEY : undefined;

async function lookUpBills(): Promise<void> {
	if (!key) return;
	const answers = totals.steps.flatMap((row) =>
		row.id?.startsWith("gen-") && !totals.bills.has(row.id) ? [{ id: row.id, recorded: row.recorded }] : [],
	);
	if (!answers.length) return;
	try {
		for (const [id, bill] of await billsOf(state, answers, key)) totals.bills.set(id, bill.cost);
		writeStatus();
	} catch {
		// The next look tries again.
	}
}

// What a restarted host already looked up.
if (existsSync(join(state, "billed.jsonl"))) {
	for (const line of readFileSync(join(state, "billed.jsonl"), "utf8").split("\n").filter(Boolean)) {
		const bill = JSON.parse(line) as { id: string; cost: number };
		totals.bills.set(bill.id, bill.cost);
	}
}

function watchHang(): void {
	if (!working || hangOpen) return;
	const since = Math.max(lastStepAt, turnStarted);
	if (Date.now() - since > hangMs) {
		hangOpen = since;
		log("hang", {
			step: session?.ws.data.step,
			minutes: Math.round((Date.now() - since) / 60_000),
			doing: status.doing,
		});
	}
}

// `docker stop`, or the machine going down: the same clean end as the person's stop.
process.on("SIGTERM", () => end("stopped", "(the host was told to stop)"));

const clocks = [setInterval(readMail, 300), setInterval(lookUpBills, 20_000), setInterval(watchHang, 30_000)];
readMail();

try {
	await session.run();
} catch (error) {
	ending = "error";
	log("note", { text: `(host error: ${error instanceof Error ? error.message : String(error)})` });
}
for (const clock of clocks) clearInterval(clock);
session.ws.save();
stepsDone();
await lookUpBills();
status.state = ending ?? "stopped";
status.doing = "";
writeStatus();
log("host_exit", { why: status.state, upMinutes: Math.round((Date.now() - started) / 60_000) });
process.exit(ending === "error" ? 1 : 0);
