/** Talk to a dogfood session from this machine: start it in a container, give it tasks, judge them, read the account.
 *
 *     node dogfood/df.ts start <name> --project <path or git url> [--model id] [--route p] [--cap dollars] [--feature f]…
 *     node dogfood/df.ts say <name> "fix the flaky test in tests/test_io.py"     # a new task: prints its id
 *     node dogfood/df.ts wait <name>                                            # until the turn is over
 *     node dogfood/df.ts read <name>                                            # new posts, running totals
 *     node dogfood/df.ts diff <name>                                            # what it changed in its clone
 *     node dogfood/df.ts accept <name> T3 | reject <name> T3 ["why"]
 *     node dogfood/df.ts rework <name> T3 "the test still fails on empty input"   # the verdict, and the next round
 *     node dogfood/df.ts intervene <name> "restarted it: the clone had a lock file"
 *     node dogfood/df.ts report <name>                                          # stability, tasks, cost against age
 *     node dogfood/df.ts stop <name>
 *
 * A session is a folder, `.sessions/<name>/`: the project's clone (`project/`,
 * on a branch `dogfood/<name>`, no remote), the host's state — `events.jsonl`,
 * the one log of everything (see `host.ts`), `status.json`, `mail/` — and the
 * bottega session under `home/`. The container sees the clone and the state,
 * this repository read-only, and the OpenRouter key as an environment variable
 * of the host process; nothing else of this machine — no git credentials, no
 * GitHub token.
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
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { FEATURES, isFeature } from "@bottega/core/features.ts";
import { billsOf } from "../longrun/billed.ts";

const here = import.meta.dirname;
export const SESSIONS = process.env.DOGFOOD_SESSIONS ?? join(here, ".sessions");
const IMAGE = "bottega-dogfood:1";

/** What a session runs on unless told otherwise: the cheap model, pinned, and its cap. */
const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash";
const DEFAULT_ROUTES: Record<string, string> = { "deepseek/": "deepinfra/fp8" };
const capFor = (model: string) => (/claude-opus/.test(model) ? 2 : 1);

export function stateOf(name: string): string {
	if (!/^[a-z0-9][a-z0-9-]*$/.test(name))
		throw new Error(`a session name is lowercase letters, digits and dashes: '${name}'`);
	return join(SESSIONS, name);
}

export interface Letter {
	say?: string;
	task?: string;
	round?: number;
	sentAt?: number;
	stop?: boolean;
	script?: string[];
	verdict?: { task: string; verdict: string; note?: string };
	intervene?: string;
}

/** A letter for the host: written whole, then renamed into the mailbox, so the host never reads half of one. */
export function post(state: string, letter: Letter): void {
	const mail = join(state, "mail");
	mkdirSync(mail, { recursive: true });
	const name = `${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
	writeFileSync(join(mail, `${name}.tmp`), JSON.stringify(letter));
	renameSync(join(mail, `${name}.tmp`), join(mail, `${name}.json`));
}

/** A line of the log: whatever its kind carries. */
export type Event = Record<string, any> & { kind: string; at: number };

export function events(state: string): Event[] {
	const file = join(state, "events.jsonl");
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8")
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

export interface Status {
	state: string;
	age: number;
	tasks: number;
	doing?: string;
	model: string;
	upMinutes: number;
	workingMinutes: number;
	prompt: number;
	cacheShare: number;
	output: number;
	recorded: number;
	billed: number;
	billedPending: number;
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

const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const minutes = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}m` : `${m}m`);

export function statusLine(name: string, s: Status | undefined): string {
	if (!s) return `[${name}: no status yet]`;
	const doing = s.state === "working" && s.doing ? ` · ${s.doing.slice(0, 60)}` : "";
	const pending = s.billedPending > 0.0005 ? ` (+~$${s.billedPending.toFixed(3)} pending)` : "";
	return (
		`[${name}: ${s.state}${doing} · age ${s.age} steps · ${s.tasks} task(s) · up ${minutes(s.upMinutes)}` +
		` (working ${minutes(s.workingMinutes)}) · prompt ${k(s.prompt)} tok, cache ${Math.round(s.cacheShare * 100)}%` +
		` · out ${k(s.output)} · recorded $${s.recorded.toFixed(3)} · billed $${s.billed.toFixed(3)}${pending} · cap $${s.cap}]`
	);
}

/** The letters the host has not taken yet. */
function pending(state: string): Letter[] {
	const mail = join(state, "mail");
	if (!existsSync(mail)) return [];
	return readdirSync(mail)
		.filter((name) => name.endsWith(".json"))
		.flatMap((name) => {
			try {
				return [JSON.parse(readFileSync(join(mail, name), "utf8")) as Letter];
			} catch {
				return [];
			}
		});
}

/** The posts and notes since the last read, as the person reads them. */
export function readNew(state: string, all = false): string[] {
	const list = events(state);
	const cursorFile = join(state, "read.cursor");
	const from = all || !existsSync(cursorFile) ? 0 : Number(readFileSync(cursorFile, "utf8")) || 0;
	writeFileSync(cursorFile, String(list.length));
	const out: string[] = [];
	for (const event of list.slice(from)) {
		if (event.kind === "post" && event.who === "agent")
			// A turn records the step it was said in, counted from 0; the account counts steps taken.
			out.push(`agent${event.task ? ` [${event.task}]` : ""} (step ${(event.step ?? 0) + 1}): ${event.text}`);
		else if (event.kind === "post" && all) out.push(`${event.who}: ${event.text}`);
		else if (event.kind === "note") out.push(String(event.text));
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
		const idle = !pending(state).length && s && s.state !== "working";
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

/** The next task's id: one past every task the log and the mailbox know. */
export function nextTask(state: string): string {
	const ids = [
		...events(state)
			.filter((event) => event.kind === "say")
			.map((event) => String(event.task)),
		...pending(state).flatMap((letter) => (letter.task ? [letter.task] : [])),
	];
	const highest = Math.max(0, ...ids.map((id) => Number(id.replace(/^T/, "")) || 0));
	return `T${highest + 1}`;
}

/** The round a task is in: how many times the person has sent it back. */
function roundOf(state: string, taskId: string): number {
	const rounds = [
		...events(state).filter((event) => event.kind === "say" && event.task === taskId),
		...pending(state).filter((letter) => letter.say !== undefined && letter.task === taskId),
	].map((said) => Number(said.round ?? 0));
	if (!rounds.length) throw new Error(`no task ${taskId} in this session`);
	return Math.max(...rounds);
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

interface Settings {
	provider: string;
	model: string;
	route: string;
	cap: number;
	/** The features the session was made with, an arm's, fixed for its life; absent in a session made before they were recorded. */
	features?: string[];
}

/** How a session's features read on its settings line. */
const featuresLine = (features: string[] | undefined) =>
	features?.length ? `features ${features.join(", ")}` : "no features";

async function start(
	name: string,
	options: { project?: string; model?: string; provider?: string; route?: string; cap?: string; feature?: string[] },
): Promise<void> {
	const state = stateOf(name);
	if (running(name)) throw new Error(`${name} is running already`);
	// A container that ended — a stop, or a crash past its restarts — is gone before a new one takes the name.
	spawnSync("docker", ["rm", "-f", containerOf(name)], { stdio: "ignore" });
	const resume = existsSync(join(state, "project.json"));
	const project = join(state, "project");
	// A session keeps the provider, model, route and cap it was started with; a flag on a resume changes them.
	const before = (resume ? JSON.parse(readFileSync(join(state, "project.json"), "utf8")) : {}) as Partial<Settings>;
	const provider = options.provider ?? before.provider ?? "openrouter";
	const model = options.model ?? before.model ?? (provider === "faux" ? "faux" : DEFAULT_MODEL);
	const route =
		options.route ??
		before.route ??
		Object.entries(DEFAULT_ROUTES).find(([prefix]) => model.startsWith(prefix))?.[1] ??
		"default";
	const cap = options.cap !== undefined ? Number(options.cap) : (before.cap ?? capFor(model));
	// The features are the workspace's, set when it is made: a resume can only name the same ones.
	const features = options.feature ?? before.features ?? [];
	const unknown = features.filter((feature) => !isFeature(feature));
	if (unknown.length)
		throw new Error(`no feature named ${unknown.join(", ")} — the features are ${Object.keys(FEATURES).join(", ")}`);
	if (resume && options.feature && options.feature.join(",") !== (before.features ?? []).join(","))
		throw new Error(`${name} was made with ${featuresLine(before.features)}; a session's features are fixed`);
	if (!resume) {
		if (!options.project) throw new Error("start needs --project <path or git url> for a new session");
		mkdirSync(join(state, "home"), { recursive: true });
		const base = clone(String(options.project), project, name);
		const catalog = join(process.env.BOTTEGA_HOME ?? join(homedir(), ".bottega"), "catalog");
		if (existsSync(catalog)) cpSync(catalog, join(state, "home", "catalog"), { recursive: true });
		writeFileSync(
			join(state, "project.json"),
			`${JSON.stringify({ source: options.project, base, branch: `dogfood/${name}`, provider, model, route, cap, features })}\n`,
		);
	} else {
		const kept = JSON.parse(readFileSync(join(state, "project.json"), "utf8"));
		writeFileSync(join(state, "project.json"), `${JSON.stringify({ ...kept, provider, model, route, cap })}\n`);
	}
	const node = process.env.DOGFOOD_NODE ?? join(here, ".cache", "node");
	if (!existsSync(join(node, "bin", "node"))) throw new Error(`no Linux node at ${node}: run dogfood/fetch.sh first`);
	const repo = resolve(here, "..", "..");
	const host = [
		"node dogfood/host.ts --state /state --workdir /work/project",
		`--provider ${provider}`,
		`--model ${model}`,
		`--route ${route}`,
		`--cap ${cap}`,
		...features.map((feature) => `--feature ${feature}`),
	].join(" ");
	const lastUpdate = status(state)?.updated ?? 0;
	// The box as the Dockerfile has it now, so a restart has what was added to it since; from the cache, a second.
	docker(["build", "-q", "-t", IMAGE, here]);
	docker([
		"run",
		"-d",
		// A host that dies is started again, up to three times, and logs the cause of each.
		"--restart",
		"on-failure:3",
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
		// pnpm as corepack fetched it, kept with the session: a restart does not fetch it again.
		"-e",
		"COREPACK_HOME=/state/corepack",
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
	for (let tries = 0; tries < 60 && (status(state)?.updated ?? 0) <= lastUpdate; tries += 1)
		await new Promise((done) => setTimeout(done, 500));
	console.log(
		`${resume ? "resumed" : "started"} ${name} in ${containerOf(name)} · ${model} · route ${route} · cap $${cap} · ${featuresLine(features)}`,
	);
	console.log(`  clone:   ${project} (branch dogfood/${name})`);
	console.log(`  state:   ${state}`);
	const tools = (events(state).findLast((event) => event.kind === "host_start")?.tools ?? {}) as Record<
		string,
		string | null
	>;
	console.log(`  box:     ${boxLine(tools)}`);
	console.log(statusLine(name, status(state)));
}

/** The tools the host found in the box as it started, and any it did not. */
function boxLine(tools: Record<string, string | null>): string {
	const missing = Object.keys(tools).filter((tool) => !tools[tool]);
	const found = Object.entries(tools).flatMap(([tool, version]) => (version ? [`${tool} ${version}`] : []));
	return `${found.join(" · ")}${missing.length ? ` · MISSING: ${missing.join(", ")}` : ""}`;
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

/** A record of the person's own: through the host when it is up, straight onto the log when it is not. */
function record(name: string, letter: Letter, kind: string, fields: Record<string, unknown>): void {
	const state = stateOf(name);
	if (running(name)) post(state, letter);
	else appendFileSync(join(state, "events.jsonl"), `${JSON.stringify({ at: Date.now(), kind, ...fields })}\n`);
}

/* -- the report --------------------------------------------------------------------------------- */

const quantile = (sorted: number[], q: number) =>
	sorted.length ? (sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] as number) : Number.NaN;

async function report(name: string): Promise<void> {
	const state = stateOf(name);
	const list = events(state);
	const settings = JSON.parse(readFileSync(join(state, "project.json"), "utf8")) as Settings;
	const steps = list.filter((event) => event.kind === "step");
	// OpenRouter's records of what each answer cost, looked up now for any the host had not.
	let bills = new Map<string, number>();
	try {
		const { routeThroughEnvProxy } = await import("bottega/proxy.ts");
		routeThroughEnvProxy();
		const answers = steps.flatMap((s) => (s.id ? [{ id: String(s.id), recorded: Number(s.recorded) }] : []));
		bills = new Map([...(await billsOf(state, answers, openRouterKey()))].map(([id, bill]) => [id, bill.cost]));
	} catch {
		// Offline: nothing more than the host already looked up.
	}
	const listPriced = !steps.some((s) => String(s.id ?? "").startsWith("gen-"));
	let billedSum = 0;
	let billedRecorded = 0;
	for (const s of steps) {
		const bill = s.id ? bills.get(String(s.id)) : undefined;
		if (bill === undefined) continue;
		billedSum += bill;
		billedRecorded += Number(s.recorded);
	}
	const ratio = listPriced ? 1 : billedRecorded > 0 ? billedSum / billedRecorded : 4;
	/** What a step cost: its bill, or its recorded cost at the session's ratio until the bill arrives. */
	const costOf = (s: Event) => {
		const bill = s.id ? bills.get(String(s.id)) : undefined;
		return bill ?? Number(s.recorded) * ratio;
	};
	const estimated = listPriced ? 0 : steps.filter((s) => !(s.id && bills.has(String(s.id)))).length;
	const recorded = steps.reduce((sum, s) => sum + Number(s.recorded), 0);

	const starts = list.filter((event) => event.kind === "host_start");
	const first = starts[0]?.at ?? Date.now();
	const lastAt = list.at(-1)?.at ?? Date.now();
	const workingMs = list.filter((event) => event.kind === "turn_end").reduce((sum, event) => sum + Number(event.ms), 0);
	const upMs = lastAt - first;
	console.log(
		`# ${name}: ${settings.model} · route ${settings.route} · cap $${settings.cap} · ${featuresLine(settings.features)}`,
	);
	if (starts.at(-1)?.tools) console.log(`box: ${boxLine(starts.at(-1)?.tools)}`);
	console.log(
		`up ${minutes(Math.round(upMs / 60_000))} since ${new Date(first).toISOString().slice(0, 16)}Z · ` +
			`working ${minutes(Math.round(workingMs / 60_000))}, idle ${minutes(Math.round((upMs - workingMs) / 60_000))} · ` +
			`age ${steps.length} steps · billed $${steps.reduce((sum, s) => sum + costOf(s), 0).toFixed(3)}` +
			(estimated ? ` (${estimated} step(s) not yet billed, counted at ×${ratio.toFixed(2)} of recorded)` : "") +
			(listPriced && steps.length ? " (list price: billed = recorded)" : "") +
			` · recorded $${recorded.toFixed(3)}`,
	);

	console.log("\n## stability");
	const count = (kind: string) => list.filter((event) => event.kind === kind).length;
	// A run that ended at the step limit with its turn still open. Hosts before
	// 2026-10-27 marked one only when the agent had not spoken in it, and wrote
	// no `capped`: there a run of the full limit is taken for one.
	const limit = Number(starts.at(-1)?.maxSteps ?? 30);
	const atCap = (event: Event) => event.capped === true || (event.capped === undefined && Number(event.steps) >= limit);
	const caps = list.filter((event) => event.kind === "turn_end" && atCap(event));
	const refused = steps.reduce((sum, s) => sum + Number(s.refused ?? 0), 0);
	const failed = steps.reduce((sum, s) => sum + Number(s.failed ?? 0), 0);
	const steers = list.filter((event) => event.kind === "say" && event.whileWorking).length;
	const recovered = list.filter((event) => event.kind === "recovered").reduce((sum, e) => sum + Number(e.after), 0);
	console.log(
		`host starts ${starts.length} · crashes ${count("crash")} · hangs ${count("hang")} · ` +
			`provider retries ${count("provider_retry")} (recovered ${recovered}, gave up ${count("provider_error")}) · ` +
			`cut answers ${count("cut")} · empty answers ${count("empty_answer")} · screen refused ${count("screen_refused")} · ` +
			`holds ${count("hold")} · step caps ${caps.length} · refused calls ${refused} · failed calls ${failed} · ` +
			`cap stops ${count("capped")} · interventions ${count("intervene")} · lines sent mid-turn ${steers}`,
	);
	for (const event of list) {
		const when = new Date(event.at).toISOString().slice(11, 19);
		const said = event.message ? `: ${String(event.message).slice(0, 140)}` : "";
		if (event.kind === "crash")
			console.log(`  ${when} crash (was ${event.lastState} at step ${event.lastStep}): ${event.cause}`);
		else if (event.kind === "host_start" && event !== starts[0])
			console.log(`  ${when} host started again at step ${event.step}`);
		else if (event.kind === "hang")
			console.log(`  ${when} hang at step ${event.step}: no step for ${event.minutes} min (${event.doing})`);
		else if (event.kind === "hang_end") console.log(`  ${when} the hang ended after ${event.minutes} min`);
		else if (event.kind === "provider_error") console.log(`  ${when} provider error, gave up${said}`);
		else if (event.kind === "provider_retry") console.log(`  ${when} retry at step ${event.step}${said}`);
		else if (event.kind === "recovered")
			console.log(`  ${when} recovered at step ${event.step} after ${event.after} retry(ies)`);
		else if (event.kind === "turn_end" && caps.includes(event))
			console.log(
				`  ${when} step cap at step ${event.step}: ${event.steps} steps${event.task ? ` on ${event.task}` : ""}` +
					(event.capped === undefined ? " (by the run's length: this host logged no cap)" : ""),
			);
		else if (["cut", "empty_answer", "screen_refused", "capped", "hold"].includes(event.kind))
			console.log(`  ${when} ${event.kind} at step ${event.step}${said}`);
		else if (event.kind === "intervene") console.log(`  ${when} intervention: ${event.text}`);
	}

	console.log("\n## tasks");
	console.log(
		"task | rounds | verdict | first reply s | to final post s | steps | prompt | cache | out | $ billed | words",
	);
	console.log("--- | --- | --- | --- | --- | --- | --- | --- | --- | --- | ---");
	const ids = [...new Set(list.filter((event) => event.kind === "say").map((event) => String(event.task)))];
	for (const id of ids) {
		const says = list.filter((event) => event.kind === "say" && event.task === id);
		const rounds = list.filter((event) => event.kind === "task_round" && event.task === id);
		const capped = rounds.filter(atCap).length;
		const verdicts = list.filter((event) => event.kind === "verdict" && event.task === id);
		const reworks = verdicts.filter((event) => event.verdict === "rework").length;
		const last = verdicts.filter((event) => event.verdict !== "rework").at(-1);
		const verdict = last
			? `${last.verdict}${reworks ? ` after ${reworks} rework(s)` : ""}`
			: reworks
				? `in rework (${reworks})`
				: "—";
		const mine = steps.filter((s) => s.task === id);
		const prompt = mine.reduce((sum, s) => sum + Number(s.prompt), 0);
		const cached = mine.reduce((sum, s) => sum + Number(s.cacheRead), 0);
		const firstReply = rounds[0]?.firstReplyS;
		const finalPost = rounds.reduce((sum, r) => sum + Number(r.finalPostS ?? 0), 0);
		console.log(
			[
				id,
				`${says.length}${capped ? ` (${capped} at cap)` : ""}`,
				verdict,
				firstReply == null ? "—" : Number(firstReply).toFixed(0),
				rounds.length ? finalPost.toFixed(0) : "—",
				mine.length,
				k(prompt),
				prompt ? `${Math.round((cached / prompt) * 100)}%` : "—",
				k(mine.reduce((sum, s) => sum + Number(s.output), 0)),
				mine.reduce((sum, s) => sum + costOf(s), 0).toFixed(3),
				String(says[0]?.text ?? "")
					.replace(/\s+/g, " ")
					.slice(0, 60),
			].join(" | "),
		);
	}

	// A task whose last round ran out of steps has no final answer in it, whatever it posted on the way.
	const left = ids.flatMap((id) => {
		const last = list.filter((event) => event.kind === "task_round" && event.task === id).at(-1);
		const sent = list.filter((event) => event.kind === "say" && event.task === id).at(-1);
		return last && atCap(last) && last.round === sent?.round ? [{ id, last }] : [];
	});
	if (left.length) console.log("\nleft at the step cap, with no final post:");
	for (const { id, last } of left) {
		const sent = Number(last.sentAt);
		const posts = list.filter(
			(event) =>
				event.kind === "post" && event.who === "agent" && event.task === id && event.at >= sent && event.at <= last.at,
		);
		const end = Math.max(...steps.filter((s) => s.task === id && s.round === last.round).map((s) => Number(s.step)));
		const said = posts.at(-1)
			? `${posts.length} post(s) on the way, the last at step ${posts.at(-1)?.step}, ${end - Number(posts.at(-1)?.step)} step(s) before the cap`
			: "nothing posted";
		console.log(`  ${id} round ${last.round}: ${last.steps} steps to step ${end}; ${said}`);
	}

	console.log("\n## time");
	const ms = steps.map((s) => Number(s.ms)).sort((a, b) => a - b);
	console.log(
		`seconds a step: median ${(quantile(ms, 0.5) / 1000).toFixed(1)}, p95 ${(quantile(ms, 0.95) / 1000).toFixed(1)} · ` +
			`working ${minutes(Math.round(workingMs / 60_000))} of ${minutes(Math.round(upMs / 60_000))} up`,
	);

	console.log("\n## cost and prompt against session age");
	const size = Math.max(10, Math.ceil(steps.length / 12 / 10) * 10);
	console.log("steps | prompt/step | cache | out/step | $/step billed | $ so far");
	console.log("--- | --- | --- | --- | --- | ---");
	let sofar = 0;
	for (let at = 0; at < steps.length; at += size) {
		const bucket = steps.slice(at, at + size);
		const prompt = bucket.reduce((sum, s) => sum + Number(s.prompt), 0);
		const cached = bucket.reduce((sum, s) => sum + Number(s.cacheRead), 0);
		const dollars = bucket.reduce((sum, s) => sum + costOf(s), 0);
		sofar += dollars;
		console.log(
			[
				`${at + 1}–${at + bucket.length}`,
				k(Math.round(prompt / bucket.length)),
				prompt ? `${Math.round((cached / prompt) * 100)}%` : "—",
				k(Math.round(bucket.reduce((sum, s) => sum + Number(s.output), 0) / bucket.length)),
				(dollars / bucket.length).toFixed(4),
				sofar.toFixed(3),
			].join(" | "),
		);
	}
}

/* -- the verbs ---------------------------------------------------------------------------------- */

async function main(): Promise<void> {
	const [verb, name, ...rest] = process.argv.slice(2);
	const { values, positionals } = parseArgs({
		args: rest,
		allowPositionals: true,
		options: {
			project: { type: "string" },
			model: { type: "string" },
			provider: { type: "string" },
			route: { type: "string" },
			cap: { type: "string" },
			feature: { type: "string", multiple: true },
			task: { type: "string" },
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
		console.error(
			"usage: node dogfood/df.ts start|say|wait|read|status|diff|accept|rework|reject|intervene|report|logs|stop <name> [...] | list",
		);
		process.exit(2);
	}
	const state = stateOf(name);
	if (verb === "start") return start(name, values);
	if (!existsSync(state)) throw new Error(`no session '${name}' under ${SESSIONS}`);
	if (verb === "say" || verb === "rework") {
		const taskId = verb === "rework" ? positionals.shift() : values.task;
		const text = positionals.join(" ");
		if (!text && !values.script) throw new Error(`${verb} needs the words`);
		if (!running(name)) console.error(`(${name} is not running: the line waits for the next start)`);
		let letter: Letter;
		if (verb === "rework") {
			if (!taskId) throw new Error('rework <name> <task> "what is still wrong"');
			const round = roundOf(state, taskId) + 1;
			letter = { verdict: { task: taskId, verdict: "rework", note: text }, say: text, task: taskId, round };
		} else {
			letter = { say: text, task: taskId ?? nextTask(state), round: taskId ? roundOf(state, taskId) + 1 : 0 };
		}
		post(state, { ...letter, sentAt: Date.now(), ...(values.script ? { script: values.script } : {}) });
		console.log(`${letter.task}${letter.round ? ` round ${letter.round}` : ""} sent`);
		if (values.wait) {
			const s = await waitIdle(state, Number(values.timeout), () => running(name));
			for (const line of readNew(state)) console.log(line);
			console.log(statusLine(name, s));
		}
	} else if (verb === "accept" || verb === "reject") {
		const [taskId, ...note] = positionals;
		if (!taskId) throw new Error(`${verb} <name> <task> [note]`);
		roundOf(state, taskId);
		const verdict = { task: taskId, verdict: verb === "accept" ? "accepted" : "rejected", note: note.join(" ") };
		record(name, { verdict }, "verdict", verdict);
		console.log(`${taskId} ${verdict.verdict}`);
	} else if (verb === "intervene") {
		const words = positionals.join(" ");
		if (!words) throw new Error('intervene <name> "what you did"');
		record(name, { intervene: words }, "intervene", { text: words });
		console.log("noted");
	} else if (verb === "wait") {
		console.log(statusLine(name, await waitIdle(state, Number(values.timeout), () => running(name))));
	} else if (verb === "read") {
		for (const line of readNew(state, values.all)) console.log(line);
		console.log(`${statusLine(name, status(state))}${running(name) ? "" : " (host not running)"}`);
	} else if (verb === "status") {
		console.log(`${statusLine(name, status(state))}${running(name) ? "" : " (host not running)"}`);
	} else if (verb === "report") {
		await report(name);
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
		spawnSync("docker", ["rm", "-f", containerOf(name)], { stdio: "ignore" });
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
