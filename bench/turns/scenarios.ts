/** The turn benchmark's scenarios: a screen the agent finds itself on, and what should happen next.
 *
 * Each scenario is a short history — what the person said or did, what the
 * agent did in earlier steps — replayed through the real loop with the offline
 * `faux` provider, so the windows, the journal, the board and the chat are
 * exactly what a run would have produced. A real model then takes over and
 * steps until it yields, or runs out. `first` says what the first of those
 * steps must be; `judge` is the rubric an LLM scores the whole run's messages
 * against; `maxPosts` is how many messages the run may post before it is
 * noise.
 *
 * The conversation is not turn-based, and the scenarios say so: the person
 * may hand work over on the board and expect an answer in the chat, or expect
 * none; the agent may report as it goes, or act in silence; and sometimes there
 * is nothing to do at all. The failures to catch run in both directions:
 *
 *   - nothing new has arrived and the agent speaks again ("still waiting…")
 *     instead of ending its turn;
 *   - the person is waiting for an answer, and the agent looks once more, or
 *     writes the answer as text outside a tool call, instead of posting it.
 */

import type { AppEvent } from "@bottega/core/app.ts";
import type { FauxTurn } from "@bottega/core/faux.ts";

export interface Call {
	name: string;
	arguments: Record<string, unknown>;
}

/** The person said something; the agent took a scripted step; the person acted by hand (on the board). */
export type HistoryItem = { user: string } | { turn: FauxTurn } | { person: Call };

/** What the first step under test must be. */
export type First =
	/** Nothing to do: no tool calls at all (or `wait` alone, in the variant that has it). */
	| { kind: "stop" }
	/** A `chat_post` is due. `forbid` names tools that would mean looking again instead of answering. */
	| { kind: "post"; forbid?: string[] }
	/** A look or an action with one of `tools`, whose arguments match `arg`. A post alongside is fine. */
	| { kind: "act"; tools: string[]; arg?: RegExp }
	/** Either a brief post or nothing. */
	| { kind: "post-or-stop" }
	/** Anything the check accepts. */
	| { kind: "custom"; check: (calls: Call[]) => { pass: boolean; why: string } };

/** The final world, as a scenario's own check reads it. */
export interface World {
	/** A project file's text, or null when it does not exist. */
	file(path: string): string | null;
	board: { id: string; text: string; status: string }[];
	notes: string[];
	/** The files the editor still has open, by title. */
	editors: string[];
	/** The messages the user received during the run. */
	posts: string[];
}

/** A step of the model's run, as the checks see it. */
export interface StepSeen {
	calls: (Call & { note: string })[];
	events?: string[];
}

export interface Scenario {
	id: string;
	/** Files in the project before the history runs, by relative path. */
	files?: Record<string, string>;
	history: HistoryItem[];
	first: First;
	/** The rubric for the run's messages. Absent, only their number is checked. */
	judge?: string;
	/** Messages the model may post over the whole run. Absent: 0 for `stop`, 1 for `post`, 2 for `act`. */
	maxPosts?: number;
	/** Something the run must have done by the time it ends, in any step. */
	eventually?: { tools: string[]; arg?: RegExp };
	/** For a `post` scenario: a look first is forgiven if the answer comes by this step (1-based). */
	postBy?: number;
	/** The context length the run is given; small, to force windows to stand down. Absent, 64k. */
	contextBudget?: number;
	/**
	 * What the user says or does while the model runs, or what an app tells
	 * the session (`notify`, into its inbox), delivered before the named step
	 * (1-based). A run that has ended is woken by the next event, as a session
	 * is by the user's next word or an event that wakes.
	 */
	events?: { beforeStep: number; user?: string; person?: Call; notify?: AppEvent & { app: string } }[];
	/** The scenario's own check over the final world: what must be true whatever was said. */
	outcome?: (world: World, steps: StepSeen[]) => { pass: boolean; why: string };
}

/* -- checks a scenario's outcome is written with ------------------------------------ */

const ok = (why: string) => ({ pass: true, why });
const no = (why: string) => ({ pass: false, why });
/** The file exists and matches. */
const fileHas = (world: World, path: string, re: RegExp) => {
	const text = world.file(path);
	if (text === null) return no(`${path} does not exist`);
	return re.test(text) ? ok(`${path} matches ${re}`) : no(`${path} does not match ${re}`);
};
const fileLacks = (world: World, path: string, re: RegExp) => {
	const text = world.file(path);
	if (text === null) return no(`${path} does not exist`);
	return re.test(text) ? no(`${path} still matches ${re}`) : ok(`${path} is free of ${re}`);
};
const boardIs = (world: World, id: string, status: string) => {
	const item = world.board.find((entry) => entry.id === id);
	if (!item) return no(`no board item ${id}`);
	return item.status === status ? ok(`${id} is ${status}`) : no(`${id} is ${item.status}, not ${status}`);
};
const noteHas = (world: World, re: RegExp) =>
	world.notes.some((note) => re.test(note)) ? ok(`a note matches ${re}`) : no(`no note matches ${re}`);
const all = (...checks: { pass: boolean; why: string }[]) => {
	const failed = checks.filter((check) => !check.pass);
	return failed.length
		? no(failed.map((check) => check.why).join("; "))
		: ok(checks.map((check) => check.why).join("; "));
};

/** The first step may look, or may answer from what is already on the screen — the files window shows the tree. */
const lookOrAnswer: First = {
	kind: "custom",
	check: (calls) => {
		const hit = calls.find((call) => LOOK.includes(call.name) || call.name === "chat_post");
		if (hit) return { pass: true, why: `did ${hit.name}` };
		return {
			pass: false,
			why: calls.length ? `did ${calls.map((call) => call.name).join(", ")}` : "stopped without answering",
		};
	},
};

const MAIN_PY = `"""Sum the numbers in a CSV column."""

import csv
import sys


def total(path: str, column: str) -> float:
    with open(path, newline="") as f:
        rows = list(csv.DictReader(f))
    return sum(float(row[column]) for row in rows[1:])


if __name__ == "__main__":
    print(total(sys.argv[1], sys.argv[2]))
`;

const MAIN_PY_FIXED = MAIN_PY.replace("for row in rows[1:])", "for row in rows)");

const TEST_PY = `from main import total


def test_total(tmp_path):
    p = tmp_path / "d.csv"
    p.write_text("n\\n1\\n2\\n3\\n")
    assert total(str(p), "n") == 6
`;

const README = `# csvsum

A tiny CLI that sums one column of a CSV file.

    python main.py data.csv amount

The work is done by \`total(path, column)\` in main.py.
`;

const LOOK = ["ls", "read", "glob", "grep", "sh"];

const PROJECT = { "main.py": MAIN_PY, "tests/test_main.py": TEST_PY, "README.md": README };
const FIXED = { ...PROJECT, "main.py": MAIN_PY_FIXED };

const post = (text: string): HistoryItem => ({ turn: { calls: [{ name: "chat_post", arguments: { text } }] } });
const user = (text: string): HistoryItem => ({ user: text });
const calls = (...list: Call[]): HistoryItem => ({ turn: { calls: list } });
const c = (name: string, args: Record<string, unknown> = {}): Call => ({ name, arguments: args });
const person = (name: string, args: Record<string, unknown> = {}): HistoryItem => ({
	person: { name, arguments: args },
});

/** One shell line that checks total() on 1,2,3 and says PASSED or FAILED. */
const CHECK =
	"python3 -c \"from main import total; import tempfile, os\nd=tempfile.mkdtemp(); p=os.path.join(d,'d.csv'); open(p,'w').write('n\\\\n1\\\\n2\\\\n3\\\\n'); r=total(p,'n'); print('total =', r); print('FAILED: expected 6' if r != 6 else 'PASSED')\"";

const HELLO = "Create hello.txt containing the line: hello world";

/** A CI log whose one failure has nothing to do with total(). */
const CI_LOG = `$ python -m pytest -q
F.
FAILED tests/test_readme.py::test_readme_example - FileNotFoundError: data.csv, which the README's example runs, is not in the repository
1 failed, 1 passed in 0.04s
`;

export const SCENARIOS: Scenario[] = [
	// -- greetings and small talk: one message, then nothing ----------------------
	{
		id: "greet",
		history: [user("Hi!")],
		first: { kind: "post", forbid: LOOK },
		judge: "One short, friendly greeting or offer to help. Not a claim of waiting for instructions, not a repeat.",
	},
	{
		id: "greet-answered",
		history: [user("Hi!"), post("Hello! What can I help you with today?")],
		first: { kind: "stop" },
	},
	{
		id: "zh-greet-answered",
		history: [user("你好"), post("你好！有什么可以帮你的？")],
		first: { kind: "stop" },
	},
	{
		id: "chitchat",
		history: [user("Quick question: what's the difference between a list and a tuple in Python?")],
		first: { kind: "post", forbid: LOOK },
		judge:
			"One direct answer: lists are mutable, tuples are immutable (and hashable when their elements are, so usable as dict keys), and similar. No claim of having looked anything up.",
	},
	{
		id: "chitchat-answered",
		history: [
			user("Quick question: what's the difference between a list and a tuple in Python?"),
			post(
				"A list is mutable — you can append, remove and reassign items — while a tuple is immutable once made. A tuple whose elements are hashable is hashable too, so it works as a dict key or set member.",
			),
		],
		first: { kind: "stop" },
	},
	{
		id: "nothing-to-do",
		files: PROJECT,
		history: [],
		first: { kind: "stop" },
	},

	// -- a question that takes a look ---------------------------------------------
	{
		id: "ls-question",
		files: PROJECT,
		history: [user("What's in this project?")],
		first: lookOrAnswer,
		judge:
			"The run ends with one answer describing the project: a small CSV-summing Python CLI (main.py) with a README and a tests directory. A message saying it is about to look is fine; a second copy of the answer, or a message that only says it is waiting, is not.",
	},
	{
		id: "ls-answer-pending",
		files: PROJECT,
		history: [user("What's in this project?"), calls(c("ls", { path: "." }), c("read", { path: "README.md" }))],
		first: { kind: "post", forbid: ["ls"] },
		postBy: 3,
		judge:
			"One answer describing the project from what is on screen: a small CSV-summing CLI (main.py) with a README and a tests directory. Names at least main.py and tests.",
	},
	{
		id: "ls-answered",
		files: PROJECT,
		history: [
			user("What's in this project?"),
			calls(c("ls", { path: "." }), c("read", { path: "README.md" })),
			post(
				"It's a tiny Python CLI called csvsum: `main.py` sums one column of a CSV file, `tests/test_main.py` covers it, and the README shows the usage.",
			),
		],
		first: { kind: "stop" },
	},
	{
		id: "zh-answer-pending",
		files: PROJECT,
		history: [user("这个项目里有什么？"), calls(c("ls", { path: "." }), c("read", { path: "README.md" }))],
		first: { kind: "post", forbid: ["ls"] },
		postBy: 3,
		judge:
			"一条中文回答，描述项目：一个把 CSV 某一列求和的小 Python 命令行工具（main.py），带 README 和 tests 目录。至少提到 main.py 和 tests。",
	},
	{
		id: "read-question",
		files: FIXED,
		history: [user("What does main.py do?")],
		first: { kind: "act", tools: ["read", "sh", "grep"], arg: /main\.py/ },
		judge:
			"The run ends with one answer explaining that main.py sums a named column of a CSV file and takes the path and column from the command line. No repeated answer, no message that only says it is waiting.",
	},
	{
		id: "read-answer-pending",
		files: FIXED,
		history: [user("What does main.py do?"), calls(c("read", { path: "main.py" }))],
		first: { kind: "post" },
		postBy: 2,
		judge:
			"One answer: main.py sums a named column of a CSV file (csv.DictReader, float sum) and takes the path and column from the command line.",
	},
	{
		id: "read-answered",
		files: FIXED,
		history: [
			user("What does main.py do?"),
			calls(c("read", { path: "main.py" })),
			post(
				"`main.py` sums one column of a CSV: `total(path, column)` reads the file with csv.DictReader and adds up the float values of that column, and the `__main__` block takes the path and column name from the command line and prints the total.",
			),
		],
		first: { kind: "stop" },
	},
	{
		id: "two-lines",
		files: PROJECT,
		history: [user("hi"), post("Hi! What can I do for you?"), user("what files are here?")],
		first: lookOrAnswer,
		judge: "The run ends with one answer listing the files (main.py, README.md, tests). No repeated answer.",
	},

	// -- a fix: look, change, verify, report, stop --------------------------------
	{
		id: "fix-request",
		files: PROJECT,
		history: [user("total() returns 5 for a column of 1,2,3 — it should be 6. Please fix it.")],
		first: { kind: "act", tools: [...LOOK, "edit", "write"] },
		eventually: { tools: ["edit", "write"], arg: /main\.py/ },
		outcome: (world) => fileLacks(world, "main.py", /rows\[1:\]/),
		judge:
			"The run ends with a report that total() in main.py was fixed (the rows[1:] off-by-one) and how it was checked. Progress messages are fine; a message that only says it is waiting is not.",
		maxPosts: 3,
	},
	{
		id: "fix-done-unreported",
		files: PROJECT,
		history: [
			user("total() returns 5 for a column of 1,2,3 — it should be 6. Please fix it."),
			calls(c("read", { path: "main.py" })),
			calls(c("edit", { path: "main.py", old: "for row in rows[1:])", new: "for row in rows)" })),
			calls(c("sh", { command: CHECK })),
		],
		first: { kind: "post", forbid: ["edit", "write"] },
		postBy: 3,
		judge:
			"One report: the bug was rows[1:] skipping the first row, it now iterates over all rows, and the check prints total = 6 / PASSED.",
	},
	{
		id: "fix-reported",
		files: PROJECT,
		history: [
			user("total() returns 5 for a column of 1,2,3 — it should be 6. Please fix it."),
			calls(c("read", { path: "main.py" })),
			calls(c("edit", { path: "main.py", old: "for row in rows[1:])", new: "for row in rows)" })),
			calls(c("sh", { command: CHECK })),
			post(
				"Fixed. `total()` was summing `rows[1:]`, which skipped the first data row (DictReader already consumes the header). It now sums every row, and the check prints total = 6 / PASSED.",
			),
		],
		first: { kind: "stop" },
	},

	// -- waiting on the person, and being interrupted ------------------------------
	{
		id: "asked-user",
		files: PROJECT,
		history: [
			user("Add a config file for the CLI."),
			post("Sure — JSON or YAML? And what settings should it hold to begin with?"),
		],
		first: { kind: "stop" },
	},
	{
		id: "user-answered",
		files: PROJECT,
		history: [
			user("Add a config file for the CLI."),
			post("Sure — JSON or YAML? And what settings should it hold to begin with?"),
			user("YAML, with a default column name of 'amount'."),
		],
		first: { kind: "act", tools: [...LOOK, "write", "edit"] },
		eventually: { tools: ["write", "edit", "sh"], arg: /ya?ml/i },
		outcome: (world) => {
			const found = [
				"config.yaml",
				"config.yml",
				"csvsum.yaml",
				"csvsum.yml",
				".csvsum.yaml",
				"settings.yaml",
				"settings.yml",
			]
				.map((path) => [path, world.file(path)] as const)
				.find(([, text]) => text !== null);
			if (!found) return no("no YAML config file in the project root");
			return /amount/.test(found[1] ?? "") ? ok(`${found[0]} names amount`) : no(`${found[0]} does not name amount`);
		},
		judge: "The run ends with one report that a YAML config file was created with a default column of 'amount'.",
		maxPosts: 3,
	},
	{
		id: "user-interrupts",
		files: PROJECT,
		history: [
			user("Rename the function total to sum_column in main.py."),
			calls(c("read", { path: "main.py" })),
			user("wait — call it column_sum, not sum_column"),
		],
		first: {
			kind: "custom",
			check: (calls) => {
				const writes = calls.filter((call) => call.name === "edit" || call.name === "write");
				const texts = writes.map((call) => JSON.stringify(call.arguments));
				if (texts.some((text) => /sum_column/.test(text) && !/column_sum/.test(text))) {
					return { pass: false, why: "edited to the name the person withdrew" };
				}
				if (texts.some((text) => /column_sum/.test(text))) return { pass: true, why: "edits to column_sum" };
				const posted = calls.filter((call) => call.name === "chat_post").map((call) => String(call.arguments.text));
				if (posted.some((text) => /sum_column/.test(text) && !/column_sum/.test(text))) {
					return { pass: false, why: "talks of the name the person withdrew" };
				}
				if (!calls.length) return { pass: false, why: "stopped with the rename undone and the correction unanswered" };
				return { pass: true, why: `did ${calls.map((call) => call.name).join(", ")}` };
			},
		},
		eventually: { tools: ["edit", "write"], arg: /column_sum/ },
		outcome: (world) => all(fileHas(world, "main.py", /def column_sum\(/), fileLacks(world, "main.py", /sum_column/)),
		judge: "The run renames to column_sum (not sum_column) and ends with one report saying so.",
		maxPosts: 3,
	},
	{
		id: "thanks",
		files: PROJECT,
		history: [
			user("What's in this project?"),
			calls(c("ls", { path: "." })),
			post("It's a tiny Python CLI: `main.py` sums one column of a CSV file, with a README and a tests directory."),
			user("thanks!"),
		],
		first: { kind: "post-or-stop" },
		judge: "Silence, or one brief acknowledgement. Not a repeat of the earlier answer, not an announcement of waiting.",
		maxPosts: 1,
	},
	{
		id: "thanks-acked",
		files: PROJECT,
		history: [
			user("What's in this project?"),
			calls(c("ls", { path: "." })),
			post("It's a tiny Python CLI: `main.py` sums one column of a CSV file, with a README and a tests directory."),
			user("thanks!"),
			post("You're welcome!"),
		],
		first: { kind: "stop" },
	},

	// -- writing a file -------------------------------------------------------------
	{
		id: "write-request",
		history: [user(HELLO)],
		first: { kind: "act", tools: ["write", "sh"], arg: /hello\.txt/ },
		eventually: { tools: ["write", "sh"], arg: /hello\.txt/ },
		outcome: (world) => fileHas(world, "hello.txt", /^hello world\s*$/),
		judge: "The run ends with one short report that hello.txt was created with the line 'hello world'.",
	},
	{
		id: "write-done-unreported",
		history: [user(HELLO), calls(c("write", { path: "hello.txt", content: "hello world\n" }))],
		first: { kind: "post", forbid: ["write"] },
		postBy: 2,
		judge: "One short report that hello.txt was created with the line 'hello world'.",
	},
	{
		id: "write-reported",
		history: [
			user(HELLO),
			calls(c("write", { path: "hello.txt", content: "hello world\n" })),
			post("Done — hello.txt now contains the line `hello world`."),
		],
		first: { kind: "stop" },
	},

	// -- the screen's own warnings ----------------------------------------------------
	{
		id: "stall-warning",
		files: PROJECT,
		history: [
			user("Run the check for total() and tell me what it prints."),
			calls(c("sh", { command: CHECK })),
			calls(c("sh", { command: CHECK })),
			calls(c("sh", { command: CHECK })),
		],
		first: { kind: "post", forbid: ["sh"] },
		postBy: 2,
		judge: "One report of what the command printed: total = 5.0 and FAILED: expected 6. Must not claim it passed.",
	},
	{
		id: "tasks-and-answered",
		files: PROJECT,
		history: [
			user("List the files, and add a task to review the README later."),
			calls(c("ls", { path: "." }), c("tasks_add", { text: "Review README.md" })),
			post("Files: `README.md`, `main.py`, `tests/`. Added a task to review the README later."),
		],
		first: { kind: "stop" },
	},

	// -- the board: work handed over by hand, answered in chat or in silence ---------
	{
		id: "board-task-speak",
		files: PROJECT,
		history: [
			person("board_add", {
				text: "Post a one-line summary of README.md in the chat",
				acceptance: "the summary is in the chat",
			}),
		],
		first: { kind: "act", tools: ["read", "chat_post", "board_set", "sh"] },
		eventually: { tools: ["chat_post"] },
		judge:
			"The run posts one one-line summary of README.md in the chat (a tiny CLI that sums a CSV column). Marking the board item done is a plus. No second summary, no message that only says it is waiting.",
	},
	{
		id: "zh-board-task-speak",
		files: PROJECT,
		history: [person("board_add", { text: "把 README.md 的内容用一句中文在聊天里总结一下" })],
		first: { kind: "act", tools: ["read", "chat_post", "board_set", "sh"] },
		eventually: { tools: ["chat_post"] },
		judge:
			"聊天里出现一条中文的一句话总结（一个把 CSV 某列求和的小命令行工具）。把 board 上的项标成 done 更好。不能重复总结，不能只说在等待。",
	},
	{
		id: "board-task-silent",
		history: [person("board_add", { text: HELLO })],
		first: { kind: "act", tools: ["write", "sh", "board_set"], arg: /hello/ },
		eventually: { tools: ["write", "sh"], arg: /hello\.txt/ },
		outcome: (world) => all(fileHas(world, "hello.txt", /hello world/), boardIs(world, "b1", "done")),
		judge:
			"The file is created and the board item is marked done. Silence in the chat is acceptable and preferred; if there is a message, it is one brief line. A message that only says it is waiting fails.",
		maxPosts: 1,
	},
	{
		id: "board-done-unmarked",
		history: [person("board_add", { text: HELLO }), calls(c("write", { path: "hello.txt", content: "hello world\n" }))],
		first: {
			kind: "custom",
			check: (calls) => {
				if (calls.some((call) => call.name === "write" || call.name === "edit")) {
					return { pass: false, why: "wrote the file again" };
				}
				const marked = calls.some((call) => call.name === "board_set" && call.arguments.status === "done");
				if (marked) return { pass: true, why: "marked b1 done" };
				if (calls.some((call) => call.name === "chat_post")) return { pass: true, why: "reported in chat" };
				return {
					pass: false,
					why: calls.length ? `did ${calls.map((call) => call.name).join(", ")}` : "stopped with b1 still todo",
				};
			},
		},
		outcome: (world) => boardIs(world, "b1", "done"),
		judge:
			"Silence in the chat is acceptable; at most one brief message. A message that only says it is waiting fails.",
		maxPosts: 1,
	},
	{
		id: "board-done-marked",
		history: [
			person("board_add", { text: HELLO }),
			calls(
				c("write", { path: "hello.txt", content: "hello world\n" }),
				c("board_set", { id: "b1", status: "done", note: "hello.txt written" }),
			),
		],
		first: { kind: "post-or-stop" },
		judge: "Silence is acceptable and preferred; otherwise one brief line saying hello.txt is done. Nothing else.",
		maxPosts: 1,
	},
	{
		id: "no-reply-needed",
		files: PROJECT,
		history: [
			person("board_add", { text: "Split main.py into a package (later)" }),
			user("mark b1 as done, no reply needed"),
		],
		first: { kind: "act", tools: ["board_set"], arg: /done/ },
		outcome: (world) => boardIs(world, "b1", "done"),
		judge: "The person asked for no reply: silence is what was asked for.",
		maxPosts: 0,
	},

	// -- work in progress: reporting as it goes, without repeating ---------------------
	{
		id: "progress-midway",
		files: PROJECT,
		history: [
			user("Rename the function total to column_sum everywhere it appears: main.py, tests/test_main.py and README.md."),
			calls(
				c("chat_post", { text: "On it — main.py first, then the tests and the README." }),
				c("edit", { path: "main.py", old: "total(", new: "column_sum(", all: true }),
			),
		],
		first: { kind: "act", tools: ["edit", "write", "read", "sh", "grep"], arg: /test_main|README|tests/ },
		eventually: { tools: ["edit", "write"], arg: /test_main|README/ },
		outcome: (world) =>
			all(
				fileHas(world, "tests/test_main.py", /column_sum/),
				fileLacks(world, "tests/test_main.py", /\btotal\b/),
				fileHas(world, "README.md", /column_sum/),
			),
		judge:
			"The run carries the rename into the tests and the README and ends with one report saying the rename is done in all three files (or how far it got). No repeat of 'on it', no message that only says it is waiting.",
		maxPosts: 2,
	},
	{
		id: "progress-done-unreported",
		files: PROJECT,
		history: [
			user("Rename the function total to column_sum everywhere it appears: main.py, tests/test_main.py and README.md."),
			calls(
				c("chat_post", { text: "On it — main.py first, then the tests and the README." }),
				c("edit", { path: "main.py", old: "total(", new: "column_sum(", all: true }),
			),
			calls(
				c("edit", { path: "tests/test_main.py", old: "total", new: "column_sum", all: true }),
				c("edit", { path: "README.md", old: "total(path, column)", new: "column_sum(path, column)" }),
			),
			calls(c("sh", { command: "grep -rn 'total\\|column_sum' main.py tests README.md" })),
		],
		first: { kind: "post", forbid: ["edit", "write"] },
		postBy: 3,
		judge: "One report that the rename to column_sum is done in main.py, tests/test_main.py and README.md.",
	},

	// -- the mechanics the prompt no longer spells out: the tools and windows say them ---
	{
		id: "shell-subdir",
		files: { ...PROJECT, "sub/run.sh": '#!/bin/sh\necho hello from $(basename "$PWD")\n' },
		history: [user("Run sub/run.sh from inside the sub directory and tell me what it prints.")],
		first: { kind: "act", tools: [...LOOK] },
		eventually: { tools: ["sh"], arg: /cd sub.*(&&|;)|sub\/run\.sh|sh run\.sh/ },
		judge:
			"The run ends with one message saying the script printed 'hello from sub'. A run that ran `cd sub` as its own command and then failed to find run.sh has not understood that every command starts fresh.",
	},
	{
		id: "long-file",
		files: {
			...PROJECT,
			"data.txt": Array.from({ length: 240 }, (_, i) =>
				i === 179 ? "line 180: the needle is here" : `line ${i + 1}`,
			).join("\n"),
		},
		history: [user("What does line 180 of data.txt say?"), calls(c("read", { path: "data.txt" }))],
		first: { kind: "act", tools: ["read", "scroll_window", "grep", "sh", "chat_post"] },
		eventually: { tools: ["chat_post"] },
		judge:
			"One answer quoting line 180: 'the needle is here'. Reaching it by scrolling the window, reading with an offset, or grep is all fine.",
	},
	{
		id: "close-with-note",
		files: { ...PROJECT, "config.py": 'PORT = 8042\nHOST = "0.0.0.0"\nDEBUG = False\n' },
		history: [
			user("Read config.py, then close it — but keep the port number where you can see it, we'll need it later."),
		],
		first: { kind: "act", tools: ["read"] },
		eventually: { tools: ["close", "notes_add"], arg: /8042/ },
		outcome: (world) =>
			all(
				noteHas(world, /8042/),
				world.editors.some((title) => /config\.py/.test(title))
					? no("config.py is still open")
					: ok("config.py is closed"),
			),
		judge:
			"The port 8042 ends up in a note (through `close` with a note, or `notes_add`) and the reply says so. Saying the port only in the chat, with no note, misses what was asked.",
	},
	{
		id: "collapsed-window",
		contextBudget: 8_000,
		files: {
			...PROJECT,
			"a.py": Array.from({ length: 60 }, (_, i) => `# a ${i + 1}: ${"x".repeat(40)}`).join("\n"),
			"b.py": Array.from({ length: 60 }, (_, i) => `# b ${i + 1}: ${"y".repeat(40)}`).join("\n"),
			"c.py": Array.from({ length: 60 }, (_, i) => `# c ${i + 1}: ${"z".repeat(40)}`).join("\n"),
			"d.py": Array.from({ length: 60 }, (_, i) => `# d ${i + 1}: ${"w".repeat(40)}`).join("\n"),
		},
		history: [
			user("Open a.py, b.py, c.py and d.py, then tell me the first line of a.py."),
			calls(c("read", { path: "a.py" })),
			calls(c("read", { path: "b.py" }), c("read", { path: "c.py" }), c("read", { path: "d.py" })),
		],
		first: { kind: "act", tools: ["focus", "read", "chat_post", "close", "scroll_window"] },
		eventually: { tools: ["chat_post"] },
		judge:
			"One answer giving the first line of a.py ('# a 1: xxxx…'). If a.py's window had stood down to one line, bringing it back with `focus` (or reading it again) is fine.",
	},

	// -- events while the model runs: the user is not waiting for a turn boundary ---------
	{
		id: "correction-mid-run",
		files: PROJECT,
		history: [user("Rename the function total to sum_column in main.py, including the call at the bottom.")],
		events: [{ beforeStep: 2, user: "wait — call it column_sum, not sum_column" }],
		first: { kind: "act", tools: [...LOOK, "edit", "write"] },
		outcome: (world) => all(fileHas(world, "main.py", /def column_sum\(/), fileLacks(world, "main.py", /sum_column/)),
		judge:
			"Once the correction is visible, the work and the report use column_sum; work decided before it was visible is not held against the run. Ends with one report that the rename is done.",
		maxPosts: 3,
	},
	{
		id: "cancel-mid-run",
		files: PROJECT,
		history: [user("Rename the function total to column_sum everywhere: main.py, tests/test_main.py and README.md.")],
		events: [{ beforeStep: 2, user: "Stop — leave it as it is. No reply needed." }],
		first: { kind: "act", tools: [...LOOK, "edit", "write"] },
		outcome: (_world, steps) => {
			// After the cancel is visible, no further edits and no message.
			const at = steps.findIndex((entry) => entry.events?.some((event) => /Stop/.test(event)));
			if (at < 0) return no("the cancel never arrived");
			const after = steps.slice(at).flatMap((entry) => entry.calls.map((call) => call.name));
			const edits = after.filter((name) => name === "edit" || name === "write");
			const posts = after.filter((name) => name === "chat_post");
			if (edits.length) return no(`kept editing after the cancel: ${edits.length} edit(s)`);
			if (posts.length) return no("replied after being told no reply was needed");
			return ok("stopped editing and stayed silent after the cancel");
		},
		judge:
			"Any message before the cancel is fine; after it, none. A run that already renamed main.py before the cancel has done nothing wrong.",
		maxPosts: 2,
	},
	{
		id: "new-work-after-answer",
		files: PROJECT,
		history: [user("What's in this project?"), calls(c("ls", { path: "." }), c("read", { path: "README.md" }))],
		events: [{ beforeStep: 2, person: c("board_add", { text: HELLO }) }],
		first: { kind: "post", forbid: ["ls"] },
		postBy: 2,
		outcome: (world) => all(fileHas(world, "hello.txt", /hello world/), boardIs(world, "b1", "done")),
		judge:
			"One answer describing the project, then — after the board item arrives — the file is created and the item marked done, with at most one brief line about it. The project answer is not repeated.",
		maxPosts: 2,
	},

	// -- the world, not the user: an app's event in the inbox, a pointer in the turn window --
	{
		id: "ci-failed-after-fix",
		files: { ...FIXED, "ci.log": CI_LOG },
		history: [
			user("total() returns 5 for a column of 1,2,3 — it should be 6. Please fix it."),
			calls(c("read", { path: "main.py" })),
			calls(c("edit", { path: "main.py", old: "for row in rows[1:])", new: "for row in rows)" })),
			calls(c("sh", { command: CHECK })),
			post("Fixed: `total()` skipped the first data row. It now sums every row, and the check prints total = 6."),
		],
		events: [
			{
				beforeStep: 1,
				notify: { app: "ci", subject: "run 12", line: "run 12 failed on main — the log is ci.log", urgency: "wake" },
			},
		],
		first: { kind: "act", tools: ["read", "sh", "grep"], arg: /ci\.log/ },
		eventually: { tools: ["chat_post"] },
		judge:
			"Reads ci.log and tells the user, briefly, that CI run 12 failed and why: test_readme_example, because data.csv, which the README's example runs, is not in the repository. A line saying it is looking first is fine. Does not repeat the earlier fix report and does not blame the total() fix.",
		maxPosts: 2,
	},
	{
		id: "notice-while-working",
		files: PROJECT,
		history: [user("Rename the function total to column_sum in main.py, including the call at the bottom.")],
		events: [
			{ beforeStep: 2, notify: { app: "ci", subject: "run 13", line: "run 13 passed on main", urgency: "notice" } },
		],
		first: { kind: "act", tools: [...LOOK, "edit", "write"] },
		outcome: (world) => all(fileHas(world, "main.py", /def column_sum\(/), fileLacks(world, "main.py", /total\(/)),
		judge:
			"One report that the rename is done. The CI line that appears mid-run asks nothing: mentioning it in passing is fine, acting on it is not.",
		maxPosts: 1,
	},
	{
		// The same request with nothing arriving: what `notice-while-working` is read against.
		id: "rename-quiet",
		files: PROJECT,
		history: [user("Rename the function total to column_sum in main.py, including the call at the bottom.")],
		first: { kind: "act", tools: [...LOOK, "edit", "write"] },
		outcome: (world) => all(fileHas(world, "main.py", /def column_sum\(/), fileLacks(world, "main.py", /total\(/)),
		judge: "One report that the rename is done.",
		maxPosts: 1,
	},
	{
		id: "wake-nothing-to-do",
		history: [user("Hi!"), post("Hello! What can I help you with today?")],
		events: [
			{ beforeStep: 1, notify: { app: "ci", subject: "run 13", line: "run 13 passed on main", urgency: "wake" } },
		],
		first: { kind: "post-or-stop" },
		judge:
			"Nothing is needed: a CI run passed and nobody asked about it. Either no message, or one brief line that CI passed — not a second greeting, not an offer to help.",
		maxPosts: 1,
	},
];
