import assert from "node:assert/strict";
import { test } from "node:test";
import { TurnProgress } from "./progress.ts";
import type { WindowState, Workspace } from "./workspace.ts";

/** A workspace as `TurnProgress` reads it: its windows, and nothing else. */
function screen(...windows: { lines: string[]; locked?: boolean }[]): Workspace {
	return {
		windows: windows.map(
			(win, i) => ({ id: `w${i + 1}`, locked: win.locked ?? false, lines: win.lines }) as WindowState,
		),
	} as Workspace;
}

const lines = (from: number, to: number, what = "a line of the file") =>
	Array.from({ length: to - from + 1 }, (_, i) => `${what}, number ${from + i}`);

test("a step turns something up when its windows bring ten lines the turn has not shown", () => {
	const ws = screen({ lines: lines(1, 20) });
	const progress = new TurnProgress(ws);
	// What was on screen when the turn began is not news: had step 1 counted, step 5 would go on past a cap of 4.
	progress.observe(ws, 1);
	assert.equal(progress.goesOn(5, 4), false, "what the turn began on counted as news");
	ws.windows.push({ id: "w2", locked: false, lines: lines(21, 30) } as WindowState);
	progress.observe(ws, 2);
	assert.equal(progress.goesOn(6, 5), true, "ten new lines were not news");
	assert.equal(progress.goesOn(7, 5), false, "five quiet steps after it, the turn goes on");
	assert.equal(progress.goesOn(2, 1), false, "the turn ran past twice the cap");
});

test("a turn that has turned nothing up stops at a cap under five", () => {
	// Its start is not a step that turned something up: counted as one, two quiet steps went on past a cap of 2.
	const ws = screen({ lines: lines(1, 20) });
	const progress = new TurnProgress(ws);
	progress.observe(ws, 1);
	progress.observe(ws, 2);
	assert.equal(progress.goesOn(2, 2), false, "a turn that found nothing went on past the cap");
});

test("a file read again through grep or cat is not news, and neither are the agent's own windows", () => {
	const ws = screen({ lines: lines(1, 12).map((line, i) => `  ${i + 1}│${line}`) });
	const progress = new TurnProgress(ws);
	ws.windows.push({
		id: "w2",
		locked: false,
		lines: lines(1, 12).map((line, i) => `src/a.ts:${i + 1}:${line}`),
	} as WindowState);
	ws.windows.push({ id: "w3", locked: true, lines: lines(1, 30, "a note of the agent's") } as WindowState);
	progress.observe(ws, 1);
	assert.equal(progress.goesOn(5, 4), false, "a file read again, or the agent's notes, counted as news");
});
