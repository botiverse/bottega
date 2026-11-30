/** The workspace, in the terms a GUI can draw it in.
 *
 * bottega renders its windows to text because the model reads text. A person does
 * not have to: every app already holds its content as *structure* — the editor
 * has a path, a file and the regions it opened; the terminal has a command, an
 * exit code and output; tasks has projects. This file hands that structure over
 * whole, so the renderer draws an editor as an editor rather than parsing back
 * the numbered lines bottega produced for the prompt.
 *
 * Two things travel with every window and are the reason this app exists at all:
 * what it *holds*, and what of that **reached the model this turn** (`view`).
 * The second is invisible in any other agent GUI because no other harness has an
 * answer to it — a transcript is either in the context or it is not.
 *
 * A window is described by core, once, as the record a frame stores
 * (`describeWindows`); this file only maps that record to the page's shape. So
 * the live workspace and a step scrubbed back to go through the same code, and
 * what the page shows for "now" is what it will show for this step later.
 */

import { tailOf } from "@bottega/core/app.ts";
import { describeWindows } from "@bottega/core/trajectory.ts";
import { runtimeOf } from "../../src/runtime.ts";
import { render } from "./markdown.js";

/**
 * The one presentation step taken here: the agent's half of a conversation is
 * markdown and arrives rendered; the person's half is their own words and is
 * shown as typed. Everything else is the app's own projection, untouched.
 */
function present(data) {
	if (!Array.isArray(data?.turns)) return data;
	return {
		...data,
		turns: data.turns.map((turn) => (turn.who === "agent" ? { ...turn, html: render(turn.text) } : turn)),
	};
}

/**
 * One window for the page, from the record core keeps of it — the same
 * function whether the record was made a moment ago for the live workspace or
 * read back from `frames.jsonl`.
 *
 * `view` is the slice the renderer used for this turn's prompt: `from`/`to` are
 * indices into the window's flat buffer and `cost` is what it spent. A window
 * holding four hundred lines with `view.to - view.from` of forty is a window the
 * agent can only see a tenth of, and that fact belongs on the screen.
 *
 * A frame carries the window as its app projected it at the time (`data`) and
 * its buffer; a frame from before that was recorded has only the prompt slice,
 * and the page draws that as text.
 *
 * @param {import("@bottega/core/trajectory.ts").FrameWindow} fw
 */
export function windowFromFrame(fw) {
	const buffer = Array.isArray(fw.buffer) && fw.buffer.length ? fw.buffer : (fw.lines ?? []);
	return {
		id: fw.id,
		app: fw.app,
		title: fw.title || "",
		status: fw.holding ?? "",
		locked: Boolean(fw.locked),
		focused: Boolean(fw.focused),
		collapsed: Boolean(fw.collapsed),
		onScreen: Boolean(fw.onScreen),
		paint: typeof fw.paint === "number" ? fw.paint : -1,
		budget: fw.budget ?? 0,
		weight: fw.weight ?? 1,
		fixed: fw.fixed ?? null,
		changedAt: fw.changedAt ?? 0,
		view: {
			from: fw.from ?? (buffer.length ? 1 : 0),
			to: fw.to ?? buffer.length,
			total: fw.buffered ?? buffer.length,
			cost: fw.onScreen ? (fw.cost ?? 0) : 0,
		},
		data: present(fw.data ?? { lines: tailOf(buffer).lines }),
	};
}

/**
 * The windows as the page lists them: paint order first, then whatever is in
 * the workspace but did not make it into this turn's prompt — which is a state
 * a person watching should be able to see, since the agent cannot.
 *
 * @param {import("@bottega/core/trajectory.ts").FrameWindow[]} described
 */
export function windowsOf(described) {
	return described.map(windowFromFrame).sort((a, b) => Number(a.paint < 0) - Number(b.paint < 0) || a.paint - b.paint);
}

/**
 * The screen's line: its budget, and what the windows in the prompt spent of it.
 *
 * @param {ReturnType<typeof windowFromFrame>[]} windows
 * @param {number} budget
 */
export function screenOf(windows, budget) {
	return { budget, used: windows.reduce((sum, win) => sum + (win.onScreen ? win.view.cost : 0), 0) };
}

/** Everything the page draws, in one object. */
export function snapshot(ws, extra = {}) {
	const windows = windowsOf(describeWindows(ws));
	const config = ws.data.config;
	return {
		session: {
			id: ws.name,
			provider: config.provider,
			model: config.model ?? config.provider,
			workdir: config.workdir,
			step: ws.data.step,
			apps: config.apps,
			instructions: config.instructions ?? "",
			thinking: runtimeOf(config).thinking ?? "off",
		},
		screen: screenOf(windows, ws.data.viewport.budget),
		windows,
		...extra,
	};
}
