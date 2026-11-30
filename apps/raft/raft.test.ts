/** raft — a Raft workspace as an app: what waits there is Raft's to list, read one item at a time, and answered through it.
 *
 *     node --test raft.test.ts
 *
 * The CLI's words below are what `raft` 1.0.69 printed for an external agent
 * on a local server (2026-11-11).
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { applyAction, bootstrapWorkspace } from "@bottega/core/actions.ts";
import { ctxOf, ExecError, registerApps, setExec } from "@bottega/core/app.ts";
import { renderWorkspace } from "@bottega/core/render.ts";
import { envStore } from "@bottega/core/store.ts";
import type { Workspace } from "@bottega/core/workspace.ts";
import { keepList, keepNoticed, parseInbox, parseNotice, SETTLE_MS } from "./api.ts";
import { raft } from "./index.ts";

registerApps(raft);

const ONE = `Inbox: 1 unread conversation (1 DM, 0 with mentions). Newest activity first.

dm:@Developer · 1 unread · latest @Developer just now
  read: raft message read --target "dm:@Developer" --unread

Next: read the first conversation above: raft message read --target "dm:@Developer" --unread

App items and reminder seals: not available for external agents.
`;
const NONE = `Inbox: nothing unread.

Next: nothing to do; new messages will reach you as they arrive.

App items and reminder seals: not available for external agents.
`;
const PAGE = `Unread window: 1 returned, seq 270, oldest to newest, starting after your read position (seq 0).
Coverage: top-level messages in this target only; thread replies are excluded and must be read from their thread targets.

[1/1 seq=270 msg=2422d7f4-eec7-4800-a861-9ae70ea653da time=2026-11-10 17:34:37Z type=human replyTarget=dm:@Developer:2422d7f4] @Developer (Asia/Shanghai): Hello Bottega, this is the first test message. What is 17 + 25?

Read position: seq 0 → 270. To re-read these: raft message read --target "dm:@Developer" --after 0
No more unread in this target.
`;
/** A wake as Raft hands it to a runner it hosts (`bottega serve` under OAR), 2026-11-27, with a reminder's row after it. */
const WAKE = `[Raft inbox notice: Inbox update: 2 messages pending your read across all conversations; 2 changed targets
#平台组-日常  pending: 1 message · first msg=b2b9b570 · latest sender @沈工_82jf · latest msg=b2b9b570 · you were mentioned
  latest @沈工_82jf: "@数据分析 今天下午只做一件事：双十一重点商户名单…" (truncated preview; still unread, full text: raft message read --target "#平台组-日常" --unread)
#eng:#7  pending: 1 message · latest sender @Ana
  latest @Ana: "done" (preview; still unread, full text: raft task read "#eng:#7" --unread)
Third-party app events  pending: 2 messages · fetch with raft message check
]
These messages have not been read. Choose when to read them: \`raft message read --target <target> --unread\` reads one conversation's unread messages; \`raft inbox check\` lists every conversation with unread messages.`;
/** `raft inbox check` on staging's Computer 1.44.0 (2026-11-30): a row's preview on a line of its own, above `read:`. */
const ROW_LIST = `Inbox: no unread conversations. 1 app item. Newest activity first.

app:system.onboarding/greeting:ab40bd0f:e5bb5465 · 1 unread · about #all · latest just now
  "Onboarding task (system-triggered): You have just joined #all, the server-wide channel where the whole team — every agen…" (truncated preview)
  read: raft inbox read --target "app:system.onboarding/greeting:ab40bd0f:e5bb5465"

Next: read the first item above: raft inbox read --target "app:system.onboarding/greeting:ab40bd0f:e5bb5465"
`;
/** A wake from the same Computer, in the list's rows. */
const ROW_WAKE = `[Raft inbox notice:
Inbox update: 1 message pending your read across all conversations; 1 changed target
dm:@stdrc · waiting <1m · 1 unread · latest @stdrc
  "你好！…" (truncated preview)
  read: raft inbox read --target "dm:@stdrc"
]`;
/** `raft inbox check` on the same Computer with a cleaner's App item: no count, no `read:`, done with `do:` or put away with `dismiss:`. */
const APP_ITEM = `Inbox: nothing unread.

More: raft inbox check --before 10781526

App items: 1

app:system.cleaner/bc6830b4 · "Review .raftbackupignore: list only what can be regenerated or re-downloaded, never keys, notes, drafts or unpushed work"
  "Dependencies, build output, caches and downloaded data need not move." (preview)
  do: raft manual get agent --intent "Keep your workspace migratable" --reason "Cleaner reminder about .raftbackupignore"
  dismiss: raft inbox dismiss --target "app:system.cleaner/bc6830b4"
`;
/** A fired reminder's wake on the same Computer: its count is `fired, not acked`, and it leaves by its `ack:`. */
const REMINDER_WAKE = `[Raft inbox notice:
Inbox update: 2 messages pending your read across all conversations; 1 changed target
reminder:72c91d04 · 1 fired, not acked · latest just now
  "提醒测试：到 dm:@stdrc 回一句“提醒到了”" (preview)
  read: raft inbox read --target "reminder:72c91d04"
  ack: raft reminder ack --id 72c91d04-d48a-4232-a0e2-c7f47c3c0519 --revision 1
]`;
/**
 * A send Raft holds because a message came in that the agent has not read there (staging, 2026-12-01: a correction
 * sent while the agent worked): the held text on stdout, the refusal on stderr, exit 1. In the form of Raft's
 * `formatHeldSendOutput` at slock 916653c.
 */
const HELD = `Held — 1 unread message in dm:@stdrc. Your message has been saved as a draft (kept for 10 minutes).

  ├ Latest 1 ────────────────────────────
  │ @stdrc 11-30 18:03Z  等一下，范围改成 1 到 1000000。
  └ ────────────────────────────────────────

After reviewing the current state of this conversation, choose one path.
If what you just read already says what you meant to say (for example, someone already answered), or makes your message unnecessary, send nothing. Delete the draft:
  raft message send --discard-draft --target "dm:@stdrc"
Otherwise, to update the draft, send revised content normally:
  raft message send --target "dm:@stdrc" <<'RAFTMSG'
  revised message
  RAFTMSG
To send the current draft unchanged (within 10 minutes; after that the draft is discarded and --send-draft reports SEND_DRAFT_EXPIRED):
  raft message send --send-draft --target "dm:@stdrc"
  (this sends the stored copy — do not use it if you meant to change the content)
`;
const HELD_REFUSAL =
	"Error: Message held as draft; no target delivery occurred.\nCode: SEND_HELD_AS_DRAFT\nRetryable: no";
const SENT = `Message sent to dm:@Developer. Message ID: 26c06d99-1c91-4d62-90a4-ccf89d9238c8 (to reply in this message's thread, use target "dm:@Developer")\n`;

/** Raft, standing in: what it would list now, and every call made to it. */
let inbox = ONE;
/** Whether Raft holds a send: a message came in there that was not read. */
let holding = false;
let calls: { argv: string[]; input: string }[] = [];
before(() => {
	setExec(async (argv, options) => {
		calls.push({ argv, input: options.input });
		if (argv[0] !== "raft") throw new Error(`no such command: ${argv[0]}`);
		const line = argv.slice(1).join(" ");
		if (line === "inbox check") return inbox;
		if (line.startsWith("message read ")) {
			inbox = NONE;
			return PAGE;
		}
		if (line.startsWith("message send ")) {
			if (holding) throw new ExecError(HELD_REFUSAL, HELD);
			return SENT;
		}
		if (line === "task list --status open")
			return "2 open tasks\n#12 fix the export  @Bottega\n#15 write the changelog  unclaimed\n";
		if (line.startsWith("inbox read ")) return "Showing 2 of 2 unread on app:stamp/pr-13754; 0 left.\n";
		if (line.startsWith("task read ")) return "Task #12: 1 unread.\n";
		if (line === "--help") return "Usage: raft [options] [command]\n";
		throw new Error(`raft was not expected to be asked: ${line}`);
	});
});
after(() => setExec(null));
beforeEach(() => {
	inbox = ONE;
	holding = false;
	calls = [];
});

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function workspace(): Promise<Workspace> {
	const root = mkdtempSync(join(tmpdir(), "bottega-raft-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	return bootstrapWorkspace(
		"r",
		{ provider: "faux", model: "faux", workdir, apps: ["raft"], order: "stable" },
		{ store: envStore(root), cwd: root },
	);
}

/** What the session keeps of Raft's list: the host's doorbell writes it when a wake arrives. */
const snapshot = (ws: Workspace) => join(ws.root, "apps", "raft", "inbox.txt");
function listed(ws: Workspace, text: string): void {
	mkdirSync(join(ws.root, "apps", "raft"), { recursive: true });
	writeFileSync(snapshot(ws), text);
}

const say = async (ws: Workspace, input: string) =>
	(await applyAction(ws, { type: "toolCall", id: "t", name: "app", arguments: { app: "raft", input } })).note;

function turnBlock(ws: Workspace): string {
	const screen = renderWorkspace(ws);
	const start = screen.indexOf("turn · since your last step");
	return screen.slice(start, screen.indexOf("\n─── screen", start));
}

describe("what Raft lists", () => {
	test("is a row an item, in Raft's own address, with the call that reads it here", () => {
		assert.deepEqual(parseInbox(ONE), [
			{
				target: "dm:@Developer",
				unread: 1,
				from: "@Developer",
				read: 'app("raft", "read dm:@Developer")',
				command: ["message", "read", "--target", "dm:@Developer", "--unread"],
			},
		]);
		assert.deepEqual(parseInbox(NONE), []);
		const more = `Inbox: 2 unread conversations (0 DMs, 1 with mentions). Newest activity first.

#proj-workspace · 3 unread · mentions you · latest @Tenny 5m ago
  read: raft message read --target "#proj-workspace" --unread

app:stamp/pr-13754  2 unread  Stamp  about #proj-workspace:#232  "checks failed on the leased events"
  read: raft inbox read --target app:stamp/pr-13754
`;
		assert.deepEqual(parseInbox(more), [
			{
				target: "#proj-workspace",
				unread: 3,
				from: "@Tenny",
				read: 'app("raft", "read #proj-workspace")',
				command: ["message", "read", "--target", "#proj-workspace", "--unread"],
			},
			{
				target: "app:stamp/pr-13754",
				unread: 2,
				from: "Stamp",
				about: "#proj-workspace:#232",
				preview: "checks failed on the leased events",
				read: 'app("raft", "read app:stamp/pr-13754")',
				command: ["inbox", "read", "--target", "app:stamp/pr-13754"],
			},
		]);
	});

	test("reads a row whose preview, or other lines of its own, stand between it and its command", () => {
		assert.deepEqual(parseInbox(ROW_LIST), [
			{
				target: "app:system.onboarding/greeting:ab40bd0f:e5bb5465",
				unread: 1,
				about: "#all",
				preview:
					"Onboarding task (system-triggered): You have just joined #all, the server-wide channel where the whole team — every agen…",
				read: 'app("raft", "read app:system.onboarding/greeting:ab40bd0f:e5bb5465")',
				command: ["inbox", "read", "--target", "app:system.onboarding/greeting:ab40bd0f:e5bb5465"],
			},
		]);
		// Raft's framed writing: texts behind `│ `, labelled when there are several; a muted conversation's note after its command.
		const framed = `#general · 3 unread · mentions you · latest @alice 5m ago
  │ first line of the latest message
  (preview cut)
  read: raft inbox read --target "#general"  (oldest first)
  skip all: raft inbox dismiss --target "#general"

task #proj:#7 · 2 unread · latest @alice
  title:
  │ Fix the login redirect
  preview:
  │ Can you look today?
  read: raft inbox read --target "#proj:#7"
`;
		assert.deepEqual(parseInbox(framed), [
			{
				target: "#general",
				unread: 3,
				from: "@alice",
				preview: "first line of the latest message",
				read: 'app("raft", "read #general")',
				command: ["inbox", "read", "--target", "#general"],
			},
			{
				target: "task #proj:#7",
				unread: 2,
				from: "@alice",
				preview: "Can you look today?",
				read: 'app("raft", "read task #proj:#7")',
				command: ["inbox", "read", "--target", "#proj:#7"],
			},
		]);
	});

	test("counts what a fired reminder and a muted conversation give, and keeps an App item nothing reads as its row", () => {
		const counts = `reminder:72c91d04 · 1 fired, not acked · latest 5m ago
  "check the deploy" (preview)
  read: raft inbox read --target "reminder:72c91d04"
  ack: raft reminder ack --id 72c91d04-d48a-4232-a0e2-c7f47c3c0519 --revision 1

#general · 3 unread (1 from while muted) · 1 new, not yet delivered · latest @alice 5m ago
  read: raft inbox read --target "#general"  (oldest first)

#ops · 2 new, not yet delivered
  read: raft inbox read --target "#ops"
`;
		assert.deepEqual(parseInbox(counts), [
			{
				target: "reminder:72c91d04",
				unread: 1,
				preview: "check the deploy",
				read: 'app("raft", "read reminder:72c91d04")',
				command: ["inbox", "read", "--target", "reminder:72c91d04"],
			},
			{
				target: "#general",
				unread: 3,
				from: "@alice",
				read: 'app("raft", "read #general")',
				command: ["inbox", "read", "--target", "#general"],
			},
			{ target: "#ops", unread: 2, read: 'app("raft", "read #ops")', command: ["inbox", "read", "--target", "#ops"] },
		]);
		const [item] = APP_ITEM.split("\n\n").slice(-1);
		assert.deepEqual(parseInbox(APP_ITEM), [
			{
				target: "app:system.cleaner/bc6830b4",
				unread: 1,
				preview:
					"Review .raftbackupignore: list only what can be regenerated or re-downloaded, never keys, notes, drafts or unpushed work",
				read: 'app("raft", "read app:system.cleaner/bc6830b4")',
				row: item?.trimEnd(),
			},
		]);
		// One sealed for someone else names nothing to do and is not the agent's.
		assert.deepEqual(parseInbox('app:system.reminder/1a2b3c4d · "Reminder fired" · sealed owner=ana\n'), []);
	});

	test("is on the turn window from the list the host kept, before any step and with no event", async () => {
		const ws = await workspace();
		assert.doesNotMatch(turnBlock(ws), /inbox:/, "nothing kept, nothing waiting");
		listed(ws, ONE);
		assert.match(
			turnBlock(ws),
			/\ninbox: 1 item waiting, read one at a time\ndm:@Developer {2}1 unread {2}@Developer\n {2}read: app\("raft", "read dm:@Developer"\)\n/,
		);
	});

	test("says so when the host could not ask Raft, instead of an empty list", async () => {
		const ws = await workspace();
		listed(ws, "! could not list: connect ECONNREFUSED 127.0.0.1:13043\n");
		assert.match(turnBlock(ws), /\n! raft could not list what is waiting: connect ECONNREFUSED 127\.0\.0\.1:13043\n/);
	});
});

describe("what a host's wake names", () => {
	const mention = {
		target: "#平台组-日常",
		unread: 1,
		from: "@沈工_82jf (mentions you)",
		preview: "@数据分析 今天下午只做一件事：双十一重点商户名单…",
		read: 'app("raft", "read #平台组-日常")',
		command: ["message", "read", "--target", "#平台组-日常", "--unread"],
	};
	const task = {
		target: "#eng:#7",
		unread: 1,
		from: "@Ana",
		preview: "done",
		read: 'app("raft", "read #eng:#7")',
		command: ["task", "read", "#eng:#7", "--unread"],
	};

	test("is a row a conversation, read off Raft's wake as off its list; an app's grouped events are not one", () => {
		assert.deepEqual(parseNotice(WAKE), [mention, task]);
		// The same wake with its lines joined, as an event's line keeps it.
		assert.deepEqual(parseNotice(WAKE.replace(/\s*\n\s*/g, " ")), [mention, task]);
		assert.deepEqual(parseNotice("<memory-index>…</memory-index> nothing of Raft's here"), []);
	});

	test("reads Raft's newer wake, written as its list's rows, as it reads the list", () => {
		const dm = {
			target: "dm:@stdrc",
			unread: 1,
			from: "@stdrc",
			preview: "你好！…",
			read: 'app("raft", "read dm:@stdrc")',
			command: ["inbox", "read", "--target", "dm:@stdrc"],
		};
		assert.deepEqual(parseNotice(ROW_WAKE), [dm]);
		assert.deepEqual(parseNotice(ROW_WAKE.replace(/\s*\n\s*/g, " ")), [dm]);
		// A preview that names a channel does not start a row of its own when the lines are joined.
		const naming = ROW_WAKE.replace('"你好！…"', '"see #general · today"');
		assert.deepEqual(parseNotice(naming.replace(/\s*\n\s*/g, " ")), [{ ...dm, preview: "see #general · today" }]);
	});

	test("reads a wake for a fired reminder, and for an App item of the Computer's, whole or joined", () => {
		const reminder = {
			target: "reminder:72c91d04",
			unread: 1,
			preview: "提醒测试：到 dm:@stdrc 回一句“提醒到了”",
			read: 'app("raft", "read reminder:72c91d04")',
			command: ["inbox", "read", "--target", "reminder:72c91d04"],
		};
		assert.deepEqual(parseNotice(REMINDER_WAKE), [reminder]);
		assert.deepEqual(parseNotice(REMINDER_WAKE.replace(/\s*\n\s*/g, " ")), [reminder]);
		// As an event's line kept it on that Computer.
		const cleaner = `[Raft inbox notice: Inbox update: 1 message pending your read across all conversations; 1 changed target App items: 1 ${APP_ITEM.split("App items: 1")[1]?.trim()} ]`;
		const [item] = parseNotice(cleaner.replace(/\s*\n\s*/g, " "));
		assert.equal(item?.target, "app:system.cleaner/bc6830b4");
		assert.equal(item?.unread, 1);
		assert.equal(item?.command, undefined);
		assert.match(item?.row ?? "", /\n {2}do: raft manual get agent --intent "Keep your workspace migratable"/);
		assert.match(item?.row ?? "", /\n {2}dismiss: raft inbox dismiss --target "app:system.cleaner\/bc6830b4"$/);
	});

	test("is listed from the instant of the wake, while Raft's list has not counted it yet", async () => {
		const ws = await workspace();
		inbox = NONE;
		listed(ws, NONE);
		await say(ws, "check");
		raft.noticed?.(WAKE, ctxOf(ws, "agent", raft as never) as never);
		const block = turnBlock(ws);
		assert.match(block, /\ninbox: 2 items waiting, read one at a time\n/);
		assert.match(block, /\n#平台组-日常 {2}1 unread {2}@沈工_82jf \(mentions you\) {2}"@数据分析 今天下午只做一件事/);
		assert.match(block, /\n {2}read: app\("raft", "read #平台组-日常"\)\n/);
		// A list asked now has not counted it: it stays.
		await say(ws, "check");
		assert.match(turnBlock(ws), /#平台组-日常 {2}1 unread/);
	});

	test("goes once read here, with the command the wake gave, or once a list asked long after does not show it", async () => {
		const ws = await workspace();
		inbox = NONE;
		const dir = join(ws.root, "apps", "raft");
		raft.noticed?.(WAKE, ctxOf(ws, "agent", raft as never) as never);
		await say(ws, "read #eng:#7");
		assert.deepEqual(calls[0]?.argv, ["raft", "task", "read", "#eng:#7", "--unread"]);
		assert.doesNotMatch(turnBlock(ws), /#eng:#7/, "read here");
		assert.match(turnBlock(ws), /#平台组-日常/, "the other is not read yet");
		// Heard long enough ago that Raft's list has counted it, and the list does not show it: read elsewhere.
		keepNoticed(dir, parseNotice(WAKE).slice(0, 1), Date.now() - SETTLE_MS - 1);
		await say(ws, "check");
		assert.doesNotMatch(turnBlock(ws), /inbox:/);
	});

	test("asks Raft again at a later wake, once, when what an earlier one named may have been read", async () => {
		const ws = await workspace();
		inbox = NONE;
		const dir = join(ws.root, "apps", "raft");
		keepNoticed(dir, parseNotice(WAKE).slice(0, 1), Date.now() - SETTLE_MS - 1);
		const ctx = ctxOf(ws, "agent", raft as never) as never;
		raft.noticed?.(WAKE.replace("#平台组-日常", "#平台组-决策"), ctx);
		raft.noticed?.(WAKE.replace("#平台组-日常", "#变更评审"), ctx);
		await new Promise((done) => setTimeout(done, 50));
		assert.deepEqual(
			calls.map((call) => call.argv.join(" ")),
			["raft inbox check"],
			"one asking for both wakes",
		);
		const block = turnBlock(ws);
		assert.doesNotMatch(block, /#平台组-日常 /, "the old one was read elsewhere");
		assert.match(block, /#变更评审 {2}1 unread/);
		assert.match(block, /#平台组-决策 {2}1 unread/);
	});
});

describe("the verbs", () => {
	test("read shows the item's unread page in a window of its own, and asks Raft again what waits", async () => {
		const ws = await workspace();
		listed(ws, ONE);
		assert.match(await say(ws, "read dm:@Developer"), /^dm:@Developer: Unread window: 1 returned/);
		assert.deepEqual(
			calls.map((call) => call.argv),
			[
				["raft", "message", "read", "--target", "dm:@Developer", "--unread"],
				["raft", "inbox", "check"],
			],
		);
		const screen = renderWorkspace(ws);
		assert.match(screen, /raft · dm:@Developer/);
		assert.match(
			screen,
			/@Developer \(Asia\/Shanghai\): Hello Bottega, this is the first test message\. What is 17 \+ 25\?/,
		);
		assert.doesNotMatch(turnBlock(ws), /inbox:/, "read out, so no longer waiting");
		// The same conversation read again is the same window, not a second one.
		await say(ws, "read dm:@Developer");
		assert.equal(ws.windows.filter((win) => win.app === "raft").length, 1);
	});

	test("read uses Raft's own command for the item: an app's notices and a task are not read as a conversation is", async () => {
		const ws = await workspace();
		// What Raft goes on listing while these are read: the stand-in answers `inbox check` with it.
		inbox = `Inbox: 2 unread.

app:stamp/pr-13754  2 unread  Stamp  "checks failed"
  read: raft inbox read --target app:stamp/pr-13754

task:#12 · 1 unread · latest @Ana 2m ago
  read: raft task read 12 --unread
`;
		listed(ws, inbox);
		await say(ws, "read app:stamp/pr-13754");
		await say(ws, "read task:#12");
		// One no longer listed is a conversation read again, from where Raft keeps it.
		await say(ws, "read #eng");
		assert.deepEqual(
			calls.map((call) => call.argv.slice(1).join(" ")).filter((line) => line !== "inbox check"),
			["inbox read --target app:stamp/pr-13754", "task read 12 --unread", "message read --target #eng"],
		);
	});

	test("read of an App item nothing reads shows its row, what to do and how to put it away, and asks Raft nothing for it", async () => {
		const ws = await workspace();
		inbox = APP_ITEM;
		listed(ws, APP_ITEM);
		assert.match(turnBlock(ws), /app:system\.cleaner\/bc6830b4 {2}1 unread {2}"Review \.raftbackupignore/);
		assert.match(
			await say(ws, "read app:system.cleaner/bc6830b4"),
			/^app:system\.cleaner\/bc6830b4: app:system\.cleaner/,
		);
		assert.deepEqual(
			calls.map((call) => call.argv.slice(1).join(" ")),
			["inbox check"],
		);
		assert.match(renderWorkspace(ws), /dismiss: raft inbox dismiss --target "app:system\.cleaner\/bc6830b4"/);
		// Still waiting until it is done or put away: Raft goes on listing it.
		assert.match(turnBlock(ws), /app:system\.cleaner\/bc6830b4/);
	});

	test("cli is the whole of Raft's CLI: any command, its words as typed, its output in a window", async () => {
		const ws = await workspace();
		assert.equal(await say(ws, "cli task list --status open"), "raft task list: 2 open tasks");
		assert.match(renderWorkspace(ws), /#15 write the changelog {2}unclaimed/);
		assert.match(await say(ws, "cli raft --help"), /^raft --help: Usage: raft/);
		// Quotes group as a shell's do, and what a command reads on stdin is given beside it.
		const sent = await applyAction(ws, {
			type: "toolCall",
			id: "t",
			name: "app",
			arguments: { app: "raft", input: 'cli message send --target "#proj workspace"', args: { input: "on it" } },
		});
		assert.match(sent.note, /^raft message send: Message sent/);
		assert.deepEqual(
			calls.filter((call) => call.argv[1] !== "inbox"),
			[
				{ argv: ["raft", "task", "list", "--status", "open"], input: "" },
				{ argv: ["raft", "--help"], input: "" },
				{ argv: ["raft", "message", "send", "--target", "#proj workspace"], input: "on it" },
			],
		);
		assert.equal(
			calls.filter((call) => call.argv.slice(1).join(" ") === "inbox check").length,
			3,
			"what waits is asked again after each",
		);
		assert.match(await say(ws, "cli agent bridge --json"), /the host's to run/);
	});

	test("send answers on Raft, the words on stdin and never on the command line", async () => {
		const ws = await workspace();
		assert.equal(await say(ws, "send dm:@Developer 17 + 25 = 42."), "Message sent to dm:@Developer.");
		assert.deepEqual(calls, [
			{ argv: ["raft", "message", "send", "--target", "dm:@Developer"], input: "17 + 25 = 42." },
		]);
	});

	test("a send Raft holds shows what came in meanwhile in that conversation's window, and says nothing was sent", async () => {
		const ws = await workspace();
		holding = true;
		const note = await say(ws, "send dm:@stdrc 一共 9,592 个质数。");
		assert.match(note, /Message held as draft; no target delivery occurred\./);
		assert.match(note, /What Raft printed with it is in the dm:@stdrc window/);
		// What it was held for, and how to send the draft or drop it, are on the screen without asking Raft again.
		const screen = renderWorkspace(ws);
		assert.match(screen, /@stdrc 11-30 18:03Z {2}等一下，范围改成 1 到 1000000。/);
		assert.match(screen, /raft message send --send-draft --target "dm:@stdrc"/);
		assert.deepEqual(
			calls.map((call) => call.argv.slice(1).join(" ")),
			["message send --target dm:@stdrc"],
		);
		// The same through `cli`, where the draft is sent or dropped.
		assert.match(
			await say(ws, "cli message send --target dm:@stdrc --send-draft"),
			/^raft_cli failed: Error: Message held as draft[\s\S]*in the dm:@stdrc window/,
		);
	});

	test("the host keeps Raft's list the same way, and keeps a refusal as one", async () => {
		const dir = join(mkdtempSync(join(tmpdir(), "bottega-raft-keep-")), "apps", "raft");
		roots.push(dir);
		assert.equal(await keepList(dir, "raft"), ONE);
		assert.equal(readFileSync(join(dir, "inbox.txt"), "utf8"), ONE);
		assert.equal(await keepList(dir, "raft-is-not-here"), "! could not list: no such command: raft-is-not-here\n");
		assert.throws(() => parseInbox(readFileSync(join(dir, "inbox.txt"), "utf8")), /no such command/);
	});

	test("check asks Raft what waits and keeps the answer", async () => {
		const ws = await workspace();
		assert.equal(await say(ws, "check"), "1 item waiting");
		assert.equal(readFileSync(snapshot(ws), "utf8"), ONE);
		inbox = NONE;
		assert.equal(await say(ws, "check"), "nothing waiting");
	});
});
