/** A bottega session that stays up: the desktop's loop, headless, for a person who talks to it through files.
 *
 *     BOTTEGA_HOME=<state>/home node dogfood/host.ts --state <state> --workdir <project>
 *
 * The loop is the desktop's own (`bottega/src/session.ts`): a line from the
 * person, steps until the agent yields, then idle until the person speaks or
 * the inbox wakes it. What the desktop's window does, files do here, all under
 * `--state`, which is a bind mount the host machine reads:
 *
 * - `mail/*.json` — what the person sends: `{ "say": "…" }` or `{ "stop": true }`,
 *   taken in name order and removed once handled. `df.ts` writes them.
 * - `posts.jsonl` — every turn of the conversation and every note the loop makes.
 * - `actions.jsonl` — every action the agent took, as the journal records it.
 * - `status.json` — working or idle, the step, what it is doing, and the cost:
 *   recorded (the catalog's price × the provider's tokens, after every step) and
 *   billed (OpenRouter's own record of each answer, looked up a minute behind).
 * - `session.json` — which workspace this is, so a restarted host reopens it.
 *
 * The session itself lives under `<state>/home/projects/`, as any bottega
 * session lives under its home. A cost cap stops the host when the recorded
 * cost reaches it: checked as each step begins, so the step that would start
 * past it is cut off as its request goes out.
 */

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { answersOf, billed, billsOf } from "../longrun/billed.ts";

const { values } = parseArgs({
	options: {
		state: { type: "string" },
		workdir: { type: "string", default: "/work/project" },
		provider: { type: "string", default: "openrouter" },
		model: { type: "string", default: "anthropic/claude-opus-5.5" },
		// The desktop's new chat: a 64k working desk, reasoning on.
		thinking: { type: "string", default: "medium" },
		context: { type: "string", default: "64000" },
		/** The desktop's standard set, and git: github needs a token and the browser a Chrome, neither of which the box has. */
		apps: { type: "string", default: "chat,files,editor,terminal,notes,tasks,journal,board,git" },
		/** Dollars, recorded; the host stops when the session has cost this much. */
		cap: { type: "string", default: "3" },
		/** Steps a turn may take before it has to come back, as the desktop allows. */
		"max-steps": { type: "string", default: "30" },
	},
});

if (!values.state) {
	console.error("usage: node host.ts --state <dir> [--workdir <project>] [--model id] [--cap dollars]");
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

const append = (file: string, record: unknown) =>
	appendFileSync(join(state, file), `${JSON.stringify({ at: Date.now(), ...(record as object) })}\n`);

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
			apps: (values.apps as string).split(",").map((app) => app.trim()),
			contextBudget: Number(values.context),
		},
		readSettings(),
		{ contextBudget: 64_000, thinking: "medium" },
	);
	const ws = await createWorkspace(Workspace.newSessionId(), config);
	writeFileSync(file, `${JSON.stringify({ id: ws.name, root: ws.root, workdir, model: config.model, cap })}\n`);
	return ws;
}

const ws = await workspace();

const status = {
	state: "idle" as "idle" | "working" | "stopped" | "capped" | "error",
	step: ws.data.step,
	doing: "",
	model: ws.data.config.model,
	recorded: 0,
	billed: null as null | { dollars: number; answers: number; of: number; providers: Record<string, number> },
	billedNote: "",
	cap,
	session: ws.root,
	pid: process.pid,
	updated: 0,
};

function recorded(): number {
	return session.ws.totalUsage()?.cost.total ?? 0;
}

function writeStatus(): void {
	status.step = session.ws.data.step;
	status.recorded = recorded();
	status.updated = Date.now();
	writeFileSync(join(state, "status.json"), `${JSON.stringify(status, null, "\t")}\n`);
}

let ending: "stopped" | "capped" | "error" | undefined;

function end(why: "stopped" | "capped" | "error", note?: string): void {
	if (ending) return;
	ending = why;
	if (note) append("posts.jsonl", { kind: "note", text: note });
	session.leave();
}

const view: Presenter = {
	turn(turn: Turn) {
		append("posts.jsonl", { kind: "turn", id: turn.id, who: turn.who, text: turn.text, step: turn.step });
	},
	note(text) {
		append("posts.jsonl", { kind: "note", text });
	},
	action(entry) {
		append("actions.jsonl", { step: entry.step, tool: entry.tool, args: entry.args.slice(0, 2000), note: entry.note });
	},
	show(doc) {
		writeFileSync(join(state, `${doc.kind}.txt`), doc.body);
	},
	busy(what) {
		status.state = what ? "working" : "idle";
		status.doing = what?.text ?? "";
		writeStatus();
		// A step is about to ask the model: past the cap, it is cut off as it goes
		// out. The session's stop is set up after this returns, so leave a tick later.
		if (what?.text.startsWith("thinking") && recorded() >= cap) {
			queueMicrotask(() =>
				end("capped", `(the session has cost $${recorded().toFixed(2)}, at its $${cap.toFixed(2)} cap — host stopped)`),
			);
		}
	},
};

const session = new Session(ws, view, { maxSteps: Number(values["max-steps"]) });
writeStatus();
append("posts.jsonl", { kind: "note", text: `(host up · ${ws.data.config.model} · session ${ws.name} · cap $${cap})` });

/** What the person sent: a line for the agent, or the word to stop. */
function readMail(): void {
	for (const name of readdirSync(mail).sort()) {
		if (!name.endsWith(".json")) continue;
		const path = join(mail, name);
		let letter: { say?: string; stop?: boolean; script?: string[] };
		try {
			letter = JSON.parse(readFileSync(path, "utf8"));
		} catch {
			continue; // still being written
		}
		rmSync(path);
		if (letter.stop) {
			end("stopped", "(stopped by the person)");
			return;
		}
		// The offline provider's turns, queued before the line that will call for them.
		for (const turn of letter.script ?? []) session.ws.pushScript(turn);
		if (letter.say !== undefined) session.submit(letter.say);
	}
}

const key = values.provider === "openrouter" ? process.env.OPENROUTER_API_KEY : undefined;

/** OpenRouter's own record of what each answer cost; a record can take half a minute to appear. */
async function lookUpBills(): Promise<void> {
	if (!key) return;
	try {
		const answers = answersOf(session.ws.root);
		// Claude answers through Anthropic's API, which gives its own message id and
		// no OpenRouter generation id: nothing to look up, and it bills at list price.
		if (answers.length && !answers.some((answer) => answer.id?.startsWith("gen-"))) {
			status.billed = null;
			status.billedNote = "no OpenRouter generation ids (Anthropic API): billed = recorded at list price";
			writeStatus();
			return;
		}
		const bills = billed(answers, await billsOf(state, answers, key));
		status.billed = {
			dollars: bills.billed,
			answers: bills.billedAnswers,
			of: bills.answers,
			providers: bills.providers,
		};
		writeStatus();
	} catch {
		// The next look tries again.
	}
}

// `docker stop`, or the machine going down: the same clean end as the person's stop.
process.on("SIGTERM", () => end("stopped", "(the host was told to stop)"));

const mailbox = setInterval(readMail, 300);
const bills = setInterval(lookUpBills, 60_000);
readMail();

try {
	await session.run();
} catch (error) {
	ending = "error";
	append("posts.jsonl", {
		kind: "note",
		text: `(host error: ${error instanceof Error ? error.message : String(error)})`,
	});
}
clearInterval(mailbox);
clearInterval(bills);
session.ws.save();
await lookUpBills();
status.state = ending ?? "stopped";
status.doing = "";
writeStatus();
process.exit(ending === "error" ? 1 : 0);
