/** bottega's own `snapshot-increment` against H2 on pi, replayed on one of H2's recorded runs.
 *
 * H2 (`hosts/pi/hybrid.ts`, on `claude/hybrid-month`) kept pi's transcript
 * and put bottega's screen into it: whole at a checkpoint, its changes in
 * between. `snapshot-increment` is the same rules in bottega's loop. This
 * replays them on H2's run, from what bottega's loop would keep: the person's
 * messages from the conversation, each step's answer and receipts from its
 * frame. `planSnapshot` decides each request at the room the step's windows
 * budget gives. Screens and changes are sized from what H2 sent:
 *
 * - a whole screen where H2 sent one, and the windows on screen plus the
 *   chrome where it did not;
 * - a change where H2 sent one, and the changed windows plus a header where
 *   it did not.
 *
 * Compared per step: the request's size against what H2 sent, whether it
 * went whole, whether it passed the room, and how much of it is screen and
 * how much record. Where pi's loop does something bottega's does not, the
 * count says how often:
 *
 * - a reply cut off by an error stays in pi's transcript;
 * - pi retries a failed request as it was sent and checkpoints at the step
 *   after, where bottega's loop draws the retry whole.
 *
 *     node longrun/snapshot-parity.ts <run dir>
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { DROPPED, planSnapshot, type RecordKind, snapshotRoom } from "@bottega/core/context.ts";
import { estimateTokens } from "@bottega/core/render.ts";
import type { Frame } from "@bottega/core/trajectory.ts";
import { lines as pieces } from "./lines.ts";

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		// pi's timing for a failed request: retried as sent, the whole screen at the step after.
		"pi-retry": { type: "boolean", default: false },
		// The room: `target` (the default) reads back the budget's target, as H2 sized it; a number is a
		// multiple of what the steady budget gives back.
		room: { type: "string", default: "target" },
		// Print the first n steps side by side.
		trace: { type: "string", default: "0" },
	},
});
const dir = positionals[0];
if (!dir) throw new Error("usage: node longrun/snapshot-parity.ts <run dir> [--pi-retry] [--room 1.02]");
const roomScale = values.room === "target" ? undefined : Number(values.room);

const lines = <T>(path: string): T[] => (existsSync(path) ? ([...pieces(path)] as T[]) : []);

/** What the replay reads of a frame; the windows' buffers, most of a frame's size, are left behind. */
interface Slim {
	step: number;
	promptTokens: number;
	budget: number;
	sent: number;
	painted: boolean;
	damaged: string[];
	/** The windows on screen: id, app, tokens. */
	windows: { id: string; app: string; tokens: number }[];
	thinking: string;
	text: string;
	actions: { name: string; arguments?: unknown; note?: string }[];
}

function slim(frame: Frame & { context?: { sent: number; painted: boolean } }): Slim {
	return {
		step: frame.step,
		promptTokens: frame.promptTokens ?? 0,
		budget: frame.viewport.budget,
		sent: frame.context?.sent ?? 0,
		painted: frame.context?.painted ?? false,
		damaged: frame.damaged ?? [],
		windows: frame.windows.flatMap((win) =>
			win.onScreen ? [{ id: win.id, app: win.app, tokens: win.tokens ?? 0 }] : [],
		),
		thinking: frame.thinking ?? "",
		text: frame.text ?? "",
		actions: (frame.actions ?? []).map((action) => ({
			name: action.name,
			arguments: action.arguments,
			note: action.note,
		})),
	};
}

/** The bottega session beside pi's: the one directory under `projects/` holding frames. */
function sessionDir(run: string): string {
	for (const project of readdirSync(join(run, "projects"))) {
		for (const session of readdirSync(join(run, "projects", project))) {
			const at = join(run, "projects", project, session);
			if (existsSync(join(at, "frames.jsonl"))) return at;
		}
	}
	throw new Error(`no frames under ${run}/projects`);
}

const session = sessionDir(dir);
const frames: Slim[] = [];
for (const frame of pieces(join(session, "frames.jsonl"))) frames.push(slim(frame as never));
const said = lines<{ who: string; step: number; text: string }>(join(session, "conversation.jsonl"));
const overs = new Set(lines<{ kind: string; step: number }>(join(session, "hybrid.jsonl")).map((event) => event.step));
const chrome = (JSON.parse(readFileSync(join(session, "workspace.json"), "utf8")) as { tokens?: { chrome?: number } })
	.tokens?.chrome;

/** pi's transcript: which steps a request failed before, and what a cut-off reply left in it. */
interface PiEntry {
	type: string;
	customType?: string;
	message?: { role: string; stopReason?: string; content?: { type: string }[] };
}
const piDir = join(dir, "pi", "session");
const pi = existsSync(piDir) ? readdirSync(piDir).flatMap((file) => lines<PiEntry>(join(piDir, file))) : [];
const failedBefore = new Set<number>();
let cutOff = 0;
let holds = 0;
{
	let answered = 0;
	for (const entry of pi) {
		if (entry.type === "custom_message" && entry.customType === "bottega-hold") holds += 1;
		const message = entry.message;
		if (message?.role !== "assistant") continue;
		if (message.stopReason === "error" || message.stopReason === "aborted") {
			failedBefore.add(answered + 1);
			if (message.content?.length) cutOff += 1;
		} else answered += 1;
	}
}

/** What a step's answer and its receipts weigh, as bottega's record counts the message the frame was made from. */
function answerOf(frame: Slim): { answer: number; receipts: number[] } {
	const calls = frame.actions.map((action) =>
		estimateTokens(`${action.name}${JSON.stringify(action.arguments ?? {})}`),
	);
	const answer =
		(frame.thinking ? estimateTokens(frame.thinking) : 0) +
		(frame.text ? estimateTokens(frame.text) : 0) +
		calls.reduce((sum, tokens) => sum + tokens, 0);
	return { answer, receipts: frame.actions.map((action) => estimateTokens(action.note ?? "")) };
}

const windowsOf = (frame: Slim) => frame.windows.reduce((sum, win) => sum + win.tokens, 0);
const painted = frames.filter((frame) => frame.painted);
const chromes = painted.map((frame) => frame.sent - windowsOf(frame)).sort((a, b) => a - b);
/** What a whole screen carries besides its windows: the header, the apps, the status line. */
const screenChrome = chromes[Math.floor(chromes.length / 2)] ?? 0;

interface Row {
	step: number;
	h2: number;
	native: number;
	h2Whole: boolean;
	nativeWhole: boolean;
	h2Over: boolean;
	nativeOver: boolean;
	h2Screen: number;
	nativeScreen: number;
	failed: boolean;
}

const rows: Row[] = [];
let record: { kind: RecordKind; tokens: number }[] = [];
let cut = false;
let h2Screen = 0;
let heardUpTo = -1;
// H2 sized the room from the screen budget's target; the frames keep the budget, held steady around it.
// It moves only when the target leaves its band, and then to 98% of it, so the target reads back there.
let target = frames[0]?.budget ?? 0;
let lastBudget = target;
for (const frame of frames) {
	if (frame.budget !== lastBudget) target = frame.budget / 0.98;
	lastBudget = frame.budget;
	const step = frame.step;
	// What arrived before this request: the person's messages since the last one.
	const arrived = said.filter((turn) => turn.who === "user" && turn.step < step && turn.step > heardUpTo);
	heardUpTo = step - 1;
	for (const turn of arrived) record.push({ kind: "person", tokens: estimateTokens(turn.text) });
	const failed = failedBefore.has(step);
	const lost = values["pi-retry"] ? failedBefore.has(step - 1) : failed;
	const due = rows.length === 0 || arrived.length > 0 || lost;
	const sent = frame.sent;
	const h2Whole = frame.painted;
	const damaged = new Set(frame.damaged);
	const change = h2Whole
		? 60 + frame.windows.reduce((sum, win) => sum + (damaged.has(win.id) && win.app !== "journal" ? win.tokens : 0), 0)
		: sent;
	const whole = h2Whole ? sent : windowsOf(frame) + screenChrome;
	const room =
		roomScale === undefined
			? snapshotRoom(Math.floor(target), chrome ?? 0)
			: Math.floor(snapshotRoom(frame.budget, chrome ?? 0) * roomScale);
	const plan = planSnapshot(record, cut, { due, change, whole: () => whole }, room);
	const tail = plan.whole ? whole : change;
	const kept = plan.keep.flatMap((at) => record[at] ?? []);
	const native = (plan.cut ? estimateTokens(DROPPED) : 0) + kept.reduce((sum, entry) => sum + entry.tokens, 0) + tail;
	const nativeScreen =
		kept.reduce((sum, entry) => sum + (entry.kind === "screen" || entry.kind === "change" ? entry.tokens : 0), 0) +
		tail;
	h2Screen = h2Whole ? sent : h2Screen + sent;
	rows.push({
		step,
		h2: frame.promptTokens,
		native,
		h2Whole,
		nativeWhole: plan.whole,
		h2Over: overs.has(step),
		nativeOver: plan.over,
		h2Screen,
		nativeScreen,
		failed,
	});
	cut = plan.cut;
	const { answer, receipts } = answerOf(frame);
	record = [
		...kept,
		{ kind: plan.whole ? "screen" : "change", tokens: tail },
		...(answer ? [{ kind: "answer" as const, tokens: answer }] : []),
		...receipts.map((tokens) => ({ kind: "receipt" as const, tokens })),
	];
}

for (const row of rows.slice(0, Number(values.trace))) {
	console.log(
		`${row.step}\tH2 ${row.h2}${row.h2Whole ? "*" : " "}${row.h2Over ? "!" : " "} screen ${row.h2Screen}` +
			`\tnative ${row.native}${row.nativeWhole ? "*" : " "}${row.nativeOver ? "!" : " "} screen ${row.nativeScreen}`,
	);
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
const quantile = (values: number[], q: number) =>
	[...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(q * values.length))] ?? 0;
const off = rows.filter((row) => row.h2 > 0).map((row) => Math.abs(row.native - row.h2) / row.h2);
const pct = (value: number) => `${(100 * value).toFixed(1)}%`;
const agree = (pick: (row: Row) => boolean) => rows.filter(pick).length;
const wholeApart = rows.filter((row) => row.nativeWhole !== row.h2Whole);

console.log(`${dir}: ${rows.length} steps; room from each step's windows budget, chrome ${chrome ?? 0}`);
console.log(
	`per-step input (estimated tokens): H2 ${mean(rows.map((row) => row.h2)).toFixed(0)}, ` +
		`native ${mean(rows.map((row) => row.native)).toFixed(0)} (` +
		`${pct(mean(rows.map((row) => row.native)) / mean(rows.map((row) => row.h2)) - 1)})`,
);
console.log(
	`per step, |native − H2| / H2: mean ${pct(mean(off))}, median ${pct(quantile(off, 0.5))}, ` +
		`p90 ${pct(quantile(off, 0.9))}; within 5%: ${pct(off.filter((value) => value <= 0.05).length / off.length)}`,
);
console.log(
	`whole screen: H2 ${agree((row) => row.h2Whole)}, native ${agree((row) => row.nativeWhole)}, ` +
		`same on ${pct(1 - wholeApart.length / rows.length)} of steps` +
		` (${wholeApart.filter((row) => row.failed || failedBefore.has(row.step - 1)).length} of the ${wholeApart.length} apart at a failed call)`,
);
console.log(
	`over the room: H2 ${agree((row) => row.h2Over)}, native ${agree((row) => row.nativeOver)}, ` +
		`same on ${pct(agree((row) => row.h2Over === row.nativeOver) / rows.length)} of steps`,
);
console.log(
	`composition, mean per step: screen and changes H2 ${mean(rows.map((row) => row.h2Screen)).toFixed(0)}, ` +
		`native ${mean(rows.map((row) => row.nativeScreen)).toFixed(0)}; ` +
		`record H2 ${mean(rows.map((row) => row.h2 - row.h2Screen)).toFixed(0)}, ` +
		`native ${mean(rows.map((row) => row.native - row.nativeScreen)).toFixed(0)}`,
);
console.log(
	`where pi's loop differs: ${failedBefore.size} step(s) retried after a failed request, ` +
		`${cutOff} cut-off reply(ies) left in pi's transcript, ${holds} guard line(s) in it`,
);
