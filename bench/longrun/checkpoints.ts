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
}

interface Tally {
	steps: number;
	repaints: number;
	requestTokens: number;
	cache: CacheTally;
}

const tally = (): Tally => ({ steps: 0, repaints: 0, requestTokens: 0, cache: emptyCache() });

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

function stepsOf(session: Session, context: number, ws: ReturnType<typeof scratchWorkspace>["ws"]): Step[] {
	const persons = personSteps(session);
	const out: Step[] = [];
	let previous: Map<string, Block> | undefined;
	let lastFrame: Frame | undefined;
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
		});
		previous = painted.blocks;
		lastFrame = frame;
	});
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
		rent += 0.1 * appended;
		carried += added;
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
	"| corpus | context | policy | repaints / 100 steps | request tokens / step | cost, Anthropic | cost, prefix cache |",
);
console.log("| --- | --- | --- | --- | --- | --- | --- |");
for (const group of groups) {
	for (const context of contexts) {
		const base = totals.get(`${group}|${context}|C0`);
		if (!base) continue;
		const baseCost = price(base);
		for (const policy of POLICY_NAMES) {
			const t = totals.get(`${group}|${context}|${policy}`) as Tally;
			const cost = price(t);
			console.log(
				`| ${group} | ${context} | ${policy} | ${((100 * t.repaints) / t.steps).toFixed(1)} | ${Math.round(t.requestTokens / t.steps)} | ` +
					`${((100 * cost.marks) / baseCost.marks).toFixed(1)}% | ${((100 * cost.prefix) / baseCost.prefix).toFixed(1)}% |`,
			);
		}
	}
}
