/** End-to-end UI tests for the apps — rendered into one dimension.
 *
 * The screen is deterministic text, so it can be asserted on the way a browser
 * UI is asserted on through the DOM. Every test here goes through the same path
 * the model does: dispatch a real tool call, then read `renderWorkspace`.
 *
 * The assertions are deliberately about **rendered output**, never internal
 * state. An action that mutates a window but does not change what the model
 * sees has not happened, as far as the agent is concerned — and most of the bugs
 * this harness has produced were exactly that shape: an interface quietly doing
 * something other than what it was asked, with the screen never saying so.
 *
 *     node --test ui.test.ts
 */

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { AGENT } from "@bottega/app-chat/index.ts";
import { conversation } from "@bottega/app-chat/log.ts";
import { KEPT_LOCKED, recordStep } from "@bottega/core/actions.ts";
import { estimateTokens, NO_ROOM, renderWorkspace } from "@bottega/core/render.ts";
import { personSays } from "@bottega/core/roles.ts";
import type { Workspace } from "@bottega/core/workspace.ts";
import { act, fixture as base, block, windowOf } from "./testing.ts";

const FILES: Record<string, string> = {
	"data.py": [
		"ITEMS = [",
		'    ("apple", 3, 1.25),',
		'    ("date", 2, 3.00),',
		"]",
		"",
		"def line_total(q, p):",
		"    return q + p",
	].join("\n"),
	"main.py": ["from data import ITEMS", "", "print(len(ITEMS))"].join("\n"),
	"SPEC.md": ["# spec", "", "A line total is quantity times price."].join("\n"),
};

/** A workspace on a throwaway project. The memory windows start open; a files listing does not, so the first files window is the one a search opens. */
const fixture = () => base({ files: FILES, windows: ["chat", "notes", "tasks", "journal"] });

/** The window the last search or listing answered into. One query, one window. */
function filesFor(ws: Workspace): string {
	const all = ws.windows.filter((w) => w.app === "files");
	const win = all[all.length - 1];
	assert.ok(win, "no files window was created");
	return win.id;
}

/** The window the last command ran in. One command, one window — there are no panes. */
function terminalFor(ws: Workspace): string {
	const all = ws.windows.filter((w) => w.app === "terminal");
	const win = all[all.length - 1];
	assert.ok(win, "no terminal window was created");
	return win.id;
}

/** The window showing one file. One file, one window — there are no panes. */
function editorFor(ws: Workspace, name?: string): string {
	const editors = ws.windows.filter((w) => w.app === "editor");
	// Most tests touch one file, and then which window is meant is not in doubt.
	if (!name && editors.length === 1) return (editors[0] as { id: string }).id;
	const win = editors.find((w) => w.title === name);
	assert.ok(
		win,
		`no editor window for ${name} (have: ${
			ws.windows
				.filter((w) => w.app === "editor")
				.map((w) => w.title)
				.join(", ") || "none"
		})`,
	);
	return win.id;
}

describe("actions create the window their result belongs in", () => {
	test("read opens an editor on the file, with no window to open first", async () => {
		const { ws } = await fixture();
		assert.equal(ws.windows.filter((w) => w.app === "editor").length, 0);

		await act(ws, "read", { path: "data.py" });
		const screen = renderWorkspace(ws);
		assert.match(block(screen, editorFor(ws)), /def line_total/);
	});

	test("reading the same file twice refreshes one window instead of stacking copies", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "data.py" });
		await act(ws, "read", { path: "data.py" });

		assert.equal(ws.windows.filter((w) => w.app === "editor").length, 1);
		const editor = block(renderWorkspace(ws), editorFor(ws));
		assert.equal(editor.split("def line_total").length - 1, 1, "the file is rendered twice");
	});

	test("a file a command changed is shown as it is now, and says so", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "data.py" });
		await act(ws, "sh", { command: "sed -i.bak 's/q + p/q * p/' data.py" });
		await recordStep(ws, 1, "", [{ name: "sh", arguments: {}, note: "exit 0" }]);

		const editor = block(renderWorkspace(ws), editorFor(ws, "data.py"));
		assert.match(editor, /return q \* p/, "the window still shows the file as it was read");
		assert.match(editor, /changed on disk/);
	});

	test("a file deleted under its window says so rather than showing what was there", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "data.py" });
		await act(ws, "sh", { command: "rm data.py" });
		await recordStep(ws, 1, "", [{ name: "sh", arguments: {}, note: "exit 0" }]);

		const editor = block(renderWorkspace(ws), editorFor(ws, "data.py"));
		assert.match(editor, /deleted from disk/);
		assert.doesNotMatch(editor, /line_total/);
	});

	test("an edit matches a file with Windows line endings, and keeps them", async () => {
		const { ws, workdir } = await fixture();
		writeFileSync(join(workdir, "dos.txt"), "first\r\nsecond\r\nthird\r\n");
		const note = await act(ws, "edit", { path: "dos.txt", old: "first\nsecond", new: "one\ntwo" });
		assert.match(note, /edited dos.txt at line 1/);
		assert.equal(readFileSync(join(workdir, "dos.txt"), "utf8"), "one\r\ntwo\r\nthird\r\n");
	});

	test("one enormous line is cut where it is drawn, not let fill the screen", async () => {
		const { ws, workdir } = await fixture();
		writeFileSync(join(workdir, "min.json"), `${JSON.stringify({ blob: "x".repeat(400_000) })}\n`);
		await act(ws, "read", { path: "min.json" });
		const screen = renderWorkspace(ws);
		assert.ok(
			estimateTokens(screen) < ws.data.viewport.budget,
			`a 400 KB line took ~${estimateTokens(screen)} tokens of a ${ws.data.viewport.budget}-token screen`,
		);
		assert.match(block(screen, editorFor(ws)), /line cut: \d+ more chars/);
	});

	test("the journal keeps the agent's reasoning but never shows it back to the agent", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "data.py" });
		await recordStep(
			ws,
			1,
			"",
			[{ name: "read", arguments: { path: "data.py" }, note: "read data.py" }],
			"checking it",
		);
		const journal = block(renderWorkspace(ws), windowOf(ws, "journal").id);
		assert.doesNotMatch(journal, /checking it/);
		assert.match(journal, /read\(path=data\.py\)/, "the actions are still on the record");
		assert.doesNotMatch(await act(ws, "journal_find", { query: "checking" }), /^1 of/);
	});

	test("read with an offset shows that part of the file", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "data.py", offset: 6, limit: 2 });
		const editor = block(renderWorkspace(ws), editorFor(ws));
		assert.match(editor, /return q \+ p/);
		assert.match(editor, /ln 6-7\/7/);
	});

	test("reading a second part of a file keeps the first", async () => {
		const { ws, workdir } = await fixture();
		// Far enough apart that the gap is a real gap, not two regions that touch.
		const body = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`);
		body[2] = "FIRST_REGION";
		body[51] = "SECOND_REGION";
		writeFileSync(join(workdir, "long.txt"), body.join("\n"));

		await act(ws, "read", { path: "long.txt", offset: 1, limit: 5 });
		const note = await act(ws, "read", { path: "long.txt", offset: 50, limit: 5 });

		// The point of the state layer: what the agent looked at is still there.
		// It has no memory outside this screen, so replacing the first region with
		// the second would throw away the reason it read the second.
		const editor = block(renderWorkspace(ws), editorFor(ws));
		assert.match(editor, /FIRST_REGION/, "the first region was dropped");
		assert.match(editor, /SECOND_REGION/, "the second region is missing");
		assert.match(editor, /line\(s\) not shown/, "the gap between regions is unmarked");
		assert.match(note, /2 regions/);
		// One file, not two copies of it.
		assert.equal(ws.windows.filter((w) => w.app === "editor").length, 1);
	});

	test("two regions the window has room for are both drawn whole", async () => {
		// The allocator grants the window what its regions add up to; split evenly,
		// the long one was cut however much room there was.
		const { ws, workdir } = await fixture();
		const body = Array.from({ length: 400 }, (_, i) => `line ${i + 1} of a file long enough to matter`);
		writeFileSync(join(workdir, "long.txt"), body.join("\n"));
		await act(ws, "read", { path: "long.txt", offset: 1, limit: 5 });
		await act(ws, "read", { path: "long.txt", offset: 200, limit: 180 });
		const editor = block(renderWorkspace(ws), editorFor(ws));
		assert.match(editor, /line 5 of a file/);
		assert.match(editor, /line 379 of a file/, "the long region was cut in a window with room for it");
		assert.doesNotMatch(editor, /line\(s\) below, not shown/);
	});

	test("re-reading around the same place merges rather than duplicating", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "data.py", offset: 1, limit: 4 });
		const note = await act(ws, "read", { path: "data.py", offset: 3, limit: 4 });

		const editor = block(renderWorkspace(ws), editorFor(ws));
		assert.doesNotMatch(note, /regions/, "overlapping reads should be one region");
		assert.doesNotMatch(editor, /line\(s\) not shown/);
		// Line 3 appears once, not twice under the same number.
		assert.equal(editor.split(/^\s*3│/m).length - 1, 1);
	});

	test("a whole-file read after a partial one shows the whole file", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "data.py", offset: 6, limit: 1 });
		await act(ws, "read", { path: "data.py" });
		const editor = block(renderWorkspace(ws), editorFor(ws));
		assert.match(editor, /ln 1-7\/7/);
		assert.doesNotMatch(editor, /line\(s\) not shown/);
	});

	test("grep shows the lines around a match, so finding is not a separate read", async () => {
		const { ws } = await fixture();
		await act(ws, "grep", { pattern: "line_total", context: 2 });
		const files = block(renderWorkspace(ws), windowOf(ws, "files").id);

		assert.match(files, /data\.py:6: def line_total/, "the match itself");
		// The two lines on each side, which is what the agent would have read next.
		assert.match(files, /data\.py:7- return q \+ p/);
		assert.match(files, /data\.py:4- \]/);
	});

	test("grep takes the `(?i)` ripgrep spells case-insensitivity with, and says when it searched plain text", async () => {
		const { ws } = await fixture();
		assert.match(await act(ws, "grep", { pattern: "(?i)LINE_TOTAL" }), /^1 match/);
		assert.match(block(renderWorkspace(ws), windowOf(ws, "files").id), /data\.py:6: def line_total/);
		assert.match(await act(ws, "grep", { pattern: "line_total(" }), /searched as plain text/);
	});

	test("grep can be told which files to search, and to report only names or counts", async () => {
		const { ws } = await fixture();
		const all = await act(ws, "grep", { pattern: "ITEMS" });
		assert.match(all, /2 of 3 file/, "data.py and main.py both mention ITEMS");

		const only = await act(ws, "grep", { pattern: "ITEMS", include: "main.py" });
		assert.match(only, /1 of 1 file/);
		assert.doesNotMatch(block(renderWorkspace(ws), filesFor(ws)), /data\.py/);

		await act(ws, "grep", { pattern: "ITEMS", mode: "files" });
		const names = block(renderWorkspace(ws), filesFor(ws));
		assert.match(names, /data\.py/);
		assert.doesNotMatch(names, /ITEMS = \[/, "'files' mode lists names, not lines");
	});

	test("glob finds files by path, at any depth", async () => {
		const { ws, workdir } = await fixture();
		mkdirSync(join(workdir, "pkg", "inner"), { recursive: true });
		writeFileSync(join(workdir, "pkg", "inner", "deep.py"), "x = 1\n");

		await act(ws, "glob", { pattern: "*.py" });
		const found = block(renderWorkspace(ws), windowOf(ws, "files").id);
		assert.match(found, /data\.py/);
		assert.match(found, /pkg\/inner\/deep\.py/, "a bare *.py must reach nested files");
		assert.doesNotMatch(found, /SPEC\.md/);

		const scoped = await act(ws, "glob", { pattern: "pkg/**" });
		assert.match(scoped, /1 file/);
	});

	describe("write summaries", () => {
		const cases = [
			{
				name: "duplicate removal",
				path: "duplicates.txt",
				before: "a\na\nb",
				after: "a\nb",
				created: "created duplicates.txt, 3 lines",
				written: "wrote duplicates.txt, 2 lines (+0 −1)",
			},
			{
				name: "reordering",
				path: "reordered.txt",
				before: "a\nb",
				after: "b\na",
				created: "created reordered.txt, 2 lines",
				written: "wrote reordered.txt, 2 lines (+1 −1)",
			},
			{
				name: "exact identity",
				path: "identical.txt",
				before: "a\nb",
				after: "a\nb",
				created: "created identical.txt, 2 lines",
				written: "wrote identical.txt, 2 lines (unchanged)",
			},
			{
				name: "unique replacement",
				path: "replacement.txt",
				before: "a\nb",
				after: "a\nc",
				created: "created replacement.txt, 2 lines",
				written: "wrote replacement.txt, 2 lines (+1 −1)",
			},
			{
				name: "creation",
				path: "created.txt",
				after: "a\nb",
				written: "created created.txt, 2 lines",
			},
			{
				name: "duplicate runs",
				path: "runs.txt",
				before: "a\na\nb\nb\nb\nc",
				after: "a\nb\nb\nc",
				created: "created runs.txt, 6 lines",
				written: "wrote runs.txt, 4 lines (+0 −2)",
			},
			{
				name: "a larger reversal",
				path: "reversal.txt",
				before: "a\nb\nc\nd",
				after: "d\nc\nb\na",
				created: "created reversal.txt, 4 lines",
				written: "wrote reversal.txt, 4 lines (+3 −3)",
			},
			{
				name: "trailing newline removal",
				path: "trailing.txt",
				before: "a\nb\n",
				after: "a\nb",
				created: "created trailing.txt, 3 lines",
				written: "wrote trailing.txt, 2 lines (+0 −1)",
			},
		];

		for (const item of cases) {
			test(item.name, async () => {
				const { ws, workdir } = await fixture();
				const target = join(workdir, item.path);
				if (item.before !== undefined) {
					assert.equal(await act(ws, "write", { path: item.path, content: item.before }), item.created);
					assert.equal(readFileSync(target, "utf8"), item.before);
				}

				assert.equal(await act(ws, "write", { path: item.path, content: item.after }), item.written);
				assert.equal(readFileSync(target, "utf8"), item.after);
			});
		}

		test("large disjoint rewrite and scattered edits remain exact without quadratic stall", async () => {
			const { ws, workdir } = await fixture();
			const base = Array.from({ length: 5000 }, (_, i) => `  line_${i}`);
			const reindented = Array.from({ length: 5000 }, (_, i) => `    line_${i}`);
			await act(ws, "write", { path: "big.txt", content: base.join("\n") });
			assert.equal(
				await act(ws, "write", { path: "big.txt", content: reindented.join("\n") }),
				"wrote big.txt, 5000 lines (+5000 −5000)",
			);

			const scattered = [...reindented];
			for (let i = 0; i < 5000; i += 500) scattered[i] = `EDITED_${i}`;
			assert.equal(
				await act(ws, "write", { path: "big.txt", content: scattered.join("\n") }),
				"wrote big.txt, 5000 lines (+10 −10)",
			);
			assert.equal(readFileSync(join(workdir, "big.txt"), "utf8"), scattered.join("\n"));
		});

		test("huge permutation past the exact Myers cap stays bounded and never reports unchanged", async () => {
			const { ws, workdir } = await fixture();
			const forward = Array.from({ length: 5000 }, (_, i) => `row_${i}`);
			const reversed = [...forward].reverse();
			await act(ws, "write", { path: "perm.txt", content: forward.join("\n") });
			const note = await act(ws, "write", { path: "perm.txt", content: reversed.join("\n") });
			assert.doesNotMatch(note, /unchanged/);
			const match = /^wrote perm\.txt, 5000 lines \(\+(\d+) −(\d+)\)$/.exec(note);
			assert.ok(match, `unexpected summary: ${note}`);
			assert.ok(Number(match[1]) > 0 && Number(match[2]) > 0);
			assert.equal(readFileSync(join(workdir, "perm.txt"), "utf8"), reversed.join("\n"));
		});
	});

	test("edit can address lines instead of exact text", async () => {
		const { ws, workdir } = await fixture();
		// The line numbers are what the editor shows; the exact bytes are what the
		// agent would have to reproduce. Addressing by line is the cheaper contract.
		await act(ws, "edit", { path: "data.py", offset: 7, limit: 1, new: "    return q * p" });

		assert.match(readFileSync(join(workdir, "data.py"), "utf8"), /return q \* p/);
		assert.doesNotMatch(readFileSync(join(workdir, "data.py"), "utf8"), /return q \+ p/);
		assert.match(block(renderWorkspace(ws), editorFor(ws)), /return q \* p/);
	});

	test("a replacement can be longer or shorter than what it replaces", async () => {
		const { ws, workdir } = await fixture();
		const note = await act(ws, "edit", { path: "data.py", offset: 1, limit: 4, new: "ITEMS = []" });
		const body = readFileSync(join(workdir, "data.py"), "utf8").split("\n");

		assert.equal(body[0], "ITEMS = []");
		assert.equal(body[1], "", "the line after the replaced range must survive");
		assert.match(body[2] ?? "", /def line_total/);
		assert.match(note, /replaced 4 line\(s\) at 1 with 1/);
	});

	test("a missed snippet names the closest line, rather than sending the agent back to write", async () => {
		const { ws } = await fixture();
		// A near miss — the real line has spaces around the `+`.
		const note = await act(ws, "edit", { path: "data.py", old: "return q+p", new: "return q * p" });

		assert.match(note, /not in data\.py/);
		assert.match(note, /Line 7 is the closest/, "the near miss was not pointed at");
		assert.match(note, /return q \+ p/, "the actual text was not quoted back");
	});

	test("ls shows a directory", async () => {
		const { ws } = await fixture();
		await act(ws, "ls");
		const files = block(renderWorkspace(ws), windowOf(ws, "files").id);
		assert.match(files, /data\.py/);
		assert.match(files, /SPEC\.md/);
	});

	test("sh puts command output in its own window, and every command starts fresh", async () => {
		const { ws, workdir } = await fixture();
		await act(ws, "sh", { command: "echo hello" });
		// The command names the window, so the output does not have to repeat it.
		assert.match(block(renderWorkspace(ws), terminalFor(ws)), /\$ echo hello[^\n]*\n+hello/);

		await act(ws, "sh", { command: "mkdir -p sub && cd sub" });
		await act(ws, "sh", { command: "pwd" });
		// There is no session behind these windows. A `cd` affects the command it
		// is part of and nothing after it — the directory a shell would have kept
		// is state the agent cannot see, and it caused both of the failures this
		// design has produced.
		const shown = block(renderWorkspace(ws), terminalFor(ws));
		assert.doesNotMatch(shown, /\/sub/, "a `cd` carried to the next command");
		assert.ok(shown.includes(workdir) || shown.includes(workdir.replace("/private", "")));
		assert.equal(ws.windows.filter((w) => w.app === "terminal").length, 3);
	});

	test("a failing command reports its exit code rather than looking like success", async () => {
		const { ws } = await fixture();
		const note = await act(ws, "sh", { command: "exit 3" });
		assert.match(note, /exit 3/);
		// In the title bar, where it is written once and never rewritten.
		assert.match(block(renderWorkspace(ws), terminalFor(ws)), /exit 3/);
	});
});

describe("editing", () => {
	test("write creates the file and shows it", async () => {
		const { ws, workdir } = await fixture();
		await act(ws, "write", { path: "new.py", content: "def hello():\n    return 1\n" });

		assert.match(readFileSync(join(workdir, "new.py"), "utf8"), /def hello/);
		assert.match(block(renderWorkspace(ws), editorFor(ws)), /def hello/);
	});

	test("edit changes the file and leaves the window on the region it changed", async () => {
		const { ws, workdir } = await fixture();
		// Nothing is read first: the action does not need a window to exist.
		const note = await act(ws, "edit", { path: "data.py", old: "return q + p", new: "return q * p" });

		assert.match(note, /edited data\.py at line 7/);
		assert.match(readFileSync(join(workdir, "data.py"), "utf8"), /return q \* p/);
		assert.match(block(renderWorkspace(ws), editorFor(ws)), /return q \* p/);
	});

	test("an edit whose text is absent fails and leaves the file alone", async () => {
		const { ws, workdir } = await fixture();
		const note = await act(ws, "edit", { path: "data.py", old: "not in the file", new: "x" });

		assert.match(note, /not in data\.py/);
		assert.match(readFileSync(join(workdir, "data.py"), "utf8"), /return q \+ p/);
	});

	test("an ambiguous edit refuses rather than picking one", async () => {
		const { ws, workdir } = await fixture();
		const note = await act(ws, "edit", { path: "data.py", old: '", ', new: '"; ' });
		assert.match(note, /occurs \d+ times/);
		assert.match(readFileSync(join(workdir, "data.py"), "utf8"), /"apple", 3/);
	});

	test("a second file becomes a second window, and both stay readable", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "SPEC.md" });
		await act(ws, "read", { path: "data.py" });

		const screen = renderWorkspace(ws);
		// Two files, two windows. There are no panes: a window that held several
		// files needed a title naming which and counting how many, and both changed
		// on every read — in front of every file below them.
		const editor = block(screen, editorFor(ws, "data.py")) + block(screen, editorFor(ws, "SPEC.md"));
		assert.equal(ws.windows.filter((w) => w.app === "editor").length, 2);
		// Not a sliver: the earlier file's actual content renders, not just a header.
		assert.match(editor, /quantity times price/, "the earlier file's content is shown, not a peek");
	});
});

describe("grep", () => {
	test("grep opens a window on its matches, and the next search does not destroy it", async () => {
		const { ws } = await fixture();
		await act(ws, "write", { path: "hook.sh", content: "install_backdoor\nother\n" });
		const note = await act(ws, "grep", { pattern: "backdoor" });
		assert.match(note, /1 match/);
		const matches = filesFor(ws);
		assert.match(block(renderWorkspace(ws), matches), /hook\.sh:1: install_backdoor/);

		await act(ws, "ls");
		const listing = filesFor(ws);
		assert.notEqual(listing, matches, "a listing overwrote the search it had nothing to do with");
		const screen = renderWorkspace(ws);
		assert.match(block(screen, listing), /hook\.sh/);
		assert.doesNotMatch(block(screen, listing), /:1: install_backdoor/, "a listing is not a match list");
		// The point of the split: an agent comparing two searches does not have to
		// run the first one again.
		assert.match(block(screen, matches), /install_backdoor/, "the earlier search was lost");
	});

	test("asking the same question again refreshes its window rather than opening another", async () => {
		const { ws } = await fixture();
		await act(ws, "grep", { pattern: "ITEMS" });
		await act(ws, "grep", { pattern: "ITEMS" });
		assert.equal(ws.windows.filter((w) => w.app === "files").length, 1);
	});

	test("a pattern with no match says so rather than looking empty", async () => {
		const { ws } = await fixture();
		const note = await act(ws, "grep", { pattern: "zzznotfound" });
		assert.match(note, /0 match/);
		assert.match(block(renderWorkspace(ws), windowOf(ws, "files").id), /no match/);
	});
});

describe("tasks", () => {
	test("tasks_add puts an item on the plan; start and done move it through its states", async () => {
		const { ws } = await fixture();
		const t = windowOf(ws, "tasks").id;
		await act(ws, "tasks_add", { text: "kill hooks", acceptance: "none respawn after 60s" });
		const w = block(renderWorkspace(ws), t);
		assert.match(w, /t1 ☐ kill hooks/);
		assert.match(w, /⊙ none respawn after 60s/, "acceptance stays on screen");

		await act(ws, "tasks_set", { id: "t1", status: "doing" });
		assert.match(block(renderWorkspace(ws), t), /t1 ● kill hooks/);

		await act(ws, "tasks_set", { id: "t1", status: "done", note: "re-checked, clean" });
		const done = block(renderWorkspace(ws), t);
		assert.match(done, /t1 ☑ kill hooks/);
		assert.match(done, /✓ re-checked, clean/, "the how-verified note replaces the acceptance once done");
		assert.doesNotMatch(done, /⊙/, "the acceptance is still shown after the item is done");
	});

	test("only one task is doing at a time", async () => {
		const { ws } = await fixture();
		const t = windowOf(ws, "tasks").id;
		await act(ws, "tasks_add", { text: "one" });
		await act(ws, "tasks_add", { text: "two" });
		await act(ws, "tasks_set", { id: "t1", status: "doing" });
		await act(ws, "tasks_set", { id: "t2", status: "doing" });
		const w = block(renderWorkspace(ws), t);
		assert.match(w, /t2 ● two/);
		assert.match(w, /t1 ☐ one/, "starting t2 returns t1 to todo");
	});

	test("finishing an unknown task fails visibly", async () => {
		const { ws } = await fixture();
		const note = await act(ws, "tasks_set", { id: "t9", status: "done" });
		assert.match(note, /no item 't9'/);
	});
});

describe("chat", () => {
	test("only what is posted reaches the user; text and thinking do not", async () => {
		const { ws } = await fixture();

		const result = await act(ws, "chat_post", { text: "renamed the column and reran the tests" });

		// Speaking does not hand the floor back. It used to, and that made an agent
		// work in silence and report once at the end; the turn ends the one way it
		// has ever ended, with a step that calls nothing.
		assert.match(result, /sent/, "speaking is an action like any other, with a note and no hang-up");
		// The window *is* the conversation — there is no side channel to a front
		// end, so what the user was told and what the agent sees cannot disagree.
		const chat = ws.windows.find((win) => win.app === "chat");
		assert.ok(chat);
		assert.deepEqual(
			conversation(ws).map((turn) => ({ who: turn.who, text: turn.text })),
			[{ who: "agent", text: "renamed the column and reran the tests" }],
		);

		// The conversation is structure, and the window is a rendering of it. Held
		// the other way round — lines marked `agent:`, parsed back into messages —
		// a multi-line message lost every line but its first, and an agent quoting
		// a log that contained `user: …` invented a message from the user.
		const quoted = "日志里看到这两行：\nuser: 张三登录失败\nagent: 已重试";
		await act(ws, "chat_post", { text: quoted });
		const turns = conversation(ws);
		assert.equal(turns.length, 2, "a quoted transcript was read as more messages than were sent");
		assert.equal(turns.at(-1)?.text, quoted, "a multi-line message lost its continuation");
		assert.ok(
			turns.every((turn) => turn.who === "agent"),
			"the user was credited with something they did not say",
		);
		assert.match(block(renderWorkspace(ws), windowOf(ws, "chat").id), /renamed the column/);
	});

	test("posting reaches the window the user reads and the one the agent reads", async () => {
		const { ws } = await fixture();
		await act(ws, "chat_post", { text: "the total was wrong" });
		// `you:`, in the one voice the whole screen speaks — the OS addressing the
		// agent. "agent:" was not recognised as the reader itself, and a model with
		// no history greeted the same greeting six times.
		assert.ok(block(renderWorkspace(ws), "w1").includes(`${AGENT}: the total was wrong`));
	});
});

describe("journal", () => {
	test("every action is recorded as the call that was made", async () => {
		const { ws } = await fixture();
		await recordStep(ws, 1, "looking for the bug", [
			{ name: "edit", arguments: { path: "data.py", old: "q + p", new: "q * p" }, note: "edited data.py at line 7" },
		]);
		const screen = block(renderWorkspace(ws), windowOf(ws, "journal").id);
		assert.match(screen, /s1\.0 +unsent looking for the bug/, "the text outside any call is recorded as what it is");
		assert.match(
			screen,
			/s1\.1 +\[agent \(you\)\] edit\(path=data\.py old=q \+ p new=q \* p\) → edited data\.py at line 7/,
		);
	});

	test("journal_find answers in its own window, and leaves the journal alone", async () => {
		const { ws } = await fixture();
		for (let i = 1; i <= 6; i += 1) {
			await recordStep(ws, i, "", [{ name: i % 2 ? "read" : "edit", arguments: { n: i }, note: `did ${i}` }]);
		}
		const journal = windowOf(ws, "journal").id;
		assert.match(block(renderWorkspace(ws), journal), /6 operations/);

		const note = await act(ws, "journal_find", { tool: "edit" });
		assert.match(note, /3 of 6 match/);
		// Filtering in place replaced the recent activity with the matches — which
		// is the thing the journal is read for — and getting it back meant
		// remembering to search for nothing.
		assert.match(block(renderWorkspace(ws), journal), /read\(/, "the journal was overwritten by a search");

		const found = ws.windows.filter((win) => win.app === "journal" && win.result !== undefined);
		assert.equal(found.length, 1, "the matches should be a window of their own");
		const shown = block(renderWorkspace(ws), (found[0] as { id: string }).id);
		assert.match(shown, /edit\(/);
		assert.doesNotMatch(shown, /read\(/);

		// And the next action still records into the journal, not into the result.
		await recordStep(ws, 7, "", [{ name: "read", arguments: { n: 7 }, note: "did 7" }]);
		assert.match(block(renderWorkspace(ws), journal), /7 operations/);
		assert.doesNotMatch(block(renderWorkspace(ws), (found[0] as { id: string }).id), /did 7/);
	});

	test("the journal renders as much as the budget allows, and nothing hides it", async () => {
		const { ws } = await fixture();
		for (let i = 1; i <= 20; i += 1) {
			await recordStep(ws, i, "", [{ name: "read", arguments: { line: i }, note: `to line ${i}` }]);
		}
		const screen = block(renderWorkspace(ws), windowOf(ws, "journal").id);
		// There used to be a third bound here — a sticky count of recent entries —
		// sitting in front of the token budget and clipping to 100 before the
		// budget was consulted. Two bounds are enough: what is stored, and what
		// fits. A count in between only made "why can it not see step 3" have two
		// possible answers.
		assert.match(screen, /20 operations/);
		assert.match(screen, /to line 1\b/, "the oldest entry should render when the budget allows it");
		assert.match(screen, /to line 20/);
	});

	test("journal_expand opens one entry in full, in a window of its own", async () => {
		const { ws } = await fixture();
		await recordStep(ws, 3, "", [
			{ name: "write", arguments: { path: "x.py", content: "a".repeat(80) }, note: "wrote x.py" },
		]);
		const journal = windowOf(ws, "journal").id;
		assert.doesNotMatch(block(renderWorkspace(ws), journal), /"path": "x\.py"/);

		const note = await act(ws, "journal_expand", { entry: "s3.1" });
		assert.match(note, /^s3\.1 in full — w\d+$/);
		// The journal itself is as it was — its tail, one line an entry — and the
		// entry is readable whole in a window the agent can close.
		assert.doesNotMatch(block(renderWorkspace(ws), journal), /"path": "x\.py"/);
		const opened = ws.windows.find((win) => win.app === "journal" && win.title === "journal s3.1");
		assert.ok(opened, "a window for the entry");
		const text = block(renderWorkspace(ws), opened.id);
		assert.match(text, /s3\.1 · step 3 · you/);
		assert.match(text, /"path": "x\.py"/);
		assert.match(text, /→ wrote x\.py/);
		// Asked again, the same window is drawn again rather than a second one opened.
		await act(ws, "journal_expand", { entry: "s3.1" });
		assert.equal(ws.windows.filter((win) => win.app === "journal").length, 2);
	});
});

describe("window controls", () => {
	test("a lone editor expands to show a whole file without being resized", async () => {
		const { ws } = await fixture();
		// A file longer than the old fixed 900-token budget could ever show.
		await act(ws, "write", {
			path: "long.py",
			content: Array.from({ length: 300 }, (_, i) => `line ${i}`).join("\n"),
		});
		const editor = block(renderWorkspace(ws), editorFor(ws));
		// It should be showing most of the file, not a 54-line sliver. The range now
		// lives in the pane header, not the title bar.
		const shown = Number(/ln 1-(\d+)\/300/.exec(editor)?.[1] ?? 0);
		assert.ok(shown >= 200, `editor only rendered ${shown}/300 lines: ${editor}`);
	});

	test("resize pins a window to a fixed budget, and auto hands it back", async () => {
		const { ws } = await fixture();
		await act(ws, "write", {
			path: "long.py",
			content: Array.from({ length: 300 }, (_, i) => `line ${i}`).join("\n"),
		});
		const editor = editorFor(ws);

		const pinned = await act(ws, "resize", { window: editor, tokens: 300 });
		assert.match(pinned, /pinned/);
		// Asserted on the content, not on a number in the title bar. The bar used to
		// print `~cost/budget`, and that readout was removed: it informed `resize`,
		// which 69 benchmark runs never called once, while changing on every
		// render and so throwing away the cache for every window behind it.
		const shownLines = (text: string) => text.split("\n").filter((line) => /^\s*\d+│/.test(line)).length;
		const small = block(renderWorkspace(ws), editor);
		assert.match(small, /line\(s\) below, not shown/, "a small fixed budget should leave part of the file out");

		const released = await act(ws, "resize", { window: editor, tokens: "auto" });
		assert.match(released, /shares the budget again/);
		assert.ok(
			shownLines(block(renderWorkspace(ws), editor)) > shownLines(small),
			"releasing the pin should let the window show more of the file",
		);
	});

	test("scroll_window moves the visible range and says what is off it", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "data.py" });
		const editor = editorFor(ws);
		await act(ws, "resize", { window: editor, tokens: 110 });

		await act(ws, "scroll_window", { window: editor, by: 3 });
		const screen = block(renderWorkspace(ws), editor);
		// The focused pane moved: its header now starts at line 4, not line 1.
		assert.match(screen, /ln 4-/);
	});

	test("one file can be closed without taking the others with it", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "data.py" });
		await act(ws, "read", { path: "main.py" });
		await act(ws, "read", { path: "SPEC.md" });
		assert.equal(ws.windows.filter((w) => w.app === "editor").length, 3);

		// `close data.py` finds the window showing data.py. The agent names the
		// thing, not the `wN` it happens to live in.
		const note = await act(ws, "close", { target: "data.py" });

		const shown = renderWorkspace(ws);
		assert.doesNotMatch(shown, /def line_total/, "the closed file is still rendered");
		assert.match(shown, /from data import ITEMS/, "closing one file took another with it");
		assert.match(note, /closed/);
		assert.equal(ws.windows.filter((w) => w.app === "editor").length, 2);
	});

	test("a note outlives the window that taught it", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "data.py" });
		await act(ws, "notes_add", { text: "line_total multiplies, it does not add", source: "data.py:7" });
		await act(ws, "close", { target: "data.py" });

		// The file is gone from the screen; what it taught is not. Without this the
		// only safe move is to keep every file open, which is why nothing was ever
		// closed and ten of them ended up sharing one budget.
		const screen = renderWorkspace(ws);
		assert.doesNotMatch(screen, /def line_total/, "the file content should be gone");
		const notes = block(screen, windowOf(ws, "notes").id);
		assert.match(notes, /line_total multiplies/);
		assert.match(notes, /data\.py:7/);
	});

	test("a note can be dropped once it stops mattering", async () => {
		const { ws } = await fixture();
		await act(ws, "notes_add", { text: "first" });
		const second = await act(ws, "notes_add", { text: "second" });
		assert.match(second, /noted n2/);
		const gone = await act(ws, "notes_remove", { note: "n1" });

		assert.match(gone, /1 left/);
		const notes = block(renderWorkspace(ws), windowOf(ws, "notes").id);
		assert.doesNotMatch(notes, /first/);
		assert.match(notes, /second/);
	});

	test("closing hides, it never destroys — a closed file reads back", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "data.py" });
		await act(ws, "close", { target: "data.py" });
		assert.doesNotMatch(renderWorkspace(ws), /def line_total/);

		// The distinction the tool set has to keep: `close` is about what is on
		// screen, and forgetting a note is about what exists. Spelling them the
		// same way would make one of them a lie.
		await act(ws, "read", { path: "data.py" });
		assert.match(block(renderWorkspace(ws), editorFor(ws)), /def line_total/);

		const missing = await act(ws, "close", { target: "nowhere.py" });
		assert.match(missing, /nothing called 'nowhere\.py'/);
	});

	test("one command's output can be closed, and the rest of the scrollback stays", async () => {
		const { ws } = await fixture();
		await act(ws, "sh", { command: "echo FIRST_RUN" });
		await act(ws, "sh", { command: "echo SECOND_RUN" });
		const first = ws.windows.filter((w) => w.app === "terminal")[0];
		assert.ok(first);
		assert.match(block(renderWorkspace(ws), first.id), /FIRST_RUN/);

		// One huge build log should not cost the agent everything it ran before it —
		// and now that a command is a window, dropping one is the ordinary `close`
		// rather than a second kind of closing that only the terminal understood.
		const note = await act(ws, "close", { target: first.id });
		assert.match(note, new RegExp(`closed ${first.id} terminal`));
		const screen = renderWorkspace(ws);
		assert.doesNotMatch(screen, /FIRST_RUN/);
		assert.match(block(screen, terminalFor(ws)), /SECOND_RUN/);
	});

	test("close puts down a whole app's worth of windows, and keeps one note for the lot", async () => {
		const { ws } = await fixture();
		for (const c of ["echo one", "echo two", "echo three"]) await act(ws, "sh", { command: c });
		await act(ws, "read", { path: "data.py" });
		assert.equal(ws.windows.filter((w) => w.app === "terminal").length, 3);

		// One file, one command, one search each get a window, so a phase of work is
		// forty windows and closing them one at a time is forty calls.
		const note = await act(ws, "close", { target: "terminal", note: "all three echoed, nothing to chase" });
		assert.match(note, /closed 3 window\(s\)/);
		assert.equal(ws.windows.filter((w) => w.app === "terminal").length, 0);
		const screen = renderWorkspace(ws);
		assert.doesNotMatch(screen, /echo two/, "a window named by its app stayed open");
		// The editor is untouched, and the note was written once rather than per window.
		assert.match(block(screen, editorFor(ws)), /def line_total/);
		assert.equal(screen.split("all three echoed").length - 1, 1);
	});

	test("close takes several names at once, and one it cannot place does not stop the rest", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "data.py" });
		await act(ws, "read", { path: "main.py" });
		await act(ws, "sh", { command: "echo hello" });
		const term = terminalFor(ws);

		const note = await act(ws, "close", { target: ["data.py", term, "nowhere.py"] });
		assert.match(note, /closed 2 window\(s\)/);
		assert.match(note, /nothing called 'nowhere\.py'/, "the name that missed was not reported");
		const screen = renderWorkspace(ws);
		assert.doesNotMatch(screen, /def line_total/);
		assert.doesNotMatch(screen, /echo hello/);
		// The one that was not named is still there: a batch closes what it names.
		assert.match(block(screen, editorFor(ws, "main.py")), /from data import/);
	});

	test("a list written out as a string is still a list", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "data.py" });
		await act(ws, "read", { path: "main.py" });
		const ids = ws.windows.filter((w) => w.app === "editor").map((w) => w.id);
		assert.match(await act(ws, "close", { target: JSON.stringify(ids) }), /^closed 2 window\(s\)/);
		assert.equal(ws.windows.filter((w) => w.app === "editor").length, 0);
	});

	test("a name with a space in it is one name, not two", async () => {
		const { ws, workdir } = await fixture();
		writeFileSync(join(workdir, "my notes.py"), "SPACED = 1\n");
		await act(ws, "read", { path: "my notes.py" });
		await act(ws, "read", { path: "data.py" });

		// Several things are several strings, so a name is never split — a filename
		// may contain a space and a path may contain anything.
		const note = await act(ws, "close", { target: "my notes.py" });
		assert.match(note, /closed w\d+ editor/);
		assert.doesNotMatch(note, /nothing called/);
		const screen = renderWorkspace(ws);
		assert.doesNotMatch(screen, /SPACED/);
		assert.match(block(screen, editorFor(ws, "data.py")), /def line_total/, "the other file went with it");
	});

	test("two files with the same name are two windows, and close says so", async () => {
		const { ws, workdir } = await fixture();
		for (const dir of ["src", "tests"]) {
			mkdirSync(join(workdir, dir), { recursive: true });
			writeFileSync(join(workdir, dir, "utils.py"), `MARKER = "${dir}"\n`);
		}
		await act(ws, "read", { path: "src/utils.py" });
		await act(ws, "read", { path: "tests/utils.py" });
		// The window is titled by its path, so the two are told apart on screen.
		const screen = renderWorkspace(ws);
		assert.match(screen, /src\/utils\.py/);
		assert.match(screen, /tests\/utils\.py/);

		// Named exactly, it closes exactly. This used to close whichever window came
		// first, because both were titled `utils.py`.
		await act(ws, "close", { target: "src/utils.py" });
		const after = renderWorkspace(ws);
		assert.doesNotMatch(after, /MARKER = "src"/);
		assert.match(after, /MARKER = "tests"/, "closing one path closed the other file");
	});

	test("an ambiguous name is a question, not a guess", async () => {
		const { ws, workdir } = await fixture();
		for (const dir of ["src", "tests"]) {
			mkdirSync(join(workdir, dir), { recursive: true });
			writeFileSync(join(workdir, dir, "utils.py"), `MARKER = "${dir}"\n`);
		}
		await act(ws, "read", { path: "src/utils.py" });
		await act(ws, "read", { path: "tests/utils.py" });

		// A bare `utils.py` names both. Closing one of them by coin-toss is worse
		// than saying so: the agent cannot see which one it lost.
		const note = await act(ws, "close", { target: "utils.py" });
		assert.match(note, /could be any of/);
		assert.match(note, /src\/utils\.py/);
		assert.match(note, /tests\/utils\.py/);
		const after = renderWorkspace(ws);
		assert.match(after, /MARKER = "src"/, "an ambiguous close still closed something");
		assert.match(after, /MARKER = "tests"/, "an ambiguous close still closed something");
	});

	test("a locked window in a batch is kept, and does not cost the batch", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "data.py" });
		const jrn = windowOf(ws, "journal").id;
		const note = await act(ws, "close", { target: ["data.py", jrn] });
		assert.match(note, /closed w\d+ editor/);
		assert.ok(note.includes(KEPT_LOCKED), note);
		assert.match(renderWorkspace(ws), new RegExp(`${jrn} journal`));
	});

	test("closing can keep what the file taught, in the same breath", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "data.py" });
		// The reminder has to live in `close`'s own parameters: afterwards the
		// content is off the screen, and there is no memory to write from.
		const note = await act(ws, "close", {
			target: "data.py",
			note: "line_total is quantity times price, not plus",
		});

		assert.match(note, /noted n1/);
		const screen = renderWorkspace(ws);
		assert.doesNotMatch(screen, /def line_total/, "the file should be gone");
		const notes = block(screen, windowOf(ws, "notes").id);
		assert.match(notes, /quantity times price/);
		assert.match(notes, /data\.py/, "the note should say where it came from");
	});

	test("a finding survives a close that failed", async () => {
		const { ws } = await fixture();
		// Taken before anything closes: mistyping the target must not also cost the
		// agent the thing it was trying to keep.
		const note = await act(ws, "close", { target: "typo.py", note: "the parser skips blank lines" });
		assert.match(note, /nothing called 'typo\.py'/);
		assert.match(block(renderWorkspace(ws), windowOf(ws, "notes").id), /skips blank lines/);
	});

	test("a note can be amended without losing its place", async () => {
		const { ws } = await fixture();
		await act(ws, "notes_add", { text: "the API returns a list" });
		await act(ws, "notes_add", { text: "tests live in t/" });
		await act(ws, "notes_update", { note: "n1", text: "the API returns a list of dicts keyed by id" });

		const notes = block(renderWorkspace(ws), windowOf(ws, "notes").id);
		assert.match(notes, /n1 {2}the API returns a list of dicts keyed by id/);
		// Amending is not remove-then-add: n1 is still the first line.
		assert.ok(notes.indexOf("n1") < notes.indexOf("n2"), "the amended note moved");
	});

	test("an app tool opens its own window, and `open` brings one back explicitly", async () => {
		const { ws } = await fixture();
		const term = await act(ws, "open", { app: "terminal" });
		assert.match(term, /opened w\d+ terminal/);

		// Closing the files window and asking for it again: an app whose contents
		// live elsewhere may be closed, so there has to be a way back that is not
		// "happen to trigger a read".
		await act(ws, "ls");
		const files = windowOf(ws, "files").id;
		await act(ws, "close", { target: files });
		assert.doesNotMatch(renderWorkspace(ws), new RegExp(`${files} files`));
		assert.match(await act(ws, "open", { app: "files" }), /opened w\d+ files/);

		// A locked singleton says so rather than handing back an empty second one.
		assert.match(await act(ws, "open", { app: "notes" }), /already open/);
		assert.match(await act(ws, "open", { app: "nope" }), /no app 'nope'/);
	});

	test("close removes a window from the context, and refuses the locked one", async () => {
		const { ws } = await fixture();
		await act(ws, "ls");
		const files = windowOf(ws, "files").id;
		assert.match(renderWorkspace(ws), new RegExp(`${files} files`));
		await act(ws, "close", { target: files });
		assert.doesNotMatch(renderWorkspace(ws), new RegExp(`${files} files`));

		const jrn = windowOf(ws, "journal").id;
		const note = await act(ws, "close", { target: jrn });
		assert.ok(note.includes(KEPT_LOCKED), note);
		assert.match(renderWorkspace(ws), new RegExp(`${jrn} journal`), "the journal must survive being closed");
	});

	test("the screen budget caps the prompt, and raising it shows more of a big file", async () => {
		const { ws } = await fixture();
		// A file far larger than any budget here can show in full, so how much is
		// rendered actually tracks the budget rather than the content running out.
		await act(ws, "write", {
			path: "big.py",
			content: Array.from({ length: 4000 }, (_, i) => `line ${i} xxxxx`).join("\n"),
		});

		// The budget is the runtime's to set, not the agent's: there is no tool for
		// it, so the test turns the same knob the runtime does.
		ws.data.viewport.budget = 1500;
		const small = estimateTokens(renderWorkspace(ws));
		assert.ok(small < 2500, `screen budget not honoured: ~${small} tok`);

		ws.data.viewport.budget = 10_000;
		const big = estimateTokens(renderWorkspace(ws));
		assert.ok(big > small + 2000, `raising the budget should show more: ${small} -> ${big}`);
	});

	test("an old command stands down to a line instead of being dropped", async () => {
		const { ws } = await fixture();
		// One noisy command, then a small one, on a screen too tight for both.
		await act(ws, "sh", { command: "seq 1 400" });
		await act(ws, "sh", { command: "echo LATEST" });
		ws.data.viewport.budget = 1200;

		const screen = renderWorkspace(ws);
		assert.match(screen, /LATEST/, "the newest command must be shown whole");
		// The older one survives as a line: still there, no longer expensive, and
		// saying how to get it back. This used to be the terminal folding its own
		// scrollback; it is now the same standing-down every window does.
		assert.match(
			screen,
			new RegExp(`\\$ seq 1 400 → exit 0, \\d+ line\\(s\\) — ${NO_ROOM}`),
			"the older command was dropped, not stood down",
		);
		assert.doesNotMatch(screen, /^ *200$/m, "a window that stood down should not still render its content");
	});

	test("the terminal paints behind the editor, however recently each changed", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "data.py" });
		// Touch the terminal last, so damage ordering alone would put it first.
		await act(ws, "sh", { command: "echo hello" });

		const screen = renderWorkspace(ws);
		const terminal = screen.indexOf(`─── ${terminalFor(ws)} `);
		const editor = screen.indexOf(`─── ${editorFor(ws)} `);
		assert.ok(terminal > editor, "a window that grows every command must not displace the ones that do not");
	});

	test("the agent's memory paints last, and the conversation depends on who is there", async () => {
		const { ws } = await fixture();
		const chat = ws.windows.find((win) => win.app === "chat");
		assert.ok(chat);
		personSays(ws, "align the parser with the spec", 0);
		// Notes written early and left alone, then a file opened long after.
		await act(ws, "notes_add", { text: "the schema lives in db.py" });
		for (let step = 1; step <= 5; step += 1) await recordStep(ws, step, "", []);
		ws.data.step = 5;
		await act(ws, "read", { path: "data.py" });

		const at = (screen: string, id: string) => screen.indexOf(`─── ${id} `);
		const batch = renderWorkspace(ws);
		const editor = at(batch, editorFor(ws));
		// The three memory windows change when the agent decides to, which recency
		// cannot predict — so they are painted last, where a change costs only
		// themselves. Measured: +5 points of prefix reuse over 1,134 turns.
		assert.ok(at(batch, windowOf(ws, "notes").id) > editor, "notes must paint behind the work");
		assert.ok(at(batch, windowOf(ws, "tasks").id) > editor, "the plan must paint behind the work");
		assert.ok(at(batch, windowOf(ws, "journal").id) > editor, "the journal must paint behind the work");
		// Handed one task and left alone, the conversation is the stillest window
		// on the screen and belongs in the prefix.
		assert.ok(at(batch, windowOf(ws, "chat").id) < editor, "a conversation nobody is adding to must drift forward");

		// With somebody actually talking to it, the same window changes at both ends
		// of every turn and belongs at the back with the rest of the memory.
		ws.data.interactive = true;
		const live = renderWorkspace(ws);
		assert.ok(at(live, windowOf(ws, "chat").id) > at(live, editorFor(ws)), "a live conversation must paint last");
	});

	test("closing the chat is refused, because the conversation lives in it", async () => {
		const { ws } = await fixture();
		const chat = ws.windows.find((win) => win.app === "chat");
		assert.ok(chat, "no chat window");
		personSays(ws, "port the parser, keep the CLI flags identical", 0);

		const note = await act(ws, "close", { target: "chat" });
		assert.match(note, /cannot be closed/);
		// The thing actually being protected: what the user asked for. When this
		// window was closable, closing it dropped the task on the floor and the
		// agent carried on with no record of what it had been asked to do.
		assert.match(renderWorkspace(ws), /port the parser/);
	});
});
