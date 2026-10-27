/** What the incremental context would have cost under each checkpoint policy, replayed on recorded sessions.
 *
 * Between checkpoints the incremental context only appends: the assistant's
 * message (its reasoning included, through the API, never in screen text), the
 * results of its calls, and the windows that moved. At a checkpoint the whole
 * screen is painted again and the appended history dropped. Policies:
 *
 *   C0  fresh: a whole screen every step (the baseline)
 *   C1  repaint only when the carried history no longer fits the screen budget
 *   C2  C1, and at each new person message: a turn boundary
 *   C3  C1, and when carrying the history since the last repaint has cost as
 *       much as one fresh screen would (ski rental: a read costs a tenth of a
 *       miss, so the history is carried until a tenth of it, summed over the
 *       steps, reaches the screen)
 *
 * And the turn-free ones (2026-10-27), each on the screen its features draw:
 *
 *   C2+⅛, C2+¼  C2 on the screen `keep-answers-1` and `-3` leave, an eighth or
 *               a quarter of the budget held back: what the room alone costs
 *   K1, K3      C2, and a repaint keeps the model's last 1 or 3 answers that
 *               called something after the whole screen (`keep-answers-*`)
 *   cost        C1, and once the rent since the last repaint — a tenth of what
 *               was appended, summed over the steps — reaches the whole screen
 *               (`repaint-on-cost`); a person's message repaints nothing
 *   cost+K1     both
 *
 * Each step's request is priced under the two caches of `cache.ts`. Between
 * repaints a request is the last one plus what was appended, so both caches
 * read the whole last request and pay for the new part: uncached under a
 * prefix cache, written under Anthropic's (pi-ai's mark on the last block).
 * A repaint is priced as the fresh screen it is, with core's marks. What the
 * replay cannot know is whether the model reasons less, calls less or does
 * better with its own history in front of it: that is for the live runs.
 *
 *     node checkpoints.ts <dir|frames.jsonl>...
 *     node checkpoints.ts --contexts 16000,32000 ...
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import type { Feature } from "@bottega/core/features.ts";
import { estimateTokens } from "@bottega/core/render.ts";
import type { Frame } from "@bottega/core/trajectory.ts";
import { type CacheTally, cacheModel, emptyCache } from "./cache.ts";
import { loadSessions, type Session } from "./corpus.ts";
import {
	atContext,
	type Block,
	installReplayApps,
	POLICIES,
	paintSession,
	scratchWorkspace,
	worldsOf,
} from "./world.ts";

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: { contexts: { type: "string", default: "16000,32000,64000" } },
});

type Policy = "C0" | "C1" | "C2" | "C3" | "C2-whole";
/** `C2-whole` is C2 with each repaint sent as one block, as core sent it before it marked repaints: written whole. */
const POLICY_NAMES: Policy[] = ["C0", "C1", "C2", "C3", "C2-whole"];

/** A turn-free policy: which of the features it runs, as `runTurnFree` prices them, and the features its screen is painted under. */
interface TurnFree {
	name: string;
	atMessage: boolean;
	cost: boolean;
	keep: number;
	paint: Feature[];
}
const TURN_FREE: TurnFree[] = [
	{ name: "C2+⅛", atMessage: true, cost: false, keep: 0, paint: ["keep-answers-1"] },
	{ name: "C2+¼", atMessage: true, cost: false, keep: 0, paint: ["keep-answers-3"] },
	{ name: "K1", atMessage: true, cost: false, keep: 1, paint: ["keep-answers-1"] },
	{ name: "K3", atMessage: true, cost: false, keep: 3, paint: ["keep-answers-3"] },
	{ name: "cost", atMessage: false, cost: true, keep: 0, paint: [] },
	{ name: "cost+K1", atMessage: false, cost: true, keep: 1, paint: ["keep-answers-1"] },
];
/** The line after the kept answers, as `closingNote` writes it. */
const NOTE_TOKENS = 30;

/** What one step adds to the carried history, and what a fresh screen of it would cost. */
interface Step {
	prompt: string;
	holds: number;
	screen: number;
	delta: number;
	/** The previous step's assistant message and its results: what this request carries that the last did not. */
	carried: number;
	person: boolean;
	budget: number;
	/** This step's own assistant message and its results, and whether it called anything: what a repaint after it may keep. */
	answer: number;
	called: boolean;
}

interface Tally {
	steps: number;
	repaints: number;
	requestTokens: number;
	cache: CacheTally;
	/** Steps whose request holds the model's answer of the step before. */
	sawLast: number;
	/** Answers a repaint kept, summed; and the whole screens' tokens, summed over repaints. */
	kept: number;
	screens: number;
}

const tally = (): Tally => ({
	steps: 0,
	repaints: 0,
	requestTokens: 0,
	cache: emptyCache(),
	sawLast: 0,
	kept: 0,
	screens: 0,
});

/** Steps at which a person's message arrived, from the conversation beside the frames. */
function personSteps(session: Session): Set<number> {
	const file = join(dirname(session.path), "conversation.jsonl");
	if (!existsSync(file)) return new Set();
	const steps = new Set<number>();
	for (const line of readFileSync(file, "utf8").split("\n")) {
		if (!line.trim()) continue;
		const message = JSON.parse(line) as { who?: string; step?: number };
		if (message.who === "user" && typeof message.step === "number") steps.add(message.step + 1);
	}
	return steps;
}

/** What an assistant message and its results add to the history: the provider's output count, the notes. */
function carriedBy(frame: Frame): number {
	const output = frame.usage?.output;
	const message =
		typeof output === "number" && output > 0
			? output
			: estimateTokens(`${frame.thinking ?? ""}${frame.text ?? ""}${JSON.stringify(frame.actions ?? [])}`);
	const results = (frame.actions ?? []).reduce((sum, action) => sum + estimateTokens(action.note ?? "") + 8, 0);
	return message + results;
}

/** The delta core would send: changed windows but the journal, a header line and the status line. */
function deltaOf(previous: Map<string, Block> | undefined, blocks: Map<string, Block>): number {
	if (!previous) return 0;
	let tokens = 60;
	for (const [id, block] of blocks) {
		if (block.app === "journal") continue;
		const before = previous.get(id);
		if (!before || before.body.join("\n") !== block.body.join("\n") || before.budget !== block.budget)
			tokens += block.tokens;
	}
	for (const id of previous.keys()) if (!blocks.has(id)) tokens += 6;
	return tokens;
}

function stepsOf(
	session: Session,
	context: number,
	ws: ReturnType<typeof scratchWorkspace>["ws"],
	features: Feature[] = [],
): Step[] {
	const persons = personSteps(session);
	const out: Step[] = [];
	let previous: Map<string, Block> | undefined;
	let lastFrame: Frame | undefined;
	ws.data.config.features = features;
	try {
		paintSession(session, worldsOf(session), ws, POLICIES.current as never, atContext(context), (painted) => {
			const frame = painted.step.frame;
			out.push({
				prompt: painted.prompt,
				holds: painted.tail,
				screen: estimateTokens(painted.prompt),
				delta: deltaOf(previous, painted.blocks),
				carried: lastFrame ? carriedBy(lastFrame) : 0,
				person: persons.has(frame.step),
				budget: painted.budget,
				answer: carriedBy(frame),
				called: (frame.actions ?? []).length > 0,
			});
			previous = painted.blocks;
			lastFrame = frame;
		});
	} finally {
		ws.data.config.features = [];
	}
	return out;
}

/** One session's steps under one policy. */
function run(steps: Step[], policy: Policy, into: Tally): void {
	const fresh = cacheModel();
	let carried = 0; // the history the next request carries, in tokens, screen included
	let rent = 0; // what carrying the appended part has cost since the last repaint, in miss-priced tokens
	let painted = 0; // the screen at the last repaint
	steps.forEach((step, i) => {
		into.steps += 1;
		const grown = carried + step.carried + step.delta;
		const appended = grown - painted;
		const repaint =
			policy === "C0" ||
			i === 0 ||
			grown > step.budget ||
			((policy === "C2" || policy === "C2-whole") && step.person) ||
			(policy === "C3" && rent + 0.1 * appended >= step.screen);
		if (repaint) {
			into.repaints += 1;
			into.screens += step.screen;
			// A repaint is a fresh screen, with core's marks, its prefix shared with the screens before it.
			const priced = emptyCache();
			fresh(step.prompt, step.holds, priced);
			into.cache.tokens += priced.tokens;
			into.cache.prefix += priced.prefix;
			// Sent as one block, pi-ai's mark on its end, nothing of it is read under marks and all of it written;
			// a prefix cache reads its shared prefix either way.
			into.cache.read += policy === "C2-whole" ? 0 : priced.read;
			into.cache.written += policy === "C2-whole" ? priced.tokens : priced.written;
			into.requestTokens += step.screen;
			carried = step.screen;
			painted = step.screen;
			rent = 0;
			return;
		}
		// Otherwise the last request, read whole, and what was appended to it.
		const added = step.carried + step.delta;
		into.cache.tokens += carried + added;
		into.cache.read += carried;
		into.cache.prefix += carried;
		into.cache.written += added;
		into.requestTokens += carried + added;
		into.sawLast += 1;
		rent += 0.1 * appended;
		carried += added;
	});
}

/**
 * One session's steps under a turn-free policy, decided as `incremental.begin`
 * decides: the kept context is the last request and the answer given to it;
 * the rent is checked as it stood after the last step, then this step's added.
 * A repaint's kept answers follow a screen that is new from wherever it first
 * differs, so they are priced uncached, and written under marks.
 */
function runTurnFree(steps: Step[], policy: TurnFree, into: Tally): void {
	const fresh = cacheModel();
	let last = 0; // the last request, in tokens
	let base = 0; // the request the screen last went whole in
	let rent = 0;
	let screen = 0; // that whole screen
	let available: number[] = []; // indices of the answers the kept context holds, oldest first
	steps.forEach((step, i) => {
		into.steps += 1;
		const kept = last + step.carried;
		const grown = kept + step.delta;
		const due = policy.cost ? rent >= screen : policy.atMessage && step.person;
		if (i > 0 && grown <= step.budget && !due) {
			into.cache.tokens += grown;
			into.cache.read += last;
			into.cache.prefix += last;
			into.cache.written += grown - last;
			into.requestTokens += grown;
			into.sawLast += 1;
			rent += 0.1 * (kept - base);
			last = grown;
			available.push(i - 1);
			return;
		}
		into.repaints += 1;
		into.screens += step.screen;
		const priced = emptyCache();
		fresh(step.prompt, step.holds, priced);
		const answers: number[] = [];
		let tokens = 0;
		for (const j of [...available, i - 1].filter((j) => j >= 0 && steps[j]?.called).reverse()) {
			const cost = steps[j]?.answer ?? 0;
			if (answers.length === policy.keep || step.screen + tokens + cost + NOTE_TOKENS > step.budget) break;
			answers.unshift(j);
			tokens += cost;
		}
		const after = answers.length ? tokens + NOTE_TOKENS : 0;
		into.cache.tokens += priced.tokens + after;
		into.cache.read += priced.read;
		into.cache.written += priced.written + after;
		into.cache.prefix += priced.prefix;
		into.requestTokens += step.screen + after;
		into.kept += answers.length;
		if (answers.includes(i - 1)) into.sawLast += 1;
		last = step.screen + after;
		base = last;
		rent = 0;
		screen = step.screen;
		available = answers;
	});
}

const sessions = loadSessions(positionals);
await installReplayApps(new Set(sessions.flatMap((s) => s.frames.flatMap((f) => f.windows.map((w) => w.app)))));
const contexts = values.contexts.split(",").map(Number);
const { ws, dispose } = scratchWorkspace();
const totals = new Map<string, Tally>();
try {
	for (const session of sessions) {
		for (const context of contexts) {
			const steps = stepsOf(session, context, ws);
			for (const policy of POLICY_NAMES) {
				const key = `${session.group}|${context}|${policy}`;
				const into = totals.get(key) ?? tally();
				totals.set(key, into);
				run(steps, policy, into);
			}
			const painted = new Map<string, Step[]>([["", steps]]);
			for (const policy of TURN_FREE) {
				const screen = policy.paint.join(",");
				if (!painted.has(screen)) painted.set(screen, stepsOf(session, context, ws, policy.paint));
				const key = `${session.group}|${context}|${policy.name}`;
				const into = totals.get(key) ?? tally();
				totals.set(key, into);
				runTurnFree(painted.get(screen) as Step[], policy, into);
			}
		}
	}
} finally {
	dispose();
}

/** Input priced as a share of the fresh baseline's uncached screen tokens, so the policies compare on one scale. */
function price(t: Tally): { marks: number; prefix: number } {
	const uncachedMarks = t.cache.tokens - t.cache.read - t.cache.written;
	return {
		marks: 0.1 * t.cache.read + 1.25 * t.cache.written + uncachedMarks,
		prefix: 0.1 * t.cache.prefix + (t.cache.tokens - t.cache.prefix),
	};
}

const groups = [...new Set(sessions.map((s) => s.group))];
console.log(`${sessions.length} sessions\n`);
console.log(
	"| corpus | context | policy | repaints / 100 steps | whole screen, tokens | answers kept / repaint | steps that see their last answer | request tokens / step | cost, Anthropic | cost, prefix cache |",
);
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const group of groups) {
	for (const context of contexts) {
		const base = totals.get(`${group}|${context}|C0`);
		if (!base) continue;
		const baseCost = price(base);
		for (const policy of [...POLICY_NAMES, ...TURN_FREE.map((entry) => entry.name)]) {
			const t = totals.get(`${group}|${context}|${policy}`) as Tally;
			const cost = price(t);
			console.log(
				`| ${group} | ${context} | ${policy} | ${((100 * t.repaints) / t.steps).toFixed(1)} | ` +
					`${Math.round(t.screens / Math.max(1, t.repaints))} | ${(t.kept / Math.max(1, t.repaints)).toFixed(2)} | ` +
					`${((100 * t.sawLast) / t.steps).toFixed(0)}% | ${Math.round(t.requestTokens / t.steps)} | ` +
					`${((100 * cost.marks) / baseCost.marks).toFixed(1)}% | ${((100 * cost.prefix) / baseCost.prefix).toFixed(1)}% |`,
			);
		}
	}
}
