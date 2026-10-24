/** The paint order and the context strategy, measured on screens already recorded.
 *
 * Every step of every session leaves a frame: each window's block as the
 * model read it, when it last changed, where it was painted. Reordering those
 * blocks is a permutation of recorded text, and carrying them incrementally is
 * a different way of sending the same text — so both can be computed for the
 * whole corpus instead of bought one run at a time. What cannot be replayed is
 * the model's behaviour under a different screen; that is what the live runs
 * in the README are for.
 *
 *     node replay.ts                       # every session under ~/.bottega and bench/terminal_bench/jobs
 *     node replay.ts --sessions            # the same, one row per session
 *     node replay.ts --corpus desktop       # only the desktop's sessions (a person attached); `bench` for the jobs
 *     node replay.ts --ceiling 32000       # the incremental mode at a fixed ceiling
 *     node replay.ts ~/.bottega/projects/x/y  # one session
 *
 * Costs are in input-token equivalents: a cached token read at 0.1, written
 * at 1.25 (Anthropic's ratios; a provider with an automatic prefix cache reads
 * at about 0.1 and writes for free, and that model is reported too).
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { installStandardApps } from "@bottega/apps/index.ts";
import { getApp, hasApp } from "@bottega/core/app.ts";
import { type CacheEntry, commonPrefix, placeMarks } from "@bottega/core/context.ts";
import { appsBlockFor, estimateTokens, frameBlock } from "@bottega/core/render.ts";
import type { Frame, FrameWindow } from "@bottega/core/trajectory.ts";

// The turn window is core's own app, registered by `actions.ts`; without it a turn
// window reads as an ordinary one and is sorted in front of what it should follow.
import "@bottega/core/turn.ts";

installStandardApps();

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		sessions: { type: "boolean", default: false },
		/** `desktop` (a person attached) or `bench` (a task handed over); both when absent. */
		corpus: { type: "string" },
		ceiling: { type: "string", multiple: true },
		json: { type: "boolean", default: false },
	},
});

// -- the corpus ---------------------------------------------------------------

interface Session {
	name: string;
	frames: Frame[];
	/** A person was attached — the desktop's sessions — rather than a task handed over once. */
	interactive: boolean;
}

function readFrames(path: string): Frame[] {
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as Frame)
		.sort((a, b) => a.step - b.step);
}

/** Every frames.jsonl under a directory, however deep. */
function findFrames(dir: string, out: string[] = []): string[] {
	if (!existsSync(dir)) return out;
	for (const entry of readdirSync(dir)) {
		const path = join(dir, entry);
		if (entry === "node_modules") continue;
		if (statSync(path).isDirectory()) findFrames(path, out);
		else if (entry === "frames.jsonl") out.push(path);
	}
	return out;
}

/** The recorded sessions: the desktop's, and the Terminal-Bench jobs from the current window design on. */
function corpus(paths: string[]): Session[] {
	const files = paths.length
		? paths.flatMap((path) => (statSync(path).isDirectory() ? findFrames(path) : [path]))
		: [
				...findFrames(join(homedir(), ".bottega", "projects")),
				...findFrames(join(import.meta.dirname, "..", "terminal_bench", "jobs")).filter((path) => {
					// One command, one window, from 0812-13 on; earlier jobs had one terminal
					// that changed every step, and are a different design (order_sim.py).
					const job = path.split("/jobs/")[1]?.split("/")[0] ?? "";
					return job >= "0812-13" && !job.startsWith("aborted") && !job.startsWith("cc-");
				}),
			];
	return files
		.map((path) => ({ name: sessionName(path), frames: readFrames(path), interactive: path.includes("/.bottega/") }))
		.filter((session) => session.frames.length >= 3)
		.filter((session) => !values.corpus || (values.corpus === "desktop") === session.interactive);
}

function sessionName(path: string): string {
	const dir = dirname(path);
	// ~/.bottega/projects/<project>/<session>/frames.jsonl, or <job>/<task>/agent/trajectory/frames.jsonl
	if (basename(dir) === "trajectory") {
		const task = basename(dirname(dirname(dir)));
		const job = basename(dirname(dirname(dirname(dir))));
		return `${job}/${task}`;
	}
	return `${basename(dirname(dir)).replace(/^Users-richard-Projects-/, "")}/${basename(dir)}`;
}

// -- the screen under a policy ------------------------------------------------

type Policy = (visible: FrameWindow[], at: number, session: Session) => FrameWindow[];

function volatileOf(app: string, session: Session): boolean {
	if (!hasApp(app)) return false;
	const flag = getApp(app).defaults.volatile;
	// "interactive" is the chat's: a person attached makes it volatile. The
	// desktop sessions are all attended; the bench jobs are not.
	return flag === "interactive" ? session.interactive : flag === true;
}

const byColumn = (a: FrameWindow, b: FrameWindow) => a.column - b.column;

/** The step each window is next damaged at, from `at` on — the oracle's knowledge. */
function nextDamage(session: Session, at: number): Map<string, number> {
	const next = new Map<string, number>();
	for (const frame of session.frames) {
		if (frame.step <= at) continue;
		for (const id of frame.damaged) if (!next.has(id)) next.set(id, frame.step);
	}
	return next;
}

/** How many times each window has been damaged up to and including `at`. */
function damageCount(session: Session, at: number): Map<string, number> {
	const count = new Map<string, number>();
	for (const frame of session.frames) {
		if (frame.step > at) break;
		for (const id of frame.damaged) count.set(id, (count.get(id) ?? 0) + 1);
	}
	return count;
}

/** What the renderer does: volatile last, then least recently changed first. */
const stable: Policy = (visible, _at, session) =>
	[...visible].sort(
		(a, b) =>
			Number(volatileOf(a.app, session)) - Number(volatileOf(b.app, session)) ||
			a.changedAt - b.changedAt ||
			byColumn(a, b),
	);

const POLICIES: Record<string, Policy> = {
	/** The sequence: as the windows opened. */
	spatial: (visible) => [...visible].sort(byColumn),
	stable,
	/** Recency alone, no volatile rule. */
	lru: (visible) => [...visible].sort((a, b) => a.changedAt - b.changedAt || byColumn(a, b)),
	/** How often a window has changed so far, least first — a rate rather than a recency. */
	rate: (visible, at, session) => {
		const count = damageCount(session, at);
		return [...visible].sort(
			(a, b) => (count.get(a.id) ?? 0) - (count.get(b.id) ?? 0) || a.changedAt - b.changedAt || byColumn(a, b),
		);
	},
	/**
	 * Hindsight: whatever changes soonest goes last. Not an upper bound — it
	 * reorders on what is coming rather than on what happened, and every
	 * reordering is itself a change the previous screen did not have — but a
	 * check on whether knowing the future would have helped.
	 */
	hindsight: (visible, at, session) => {
		const next = nextDamage(session, at);
		const soon = (win: FrameWindow) => next.get(win.id) ?? Number.MAX_SAFE_INTEGER;
		return [...visible].sort((a, b) => soon(b) - soon(a) || a.changedAt - b.changedAt || byColumn(a, b));
	},
};

/**
 * Where the tail of a painted screen begins — the first window that paints last,
 * or the status line — which is where `context.ts` writes its cache breakpoint.
 */
function tailUnder(frame: Frame, order: FrameWindow[], session: Session): number {
	let at = (frame.workdir === undefined ? "WORKSPACE" : `WORKSPACE · workdir ${frame.workdir}`).length + 2;
	if (frame.apps?.length) at += appsBlockFor(frame.apps.filter((app) => hasApp(app))).join("\n").length + 2;
	for (const win of order) {
		if (volatileOf(win.app, session)) return at;
		at += frameBlock(win).join("\n").length + 2;
	}
	return at;
}

/** The screen as a policy would have painted it: header, apps, the blocks, then the status line. */
function screenUnder(frame: Frame, order: FrameWindow[]): string {
	const parts = [frame.workdir === undefined ? "WORKSPACE" : `WORKSPACE · workdir ${frame.workdir}`];
	// Only the apps this process knows: a session's installed apps are not registered
	// here, and their absence is the same on every step, so it moves no prefix.
	if (frame.apps?.length) parts.push(appsBlockFor(frame.apps.filter((app) => hasApp(app))).join("\n"));
	parts.push(order.map((win) => frameBlock(win).join("\n")).join("\n\n"));
	parts.push(`─── screen · step ${frame.step - 1} · ${frame.windows.length} window(s) ───`);
	return `${parts.join("\n\n").trimEnd()}\n`;
}

// -- what a request costs -----------------------------------------------------

const READ = 0.1;
const WRITE = 1.25;

interface Cost {
	/** Tokens in the request. */
	tokens: number;
	/** Of them, tokens the model had been shown before, byte for byte. */
	reused: number;
	/** Input-token equivalents under an automatic prefix cache (reads at 0.1, no write charge)… */
	auto: number;
	/** …and under marked breakpoints (reads at 0.1, writes at 1.25, the rest fresh). */
	marked: number;
}

/**
 * A cache with breakpoints, as `context.ts` places them: a read mark on the deepest
 * entry an earlier request wrote that this screen still agrees with, a write mark
 * where the tail begins. Reads at 0.1, writes at 1.25 from the read to the last
 * mark, the rest fresh.
 */
class MarkedCache {
	private entries: CacheEntry[] = [];

	charge(text: string, shared: number, tail: number): { reads: number; writes: number } {
		const held = new Set(this.entries.map((entry) => entry.at));
		const { marks, entries } = placeMarks(this.entries, text, shared, tail);
		this.entries = entries;
		const read = marks.filter((at) => held.has(at) && at <= shared).pop() ?? 0;
		const last = marks[marks.length - 1] ?? 0;
		const reads = estimateTokens(text.slice(0, read));
		return {
			reads: read ? reads : 0,
			writes: last > read ? estimateTokens(text.slice(0, last)) - (read ? reads : 0) : 0,
		};
	}
}

/** Every step of a session sent fresh, whole, under one paint order. */
function freshMode(session: Session, policy: Policy): Cost[] {
	const cache = new MarkedCache();
	let previous = "";
	const out: Cost[] = [];
	for (const frame of session.frames) {
		const visible = frame.windows.filter((win) => win.onScreen);
		const order = policy(visible, frame.step, session);
		const text = screenUnder(frame, order);
		const shared = commonPrefix(previous, text);
		const tokens = estimateTokens(text);
		const reused = estimateTokens(text.slice(0, shared));
		const { reads, writes } = cache.charge(text, shared, tailUnder(frame, order, session));
		out.push({
			tokens,
			reused,
			auto: reused * READ + (tokens - reused),
			marked: reads * READ + writes * WRITE + (tokens - reads - writes),
		});
		previous = text;
	}
	return out;
}

/** What the model answered at a step, as the transcript would keep it. */
function answerTokens(frame: Frame): number {
	const calls = frame.actions.reduce(
		(sum, action) => sum + estimateTokens(`${action.name}${JSON.stringify(action.arguments)}`),
		0,
	);
	const results = frame.actions.reduce((sum, action) => sum + estimateTokens(action.note), 0);
	return estimateTokens(frame.thinking) + estimateTokens(frame.text) + calls + results;
}

/** The screen once, then the damaged blocks, repainting when the kept transcript reaches the ceiling. */
function incrementalMode(
	session: Session,
	ceiling: (frame: Frame) => number,
	omit: Set<string> = new Set(),
	omitFromDeltasOnly = false,
): { costs: Cost[]; paints: number; byApp: Map<string, number> } {
	let kept = 0;
	const costs: Cost[] = [];
	let paints = 0;
	const byApp = new Map<string, number>();
	let shown = new Set<string>();
	for (const [index, frame] of session.frames.entries()) {
		const onScreen = frame.windows.filter((win) => win.onScreen);
		const visible = onScreen.filter((win) => omitFromDeltasOnly || !omit.has(win.app));
		const ids = new Set(visible.map((win) => win.id));
		const closed = [...shown].filter((id) => !ids.has(id));
		const moved = visible.filter((win) => frame.damaged.includes(win.id) && !omit.has(win.app));
		const header = `WORKSPACE · changed since the last screen: ${moved.map((win) => win.id).join(", ")} — every other window stands as last shown${closed.length ? `\nclosed: ${closed.join(", ")}` : ""}`;
		const status = `─── screen · step ${frame.step - 1} · ${frame.windows.length} window(s) ───`;
		const delta = [header, ...moved.map((win) => frameBlock(win).join("\n")), status].join("\n\n");
		const deltaTokens = estimateTokens(delta);
		const paint = index === 0 || kept + deltaTokens > ceiling(frame);
		let sent: number;
		if (paint) {
			sent = estimateTokens(screenUnder(frame, stable(visible, frame.step, session)));
			paints += 1;
			kept = 0;
		} else {
			sent = deltaTokens;
			for (const win of moved)
				byApp.set(win.app, (byApp.get(win.app) ?? 0) + estimateTokens(frameBlock(win).join("\n")));
		}
		costs.push({
			tokens: kept + sent,
			reused: kept,
			auto: kept * READ + sent,
			marked: kept * READ + sent * WRITE,
		});
		kept += sent + answerTokens(frame);
		shown = ids;
	}
	return { costs, paints, byApp };
}

// -- the report ---------------------------------------------------------------

interface Row {
	label: string;
	steps: number;
	tokens: number;
	reused: number;
	auto: number;
	marked: number;
	paints?: number;
}

function summarize(label: string, costs: Cost[], paints?: number): Row {
	const n = costs.length;
	const sum = (pick: (cost: Cost) => number) => costs.reduce((total, cost) => total + pick(cost), 0);
	return {
		label,
		steps: n,
		tokens: sum((c) => c.tokens) / n,
		reused: sum((c) => c.reused) / sum((c) => c.tokens),
		auto: sum((c) => c.auto) / n,
		marked: sum((c) => c.marked) / n,
		paints,
	};
}

function table(rows: Row[]): string {
	const head = ["", "steps", "tokens/step", "reused", "auto cache", "marked cache", "repaints"];
	const lines = rows.map((row) => [
		row.label,
		String(row.steps),
		Math.round(row.tokens).toLocaleString("en-US"),
		`${Math.round(row.reused * 100)}%`,
		Math.round(row.auto).toLocaleString("en-US"),
		Math.round(row.marked).toLocaleString("en-US"),
		row.paints === undefined ? "" : String(row.paints),
	]);
	const widths = head.map((_, i) => Math.max(head[i]?.length ?? 0, ...lines.map((line) => line[i]?.length ?? 0)));
	const fmt = (cells: string[]) =>
		cells.map((cell, i) => (i === 0 ? cell.padEnd(widths[i] ?? 0) : cell.padStart(widths[i] ?? 0))).join("  ");
	return [fmt(head), ...lines.map(fmt)].join("\n");
}

const sessions = corpus(positionals.map((path) => resolve(path)));
const totalSteps = sessions.reduce((sum, session) => sum + session.frames.length, 0);
const NONE = new Set<string>();
const NO_JOURNAL = new Set(["journal"]);
const ceilings: [string, (frame: Frame) => number, Set<string>, boolean?][] = values.ceiling?.length
	? values.ceiling.map((c) => [`incremental, ceiling ${Number(c).toLocaleString("en-US")}`, () => Number(c), NONE])
	: [
			["incremental, ceiling = screen budget", (frame) => frame.viewport.budget, NONE],
			["incremental, ceiling 32,000", () => 32_000, NONE],
			["incremental, ceiling 64,000", () => 64_000, NONE],
			["incremental, ceiling 128,000", () => 128_000, NONE],
			// The transcript already holds what the journal window says, so the
			// window is the one thing an incremental context could do without.
			["incremental, no journal, ceiling = screen budget", (frame) => frame.viewport.budget, NO_JOURNAL],
			["incremental, no journal, ceiling 64,000", () => 64_000, NO_JOURNAL],
			// Painted whole, the journal is the memory a dropped transcript leaves;
			// in a delta it repeats what the transcript just said.
			[
				"incremental, journal at paints only, ceiling = screen budget",
				(frame) => frame.viewport.budget,
				NO_JOURNAL,
				true,
			],
			["incremental, journal at paints only, ceiling 64,000", () => 64_000, NO_JOURNAL, true],
		];

const perSession = sessions.map((session) => {
	// What the session itself recorded, to check the replay against: its own
	// prefix share under the renderer's real order.
	const recorded = summarize(
		"recorded (stable)",
		session.frames.map((frame) => ({
			tokens: frame.promptTokens,
			reused: frame.reusablePrefixTokens,
			auto: frame.reusablePrefixTokens * READ + (frame.promptTokens - frame.reusablePrefixTokens),
			marked: 0,
		})),
	);
	const orders = [
		recorded,
		...Object.entries(POLICIES).map(([name, policy]) => summarize(`fresh, ${name}`, freshMode(session, policy))),
	];
	const modes = ceilings.map(([label, ceiling, omit, deltasOnly]) => {
		const { costs, paints, byApp } = incrementalMode(session, ceiling, omit, deltasOnly);
		return { row: summarize(label, costs, paints), byApp };
	});
	return { session, orders, modes };
});

/** Rows over the whole corpus: every step of every session, weighted alike. */
function pooled(pick: (entry: (typeof perSession)[number]) => Row[]): Row[] {
	const labels = pick(perSession[0] as never).map((row) => row.label);
	return labels.map((label, i) => {
		const rows = perSession.map((entry) => pick(entry)[i] as Row);
		const steps = rows.reduce((sum, row) => sum + row.steps, 0);
		const weighted = (get: (row: Row) => number) => rows.reduce((sum, row) => sum + get(row) * row.steps, 0) / steps;
		const tokens = weighted((row) => row.tokens);
		return {
			label,
			steps,
			tokens,
			reused: weighted((row) => row.reused * row.tokens) / tokens,
			auto: weighted((row) => row.auto),
			marked: weighted((row) => row.marked),
			paints: rows[0]?.paints === undefined ? undefined : rows.reduce((sum, row) => sum + (row.paints ?? 0), 0),
		};
	});
}

if (values.json) {
	console.log(
		JSON.stringify(
			{
				sessions: perSession.map((e) => ({ name: e.session.name, orders: e.orders, modes: e.modes.map((m) => m.row) })),
			},
			null,
			2,
		),
	);
} else {
	console.log(`${sessions.length} sessions, ${totalSteps} steps\n`);
	console.log("Paint order, every step sent whole (fresh):\n");
	console.log(table(pooled((entry) => entry.orders)));
	console.log("\nContext strategy (incremental paints in the renderer's own order):\n");
	console.log(
		table([...pooled((entry) => entry.orders).slice(2, 3), ...pooled((entry) => entry.modes.map((m) => m.row))]),
	);
	// What the deltas carry, by app: the windows an incremental context sends again and again.
	const byApp = new Map<string, number>();
	for (const entry of perSession)
		for (const [app, tokens] of entry.modes[0]?.byApp ?? []) byApp.set(app, (byApp.get(app) ?? 0) + tokens);
	const total = [...byApp.values()].reduce((a, b) => a + b, 0) || 1;
	console.log("\nWhat the deltas carry (ceiling = screen budget), by app:");
	console.log(
		[...byApp.entries()]
			.sort((a, b) => b[1] - a[1])
			.map(([app, tokens]) => `  ${app.padEnd(10)} ${`${Math.round((tokens / total) * 100)}%`.padStart(4)}`)
			.join("\n"),
	);
	if (values.sessions) {
		console.log("\nBy session:\n");
		for (const entry of perSession) {
			console.log(`${entry.session.name} (${entry.session.frames.length} steps)`);
			console.log(table([...entry.orders, ...entry.modes.map((m) => m.row)]));
			console.log();
		}
	}
}
