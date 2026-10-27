/** What OpenRouter billed for a recorded run, looked up by each answer's id.
 *
 * A recording prices each answer as the model catalog's rate times the
 * provider's tokens. OpenRouter routes an open model to many providers whose
 * prices for the same tokens differ up to 3×, so that figure is not the bill:
 * on 2026-10-26 DeepSeek runs were billed 2.8–6.6× it, qwen runs 0.9–2.9×.
 * Every answer OpenRouter gives carries a generation id (`gen-…`): pi's session
 * keeps it as `responseId`, bottega's frames from 2026-10-27, and its record
 * says what was charged and which provider served it.
 *
 *     node longrun/billed.ts <run dir>...   # a marathon run, a Terminal-Bench trial, a desktop session
 *
 * Lookups are kept in `billed.jsonl` beside the run, so a run is fetched once.
 * The key is `OPENROUTER_API_KEY`, or the one in `~/.bottega/.env`.
 */

import { appendFileSync, closeSync, existsSync, globSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** One answer as the recording has it: the provider's id when it gave one, and the recorded cost. */
export interface Answer {
	id?: string;
	recorded: number;
}

/** OpenRouter's generation record, the part that says what was billed. */
export interface Bill {
	id: string;
	cost: number;
	provider: string;
	prompt: number;
	cached: number;
	output: number;
}

/** How much of a log is read at a time: a month's frames outgrow the longest string node can hold. */
const PIECE = 1 << 24;

/**
 * The JSON lines a log has gained past `seen.offset`, read a piece at a time.
 * The offset moves past each whole line, so a line still being written is read
 * on the next look.
 */
function* lines(path: string, seen = { offset: 0 }): Generator<Record<string, unknown>> {
	const fd = openSync(path, "r");
	try {
		const piece = Buffer.alloc(PIECE);
		let partial: Buffer[] = [];
		for (let at = seen.offset; ; ) {
			const size = readSync(fd, piece, 0, PIECE, at);
			if (!size) break;
			const read = piece.subarray(0, size);
			let start = 0;
			for (let end = read.indexOf(10); end !== -1; start = end + 1, end = read.indexOf(10, start)) {
				const line = Buffer.concat([...partial, read.subarray(start, end)]).toString("utf8");
				partial = [];
				seen.offset = at + end + 1;
				let entry: Record<string, unknown>;
				try {
					entry = JSON.parse(line);
				} catch {
					continue;
				}
				yield entry;
			}
			partial.push(Buffer.from(read.subarray(start)));
			at += size;
		}
	} finally {
		closeSync(fd);
	}
}

/**
 * How far each log has been read and the answers it held: logs only grow, so a
 * guard that looks every few minutes reads each line once.
 */
const known = new Map<string, { offset: number; answers: Answer[] }>();

function answersIn(path: string, answer: (entry: Record<string, unknown>) => Answer | undefined): Answer[] {
	let log = known.get(path);
	if (!log || statSync(path).size < log.offset) {
		log = { offset: 0, answers: [] };
		known.set(path, log);
	}
	for (const entry of lines(path, log)) {
		const found = answer(entry);
		if (found) log.answers.push(found);
	}
	return [...log.answers];
}

/**
 * Every answer of a run. A pi-loop run (stock pi, pi with bottega's apps)
 * writes bottega frames for the same answers its session holds, so its session
 * is read alone.
 */
export function answersOf(dir: string): Answer[] {
	const sessions = globSync("pi/session*/*.jsonl", { cwd: dir });
	if (sessions.length) {
		return sessions.flatMap((file) =>
			answersIn(join(dir, file), (entry) => {
				const message = (entry.message ?? entry) as {
					role?: string;
					responseId?: string;
					usage?: { cost?: { total?: number } };
				};
				if (message.role !== "assistant" || !message.usage) return undefined;
				return { id: message.responseId, recorded: message.usage.cost?.total ?? 0 };
			}),
		);
	}
	return globSync("**/frames.jsonl", {
		cwd: dir,
		exclude: (name) => name === "work" || name === "node_modules",
	}).flatMap((file) =>
		answersIn(join(dir, file), (frame) => {
			const usage = frame.usage as { cost?: number } | undefined;
			if (!usage) return undefined;
			return { id: frame.responseId as string | undefined, recorded: usage.cost ?? 0 };
		}),
	);
}

/** OpenRouter's record of one generation, or null when it has none (yet: a record can take half a minute). */
export async function lookUp(id: string, key: string, get: typeof fetch = fetch): Promise<Bill | null> {
	const response = await get(`https://openrouter.ai/api/v1/generation?id=${encodeURIComponent(id)}`, {
		headers: { Authorization: `Bearer ${key}` },
	});
	if (!response.ok) return null;
	const data = ((await response.json()) as { data?: Record<string, unknown> }).data;
	if (!data || typeof data.total_cost !== "number") return null;
	return {
		id,
		cost: data.total_cost,
		provider: String(data.provider_name ?? "?"),
		prompt: Number(data.native_tokens_prompt ?? 0),
		cached: Number(data.native_tokens_cached ?? 0),
		output: Number(data.native_tokens_completion ?? 0),
	};
}

/** The bills a run already has, then the ones it lacks, eight lookups at a time. */
export async function billsOf(
	dir: string,
	answers: Answer[],
	key: string,
	get: typeof fetch = fetch,
): Promise<Map<string, Bill>> {
	const file = join(dir, "billed.jsonl");
	const bills = new Map<string, Bill>(
		existsSync(file)
			? Array.from(lines(file), (bill): [string, Bill] => [bill.id as string, bill as unknown as Bill])
			: [],
	);
	const wanted = [...new Set(answers.flatMap((answer) => (answer.id?.startsWith("gen-") ? [answer.id] : [])))].filter(
		(id) => !bills.has(id),
	);
	for (let at = 0; at < wanted.length; at += 8) {
		const got = await Promise.all(wanted.slice(at, at + 8).map((id) => lookUp(id, key, get)));
		for (const bill of got) {
			if (!bill) continue;
			bills.set(bill.id, bill);
			appendFileSync(file, `${JSON.stringify(bill)}\n`);
		}
	}
	return bills;
}

export interface Billed {
	answers: number;
	billedAnswers: number;
	billed: number;
	/** What the recording priced the billed answers at. */
	recorded: number;
	providers: Record<string, number>;
}

export function billed(answers: Answer[], bills: Map<string, Bill>): Billed {
	const out: Billed = { answers: answers.length, billedAnswers: 0, billed: 0, recorded: 0, providers: {} };
	for (const answer of answers) {
		const bill = answer.id ? bills.get(answer.id) : undefined;
		if (!bill) continue;
		out.billedAnswers += 1;
		out.billed += bill.cost;
		out.recorded += answer.recorded;
		out.providers[bill.provider] = (out.providers[bill.provider] ?? 0) + 1;
	}
	return out;
}

function key(): string {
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

if (import.meta.main) {
	const dirs = process.argv.slice(2);
	if (!dirs.length) {
		console.error("usage: node billed.ts <run dir>...");
		process.exit(2);
	}
	const secret = key();
	for (const dir of dirs) {
		const answers = answersOf(dir);
		const run = billed(answers, await billsOf(dir, answers, secret));
		const ratio = run.recorded
			? ` (×${(run.billed / run.recorded).toFixed(2)} the recorded $${run.recorded.toFixed(4)})`
			: "";
		const where = Object.entries(run.providers)
			.sort((a, b) => b[1] - a[1])
			.map(([provider, n]) => `${provider} ${Math.round((100 * n) / run.billedAnswers)}%`)
			.join(", ");
		console.log(
			`${dir}: billed $${run.billed.toFixed(4)} for ${run.billedAnswers} of ${run.answers} answers${ratio}${where ? ` · ${where}` : ""}`,
		);
	}
}
