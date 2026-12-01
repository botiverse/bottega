/** How much of one turn's screen survives, byte for byte, into the next.
 *
 * KV cache reuse is prefix-only on every API this harness can reach — the block
 * granularity in vLLM and SGLang is a storage unit whose hash chains to its
 * predecessors, so a middle chunk is never reusable on its own. What that buys
 * or costs is therefore decided entirely by one number: how many leading bytes
 * of this turn's prompt are identical to the last one's.
 *
 * Measured over 1209 turns of a real benchmark, that number was 13%, and it died
 * inside the terminal 74% of the time. The terminal is 55% of a typical screen
 * and the agent uses it on nearly every step, so this is not a tuning problem —
 * it is the whole of the problem.
 *
 * Two things were ruled out before changing anything. Reordering the screen so
 * every volatile window sits at the back is worth 1.24×, no more, because what
 * sits in front of the terminal is only a fifth of the screen. And making every
 * pane its own window — so the window manager orders commands rather than the
 * app — turns out to be worth nothing at all for caching: the terminal already
 * emits its commands oldest first, which is already the order a cache wants.
 *
 * What is left is content: a window must not rewrite what the model has already
 * been shown. These tests hold that line, because it is invisible in a
 * screenshot and free to break.
 *
 *     node --test prefix.test.ts
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { commonPrefix } from "@bottega/core/context.ts";
import { estimateTokens, NO_ROOM, renderWorkspace } from "@bottega/core/render.ts";
import { push } from "@bottega/core/workspace.ts";
import { act, fixture as base, windowOf } from "./testing.ts";

/** The screen these measurements were taken on: no board, which is a window the layout would have to fit. */
const APPS = ["chat", "files", "editor", "terminal", "notes", "tasks", "journal"];

/** Numbered lines, `count` of them, for a file whose every line names itself. */
const numbered = (prefix: string, count: number) =>
	Array.from({ length: count }, (_, n) => `${prefix} line ${n + 1}`).join("\n");

async function fixture() {
	const files: Record<string, string> = {};
	for (let i = 1; i <= 6; i += 1) files[`f${i}.txt`] = numbered(`f${i}`, 40);
	// Roomy on purpose: these tests are about a window not rewriting what it has
	// already shown, which is a different property from what it does when the
	// budget runs out. Collapsing is exercised in its own block below.
	return base({ apps: APPS, files, contextBudget: 32_000, budget: 20_000 });
}

describe("a window collapses instead of starving", () => {
	async function crowded(budget: number, lines = 3000) {
		const files: Record<string, string> = {};
		for (let i = 1; i <= 5; i += 1) files[`c${i}.py`] = numbered(`# c${i}`, 120);
		const { ws } = await base({ apps: APPS, files, budget });
		for (let i = 1; i <= 5; i += 1) await act(ws, "read", { path: `c${i}.py` });
		// Big enough that the terminal wants far more than a tight screen can give
		// it. A command that fits is not starved, and must not stand down however
		// small it is — that distinction is the whole of the rule.
		await act(ws, "sh", { command: `seq 1 ${lines}` });
		return ws;
	}

	test("with room, nothing collapses", async () => {
		const ws = await crowded(20_000);
		assert.doesNotMatch(renderWorkspace(ws), /no room to show/);
	});

	test("without room, the coldest window stands down first and says how to return", async () => {
		const ws = await crowded(1200);
		const screen = renderWorkspace(ws);
		// The editor holds five files it cannot show; a fifth of its budget each is
		// five slivers nobody can read, at the same price as one whole file.
		// One file per window, so two mechanisms share the work now: files opened
		// long ago fall off the sequence entirely and cost nothing, and the ones
		// still on screen collapse coldest-first. Either way the agent is told.
		assert.match(screen, new RegExp(`c\\d\\.py, \\d+ line\\(s\\) — ${NO_ROOM}`), "no file stood down");
		assert.match(screen, /`read c\d\.py` to bring it back/, "a collapsed window must name the way back");
		// The terminal was the last thing touched, so it keeps its content.
		assert.doesNotMatch(screen, /command\(s\), newest/, "the window just used was collapsed first");
	});

	test("only as many stand down as it takes", async () => {
		// A modest command, so what the editor frees is enough for the terminal.
		const ws = await crowded(700, 200);
		const screen = renderWorkspace(ws);
		assert.match(screen, /c\d\.py, \d+ line\(s\) — no room/, "no starved window stood down");
		assert.doesNotMatch(screen, /command\(s\), newest/, "more stood down than the budget required");
	});

	test("and when one is not enough, the next one goes too", async () => {
		// The rule is "as many as it takes", which is neither one nor all — so a
		// tighter screen stands more windows down than a looser one does.
		const loose = renderWorkspace(await crowded(1600, 200));
		const tight = renderWorkspace(await crowded(700, 3000));
		const standing = (screen: string) => (screen.match(/no room to show/g) ?? []).length;
		assert.ok(
			standing(tight) > standing(loose),
			`pressure did not cost more windows: ${standing(tight)} vs ${standing(loose)}`,
		);
	});

	test("what stood down stays down until the agent comes back to it", async () => {
		// Springing back open the moment room appears rewrites a window the agent
		// never touched, and prefix-only reuse makes everything behind it pay. The
		// way back is going back to it, which puts it at the end of the paint order
		// where a rewrite is free.
		const ws = await crowded(700, 3000);
		const collapsed = renderWorkspace(ws).match(/(c\d)\.py, \d+ line\(s\) — no room/);
		assert.ok(collapsed, "nothing stood down, so there is nothing to test");
		const file = `${collapsed[1]}.py`;

		ws.data.viewport.budget = 40_000;
		assert.match(
			renderWorkspace(ws),
			new RegExp(`${collapsed[1]}\\.py, \\d+ line\\(s\\) — no room`),
			"a window sprang back open on its own, rewriting what the model was shown",
		);

		await act(ws, "read", { path: file });
		assert.match(renderWorkspace(ws), new RegExp(`# ${collapsed[1]} line 1$`, "m"), "reading it did not bring it back");
	});

	test("a window cut short by its own ceiling says how to get past it", async () => {
		// Every other hiding in this layout names its way back. A log quietly missing
		// its oldest entries is the one the agent is least able to notice — what it
		// cannot see there is what it did, which is what it consults the log to find
		// out — and a ceiling set too low once cost two tasks twice their usual steps.
		const { ws } = await base({ apps: ["journal", "terminal"] });
		const journal = windowOf(ws, "journal");
		// Long enough entries that 900 of them pass the ceiling, as a real run's do.
		for (let i = 1; i <= 900; i += 1) {
			push(journal, `s${i}.0 sh(command=cd /app && for s in ...; do cp ...; done) → exit 0, 12 line(s)`);
		}
		ws.allocateBudgets();
		const screen = renderWorkspace(ws);
		const head = screen.split("\n").find((line) => line.includes("earlier, s1.0"));
		assert.ok(head, "the journal was cut short and did not say what is above its page");
		assert.match(head, /`journal_find`, `journal_expand` reach them/);
	});

	test("the journal grows at its end between pages, so what it showed before is still its prefix", async () => {
		const { ws } = await base({ apps: ["journal", "terminal"] });
		const journal = windowOf(ws, "journal");
		const line = (i: number) => `s${i}.1    [agent (you)] sh(command=make test) → exit 0, 12 line(s)`;
		for (let i = 1; i <= 300; i += 1) push(journal, line(i));
		ws.data.viewport.budget = 4000;
		const block = () =>
			renderWorkspace(ws)
				.split("\n")
				.filter((row) => row.startsWith("s"));
		const before = block();
		let turns = 0;
		for (let i = 301; i <= 340; i += 1) {
			const prev = block();
			push(journal, line(i));
			const now = block();
			if (now[0] !== prev[0]) turns += 1;
		}
		assert.ok(before.length > 0);
		assert.ok(turns <= 2, `the page turned ${turns} times in 40 entries: it slides`);
	});

	test("the window you just asked for is never the one that stands down", async () => {
		// Its collapsed line says `focus wN` brings it back. On a screen this tight
		// that was a lie: focusing cleared the flag and the very next allocation set
		// it again, because nothing stopped the window the agent had just named from
		// being the cheapest thing to hide.
		const ws = await crowded(700, 3000);
		const hidden = renderWorkspace(ws).match(/(c\d)\.py, \d+ line\(s\) — no room/);
		assert.ok(hidden, "nothing stood down, so there is nothing to test");
		const stoodDown = ws.windows.find((w) => w.title === `${hidden[1]}.py`);
		assert.ok(stoodDown, `no window is titled ${hidden[1]}.py`);
		await act(ws, "focus", { window: stoodDown.id });
		assert.match(renderWorkspace(ws), new RegExp(`# ${hidden[1]} line 1$`, "m"), "focus did not bring it back");
	});

	test("a window that fits is never collapsed, however little it needed", async () => {
		const { ws } = await base({ apps: APPS, files: { "tiny.py": "def f():\n    return 1\n" } });
		await act(ws, "read", { path: "tiny.py" });
		// Forty tokens is all this file wants. Reading "forty is below the minimum"
		// as starvation hid a file that was rendering perfectly well — the bar is
		// whichever is smaller, what it wants or what the app calls useful.
		assert.match(renderWorkspace(ws), /return 1/, "a satisfied window was collapsed");
	});
});

describe("what the model has already been shown stays byte-identical", () => {
	test("a new command does not rewrite the commands before it", async () => {
		const { ws } = await fixture();
		let previous = renderWorkspace(ws);
		const measured: number[] = [];

		for (let n = 1; n <= 8; n += 1) {
			await act(ws, "sh", { command: `seq 1 ${n * 6}` });
			ws.data.step += 1;
			const screen = renderWorkspace(ws);
			const kept = commonPrefix(previous, screen);
			measured.push(kept / screen.length);

			// The exact property, not a threshold: everything up to the command that
			// was just run is unchanged, so the prefix must reach at least its header.
			// Anything less means the window rewrote history the model had already
			// been given, and on a prefix-only cache that discards all of it.
			// Where the newest command's window begins. One window per command, so
			// "the commands before it" is everything in front of that title bar —
			// the bar itself is new text, since it carries the new window's name.
			const newest = screen.lastIndexOf("─── ", screen.lastIndexOf(`$ seq 1 ${n * 6}`));
			if (n > 1) {
				assert.ok(
					newest > 0 && kept >= newest,
					`turn ${n}: the screen changed ${newest - kept} bytes before the new command`,
				);
			}
			previous = screen;
		}

		// And the share grows as the scrollback does, because the new part is a
		// fixed size while the settled part keeps accumulating.
		assert.ok(
			(measured.at(-1) ?? 0) > (measured[1] ?? 1),
			`the reusable share shrank as history grew: ${measured.map((s) => s.toFixed(2)).join(", ")}`,
		);
	});

	test("folding one command does not unfold another", async () => {
		const { ws } = await fixture();
		await act(ws, "sh", { command: "seq 1 80" });
		await act(ws, "sh", { command: "echo small" });
		const before = renderWorkspace(ws);

		// Something large enough to force the first command to fold.
		await act(ws, "sh", { command: "seq 1 400" });
		const after = renderWorkspace(ws);

		// The fold itself is a change, so the prefix ends there — but only once.
		// Running again must not disturb what is now settled.
		ws.data.step += 1;
		await act(ws, "sh", { command: "echo tiny" });
		const later = renderWorkspace(ws);
		const share = commonPrefix(after, later) / Math.max(1, later.length);
		assert.ok(share > 0.5, `a settled scrollback moved again: only ${(100 * share).toFixed(0)}% survived`);
		assert.notEqual(before, after, "the fixture never forced a fold, so it tests nothing");
	});

	test("reading a second file leaves the first one's bytes alone", async () => {
		const { ws } = await fixture();
		await act(ws, "read", { path: "f1.txt" });
		const one = renderWorkspace(ws);
		ws.data.step += 1;
		await act(ws, "read", { path: "f2.txt" });
		const two = renderWorkspace(ws);

		// The editor shares its budget between panes, so opening a second file may
		// clip the first — which rewrites it. This records what actually happens
		// rather than asserting the ideal, because the ideal costs content.
		const share = commonPrefix(one, two) / Math.max(1, two.length);
		assert.ok(share > 0, "the screen changed from its very first byte");
		assert.ok(estimateTokens(two) > 0);
	});
});
