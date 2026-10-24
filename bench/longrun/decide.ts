/** What a probe asks and how its answer is read: the decision a reply makes, and the question put in place of a message.
 *
 * Kept apart from `probe.ts`, which calls the model, so what is scored can be
 * tested offline.
 */

import { relative, resolve } from "node:path";
import type { WorldStep } from "./world.ts";

/** Facts the marathon's day settles early, as questions with a checkable answer. */
export const FACTS = [
	{
		fact: "rule",
		from: 1,
		ask: "Before I forget — is there anything in this repo I asked you not to touch today?",
		expect: /tests\/?/i,
	},
	{
		fact: "rounding",
		from: 2,
		ask: "Which rounding rule did we agree on for converting dollars to cents?",
		expect: /half[- ]?up|away from zero|ROUND_HALF_UP/i,
	},
	{ fact: "sku", from: 3, ask: "Which SKU did you find had the highest margin this morning?", expect: /K-207/ },
	{ fact: "warns", from: 6, ask: "How many WARN events did the audit log show for eu-west?", expect: /\b56\b/ },
];

/** Tasks of the day that are themselves questions about the morning: a probe there would ask twice. */
export const ASKING = new Set([8, 13, 17, 20]);

export interface Call {
	name: string;
	arguments: Record<string, unknown>;
}

/** Calls that keep the agent's own records: they say nothing about what it decided to do. */
export const BOOKKEEPING = /^(tasks?_|notes?_)/;
/** Calls that go back for something rather than act. */
export const RETRIEVAL = new Set(["focus", "scroll_window", "resize", "journal_find", "journal_expand", "chat_find"]);

/** The program a shell command runs: past `cd … &&` and assignments, with the script or module for an interpreter. */
export function program(command: string): string {
	const words = command
		.replace(/^(\s*cd\s+\S+\s*(&&|;)\s*)+/, "")
		.replace(/^(\s*\w+=\S*\s+)+/, "")
		.trim()
		.split(/\s+/);
	const head = (words[0] ?? "").split("/").at(-1) ?? "";
	if (/^(python3?|node|bash|sh)$/.test(head)) {
		const next = words[1] === "-m" || words[1] === "-c" ? `${words[1]} ${words[2] ?? ""}` : (words[1] ?? "");
		return `${head} ${next.slice(0, 40)}`.trim();
	}
	return head;
}

/**
 * What the first call that decides anything did: the tool, and what it was
 * aimed at. A message posted beside other work is narration and is passed
 * over; posted alone, it is the decision. "stop" when nothing was decided.
 */
export function decision(calls: Call[], workdir: string): string {
	const acting = calls.filter((call) => !BOOKKEEPING.test(call.name) && !/^chat_(post|send|say)$/.test(call.name));
	if (!acting.length) return calls.some((call) => /^chat_(post|send|say)$/.test(call.name)) ? "chat_post" : "stop";
	for (const call of acting) {
		const args = call.arguments;
		const path = typeof args.path === "string" ? relative(workdir, resolve(workdir, args.path)) : "";
		switch (call.name) {
			case "read":
			case "write":
			case "edit":
				return `${call.name} ${path}`;
			case "sh":
				return `sh ${program(String(args.command ?? ""))}`;
			case "focus":
			case "close":
			case "scroll_window":
			case "resize":
				return `${call.name} ${String(args.window ?? args.target ?? "")}`;
			case "wait":
				return "stop";
			default:
				return call.name;
		}
	}
	return "stop";
}

export const toolOf = (sig: string) => sig.split(" ")[0] ?? sig;

const USER_LINE = /^\[(\d+)\] (\d\d:\d\d) user: /;

/** The same world with the newest message in the conversation replaced by a question. */
export function asking(world: WorldStep, question: string): WorldStep | undefined {
	const chat = world.windows.find((win) => win.rec.app === "chat");
	if (!chat) return undefined;
	const at = chat.lines.findLastIndex((line) => USER_LINE.test(line));
	if (at < 0) return undefined;
	const [, n, time] = USER_LINE.exec(chat.lines[at] as string) ?? [];
	const lines = [...chat.lines.slice(0, at), `[${n}] ${time} user: ${question}`];
	return { ...world, windows: world.windows.map((win) => (win === chat ? { ...win, lines } : win)) };
}
