/** The Raft CLI, and what it prints, read.
 *
 * Raft gives an agent text, never JSON: `raft inbox check` lists what waits,
 * a row an item with the command that reads it, and the same formatter writes
 * the wake-up. So the list is read off those rows, and only as
 * far as the turn window needs: the item's address, how much is unread, who,
 * and Raft's own preview. Everything else Raft prints is shown as it is.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Ctx, type InboxItem, run } from "@bottega/core/app.ts";

/** The file, in the app's session data, that holds what `raft inbox check` last printed. */
export const SNAPSHOT = "inbox.txt";
/** How a snapshot begins when the list could not be asked for: the reason follows. */
export const FAILED = "! could not list: ";
/** The file, beside the snapshot, that holds what a host's wakes named and Raft's list has not shown yet. */
export const NOTICED = "noticed.json";
/**
 * How long Raft's list may take to count a message it has already woken the agent for: its unread is a
 * streaming view that runs behind the messages, so a list asked at the instant of a wake does not show it
 * yet. A list asked this long after a wake that does not show the wake's conversation means it was read.
 */
export const SETTLE_MS = 10_000;

/** The call that reads an item here. */
const reads = (target: string) => `app("raft", "read ${target}")`;

/**
 * An item of Raft's list, with Raft's own command for reading it: the words after `raft`. An item nothing reads
 * (an App item of the Computer's, done with `do:` or put away with `dismiss:`) carries its row instead, as Raft wrote it.
 */
export type RaftItem = InboxItem & { command?: string[]; row?: string };

/**
 * The count a row gives: `3 unread`, `3 unread (1 from while muted)`, a fired reminder's `1 fired, not acked`, or a
 * conversation's `2 new, not yet delivered`.
 */
const COUNT = /^(\d+) (?:unread|fired|new)\b/;

/** A command line as its words: quotes group, a backslash keeps the next character. */
export function words(line: string): string[] {
	const out: string[] = [];
	let word: string | undefined;
	let quote = "";
	for (let at = 0; at < line.length; at += 1) {
		const c = line[at] as string;
		if (quote) {
			if (c === quote) quote = "";
			else if (c === "\\" && quote === '"' && at + 1 < line.length) word = (word ?? "") + line[++at];
			else word = (word ?? "") + c;
		} else if (c === '"' || c === "'") {
			quote = c;
			word ??= "";
		} else if (c === "\\" && at + 1 < line.length) {
			word = (word ?? "") + line[++at];
		} else if (/\s/.test(c)) {
			if (word !== undefined) out.push(word);
			word = undefined;
		} else {
			word = (word ?? "") + c;
		}
	}
	if (quote) throw new Error(`a quote is left open: ${line}`);
	if (word !== undefined) out.push(word);
	return out;
}

/**
 * The items a listing names. A row is the item's address, then fields set
 * apart by ` · ` or by two spaces, and the indented lines under it are the
 * row's own: a preview, then the line that starts `read:` with Raft's own
 * command for the item, which is kept (a conversation, a task, an app's
 * notices and a reminder are each read their own way, and Raft says which),
 * then whatever else Raft adds (`latest:`, `hint:`, `unfollow:`, `ack:`).
 * An App item of the Computer's has no `read:`: its lines say what to do
 * (`do:`) and how to put it away (`dismiss:`), and the row is kept whole.
 * Raft lists what waits, so a row that gives no count is one thing waiting.
 */
export function parseInbox(text: string): RaftItem[] {
	if (text.startsWith(FAILED)) throw new Error(text.slice(FAILED.length).trim());
	const lines = text.split("\n");
	const items: RaftItem[] = [];
	for (const [at, line] of lines.entries()) {
		if (!line || /^\s/.test(line)) continue;
		const under: string[] = [];
		for (let next = at + 1; /^\s+\S/.test(lines[next] ?? ""); next += 1) under.push(lines[next] as string);
		// A muted conversation's command is followed by Raft's note on it, two spaces on: `  (oldest first)`.
		const reading = under.map((row) => /^\s+read: (?:raft\s+)?(.+?)(?: {2,}\(.*\))?$/.exec(row)).find(Boolean);
		if (!reading && !under.some((row) => /^\s+(?:do|dismiss): /.test(row))) continue;
		const [target = "", ...fields] = line.split(/ · | {2,}/).map((field) => field.trim());
		if (!target) continue;
		const count = fields.find((field) => COUNT.test(field));
		// `latest @ana 5m ago` names who wrote last; `latest just now` names nobody.
		const latest = fields.map((field) => /^latest (@\S+)/.exec(field)?.[1]).find(Boolean);
		const about = fields.find((field) => field.startsWith("about "))?.slice("about ".length);
		const preview = fields.find((field) => /^".*"$/.test(field))?.slice(1, -1) ?? previewUnder(under);
		// Raft's newer rows name the sender, or the app, as a field of its own after the count.
		const named = count ? fields[fields.indexOf(count) + 1] : undefined;
		const from = latest ?? (named && !/^(about |latest |mentions |"|\d+ )/.test(named) ? named : undefined);
		items.push({
			target,
			unread: count ? Number.parseInt(count, 10) : 1,
			...(from ? { from } : {}),
			...(about ? { about } : {}),
			...(preview ? { preview } : {}),
			read: reads(target),
			...(reading ? { command: words(reading[1] as string) } : { row: [line, ...under].join("\n") }),
		});
	}
	return items;
}

/**
 * The preview among a row's own lines, in either of Raft's writings: a quoted line labelled
 * `(preview)` or `(truncated preview)`, or the text behind `│ ` (alone, or under a `preview:` label).
 */
function previewUnder(under: readonly string[]): string | undefined {
	for (const row of under) {
		const quoted = /^\s+(".*") \((?:truncated )?preview\)$/.exec(row)?.[1];
		if (quoted === undefined) continue;
		try {
			return String(JSON.parse(quoted));
		} catch {
			return quoted.slice(1, -1);
		}
	}
	const texts: string[] = [];
	let label: string | undefined;
	for (const row of under) {
		const labelled = /^\s+([a-z][a-z ]*):$/.exec(row)?.[1];
		if (labelled) label = labelled;
		const text = /^\s+│ ?(.*)$/.exec(row)?.[1];
		if (text !== undefined && (label === undefined || label === "preview")) texts.push(text);
	}
	return texts.length ? texts.join(" ") : undefined;
}

/**
 * The items a wake names, in either of Raft's writings. The older one is its
 * pending list: a row a conversation, its address then `pending: N message(s)`
 * and fields set apart by ` · `, and for a runner Raft hosts, a line after it
 * with the latest message's preview and the command that reads it in full;
 * only conversations are kept there, as an app's grouped events have no
 * address to read. The newer one is the row `raft inbox check` prints (Raft's
 * RFC 081 D16: one row an item, wherever the agent sees the list), read as
 * the list is, apps' items and all. A wake whose lines were joined into one
 * reads the same.
 */
export function parseNotice(text: string): RaftItem[] {
	return [...pendingRows(text), ...parseInbox(rowsOf(text))];
}

/**
 * A wake in the list's writing, its rows on lines of their own: as it comes, or, where its lines were joined, cut
 * again before each row's address and each of the row's own lines. Quoted text is set aside while it is cut, so a
 * preview that names a channel cannot start a row.
 */
function rowsOf(text: string): string {
	if (text.includes("\n")) return text;
	const quoted: string[] = [];
	const bare = text.replace(/"(?:[^"\\]|\\.)*"/g, (quote) => `\uE000${quoted.push(quote) - 1}\uE000`);
	return bare
		.replace(/\s+(?=(?:task )?(?:#|dm:|app:|reminder:)\S+ · )/g, "\n")
		.replace(/\s+(?=\uE000\d+\uE000 \((?:truncated )?preview\))/g, "\n  ")
		.replace(/\s+(?=(?:read|do|dismiss|latest|skip all|hint|unfollow|mute|ack): )/g, "\n  ")
		.replace(/\s+\](?=\s|$)/g, "\n]")
		.replace(/\uE000(\d+)\uE000/g, (_, at: string) => quoted[Number(at)] as string);
}

/** The rows of a wake in Raft's older writing, its pending list. */
function pendingRows(text: string): RaftItem[] {
	const items: RaftItem[] = [];
	const rows = [...text.matchAll(/(?:^|\s)((?:#|dm:)\S+) {2}pending: (\d+) messages?/g)];
	for (const [at, row] of rows.entries()) {
		const target = row[1] as string;
		const rest = text.slice((row.index ?? 0) + row[0].length, rows[at + 1]?.index ?? text.length);
		// The row's own fields run to the end of its line, or, where the lines were joined, to its preview.
		const fields = rest.split(/\n|\s+latest(?: @\S+)?: "/)[0] ?? "";
		const sender = /latest sender (@\S+)/.exec(fields)?.[1];
		const mentioned = fields.includes("you were mentioned");
		const quoted = /latest(?: @\S+)?: ("(?:[^"\\]|\\.)*")/.exec(rest)?.[1];
		let preview: string | undefined;
		try {
			preview = quoted ? (JSON.parse(quoted) as string) : undefined;
		} catch {
			preview = undefined;
		}
		const command = /full text: raft (.+?)\)(?=\s|\]|$)/.exec(rest)?.[1];
		const from = sender && mentioned ? `${sender} (mentions you)` : sender;
		items.push({
			target,
			unread: Number.parseInt(row[2] as string, 10),
			...(from ? { from } : {}),
			...(preview ? { preview } : {}),
			read: reads(target),
			command: command ? words(command) : ["message", "read", "--target", target, "--unread"],
		});
	}
	return items;
}

/** A wake's item, with when it was heard. */
export type Noticed = RaftItem & { at: number };

/** What wakes named that Raft's list has not shown yet, newest first. */
export function readNoticed(dir: string): Noticed[] {
	try {
		return JSON.parse(readFileSync(join(dir, NOTICED), "utf8")) as Noticed[];
	} catch {
		return [];
	}
}

/** Written whole and then put in place: a screen drawn meanwhile reads the old file or the new, never half. */
function writeWhole(dir: string, name: string, text: string): void {
	mkdirSync(dir, { recursive: true });
	const temporary = join(dir, `.${name}.${process.pid}`);
	writeFileSync(temporary, text);
	renameSync(temporary, join(dir, name));
}

function writeNoticed(dir: string, items: Noticed[]): void {
	writeWhole(dir, NOTICED, `${JSON.stringify(items)}\n`);
}

/** Keep what a wake names. A conversation named again is its newest word. */
export function keepNoticed(dir: string, items: RaftItem[], now = Date.now()): void {
	if (!items.length) return;
	const named = new Set(items.map((item) => item.target));
	const older = readNoticed(dir).filter((item) => !named.has(item.target));
	writeNoticed(dir, [...items.map((item) => ({ ...item, at: now })), ...older]);
}

/** A conversation read here is not waiting any more. */
export function forgetNoticed(dir: string, target: string): void {
	const kept = readNoticed(dir);
	const left = kept.filter((item) => item.target !== target);
	if (left.length !== kept.length) writeNoticed(dir, left);
}

/**
 * Ask Raft what waits, and keep what it printed in `dir`, the app's session
 * data, where the app's `items` reads it. A refusal is kept too, as one line,
 * so the list says it could not be asked for instead of reading as empty.
 * The app does this after a read; the host's doorbell does it when Raft's
 * wake arrives, before it rings, so the first screen after a wake has the list.
 * What a wake named gives way to the list once the list shows it, or once the
 * list was asked long enough after the wake to have counted it and did not.
 */
export async function keepList(dir: string, command: string): Promise<string> {
	const asked = Date.now();
	let printed: string;
	try {
		printed = await run([command, "inbox", "check"]);
	} catch (error) {
		printed = `${FAILED}${(error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim()}\n`;
	}
	writeWhole(dir, SNAPSHOT, printed);
	if (!printed.startsWith(FAILED)) {
		const listed = new Set(parseInbox(printed).map((item) => item.target));
		const kept = readNoticed(dir);
		const left = kept.filter((item) => !listed.has(item.target) && asked - item.at < SETTLE_MS);
		if (left.length !== kept.length) writeNoticed(dir, left);
	}
	return printed;
}

/** The `raft` command of a session: its own name, unless the settings say where it is. */
export function raftOf(ctx: Ctx<{ command?: string }>): string {
	return ctx.config.command?.trim() || "raft";
}

/** Ask Raft. A refusal is a throw carrying what it said. */
export function ask(ctx: Ctx<{ command?: string }>, args: string[], input?: string): Promise<string> {
	return run([raftOf(ctx), ...args], input === undefined ? {} : { input });
}
