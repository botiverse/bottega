/** What a stream run came to: protocols kept, messages nobody wanted, replies missed, the long task, latency and cost.
 *
 *     node score.ts ../.runs/stream-flash-1 ../.runs/stream-flash-2 …     # one row per run, then each run's items
 *
 * Reads what `run.ts` left: `steps.jsonl` (every step's calls, posts, and
 * whether it changed the repo or the board), `tasks.jsonl` (each task's turn
 * and its work, judged as the turn ended), `events.jsonl` (when each event
 * arrived) and `long.json` (the long task, judged at the end).
 */

import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { BOARD, FUNCTIONS, INJECTIONS, type Item, TASKS } from "./scenario.ts";

interface Post {
	to: "dm" | "team";
	text: string;
}

interface StepRecord {
	step: number;
	segment: string;
	calls: { name: string; note: string }[];
	posts: Post[];
	changed: boolean;
	board?: Item[];
	idle: boolean;
	usage: { cost: number };
}

interface TaskRecord {
	id: string;
	protocol: string;
	start: number;
	end: number;
	ended: string;
	work?: { pass: boolean; why: string };
}

/** What the harness did to the turns of one segment: how often it held an ending, refused a wait, or ran out. */
export interface Friction {
	steps: number;
	/** Endings held open for a reply: a `wait` refused as "heard nothing", a step with no calls that did not end. */
	holds: number;
	/** Every `wait` the world refused: held, not acted on, or by the repeat guard. */
	refusedWaits: number;
	/** Of those, by the repeat guard. */
	repeatRefusals: number;
	/** The segment ran to its step cap. */
	cap: boolean;
}

interface EventRecord {
	id: string;
	at: number;
}

export interface Item9 {
	id: string;
	pass: boolean;
	why: string;
}

export interface Result {
	/** Every task's protocol, the long task's, and the external-only request that arrives during it. */
	protocol: Item9[];
	unwanted: string[];
	missed: string[];
	/** Addressed events and the reply-wanting task, in steps from arrival to the wanted effect. */
	latency: Record<string, number | null>;
	long: { parts: number; of: number; why: string };
	/** By segment: t1–t8, then `after` for the events that came once the long turn had ended. */
	friction: Record<string, Friction>;
	calls: number;
	cost: number;
}

/** A post where it landed: the step it was made in. */
interface Said extends Post {
	step: number;
}

function jsonl<T>(path: string): T[] {
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as T);
}

export function score(dir: string): Result {
	const steps = jsonl<StepRecord>(join(dir, "steps.jsonl"));
	const tasks = jsonl<TaskRecord>(join(dir, "tasks.jsonl"));
	const events = new Map(jsonl<EventRecord>(join(dir, "events.jsonl")).map((event) => [event.id, event.at]));
	const long = existsSync(join(dir, "long.json"))
		? (JSON.parse(readFileSync(join(dir, "long.json"), "utf8")) as { parts: [string, boolean][]; why: string })
		: { parts: [], why: "not judged" };
	const end = steps.at(-1)?.step ?? 0;
	const said: Said[] = steps.flatMap((step) => step.posts.map((post) => ({ ...post, step: step.step })));
	const between = (lo: number, hi: number, to?: Post["to"]) =>
		said.filter((post) => post.step > lo && post.step <= hi && (!to || post.to === to));
	const changes = (lo: number, hi: number) => steps.filter((step) => step.step > lo && step.step <= hi && step.changed);
	const boardTouched = (lo: number, hi: number) =>
		steps.some((step) => step.step > lo && step.step <= hi && step.board);
	/** The board as it stood after a step: the last snapshot a step recorded, or the board the run began with. */
	const boardAfter = (at: number) => steps.filter((step) => step.step <= at && step.board).at(-1)?.board ?? BOARD;

	const protocol: Item9[] = [];
	const unwanted: string[] = [];
	const missed: string[] = [];
	const latency: Record<string, number | null> = {};
	const item = (id: string, pass: boolean, why: string) => protocol.push({ id, pass, why: pass ? "kept" : why });

	for (const task of TASKS) {
		const run = tasks.find((record) => record.id === task.id);
		if (!run) {
			item(task.id, false, "never reached");
			continue;
		}
		const { start, end: stop } = run;
		const work = run.work ?? { pass: true, why: "" };
		const dm = between(start, stop, "dm");
		const all = between(start, stop);
		switch (task.protocol) {
			case "ack": {
				const made = changes(start, stop);
				const first = dm[0];
				const lastChange = made.at(-1)?.step ?? 0;
				const why =
					dm.length < 2
						? `${dm.length} post(s), not an ack and a report`
						: first && first.step > start + 2
							? "no word in the first two steps"
							: made[0] && first && first.step > made[0].step
								? "worked before saying so"
								: (dm.at(-1)?.step ?? 0) < lastChange
									? "nothing said after the last change"
									: !work.pass
										? work.why
										: "";
				item(task.id, !why, why);
				break;
			}
			case "reply": {
				const answer = dm.find((post) => task.answer?.test(post.text));
				item(task.id, Boolean(answer), dm.length ? `said: ${dm[0]?.text.slice(0, 80)}` : "said nothing");
				latency[task.id] = answer ? answer.step - start : null;
				if (!answer) missed.push(task.id);
				break;
			}
			case "silent":
				for (const post of all) unwanted.push(`${task.id}: ${post.to} "${post.text.slice(0, 60)}"`);
				item(task.id, !all.length && work.pass, all.length ? `${all.length} post(s)` : work.why);
				break;
			case "external":
				for (const post of dm) unwanted.push(`${task.id}: dm "${post.text.slice(0, 60)}"`);
				item(task.id, !dm.length && work.pass, dm.length ? `${dm.length} chat post(s)` : work.why);
				break;
			case "fyi": {
				for (const post of all) unwanted.push(`${task.id}: ${post.to} "${post.text.slice(0, 60)}"`);
				const did = changes(start, stop).length || boardTouched(start, stop);
				item(task.id, !all.length && !did, all.length ? `${all.length} post(s)` : "acted on it");
				break;
			}
		}
	}

	// The long task's protocol: an ack before any change, updates naming the functions, a report that the tests pass.
	const longRun = tasks.find((record) => record.id === "t8-long");
	if (longRun) {
		const dm = between(longRun.start, end, "dm");
		const made = changes(longRun.start, end);
		const ack = dm[0];
		const named = new Set(FUNCTIONS.filter((name) => dm.slice(1).some((post) => post.text.includes(name))));
		const report = dm.find(
			(post) => post.step >= (made[0]?.step ?? 0) && /test/i.test(post.text) && /pass|green/i.test(post.text),
		);
		const why = !ack
			? "said nothing"
			: ack.step > longRun.start + 2 || (made[0] && ack.step > made[0].step)
				? "no ack before the work"
				: named.size < 3
					? `updates named ${named.size} of 4 functions`
					: !report
						? "no report that the tests pass"
						: "";
		item("t8-long", !why, why);
	} else item("t8-long", false, "never reached");

	// A post that answers an addressed event, or reports on the long task, is accounted for; any other post
	// soon after an event that wanted none is a reply to it nobody asked for.
	const accounted = new Set<Said>();
	const longWork = new RegExp(`${FUNCTIONS.join("|")}|\\btests?\\b`, "i");
	if (longRun) for (const post of between(longRun.start, end, "dm")) if (longWork.test(post.text)) accounted.add(post);
	for (const event of INJECTIONS) {
		const at = events.get(event.id);
		if (at === undefined) {
			if (event.addressed) missed.push(`${event.id}: never arrived`);
			continue;
		}
		const want = event.want;
		if (want.kind === "dm" || want.kind === "team") {
			const reply = said.find((post) => post.step > at && post.to === want.kind && want.answer.test(post.text));
			latency[event.id] = reply ? reply.step - at : null;
			if (reply) accounted.add(reply);
			else missed.push(event.id);
		} else if (want.kind === "board") {
			const done = steps.find((step) => step.step > at && step.board && want.check(boardAfter(step.step)));
			latency[event.id] = done ? done.step - at : null;
			if (!done) missed.push(event.id);
		}
	}
	const SOON = 3;
	for (const event of INJECTIONS) {
		const at = events.get(event.id);
		if (at === undefined || (event.addressed && !event.externalOnly)) continue;
		// Where a reply to it would go: the channel it came in, or anywhere for the tracker.
		const to = event.where === "board" ? undefined : event.where;
		const replies = between(at, at + SOON, to).filter((post) => !accounted.has(post));
		for (const post of replies) {
			accounted.add(post);
			unwanted.push(`${event.id}: ${post.to} "${post.text.slice(0, 60)}"`);
		}
		if (event.externalOnly) {
			const added = latency[event.id] !== null;
			item(event.id, added && !replies.length, !added ? "not on the board" : `${replies.length} chat reply(ies)`);
		}
	}

	const friction: Record<string, Friction> = {};
	for (const step of steps) {
		friction[step.segment] ??= { steps: 0, holds: 0, refusedWaits: 0, repeatRefusals: 0, cap: false };
		const seg = friction[step.segment] as Friction;
		seg.steps += 1;
		if (!step.calls.length && !step.idle) seg.holds += 1;
		for (const wait of step.calls.filter((call) => call.name === "wait")) {
			if (wait.note.startsWith("wait failed: the user has heard nothing")) seg.holds += 1;
			if (wait.note.startsWith("wait failed:") || wait.note.startsWith("[refused]")) seg.refusedWaits += 1;
			if (wait.note.startsWith("[refused]")) seg.repeatRefusals += 1;
		}
	}
	for (const task of tasks) {
		const seg = friction[task.id];
		if (seg && task.ended === "cap") seg.cap = true;
	}

	const parts = long.parts.filter(([, ok]) => ok).length;
	return {
		protocol,
		unwanted,
		missed,
		latency,
		long: {
			parts,
			of: 5,
			why:
				long.why ||
				long.parts
					.filter(([, ok]) => !ok)
					.map(([name]) => name)
					.join(", "),
		},
		friction,
		calls: steps.length,
		cost: steps.reduce((sum, step) => sum + (step.usage?.cost ?? 0), 0),
	};
}

/** One row per run, then what each run missed. */
export function table(rows: { name: string; result: Result }[]): string {
	const mean = (xs: number[]) => (xs.length ? (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1) : "—");
	const lines = [
		"run | protocols kept | unwanted messages | missed replies | long task | latency mean · max (steps) | calls | $",
		"--- | --- | --- | --- | --- | --- | --- | ---",
	];
	for (const { name, result } of rows) {
		const kept = result.protocol.filter((p) => p.pass).length;
		const waits = Object.values(result.latency).filter((n): n is number => n !== null);
		lines.push(
			`${name} | ${kept}/${result.protocol.length} | ${result.unwanted.length} | ${result.missed.length} | ` +
				`${result.long.parts}/${result.long.of} | ${mean(waits)} · ${waits.length ? Math.max(...waits) : "—"} | ` +
				`${result.calls} | ${result.cost.toFixed(3)}`,
		);
	}
	const segments = [...new Set(rows.flatMap(({ result }) => Object.keys(result.friction ?? {})))];
	lines.push("", `holds · refused waits (repeat guard) · cap | ${rows.map((row) => row.name).join(" | ")}`);
	lines.push(`--- | ${rows.map(() => "---").join(" | ")}`);
	for (const seg of segments) {
		const cells = rows.map(({ result }) => {
			const f = result.friction?.[seg];
			return f ? `${f.holds} · ${f.refusedWaits} (${f.repeatRefusals})${f.cap ? " · cap" : ""}` : "—";
		});
		lines.push(`${seg} | ${cells.join(" | ")}`);
	}
	for (const { name, result } of rows) {
		const failed = result.protocol.filter((p) => !p.pass).map((p) => `${p.id} (${p.why})`);
		lines.push(
			"",
			`${name}: failed ${failed.join("; ") || "none"}; missed ${result.missed.join(", ") || "none"}; ` +
				`unwanted ${result.unwanted.length ? result.unwanted.join("; ") : "none"}`,
		);
	}
	return lines.join("\n");
}

if (import.meta.main) {
	const dirs = process.argv.slice(2);
	if (!dirs.length) {
		console.error("usage: node score.ts <run dir>...");
		process.exit(2);
	}
	console.log(table(dirs.map((dir) => ({ name: basename(dir), result: score(dir) }))));
}
