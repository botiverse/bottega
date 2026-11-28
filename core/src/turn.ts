/** The turn: the one app whose state is the harness itself.
 *
 * Every other app's window shows something the agent did or the user gave
 * it. This one shows where things stand between the two of them: what
 * arrived since the agent's last step, what the agent has done since the
 * user's last input, and when it last spoke. Those facts were on the screen
 * only by inference — the chat's last line, the journal's last entry — and a
 * small model does not make the inference; it answers, is shown the screen
 * again, and answers again. Stated, the facts end the turn.
 *
 * What the rest of the world did since the last step — a server, a CI run, a
 * script — comes from the same place the person's acts do, the session's
 * inbox (`inbox.ts`), as one pointer line per app and subject after the
 * user's lines. The window it points at holds the news; this only says where.
 * What is waiting to be read follows, asked of the apps each time
 * (`waitingItems`): rows that stay until the thing is read, not until seen.
 *
 * Built in rather than registered: a session cannot be without it, as it
 * cannot be without a screen. Locked, painted last, and never collapsed.
 *
 * Its one verb is `wait`, which ends the turn — the same ending a step with
 * no calls is, spelled out for a model that needs the act of finishing to be
 * an action. Refused when the user's last input has not been acted on at
 * all; working in silence is allowed, doing nothing is not. And a turn that
 * would end — by `wait` or by a step with no calls — while the user's last
 * message has had no reply is held open, up to four times, with a line saying why
 * (`holdSilentEnd`): text outside a tool call reaches nobody. A person who
 * asked for no reply is answered by none: `wait` with `quiet`, their own words
 * asking for it, ends the turn unheld, and words they did not write are
 * refused, so a quiet ending is an act the turn can check, as speaking is.
 *
 * Measured in bench/turns (2026-09-13, six inexpensive models, 420 runs per
 * arm): the window alone took the answered-and-idle relapses from 27 to 12
 * in 132, the verb alone did nothing, the two together took them to 4 and the
 * overall pass rate from 71% to 81%. The two non-fact lines at the end of the
 * window — a warning past three silent steps and one explanation — carry
 * that result: with the facts alone it fell to 74%.
 *
 * The quiet ending, measured on the streaming yardstick (bench/longrun/stream,
 * 2026-10-27, 32k, three runs a side): before it, every task the person asked
 * to be done quietly was held and answered anyway — "OK.", "Done." — and
 * qwen3.8-27b kept 10 of 27 protocols, deepseek-v4.1-flash 11; with it both
 * kept 27, with no unwanted post, in 126 calls against 167 and 136 against
 * 168. On the IM Monday, where nobody asks for silence, it was never used,
 * and delivery was what it was: 54 of 54 heard back on both sides.
 */

import { type AppDef, registerApps, Type, type WindowState } from "./app.ts";
import { type Arrival, formatInbox, listsItems, unseen, waitingItems } from "./inbox.ts";
import { conversationApp } from "./roles.ts";
import type { Workspace } from "./workspace.ts";

/** Silent steps after which the window says so. */
const SILENT_AFTER = 3;
/** How many of the world's pointers the window shows, and how long each may be. */
const POINTERS = 5;
const POINTER_WIDTH = 120;
/** How many recent results the `you` line carries, and how long each may be. */
const RESULTS = 4;
const RESULT_WIDTH = 70;

/** The step the user's last input arrived at, through either door, or -1. */
function lastInput(ws: Workspace): { step: number; unanswered: number; anySaid: boolean } {
	const talk = conversationApp(ws.data.config.apps)?.conversation;
	const turns = talk ? talk.turns(ws) : [];
	let unanswered = 0;
	for (let i = turns.length - 1; i >= 0 && turns[i]?.who === "user"; i -= 1) unanswered += 1;
	const lastUser = [...turns].reverse().find((turn) => turn.who === "user");
	const lastAct = ws.data.lastAct;
	return {
		step: Math.max(lastUser?.step ?? -1, lastAct ?? -1),
		unanswered,
		anySaid: turns.length > 0 || lastAct !== undefined,
	};
}

/**
 * Whether the user's last input has been acted on: something changed since,
 * or something was said. A look is neither. Speech is read off the
 * conversation, which a post reaches at once — so a post and a `wait` in the
 * same step are what they look like, an answer and then the end of the turn.
 */
function actedOn(ws: Workspace): boolean {
	const { step } = lastInput(ws);
	if (step < 0) return true;
	if ((ws.data.lastChangeStep ?? -1) > step) return true;
	const talk = conversationApp(ws.data.config.apps)?.conversation;
	const turns = talk ? talk.turns(ws) : [];
	const last = turns[turns.length - 1];
	return last?.who === "agent" && last.step >= step;
}

/**
 * How many times a turn that owes the person a reply is held open when it
 * tries to end without one, per message of theirs. On the IM Monday
 * (ling-3.0-flash at 32k, 3 runs each) holding once heard back on 38 of 54
 * tasks; holding every time on 46, at 184 calls a day against 108, nearly all
 * of it spent holding questions the model answered in plain text however
 * often it was held; holding up to four times on 48, at 121 calls. Of the
 * tasks a hold rescued, all but two posted within the first four.
 */
const HOLDS = 4;

/**
 * The person's last message has had no reply: the conversation's last turn is
 * theirs, and they did not ask for none (`quiet`).
 */
function owedMessage(ws: Workspace): number | undefined {
	const talk = conversationApp(ws.data.config.apps)?.conversation;
	const last = talk?.turns(ws).at(-1);
	if (last?.who !== "user" || ws.data.quiet?.message === last.step) return undefined;
	return last.step;
}

/**
 * The guard's line, when the step just taken tried to end the turn owing a
 * reply and was held open: said in the turn window, and kept in the record
 * under `snapshot-increment` (`context.ts`).
 */
export function heldLine(ws: Workspace): string | undefined {
	const talk = conversationApp(ws.data.config.apps)?.conversation;
	const held = ws.data.held;
	if (!talk || held?.step !== ws.data.step || held.message !== owedMessage(ws)) return undefined;
	return (
		"! you tried to end your turn with nothing sent — the user has heard nothing since their last message. " +
		`Text outside a tool call reaches nobody: ${talk.speak} is the only thing they see${QUIET_HINT}`
	);
}

/** Words as a quote is matched: case, quotes, dashes and runs of white space set aside. */
function plain(text: string): string {
	return text
		.toLowerCase()
		.replace(/[\u2018\u2019`]/g, "'")
		.replace(/[\u201c\u201d]/g, '"')
		.replace(/[\u2013\u2014]/g, "-")
		.replace(/\s+/g, " ")
		.replace(/^[\s"'.,;:!-]+|[\s"'.,;:!-]+$/g, "");
}

/** The shortest quote that can stand for "no reply, please": "no need to reply" is sixteen. */
const QUOTE_MIN = 8;

/**
 * Whether a quote is the person's: their own words, in a message they sent
 * since the agent last posted. What makes a quiet ending a checked act rather
 * than a claim — a model that answered in its own text cannot quote a request
 * for silence nobody made.
 */
function quotes(ws: Workspace, quote: string): boolean {
	const wanted = plain(quote);
	if (wanted.length < QUOTE_MIN) return false;
	const turns = conversationApp(ws.data.config.apps)?.conversation?.turns(ws) ?? [];
	const since = turns.length - [...turns].reverse().findIndex((turn) => turn.who === "agent");
	const theirs = turns.slice(since > turns.length ? 0 : since).filter((turn) => turn.who === "user");
	return theirs.some((turn) => plain(turn.text).includes(wanted));
}

/** How a turn the user asked to end quietly ends, said where an ending was refused. */
const QUIET_HINT = "; if they asked for no reply, `wait` with `quiet` quoting their words ends the turn";

/**
 * A turn is ending — a step with no calls, or `wait` — while the person's
 * last message has had no reply: whether to hold it open instead, which is
 * recorded so the next screen can say why.
 *
 * A cheap model answers in its own text and stops: on the IM-mode week
 * (2026-10-24, ling-3.0-flash at 32k) 25 of 41 tasks ended that way and the
 * person heard nothing, with the chat window and "1 unanswered message" on
 * the screen at every one of them. Nothing told it at that moment: a step
 * with no calls ended the turn, and `wait` counts any change as acting on the
 * message, posted or not.
 */
export function holdSilentEnd(ws: Workspace): boolean {
	const message = owedMessage(ws);
	if (message === undefined) return false;
	const count = ws.data.held?.message === message ? ws.data.held.count : 0;
	if (count >= HOLDS) return false;
	ws.data.held = { message, step: ws.data.step + 1, count: count + 1 };
	return true;
}

/**
 * What the rest of the world did since the agent's last step: one line per
 * app and subject, the latest of what each said, newest last. A pointer, not
 * the thing — the window it names holds that — and a few of them, since a
 * busy channel must not crowd the facts the window exists to state.
 */
function pointers(news: Arrival[], listing: Set<string>): string[] {
	const said = new Map<string, { app: string; line: string; times: number }>();
	for (const event of news) {
		if (event.from === "user" || event.urgency === "ambient") continue;
		// An app of this session that lists what is waiting has rung a doorbell: the row is its word.
		if (listing.has(event.app)) continue;
		const key = `${event.app}\n${event.subject}`;
		const before = said.get(key);
		// Deleted and set again, so the map's order is the order of the latest word.
		said.delete(key);
		said.set(key, { app: event.app, line: event.line, times: (before?.times ?? 0) + 1 });
	}
	const all = [...said.values()];
	const shown = all.slice(-POINTERS);
	const out = shown.map(
		(entry) =>
			`${entry.app}: ${entry.line.length > POINTER_WIDTH ? `${entry.line.slice(0, POINTER_WIDTH - 1)}…` : entry.line}` +
			`${entry.times > 1 ? ` (×${entry.times})` : ""}`,
	);
	const hidden = all.slice(0, all.length - shown.length);
	if (hidden.length) {
		out.push(`… and ${hidden.length} more from ${[...new Set(hidden.map((entry) => entry.app))].join(", ")}`);
	}
	return out;
}

function lines(ws: Workspace): string[] {
	const out: string[] = [];
	const input = lastInput(ws);

	// user: what arrived since the agent's last step
	const news = unseen(ws);
	if (input.unanswered) out.push(`user: ${input.unanswered} unanswered message(s) in the chat`);
	for (const act of news.filter((event) => event.from === "user")) out.push(`user: ${act.line}`);
	const nobody = !conversationApp(ws.data.config.apps);
	if (!out.length) {
		if (nobody)
			out.push("user: not here — the assignment on the screen is the whole request, and no message will come");
		else out.push(input.anySaid ? "user: nothing new" : "user: nothing yet — no message, nothing on the board");
	}
	out.push(...pointers(news, new Set(ws.data.config.apps.filter(listsItems))));
	// What is waiting to be read, worked out now: it stays until it is read, however often it was seen.
	const waiting = waitingItems(ws);
	out.push(...formatInbox(waiting.items), ...waiting.failed);

	// you: what happened since, and when you last spoke
	const mine = input.step >= 0 ? ws.data.recent.filter((entry) => entry.step > input.step) : ws.data.recent;
	const talk = conversationApp(ws.data.config.apps)?.conversation;
	const said = (entry: { tool: string }) => talk?.said({ name: entry.tool }) ?? false;
	// `recent` is in order, so "since you last spoke" is everything after the last
	// post — including the rest of the step the post was made in.
	const lastSaid = mine.map((entry) => said(entry)).lastIndexOf(true);
	const spokeAt = lastSaid >= 0 ? (mine[lastSaid]?.step ?? -1) : -1;
	const after = mine.slice(lastSaid + 1).filter((entry) => !said(entry));
	const results = after
		.slice(-RESULTS)
		.map((entry) => `${entry.tool} → ${entry.note.replace(/\s+/g, " ").slice(0, RESULT_WIDTH)}`)
		.join(" · ");
	const you: string[] = [];
	if (spokeAt >= 0) you.push(`posted at step ${spokeAt}`);
	if (results) you.push(results);
	if (spokeAt >= 0 && !after.length) you.push("nothing since");
	if (spokeAt < 0 && after.length && talk) you.push("not spoken since");
	out.push(`you${input.step >= 0 ? ", since it" : ""}: ${you.length ? you.join("; ") : "nothing yet"}`);

	// Two lines that are not facts, in the screen's two shapes for that: a
	// warning tied to a condition, and one explanation. See the header.
	const quiet = new Set(after.map((entry) => entry.step)).size;
	if (input.unanswered && quiet >= SILENT_AFTER) {
		out.push(
			`! the user has heard nothing for ${quiet} steps — say where things stand, done or what is left, before checking anything else`,
		);
	}
	const held = heldLine(ws);
	if (held) out.push(held);
	// The clock, when there is one: a run that does not know its budget is
	// killed mid-edit at the cap, and what it leaves is worse than what it had.
	if (ws.data.deadline) {
		const left = Math.max(0, Math.round((ws.data.deadline.at - Date.now()) / 60_000));
		out.push(`time: ${left} min left of ${Math.round(ws.data.deadline.seconds / 60)}`);
	}
	// A provider that failed the last request is a fact the agent cannot see
	// otherwise: the step simply never happened. Said here, so a refusal or an
	// outage changes the next screen, which is what makes the retry a different
	// request rather than the same one again.
	const failed = ws.data.inferenceFailures;
	if (failed?.count) {
		out.push(
			`! the provider failed the last ${failed.count} request(s): ${failed.last.slice(0, 120)} — ` +
				"this step is a retry; if it keeps failing, do something different this step",
		);
	}
	out.push(
		nobody
			? "(the run ends when the problem is solved and you say so — `solved` — or when a step makes no call)"
			: "(nothing new from the user and nothing left unfinished on the screen means the turn is over — call `wait`, or nothing)",
	);
	return out;
}

export const turn: AppDef = {
	name: "turn",
	label: "Turn",
	about: "Where things stand between you and the agent, step by step.",
	summary: "where things stand between you and the user since your last step; `wait` ends your turn",
	guidance: "Read it before anything else.",
	builtin: true,
	// No `minContent`: a window with none is never asked to stand down, and this
	// one must not — its body is a few lines the allocator cannot shorten, and
	// they are what ends a turn.
	defaults: { budget: 200, locked: true, volatile: true },
	openAtStart: "",
	verbs: [
		{
			name: "wait",
			tool: "wait",
			description:
				"End your turn and wait for the user. Call it when the screen needs nothing more from you: you have " +
				"answered, or asked, or finished and reported. Nothing happens until something changes — the user " +
				"speaks, the board moves. A step with no calls ends the turn the same way.",
			yields: true,
			params: Type.Object({
				quiet: Type.Optional(
					Type.String({
						description:
							'Only when the user asked for no reply ("don\'t reply", "no need to confirm", "nothing for ' +
							'you to do"): their own words saying so, copied from the conversation. The turn then ends ' +
							"with nothing sent; words they did not write are refused.",
					}),
				),
			}),
			run(args: { quiet?: string }, ctx) {
				const ws = ctx.ws;
				// Owing nothing, a quiet ending is any ending.
				const quiet = owedMessage(ws) !== undefined ? args.quiet?.trim() : undefined;
				if (quiet) {
					if (!quotes(ws, quiet)) {
						throw new Error(
							`"${quiet.slice(0, 80)}" is not what the user said since your last post — quote their own ` +
								"words asking for no reply, or answer them",
						);
					}
					const asked = owedMessage(ws);
					if (asked !== undefined) ws.data.quiet = { message: asked };
					return "waiting for the user — they asked for no reply";
				}
				if (!actedOn(ws)) {
					throw new Error(
						`the user's last input has not been acted on — answer it, or do what it asks, before waiting${QUIET_HINT}`,
					);
				}
				if (holdSilentEnd(ctx.ws)) {
					const speak = conversationApp(ctx.ws.data.config.apps)?.conversation?.speak;
					throw new Error(
						`the user has heard nothing since their last message — send them what you have with ${speak}, then wait`,
					);
				}
				return "waiting for the user";
			},
		},
	],
	open(_arg, win) {
		win.title = "since your last step";
	},
	body(_win: WindowState, ctx) {
		return lines(ctx.ws);
	},
};

registerApps(turn);
