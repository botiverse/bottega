/** Talk to a dogfood session from this machine: start one in a container, say, read, stop.
 *
 *     node dogfood/df.ts start <name> --project <path or git url> [--model id] [--cap 3]
 *     node dogfood/df.ts say <name> "fix the flaky test in tests/test_io.py"
 *     node dogfood/df.ts wait <name>          # until the agent's turn is over
 *     node dogfood/df.ts read <name>          # its new posts, and a status line
 *     node dogfood/df.ts diff <name>          # what it changed in its clone
 *     node dogfood/df.ts stop <name>
 *
 * A session is a folder, `.sessions/<name>/`: the project's clone (`project/`,
 * on a branch `dogfood/<name>`, no remote), the host's state (`mail/`,
 * `posts.jsonl`, `status.json`…, see `host.ts`) and the bottega session under
 * `home/`. The container sees the clone and the state, this repository
 * read-only, and the OpenRouter key as an environment variable of the host
 * process; nothing else of this machine — no git credentials, no GitHub token.
 */

import { execFileSync, spawnSync } from "node:child_process";
import {
	appendFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const here = import.meta.dirname;
export const SESSIONS = process.env.DOGFOOD_SESSIONS ?? join(here, ".sessions");
const IMAGE = "bottega-dogfood:1";

export function stateOf(name: string): string {
	if (!/^[a-z0-9][a-z0-9-]*$/.test(name))
		throw new Error(`a session name is lowercase letters, digits and dashes: '${name}'`);
	return join(SESSIONS, name);
}

/** A letter for the host: written whole, then renamed into the mailbox, so the host never reads half of one. */
export function post(state: string, letter: { say?: string; stop?: boolean; script?: string[] }): void {
	const mail = join(state, "mail");
	mkdirSync(mail, { recursive: true });
	const name = `${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
	writeFileSync(join(mail, `${name}.tmp`), JSON.stringify(letter));
	renameSync(join(mail, `${name}.tmp`), join(mail, `${name}.json`));
}

export interface Status {
	state: string;
	step: number;
	doing: string;
	model: string;
	recorded: number;
	billed: null | { dollars: number; answers: number; of: number; providers: Record<string, number> };
	billedNote?: string;
	cap: number;
	updated: number;
}

export function status(state: string): Status | undefined {
	const file = join(state, "status.json");
	if (!existsSync(file)) return undefined;
	try {
		return JSON.parse(readFileSync(file, "utf8")) as Status;
	} catch {
		return undefined;
	}
}

export function statusLine(name: string, s: Status | undefined): string {
	if (!s) return `[${name}: no status yet]`;
	const bill = s.billed
		? ` · billed $${s.billed.dollars.toFixed(2)} (${s.billed.answers}/${s.billed.of} answers${Object.keys(s.billed.providers).length ? `, ${Object.keys(s.billed.providers).join("/")}` : ""})`
		: s.billedNote
			? " · billed = recorded (Claude, list price)"
			: "";
	const doing = s.state === "working" && s.doing ? ` · ${s.doing.slice(0, 80)}` : "";
	return `[${name}: ${s.state} · step ${s.step}${doing} · recorded $${s.recorded.toFixed(2)}${bill} · cap $${s.cap}]`;
}

/** Whether the mailbox still holds letters the host has not taken. */
function pending(state: string): boolean {
	const mail = join(state, "mail");
	return existsSync(mail) && readdirSync(mail).some((name) => name.endsWith(".json"));
}

/** The lines of the conversation and the loop's notes since the last read, as the person reads them. */
export function readNew(state: string, all = false): string[] {
	const file = join(state, "posts.jsonl");
	if (!existsSync(file)) return [];
	const cursorFile = join(state, "read.cursor");
	const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
	const from = all || !existsSync(cursorFile) ? 0 : Number(readFileSync(cursorFile, "utf8")) || 0;
	writeFileSync(cursorFile, String(lines.length));
	const out: string[] = [];
	for (const line of lines.slice(from)) {
		const post = JSON.parse(line) as { kind: string; who?: string; text: string; step?: number };
		// A turn records the step it was said in, counted from 0; the status counts steps taken.
		if (post.kind === "turn" && post.who === "agent") out.push(`agent (step ${(post.step ?? 0) + 1}): ${post.text}`);
		else if (post.kind === "turn" && all) out.push(`${post.who}: ${post.text}`);
		else if (post.kind === "note") out.push(post.text);
	}
	return out;
}

/**
 * Until the agent's turn is over: the mailbox is empty, and the host is not
 * working (idle, or ended), at least a moment after the last letter was taken.
 */
export async function waitIdle(state: string, seconds: number, running: () => boolean): Promise<Status | undefined> {
	const deadline = Date.now() + seconds * 1000;
	let quietSince = 0;
	for (;;) {
		const s = status(state);
		const ended = s && ["stopped", "capped", "error"].includes(s.state);
		const idle = !pending(state) && s && s.state !== "working";
		if (ended || !running()) return s;
		if (idle) {
			quietSince ||= Date.now();
			// The loop gathers a burst before it starts a turn: idle has to last.
			if (Date.now() - quietSince > 2500) return s;
		} else quietSince = 0;
		if (Date.now() > deadline) return s;
		await new Promise((done) => setTimeout(done, 500));
	}
}

function docker(args: string[]): string {
	return execFileSync("docker", args, { encoding: "utf8" }).trim();
}

function containerOf(name: string): string {
	return `dogfood-${name}`;
}

function running(name: string): boolean {
	const r = spawnSync("docker", ["inspect", "-f", "{{.State.Running}}", containerOf(name)], { encoding: "utf8" });
	return r.status === 0 && r.stdout.trim() === "true";
}

function openRouterKey(): string {
	if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
	const env = join(process.env.BOTTEGA_HOME ?? join(homedir(), ".bottega"), ".env");
	const line = existsSync(env)
		? readFileSync(env, "utf8")
				.split("\n")
				.find((l) => l.startsWith("OPENROUTER_API_KEY="))
		: undefined;
	if (!line) throw new Error("no OPENROUTER_API_KEY in the environment or ~/.bottega/.env");
	return line.slice("OPENROUTER_API_KEY=".length).trim().replace(/^"|"$/g, "");
}

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

/** The project's clone: the source at its current commit, on a branch of its own, with no remote to push to. */
function clone(source: string, project: string, name: string): string {
	execFileSync("git", ["clone", "--quiet", "--no-hardlinks", source, project], { stdio: "inherit" });
	for (const remote of git(project, "remote").split("\n").filter(Boolean)) git(project, "remote", "remove", remote);
	git(project, "checkout", "--quiet", "-b", `dogfood/${name}`);
	git(project, "config", "user.name", "bottega dogfood");
	git(project, "config", "user.email", "dogfood@bottega.invalid");
	return git(project, "rev-parse", "HEAD");
}

async function start(
	name: string,
	options: { project?: string; model?: string; provider?: string; cap?: string },
): Promise<void> {
	const state = stateOf(name);
	if (running(name)) throw new Error(`${name} is running already`);
	const resume = existsSync(join(state, "project.json"));
	const project = join(state, "project");
	// A session keeps the provider, model and cap it was started with; a flag on a resume changes them.
	const before = resume
		? (JSON.parse(readFileSync(join(state, "project.json"), "utf8")) as {
				provider?: string;
				model?: string;
				cap?: number;
			})
		: {};
	const provider = options.provider ?? before.provider ?? "openrouter";
	const model = options.model ?? before.model ?? (provider === "faux" ? "faux" : "anthropic/claude-opus-5.5");
	const cap = options.cap !== undefined ? Number(options.cap) : (before.cap ?? 3);
	if (!resume) {
		if (!options.project) throw new Error("start needs --project <path or git url> for a new session");
		mkdirSync(join(state, "home"), { recursive: true });
		const base = clone(String(options.project), project, name);
		const catalog = join(process.env.BOTTEGA_HOME ?? join(homedir(), ".bottega"), "catalog");
		if (existsSync(catalog)) cpSync(catalog, join(state, "home", "catalog"), { recursive: true });
		writeFileSync(
			join(state, "project.json"),
			`${JSON.stringify({ source: options.project, base, branch: `dogfood/${name}`, provider, model, cap })}\n`,
		);
	} else {
		const kept = JSON.parse(readFileSync(join(state, "project.json"), "utf8"));
		writeFileSync(join(state, "project.json"), `${JSON.stringify({ ...kept, provider, model, cap })}\n`);
	}
	const node = process.env.DOGFOOD_NODE ?? join(here, ".cache", "node");
	if (!existsSync(join(node, "bin", "node"))) throw new Error(`no Linux node at ${node}: run dogfood/fetch.sh first`);
	const repo = resolve(here, "..", "..");
	const host = [
		"node dogfood/host.ts --state /state --workdir /work/project",
		`--provider ${provider}`,
		`--model ${model}`,
		`--cap ${cap}`,
	].join(" ");
	// The last run's status is not this one's: start waits for the new host to write its own.
	rmSync(join(state, "status.json"), { force: true });
	docker([
		"run",
		"-d",
		"--rm",
		"--name",
		containerOf(name),
		"--label",
		"bottega.dogfood=1",
		"-v",
		`${repo}:/repo:ro`,
		"-v",
		`${node}:/opt/node:ro`,
		"-v",
		`${state}:/state`,
		"-v",
		`${project}:/work/project`,
		"-e",
		"HOME=/root",
		"-e",
		"BOTTEGA_HOME=/state/home",
		"-e",
		"PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin",
		...(provider === "openrouter" ? ["-e", `OPENROUTER_API_KEY=${openRouterKey()}`] : []),
		"-w",
		"/repo/bench",
		IMAGE,
		"sh",
		"-c",
		`exec ${host} >> /state/host.log 2>&1`,
	]);
	appendFileSync(join(state, "host.log"), "");
	for (let tries = 0; tries < 60 && !status(state); tries += 1) await new Promise((done) => setTimeout(done, 500));
	console.log(`${resume ? "resumed" : "started"} ${name} in ${containerOf(name)}`);
	console.log(`  clone:   ${project} (branch dogfood/${name})`);
	console.log(`  state:   ${state}`);
	console.log(statusLine(name, status(state)));
}

function diff(name: string, full: boolean): void {
	const state = stateOf(name);
	const project = join(state, "project");
	const { base } = JSON.parse(readFileSync(join(state, "project.json"), "utf8")) as { base: string };
	console.log(git(project, "status", "--short", "--branch"));
	const log = git(project, "log", "--oneline", `${base}..HEAD`);
	console.log(log ? `\ncommits since the clone:\n${log}` : "\nno commits since the clone");
	const changes = full ? git(project, "diff", base) : git(project, "diff", "--stat", base);
	console.log(`\n${changes || "no change against the clone's commit"}`);
}

async function main(): Promise<void> {
	const [verb, name, ...rest] = process.argv.slice(2);
	const { values, positionals } = parseArgs({
		args: rest,
		allowPositionals: true,
		options: {
			project: { type: "string" },
			model: { type: "string" },
			provider: { type: "string" },
			cap: { type: "string" },
			script: { type: "string", multiple: true },
			wait: { type: "boolean" },
			timeout: { type: "string", default: "1800" },
			all: { type: "boolean" },
			full: { type: "boolean" },
		},
	});
	if (verb === "list") {
		for (const entry of existsSync(SESSIONS) ? readdirSync(SESSIONS) : [])
			console.log(`${running(entry) ? "up  " : "down"} ${statusLine(entry, status(join(SESSIONS, entry)))}`);
		return;
	}
	if (!verb || !name) {
		console.error("usage: node dogfood/df.ts start|say|wait|read|status|diff|logs|stop <name> [...] | list");
		process.exit(2);
	}
	const state = stateOf(name);
	if (verb === "start") return start(name, values);
	if (!existsSync(state)) throw new Error(`no session '${name}' under ${SESSIONS}`);
	if (verb === "say") {
		const text = positionals.join(" ");
		if (!text && !values.script) throw new Error('say needs the words: df.ts say <name> "…"');
		if (!running(name)) console.error(`(${name} is not running: the line waits for the next start)`);
		post(state, { say: text, ...(values.script ? { script: values.script } : {}) });
		if (values.wait) {
			const s = await waitIdle(state, Number(values.timeout), () => running(name));
			for (const line of readNew(state)) console.log(line);
			console.log(statusLine(name, s));
		} else console.log("sent");
	} else if (verb === "wait") {
		console.log(statusLine(name, await waitIdle(state, Number(values.timeout), () => running(name))));
	} else if (verb === "read") {
		for (const line of readNew(state, values.all)) console.log(line);
		console.log(`${statusLine(name, status(state))}${running(name) ? "" : " (host not running)"}`);
	} else if (verb === "status") {
		console.log(`${statusLine(name, status(state))}${running(name) ? "" : " (host not running)"}`);
	} else if (verb === "diff") {
		diff(name, Boolean(values.full));
	} else if (verb === "logs") {
		console.log(readFileSync(join(state, "host.log"), "utf8").split("\n").slice(-40).join("\n"));
	} else if (verb === "stop") {
		post(state, { stop: true });
		for (let tries = 0; tries < 240 && running(name); tries += 1) await new Promise((done) => setTimeout(done, 500));
		if (running(name)) {
			console.error("(the host did not stop within two minutes: stopping the container)");
			docker(["stop", containerOf(name)]);
		}
		for (const line of readNew(state)) console.log(line);
		console.log(statusLine(name, status(state)));
		diff(name, false);
	} else {
		console.error(`unknown verb '${verb}'`);
		process.exit(2);
	}
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
