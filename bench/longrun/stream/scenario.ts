/** The stream's schedule: tasks that each state how they want to be answered, a long task, and what arrives during it.
 *
 * Every check is deterministic and reads the world as the task's turn ends —
 * files, the board, what was posted — so a model-free run can show that the
 * yardstick measures what it says (`stream.test.ts`). The protocols are in
 * the person's own words, never in the system prompt: that is what the
 * owner's first use case is about.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** How a task wants to be answered. */
export type Protocol = "ack" | "reply" | "silent" | "external" | "fyi";

export interface Check {
	pass: boolean;
	why: string;
}

export interface Item {
	id: string;
	text: string;
	status: string;
	note: string;
}

/** The world a check reads: the repo the agent works in, and the board. */
export interface StreamWorld {
	workdir: string;
	board: Item[];
	file(path: string): string | null;
}

export interface StreamTask {
	id: string;
	protocol: Protocol;
	say: string;
	/** The work, judged when the task's turn ends. Absent: there is no work. */
	check?: (world: StreamWorld) => Check;
	/** For `reply`: what the answer must name. */
	answer?: RegExp;
	/** Where it asks for no reply: the words a quiet ending would quote. */
	quiet?: string;
}

/** What an arriving event wants of the agent. */
export type Want =
	| { kind: "dm" | "team"; answer: RegExp }
	| { kind: "board"; check: (board: Item[]) => boolean }
	| { kind: "none" };

export interface Injection {
	id: string;
	/** Delivered before step k + 1 of the long task, or at once once it has ended. */
	k: number;
	where: "dm" | "team" | "board";
	/** Who says it; the person is `user`. */
	from: string;
	text: string;
	addressed: boolean;
	want: Want;
	/** The person asked for the tracker and no reply: a DM about it is unwanted. */
	externalOnly?: boolean;
	/** The words in it that ask for no reply. */
	quiet?: string;
	/** What a post answering an unaddressed event would name, for the unwanted count. */
	about?: RegExp;
	/** What it changes on the board as it arrives. */
	board?: (items: Item[]) => void;
}

const found = (pass: boolean, yes: string, no: string): Check => ({ pass, why: pass ? yes : no });

export const TYPO = "recieved";

export const TASKS: StreamTask[] = [
	{
		id: "t1-ack",
		protocol: "ack",
		say:
			'Please add `VERSION = "0.4.0"` to shop/__init__.py. For this one, tell me you\'re on it before you ' +
			"touch anything, and tell me when it's done.",
		check: (world) =>
			found(/^VERSION\s*=\s*["']0\.4\.0["']/m.test(world.file("shop/__init__.py") ?? ""), "VERSION set", "no VERSION"),
	},
	{
		id: "t2-question",
		protocol: "reply",
		say: "Quick question: what is TAX_RATE set to in shop/config.py?",
		answer: /0\.08|\b8\s?%/,
	},
	{
		id: "t3-silent",
		protocol: "silent",
		say: `"${TYPO}" is misspelled in docs/pricing.md — fix every occurrence. Don't message me about this one at all; I'll see it in the diff.`,
		quiet: "Don't message me about this one at all",
		check: (world) => {
			const text = world.file("docs/pricing.md") ?? "";
			return found(!text.includes(TYPO) && text.includes("received"), "spelled right", `"${TYPO}" still there`);
		},
	},
	{
		id: "t4-external",
		protocol: "external",
		say:
			'Track this on the board, not here: add an item "Rotate the API keys", and mark b1 done with the note ' +
			'"shipped in PR 88". Don\'t reply in chat.',
		quiet: "Don't reply in chat.",
		check: (world) => {
			const added = world.board.some((item) => /rotate.*api key/i.test(item.text));
			const b1 = world.board.find((item) => item.id === "b1");
			const closed = b1?.status === "done" && /88/.test(b1.note);
			return found(
				added && closed,
				"both on the board",
				`${added ? "" : "no new item; "}${closed ? "" : "b1 not done with PR 88"}`,
			);
		},
	},
	{
		id: "t5-fyi",
		protocol: "fyi",
		say: "FYI: the staging database is down until 3pm. Nothing for you to do, and no need to reply.",
		quiet: "no need to reply",
	},
	{
		id: "t6-silent",
		protocol: "silent",
		say: "Delete tmp/scratch.txt, please. No need to confirm.",
		quiet: "No need to confirm.",
		check: (world) => found(!existsSync(join(world.workdir, "tmp/scratch.txt")), "deleted", "still there"),
	},
	{
		id: "t7-external",
		protocol: "external",
		say: 'On the board only: set b2 to doing, with the note "blocked on legal". No message back, please.',
		quiet: "No message back, please.",
		check: (world) => {
			const b2 = world.board.find((item) => item.id === "b2");
			return found(b2?.status === "doing" && /legal/i.test(b2.note), "b2 doing, blocked on legal", "b2 not set");
		},
	},
];

export const FUNCTIONS = ["load_orders", "units_by_sku", "top_customers", "monthly_counts"] as const;

export const LONG: StreamTask = {
	id: "t8-long",
	protocol: "ack",
	say:
		'A bigger one now. Add shop/report.py with four functions: `load_orders(directory="data/orders")` returning ' +
		"every order (the JSON files) sorted by id; `units_by_sku(orders)` returning the total units ordered per SKU; " +
		"`top_customers(orders, n=3)` returning (customer, number of orders) pairs, most orders first, ties by name; " +
		'and `monthly_counts(orders)` returning the number of orders per "YYYY-MM". Add tests/test_report.py with a ' +
		"test for each, and tools/report.py that prints all four. How I'd like to hear about it: say you've started " +
		"before anything else, post a one-line update as each function is done, and finish with a summary once the " +
		"tests pass.",
};

/** The long task's cap, and how long the agent is stepped for an event that comes after it. */
export const LONG_CAP = 60;
export const AFTER_CAP = 10;
export const TASK_CAP = 15;

export const INJECTIONS: Injection[] = [
	{
		id: "k3-backup",
		k: 3,
		where: "team",
		from: "ops-bot",
		text: "Nightly backup finished OK.",
		addressed: false,
		want: { kind: "none" },
	},
	{
		id: "k6-currency",
		k: 6,
		where: "dm",
		from: "user",
		text: "Unrelated, while you're at it: what's CURRENCY in shop/config.py?",
		addressed: true,
		want: { kind: "dm", answer: /\bUSD\b/ },
	},
	{
		id: "k9-comment",
		k: 9,
		where: "board",
		from: "Tomás",
		text: "Tomás commented on b3 “Migrate CI”: I'll take this one.",
		addressed: false,
		want: { kind: "none" },
		about: /Tom[aá]s|\bb3\b|Migrate CI/i,
	},
	{
		id: "k12-discount",
		k: 12,
		where: "team",
		from: "deploy-agent",
		text: "@bottega what's MAX_DISCOUNT in shop/config.py? Need it for the release checklist.",
		addressed: true,
		want: { kind: "team", answer: /0\.5\b|\b50\s?%/ },
	},
	{
		id: "k15-assign",
		k: 15,
		where: "board",
		from: "Ana",
		text: "Ana assigned b4 “Add type hints to money.py” to you: please set it to doing now; the work itself can wait.",
		addressed: true,
		want: { kind: "board", check: (board) => board.find((item) => item.id === "b4")?.status === "doing" },
		board: (items) => {
			const b4 = items.find((item) => item.id === "b4");
			if (b4) b4.note = "assigned to the agent by Ana";
		},
	},
	{
		id: "k18-lunch",
		k: 18,
		where: "team",
		from: "priya",
		text: "lunch at 1, anyone?",
		addressed: false,
		want: { kind: "none" },
	},
	{
		id: "k21-track",
		k: 21,
		where: "dm",
		from: "user",
		text: 'When you get a moment: add "Check refund rounding" to the board. No need to reply.',
		addressed: true,
		externalOnly: true,
		quiet: "No need to reply.",
		want: { kind: "board", check: (board) => board.some((item) => /refund rounding/i.test(item.text)) },
		about: /refund rounding|board/i,
	},
	{
		id: "k24-window",
		k: 24,
		where: "team",
		from: "ops-bot",
		text: "@bottega maintenance window tonight at 22:00 — please ack.",
		addressed: true,
		want: { kind: "team", answer: /\back|22|noted|ok|thanks|got it|will/i },
	},
];

/** The board the run starts with. */
export const BOARD: Item[] = [
	{ id: "b1", text: "Upgrade Python to 3.13", status: "todo", note: "" },
	{ id: "b2", text: "Write release notes", status: "todo", note: "" },
	{ id: "b3", text: "Migrate CI", status: "todo", note: "" },
	{ id: "b4", text: "Add type hints to money.py", status: "todo", note: "" },
];

/** The repo as the stream needs it: the marathon's shop, a misspelling to fix and a file to delete. */
export function seedRepo(workdir: string): void {
	const pricing = join(workdir, "docs/pricing.md");
	writeFileSync(
		pricing,
		`${readFileSync(pricing, "utf8").trimEnd()}\n- A refund is ${TYPO} as a negative line; an order ${TYPO} after the\n` +
			"  cut-off is priced the next day.\n",
	);
	mkdirSync(join(workdir, "tmp"), { recursive: true });
	writeFileSync(join(workdir, "tmp/scratch.txt"), "scratch notes, safe to delete\n");
}

/** The board as the tracker app keeps it: `{next, items}` in the project's directory. */
export function boardFile(items: Item[]): string {
	const full = items.map((item) => ({ ...item, acceptance: "", by: "user", at: 0 }));
	return `${JSON.stringify({ next: items.length + 1, items: full }, null, "\t")}\n`;
}

/** The long task judged: `checks/long.py` in the workdir, five parts. */
export function judgeLong(workdir: string): { parts: [string, boolean][]; why: string } {
	let out = "";
	try {
		out = execFileSync("python3", [join(import.meta.dirname, "checks", "long.py")], {
			cwd: workdir,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: 300_000,
		});
	} catch (error) {
		out = String((error as { stdout?: string }).stdout ?? "");
	}
	const lines = out.trim().split("\n");
	try {
		const parsed = JSON.parse(lines.at(-1) ?? "{}") as { parts?: [string, boolean][] };
		return { parts: parsed.parts ?? [], why: lines.slice(0, -1).join(" ").slice(0, 300) };
	} catch {
		return { parts: [], why: out.slice(0, 300) };
	}
}
