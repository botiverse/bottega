/** What each step needed from the screen, read off what the agent did next; and the regret a run left.
 *
 * Nobody labelled the corpus, so "needed" is read off the next action, which
 * can only have been decided from what the screen showed (or from nothing):
 *
 *   edit-old    the `old` text of an edit — it had to be copied from somewhere
 *   edit-lines  the lines an edit by `offset` replaced, in that file's window
 *   reread      the part of a file a `read` asked for again while a window held it
 *   scroll      what scrolling or resizing a window brought into view
 *   focus       a window the agent named to bring back
 *   token       a path, identifier or long number in a call's arguments that
 *               occurs in some window — the agent read it there
 *   quote       a number or quoted string in a message to the person, likewise
 *
 * A need is held by every window whose content contains it. It is *visible*
 * when one of them shows it under the policy being replayed, *pointed to*
 * when only a bar or a stand-down line names the window it is in, and *lost*
 * when no window holds it any more but one the agent closed did. A token that
 * occurs nowhere was the agent's own invention and is not a need.
 *
 * The regret signals need no labels at all: re-reading what was already read
 * and has not changed, a window stood down and then brought back, a window
 * closed and opened again soon after.
 */

import { resolve } from "node:path";
import type { Action } from "@bottega/core/app.ts";
import type { Session } from "./corpus.ts";
import type { WorldStep, WorldWindow } from "./world.ts";

export type NeedKind = "edit-old" | "edit-lines" | "reread" | "scroll" | "focus" | "token" | "quote";

export interface Need {
	step: number;
	kind: NeedKind;
	label: string;
	/** Windows of this step's world whose content holds it. */
	holders: string[];
	/** Held by no window now, but by one the agent had closed. */
	lost: boolean;
	/** Some window holding it is locked — the task, the notes, the plan — and so never stands down. */
	inMemory: boolean;
	/** Whether a rendered body shows it. */
	test: (body: string[]) => boolean;
}

const NUMBERED = /^\s*(\d+)│/;

/** A line without the editor's `  12│` gutter. */
export function plain(line: string): string {
	return line.replace(/^\s*\d+│/, "");
}

const joined = new WeakMap<string[], string>();
function textOf(lines: string[]): string {
	let text = joined.get(lines);
	if (text === undefined) {
		text = lines.map(plain).join("\n");
		joined.set(lines, text);
	}
	return text;
}

function numbersOf(lines: string[]): Map<number, string> {
	const out = new Map<number, string>();
	for (const line of lines) {
		const match = NUMBERED.exec(line);
		if (match) out.set(Number(match[1]), plain(line));
	}
	return out;
}

/** Snippets every one of which must show: the lines of a piece of text worth matching on. */
function snippets(text: string, cap = 40): string[] {
	const out: string[] = [];
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (line.replace(/\s/g, "").length < 4) continue;
		out.push(line);
		if (out.length >= cap) break;
	}
	return out;
}

const textTest = (wanted: string[]) => (body: string[]) => {
	const text = textOf(body);
	return wanted.every((piece) => text.includes(piece));
};

const linesTest = (wanted: number[]) => (body: string[]) => {
	const shown = numbersOf(body);
	return wanted.every((at) => shown.has(at));
};

/* -- tokens ---------------------------------------------------------------------------- */

const PATH =
	/(?:\.{0,2}\/)?(?:[\w.-]+\/)+[\w.-]+|\b[\w-]+\.(?:py|js|mjs|ts|tsx|jsx|json|md|txt|c|h|cc|cpp|rs|go|java|rb|sh|toml|ya?ml|csv|log|sql|html|css|cfg|ini|xml|db|r|jl)\b/g;
const IDENT = /\b[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*\b/g;
const NUMBER = /(?<![\w.])\d+(?:\.\d+)?(?![\w.])/g;
const QUOTED = /"([^"\n]{4,80})"|'([^'\n]{4,80})'|`([^`\n]{4,80})`/g;

const STOP = new Set([
	"python3",
	"__init__",
	"__main__",
	"__name__",
	"__file__",
	"/dev/null",
	"/usr/bin/env",
	"/bin/bash",
	"/bin/sh",
	"/usr/bin",
	"/usr/local/bin",
	"/tmp",
	"utf-8",
	"utf8",
]);

/** Distinctive enough that occurring in a window means it was read there: not an English word or a keyword. */
function distinctive(word: string): boolean {
	if (word.length < 5 || STOP.has(word)) return false;
	return /_|\d|[a-z][A-Z]|\./.test(word);
}

function tokensIn(text: string, quoted: boolean): string[] {
	const found = new Set<string>();
	for (const match of text.matchAll(PATH)) if (match[0].length >= 5 && !STOP.has(match[0])) found.add(match[0]);
	for (const match of text.matchAll(IDENT)) if (distinctive(match[0])) found.add(match[0]);
	for (const match of text.matchAll(NUMBER)) if (match[0].replace(".", "").length >= 3) found.add(match[0]);
	if (quoted) {
		for (const match of text.matchAll(QUOTED)) {
			const inner = (match[1] ?? match[2] ?? match[3] ?? "").trim();
			if (inner.replace(/\s/g, "").length >= 4) found.add(inner);
		}
	}
	return [...found];
}

/** The calls whose words go to the person: what they say is a quote of what the screen showed. */
const TELLS = /^(chat_post|chat_send|chat_say|post|say|reply)$/;
/** Arguments that steer the window machinery rather than say anything. */
const MACHINERY = new Set(["window", "windows", "target", "to", "by", "offset", "limit", "tokens", "id", "all"]);

function stringsOf(value: unknown, key = "", out: string[] = []): string[] {
	if (typeof value === "string") {
		if (!MACHINERY.has(key)) out.push(value);
	} else if (Array.isArray(value)) {
		for (const item of value) stringsOf(item, key, out);
	} else if (value && typeof value === "object") {
		for (const [name, item] of Object.entries(value)) stringsOf(item, name, out);
	}
	return out;
}

/* -- locating ------------------------------------------------------------------------------ */

/** The editor window holding a file, by the path a call gave. */
function editorFor(world: WorldStep, path: string, workdir: string): WorldWindow | undefined {
	const wanted = resolve(workdir, path);
	return world.windows.find((win) => {
		if (win.rec.app !== "editor") return false;
		const held = (win.state.file as { path?: string } | undefined)?.path;
		return held === wanted || resolve(workdir, win.rec.title) === wanted;
	});
}

function holdersOf(world: WorldStep, test: (body: string[]) => boolean): string[] {
	return world.windows.filter((win) => win.lines.length && test(win.lines)).map((win) => win.rec.id);
}

function argsOf(action: Action): Record<string, unknown> {
	return (action.arguments ?? {}) as Record<string, unknown>;
}

/** A window's lines that the next frame shows and this one did not: what scrolling it brought into view. */
function revealed(world: WorldStep, next: WorldStep | undefined, id: string): string[] {
	const now = world.windows.find((win) => win.rec.id === id)?.rec.lines ?? [];
	const then = next?.windows.find((win) => win.rec.id === id)?.rec.lines ?? [];
	const seen = new Set(now);
	return then.filter((line) => !seen.has(line) && !line.startsWith("⋮ ")).map(plain);
}

/**
 * Every step's needs, from the actions taken on it. `horizon` steps of
 * look-ahead are not used here; the replay applies its own.
 */
export function needsOf(session: Session, worlds: WorldStep[], tokenCap = 25): Need[][] {
	const workdir = session.workdir;
	const gone = new Map<string, string>();
	const out: Need[][] = [];
	for (const [i, world] of worlds.entries()) {
		const next = worlds[i + 1];
		const needs: Need[] = [];
		const add = (kind: NeedKind, label: string, test: (body: string[]) => boolean, only?: string[]) => {
			const holders = only
				? only.filter((id) => {
						const win = world.windows.find((entry) => entry.rec.id === id);
						return win ? test(win.lines) : false;
					})
				: holdersOf(world, test);
			let lost = false;
			if (!holders.length) {
				for (const text of gone.values()) {
					if (test(text.split("\n"))) {
						lost = true;
						break;
					}
				}
				if (!lost) return;
			}
			const inMemory = holders.some((id) => world.windows.find((entry) => entry.rec.id === id)?.rec.locked);
			needs.push({ step: i, kind, label, holders, lost, inMemory, test });
		};
		const tokens = new Map<string, NeedKind>();
		for (const action of world.frame.actions ?? []) {
			const args = argsOf(action);
			const name = action.name;
			if (name === "edit" && typeof args.path === "string") {
				if (typeof args.old === "string" && args.old) {
					const wanted = snippets(args.old);
					if (wanted.length) add("edit-old", `${args.path}: ${wanted[0]?.slice(0, 40)}`, textTest(wanted));
				} else if (typeof args.offset === "number") {
					const from = Math.max(1, Math.floor(args.offset));
					const count = Math.max(1, Math.floor(typeof args.limit === "number" ? args.limit : 1));
					const wanted = Array.from({ length: Math.min(count, 400) }, (_, k) => from + k);
					const win = editorFor(world, args.path, workdir);
					if (win) add("edit-lines", `${args.path}:${from}+${count}`, linesTest(wanted), [win.rec.id]);
				}
			}
			if (name === "read" && typeof args.path === "string") {
				const win = editorFor(world, args.path, workdir);
				if (win) {
					const held = numbersOf(win.lines);
					const from = typeof args.offset === "number" ? Math.max(1, Math.floor(args.offset)) : 1;
					const to = typeof args.limit === "number" ? from + Math.floor(args.limit) - 1 : Number.MAX_SAFE_INTEGER;
					const wanted = [...held.keys()].filter((at) => at >= from && at <= to);
					if (wanted.length) add("reread", `${args.path}:${from}-${to}`, linesTest(wanted), [win.rec.id]);
				}
			}
			if ((name === "scroll_window" || name === "resize") && typeof (args.window ?? args.target) === "string") {
				const id = String(args.window ?? args.target);
				const wanted = snippets(revealed(world, next, id).join("\n"), 30);
				if (wanted.length) add("scroll", `${name} ${id}`, textTest(wanted), [id]);
			}
			if (name === "focus" && typeof (args.window ?? args.target) === "string") {
				const id = String(args.window ?? args.target);
				if (world.windows.some((win) => win.rec.id === id)) add("focus", `focus ${id}`, () => true, [id]);
			}
			const tells = TELLS.test(name) || (name === "app" && /^\s*(post|say|send)\b/.test(String(args.command ?? "")));
			for (const text of stringsOf(name === "edit" ? { ...args, old: undefined } : args)) {
				for (const token of tokensIn(text, tells)) if (!tokens.has(token)) tokens.set(token, tells ? "quote" : "token");
			}
		}
		// The most specific first, and none that only repeats part of a longer one.
		const ranked = [...tokens.keys()]
			.filter((token) => !workdir.includes(token))
			.sort((a, b) => b.length - a.length)
			.filter((token, index, all) => !all.slice(0, index).some((longer) => longer.includes(token)));
		let taken = 0;
		for (const token of ranked) {
			if (taken >= tokenCap) break;
			const before = needs.length;
			add(tokens.get(token) ?? "token", token, (body) => textOf(body).includes(token));
			if (needs.length > before) taken += 1;
		}
		out.push(needs);
		// What the next step will no longer have: the windows closed during this one.
		if (next) {
			const kept = new Set(next.windows.map((win) => win.rec.id));
			for (const win of world.windows) if (!kept.has(win.rec.id)) gone.set(win.rec.id, textOf(win.lines));
		}
	}
	return out;
}

/* -- regret ---------------------------------------------------------------------------------- */

export interface Regret {
	steps: number;
	reads: number;
	/** A read of a file this session had read before, however much of it. */
	rereadsOfFile: number;
	/** A read whose lines overlap an earlier read of the same file, with those lines unchanged. */
	trueRereads: number;
	/** …of which the lines were on screen when it was read again… */
	rereadVisible: number;
	/** …in a window but not on screen (cut by its budget, or stood down)… */
	rereadHeld: number;
	/** …or in no window any more. */
	rereadGone: number;
	/** Files read through the shell — `cat`, `head`, `tail`, `sed -n`, `nl` — and of those, files read before by either route. */
	shellReads: number;
	shellRereads: number;
	standDowns: number;
	recovered: number;
	recoverSteps: number[];
	/** Windows closed, and reopened (same app, same file or command) within 10 steps or ever, by app. */
	closed: Record<string, number>;
	reopened10: Record<string, number>;
	reopenedEver: Record<string, number>;
	controls: Record<string, number>;
}

const SHELL_READ =
	/(?:^|[\s;&|(])(?:cat|nl|head(?:\s+-n\s*\d+|\s+-\d+)?|tail(?:\s+-n\s*\d+|\s+-\d+)?|sed\s+-n\s+(?:'[^']*'|"[^"]*"|\S+))\s+([\w./~-]+\.[\w]+)/g;

const bump = (into: Record<string, number>, key: string) => {
	into[key] = (into[key] ?? 0) + 1;
};

const CONTROLS = new Set(["close", "focus", "scroll_window", "resize", "open"]);

function keyOf(win: WorldWindow): string {
	const path = win.rec.app === "editor" ? (win.state.file as { path?: string } | undefined)?.path : undefined;
	return `${win.rec.app}\u0000${path || win.rec.title}`;
}

function collapsedIn(win: WorldWindow): boolean {
	const rec = win.rec;
	if (rec.collapsed !== undefined) return rec.collapsed;
	return rec.lines.length === 1 && /no room to show|to bring (it|them) back/.test(rec.lines[0] ?? "");
}

export function regretOf(session: Session, worlds: WorldStep[]): Regret {
	const out: Regret = {
		steps: worlds.length,
		reads: 0,
		rereadsOfFile: 0,
		trueRereads: 0,
		rereadVisible: 0,
		rereadHeld: 0,
		rereadGone: 0,
		shellReads: 0,
		shellRereads: 0,
		standDowns: 0,
		recovered: 0,
		recoverSteps: [],
		closed: {},
		reopened10: {},
		reopenedEver: {},
		controls: {},
	};
	const everRead = new Set<string>();
	const workdir = session.workdir;
	const readsOf = new Map<string, Map<number, string>[]>();
	const downSince = new Map<string, number>();
	const closedAt = new Map<string, number[]>();
	const seen = new Set<string>();
	for (const [i, world] of worlds.entries()) {
		const next = worlds[i + 1];
		for (const action of world.frame.actions ?? []) {
			if (CONTROLS.has(action.name)) out.controls[action.name] = (out.controls[action.name] ?? 0) + 1;
			const args = argsOf(action);
			if (action.name === "sh" && typeof args.command === "string") {
				for (const match of args.command.matchAll(SHELL_READ)) {
					const path = resolve(workdir, match[1] as string);
					out.shellReads += 1;
					if (everRead.has(path)) out.shellRereads += 1;
					everRead.add(path);
				}
			}
			if (action.name !== "read" || typeof args.path !== "string") continue;
			out.reads += 1;
			const path = resolve(workdir, args.path);
			everRead.add(path);
			const earlier = readsOf.get(path) ?? [];
			if (earlier.length) out.rereadsOfFile += 1;
			const after = next ? editorFor(next, args.path, workdir) : undefined;
			const from = typeof args.offset === "number" ? Math.max(1, Math.floor(args.offset)) : 1;
			const to = typeof args.limit === "number" ? from + Math.floor(args.limit) - 1 : Number.MAX_SAFE_INTEGER;
			const got = new Map([...numbersOf(after?.lines ?? [])].filter(([at]) => at >= from && at <= to));
			// The most recent earlier read that overlaps, compared line for line.
			const overlap = [...earlier].reverse().find((then) => [...got.keys()].some((at) => then.has(at)));
			if (overlap) {
				const common = [...got.keys()].filter((at) => overlap.has(at));
				if (common.every((at) => overlap.get(at) === got.get(at))) {
					out.trueRereads += 1;
					const before = editorFor(world, args.path, workdir);
					const held = before ? numbersOf(before.lines) : new Map<number, string>();
					const kept = common.filter((at) => held.has(at));
					if (!before || !kept.length) out.rereadGone += 1;
					else if (!collapsedIn(before) && linesTest(kept)(before.rec.lines)) out.rereadVisible += 1;
					else out.rereadHeld += 1;
				}
			}
			if (got.size) earlier.push(got);
			readsOf.set(path, earlier);
		}
		for (const win of world.windows) {
			const id = win.rec.id;
			const down = collapsedIn(win);
			if (down && !downSince.has(id)) {
				downSince.set(id, i);
				out.standDowns += 1;
			} else if (!down && downSince.has(id)) {
				out.recovered += 1;
				out.recoverSteps.push(i - (downSince.get(id) ?? i));
				downSince.delete(id);
			}
			if (!seen.has(id)) {
				seen.add(id);
				const closes = closedAt.get(keyOf(win));
				if (closes?.length && i > 0) {
					const last = closes.pop() as number;
					bump(out.reopenedEver, win.rec.app);
					if (i - last <= 10) bump(out.reopened10, win.rec.app);
				}
			}
		}
		if (next) {
			const kept = new Set(next.windows.map((win) => win.rec.id));
			for (const win of world.windows) {
				if (kept.has(win.rec.id)) continue;
				bump(out.closed, win.rec.app);
				downSince.delete(win.rec.id);
				const key = keyOf(win);
				closedAt.set(key, [...(closedAt.get(key) ?? []), i + 1]);
			}
		}
	}
	return out;
}
