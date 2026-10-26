/** Offline counterfactual replay: would a policy, at a budget, have shown what each step needed?
 *
 * Every recorded step is painted again — same world, same agent, a different
 * allocation policy and screen budget — and scored against what the next
 * action shows the step needed (`needs.ts`). No model is called. What it
 * cannot know is what the agent would have done on the different screen;
 * the marathon is for that.
 *
 *     node replay.ts <dir|frames.jsonl>...                  # every session under the paths
 *     node replay.ts --contexts 16000,32000,64000 ...       # the sweep (these are the default)
 *     node replay.ts --policies current,caps,squeeze ...    # the policies (these are the default)
 *     node replay.ts --sessions ...                         # also one row per desktop session
 *     node replay.ts --json out.json ...                    # every number, for a report
 *
 * A context is what `--context` sets: the whole request. Each step's windows
 * get what is left once its apps' system prompt and tool schemas are paid
 * (`atContext`), so a 16k context is a 9,209-token screen for the default apps.
 */

import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { type CacheTally, cacheModel, costs, emptyCache } from "./cache.ts";
import { loadSessions } from "./corpus.ts";
import { type Need, type NeedKind, needsOf, type Regret, regretOf } from "./needs.ts";
import {
	atContext,
	type Fidelity,
	fidelity,
	installReplayApps,
	type Painted,
	POLICIES,
	paintSession,
	recorded,
	scratchWorkspace,
	worldsOf,
} from "./world.ts";

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		contexts: { type: "string", default: "16000,32000,64000" },
		policies: { type: "string", default: "current,caps,squeeze" },
		horizon: { type: "string", default: "10" },
		sessions: { type: "boolean", default: false },
		json: { type: "string" },
	},
});

/** How far ahead a window counts as relevant: holding something needed within this many steps. */
const HORIZON = Number(values.horizon);

/** Needs that are a piece of content to be seen, rather than a name read off it. */
const CONTENT = new Set<NeedKind>(["edit-old", "edit-lines", "reread", "scroll", "focus"]);

/* -- scoring one painted run ------------------------------------------------------------- */

interface Tally {
	needs: number;
	visible: number;
	pointed: number;
	lost: number;
}

const tally = (): Tally => ({ needs: 0, visible: 0, pointed: 0, lost: 0 });

function tallyOf(byKind: Record<string, Tally>, kind: string): Tally {
	const found = byKind[kind] ?? tally();
	byKind[kind] = found;
	return found;
}

interface Score {
	steps: number;
	all: Tally;
	/** Content needs: an edit's text or lines, a region re-read, what a scroll revealed, a window focused. */
	content: Tally;
	/** References held only in work windows — never in the task, the notes or the plan, which never stand down. */
	work: Tally;
	byKind: Record<string, Tally>;
	/** Content needs not visible although their window was neither stood down nor short of what it asked for. */
	cutWhole: number;
	/** Sums over steps, divided out when reported. */
	irrelevant: number;
	prefix: number;
	prefixSteps: number;
	tokens: number;
	collapsed: number;
	stepsWithCollapse: number;
	/** Steps whose windows' content came to more than the screen budget, and the most it ever came to, as a share of it. */
	over: number;
	peak: number;
	cache: CacheTally;
}

function emptyScore(): Score {
	return {
		steps: 0,
		all: tally(),
		content: tally(),
		work: tally(),
		byKind: {},
		cutWhole: 0,
		irrelevant: 0,
		prefix: 0,
		prefixSteps: 0,
		tokens: 0,
		collapsed: 0,
		stepsWithCollapse: 0,
		over: 0,
		peak: 0,
		cache: emptyCache(),
	};
}

function addTally(into: Tally, from: Tally): void {
	into.needs += from.needs;
	into.visible += from.visible;
	into.pointed += from.pointed;
	into.lost += from.lost;
}

function merge(into: Score, from: Score): void {
	addTally(into.all, from.all);
	addTally(into.content, from.content);
	addTally(into.work, from.work);
	for (const [kind, counts] of Object.entries(from.byKind)) addTally(tallyOf(into.byKind, kind), counts);
	for (const key of [
		"steps",
		"cutWhole",
		"irrelevant",
		"prefix",
		"prefixSteps",
		"tokens",
		"collapsed",
		"stepsWithCollapse",
		"over",
	] as const) {
		into[key] += from[key];
	}
	into.peak = Math.max(into.peak, from.peak);
	for (const key of ["tokens", "read", "written", "prefix"] as const) into.cache[key] += from.cache[key];
}

function commonPrefix(a: string, b: string): number {
	const limit = Math.min(a.length, b.length);
	let i = 0;
	while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
	return i;
}

/** How a need fared on one painted screen. */
function fate(need: Need, painted: Painted): keyof Omit<Tally, "needs"> {
	if (!need.holders.length) return "lost";
	for (const id of need.holders) {
		const block = painted.blocks.get(id);
		if (block && !block.collapsed && need.test(block.body)) return "visible";
	}
	return "pointed";
}

function count(into: Tally, result: keyof Omit<Tally, "needs">): void {
	into.needs += 1;
	into[result] += 1;
}

function scoreRun(needs: Need[][], paint: (visit: (painted: Painted) => void) => void): Score {
	const score = emptyScore();
	// Windows relevant at each step: holding something needed now or within the horizon.
	const relevant = needs.map((_, i) => {
		const ids = new Set<string>();
		for (const later of needs.slice(i, i + HORIZON))
			for (const need of later) for (const id of need.holders) ids.add(id);
		return ids;
	});
	let previous = "";
	const cache = cacheModel();
	paint((painted) => {
		cache(painted.prompt, painted.tail, score.cache);
		const i = painted.step.index;
		score.steps += 1;
		score.tokens += painted.tokens;
		if (painted.content > painted.budget) score.over += 1;
		score.peak = Math.max(score.peak, painted.content / painted.budget);
		let collapsed = 0;
		let total = 0;
		let idle = 0;
		for (const block of painted.blocks.values()) {
			if (block.collapsed) collapsed += 1;
			total += block.tokens;
			const keep = block.locked || block.id === painted.step.focus || relevant[i]?.has(block.id);
			if (!keep) idle += block.tokens;
		}
		score.collapsed += collapsed;
		if (collapsed) score.stepsWithCollapse += 1;
		score.irrelevant += total ? idle / total : 0;
		if (previous) {
			score.prefix += commonPrefix(previous, painted.screen) / painted.screen.length;
			score.prefixSteps += 1;
		}
		previous = painted.screen;
		for (const need of needs[i] ?? []) {
			const result = fate(need, painted);
			count(score.all, result);
			count(tallyOf(score.byKind, need.kind), result);
			if (CONTENT.has(need.kind)) {
				count(score.content, result);
				const whole = need.holders.some((id) => {
					const block = painted.blocks.get(id);
					return block && !block.collapsed && block.budget >= block.demand;
				});
				if (result !== "visible" && whole) score.cutWhole += 1;
			} else if (need.holders.length && !need.inMemory) {
				count(score.work, result);
			}
		}
	});
	return score;
}

/* -- the corpus --------------------------------------------------------------------------- */

const paths = positionals;
if (!paths.length) {
	console.error("usage: node replay.ts <dir|frames.jsonl>... (see the header of this file)");
	process.exit(2);
}
const sessions = loadSessions(paths);
await installReplayApps(new Set(sessions.flatMap((s) => s.frames.flatMap((f) => f.windows.map((w) => w.app)))));
const budgets: (number | "recorded")[] = ["recorded", ...values.contexts.split(",").map(Number)];
const policies = values.policies.split(",");
for (const name of policies)
	if (!POLICIES[name]) throw new Error(`no policy '${name}' (have ${Object.keys(POLICIES)})`);

interface SessionResult {
	name: string;
	group: string;
	complete: boolean;
	steps: number;
	regret: Regret;
	fidelity: Fidelity;
	scores: Record<string, Score>;
}

const { ws, dispose } = scratchWorkspace();
const results: SessionResult[] = [];
const started = Date.now();
try {
	for (const session of sessions) {
		const worlds = worldsOf(session);
		const needs = needsOf(session, worlds);
		const scores: Record<string, Score> = {};
		for (const policy of policies) {
			for (const budget of budgets) {
				if (budget === "recorded" && policy !== "current") continue;
				const fn = POLICIES[policy] as (typeof POLICIES)[string];
				const at = budget === "recorded" ? recorded : atContext(budget);
				scores[`${policy}@${budget}`] = scoreRun(needs, (visit) => paintSession(session, worlds, ws, fn, at, visit));
			}
		}
		results.push({
			name: session.name,
			group: session.group,
			complete: session.complete,
			steps: worlds.length,
			regret: regretOf(session, worlds),
			fidelity: fidelity(session, worlds, ws),
			scores,
		});
	}
} finally {
	dispose();
}

/* -- the report --------------------------------------------------------------------------- */

const pct = (part: number, whole: number) => (whole ? `${((100 * part) / whole).toFixed(1)}%` : "—");
const share = (t: Tally) => `${pct(t.visible, t.needs)} of ${t.needs}`;
const groups = [...new Set(results.map((r) => r.group))].sort();

function totalOf(members: SessionResult[], key: string): Score {
	const total = emptyScore();
	for (const r of members) if (r.scores[key]) merge(total, r.scores[key] as Score);
	return total;
}

function report(): void {
	console.log(
		`${sessions.length} sessions, ${results.reduce((s, r) => s + r.steps, 0)} steps, replayed in ${((Date.now() - started) / 1000).toFixed(0)} s\n`,
	);
	for (const group of groups) {
		const members = results.filter((r) => r.group === group);
		const steps = members.reduce((s, r) => s + r.steps, 0);
		const fid = members.reduce(
			(acc, r) => {
				acc.windows += r.fidelity.windows;
				acc.sameBody += r.fidelity.sameBody;
				acc.sameBudget += r.fidelity.sameBudget;
				acc.longLines += r.fidelity.longLines;
				return acc;
			},
			{ windows: 0, sameBody: 0, sameBudget: 0, longLines: 0 },
		);
		console.log(`## ${group} — ${members.length} sessions, ${steps} steps`);
		console.log(
			`fidelity (each frame with whole buffers, at its own budget, current policy): ${pct(fid.sameBody, fid.windows)} of ${fid.windows} ` +
				`windows drawn identically, ${pct(fid.sameBudget, fid.windows)} given the same budget; of the rest, ${fid.longLines} hold a line ` +
				"over 4,000 characters, which the renderer now cuts and did not when they were recorded\n",
		);
		console.log(
			"| policy | context | needs visible | content needs | work-window refs | pointed to | lost | irrelevant | prefix kept | tokens/step | steps with a stand-down | steps over budget | peak | cost, marks | cost, prefix |",
		);
		console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
		for (const key of Object.keys(members[0]?.scores ?? {})) {
			const total = totalOf(members, key);
			const [policy, budget] = key.split("@");
			console.log(
				`| ${policy} | ${budget} | ${share(total.all)} | ${share(total.content)} | ${share(total.work)} | ` +
					`${pct(total.all.pointed, total.all.needs)} | ${pct(total.all.lost, total.all.needs)} | ` +
					`${pct(total.irrelevant, total.steps)} | ${pct(total.prefix, total.prefixSteps)} | ${Math.round(total.tokens / Math.max(1, total.steps))} | ` +
					`${pct(total.stepsWithCollapse, total.steps)} | ${pct(total.over, total.steps)} | ${total.peak.toFixed(2)}× | ` +
					`${pct(costs(total.cache).marks, 1)} | ${pct(costs(total.cache).prefix, 1)} |`,
			);
		}
		const keys = Object.keys(members[0]?.scores ?? {}).filter((key) => !key.endsWith("@recorded"));
		console.log(`\nvisible, by kind of need:\n\n| kind | needs | ${keys.join(" | ")} |`);
		console.log(`| --- | --- | ${keys.map(() => "---").join(" | ")} |`);
		for (const kind of ["edit-old", "edit-lines", "reread", "scroll", "focus", "token", "quote"]) {
			const cells = keys.map((key) => totalOf(members, key).byKind[kind]);
			const needs = cells[0]?.needs ?? 0;
			if (needs)
				console.log(`| ${kind} | ${needs} | ${cells.map((c) => (c ? pct(c.visible, c.needs) : "—")).join(" | ")} |`);
		}
		const widest = totalOf(members, `current@${Math.max(...budgets.filter((b): b is number => b !== "recorded"))}`);
		console.log(
			`\ncontent needs cut inside a window that was neither stood down nor short of its demand (current, widest context): ${widest.cutWhole} of ${widest.content.needs}`,
		);
		const regret = members.map((r) => r.regret);
		const sum = (pick: (r: Regret) => number) => regret.reduce((s, r) => s + pick(r), 0);
		const byApp = (pick: (r: Regret) => Record<string, number>) => {
			const out: Record<string, number> = {};
			for (const r of regret) for (const [app, n] of Object.entries(pick(r))) out[app] = (out[app] ?? 0) + n;
			return out;
		};
		const recoverSteps = regret.flatMap((r) => r.recoverSteps).sort((a, b) => a - b);
		const closed = byApp((r) => r.closed);
		const soon = byApp((r) => r.reopened10);
		const ever = byApp((r) => r.reopenedEver);
		const reopen = Object.keys(closed)
			.sort((a, b) => (closed[b] ?? 0) - (closed[a] ?? 0))
			.map((app) => `${app} ${closed[app]} closed, ${soon[app] ?? 0} back within 10 steps, ${ever[app] ?? 0} ever`)
			.join("; ");
		console.log(
			`\nregret, as recorded: ${sum((r) => r.reads)} reads, ${sum((r) => r.rereadsOfFile)} of a file read before (${pct(
				sum((r) => r.rereadsOfFile),
				sum((r) => r.reads),
			)}), ` +
				`${sum((r) => r.trueRereads)} true re-reads (${pct(
					sum((r) => r.trueRereads),
					sum((r) => r.reads),
				)}: overlapping lines, unchanged) — ` +
				`${sum((r) => r.rereadVisible)} of lines on screen, ${sum((r) => r.rereadHeld)} held but not shown, ${sum((r) => r.rereadGone)} in no window. ` +
				`${sum((r) => r.shellReads)} files read through the shell, ${sum((r) => r.shellRereads)} of them read before. ` +
				`${sum((r) => r.standDowns)} stand-downs, ${sum((r) => r.recovered)} brought back (median ${recoverSteps[Math.floor(recoverSteps.length / 2)] ?? "—"} steps later). ` +
				`Closed and reopened: ${reopen || "none"}. Window controls: ${JSON.stringify(byApp((r) => r.controls))}\n`,
		);
		if (values.sessions && group === "desktop") {
			const numeric = budgets.filter((b): b is number => b !== "recorded");
			console.log(
				`| session | steps | whole buffers | content needs | ${numeric.map((b) => `current / caps @${b}`).join(" | ")} |`,
			);
			console.log(`| --- | --- | --- | --- | ${numeric.map(() => "---").join(" | ")} |`);
			for (const r of members) {
				const cells = numeric.map((b) => {
					const c = r.scores[`current@${b}`]?.content;
					const k = r.scores[`caps@${b}`]?.content;
					return `${c ? pct(c.visible, c.needs) : "—"} / ${k ? pct(k.visible, k.needs) : "—"}`;
				});
				console.log(
					`| ${r.name} | ${r.steps} | ${r.complete ? "yes" : "no"} | ${r.scores["current@recorded"]?.content.needs ?? 0} | ${cells.join(" | ")} |`,
				);
			}
			console.log();
		}
	}
}

report();
if (values.json) writeFileSync(values.json, `${JSON.stringify(results, null, 1)}\n`);
