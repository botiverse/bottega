/** A recorded step's world, made live again, and painted under a policy at a budget.
 *
 * Each frame is turned back into the windows the workspace held — buffer,
 * weight, scroll, pin, lock — and handed to core's own allocator
 * (`allocateBudgets`) and renderer (`renderBlock`, `paintOrder`) in a real
 * `Workspace`. So "the current policy" is the code as it stands, not a model
 * of it, and a candidate policy differs from it only in how budgets and
 * stand-downs are decided.
 *
 * What an app needs beyond the buffer to draw itself is its state, which a
 * frame does not keep. Two apps draw from it in ways the screen depends on:
 * the editor lays its regions out from the file it holds, rebuilt here from
 * the numbered lines of its buffer, and the terminal's stand-down line names
 * the command, rebuilt from the title and the exit code. Everything else an
 * app adds — the status on its bar, the chrome above its lines, the turn
 * window's body — is taken from what the frame recorded, because none of it
 * depends on the budget. `fidelity` checks the whole reconstruction: the
 * recorded budget, painted again, should give back the recorded blocks.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type AppDef, getApp, hasApp, registerApps } from "@bottega/core/app.ts";
import "@bottega/core/turn.ts";
import { setMinContentSource } from "@bottega/core/layout.ts";
import { overheadTokens } from "@bottega/core/prompt.ts";
import {
	appsBlockFor,
	estimateTokens,
	lineCost,
	NO_ROOM,
	paintOrder,
	renderBlock,
	screenStatus,
} from "@bottega/core/render.ts";
import { envStore } from "@bottega/core/store.ts";
import type { Frame, FrameWindow } from "@bottega/core/trajectory.ts";
import {
	type Anchor,
	COLLAPSED_BUDGET,
	clampBudget,
	MIN_WINDOW_BUDGET,
	type WindowState,
	Workspace,
} from "@bottega/core/workspace.ts";
import { installApps } from "@bottega/host/apps.ts";
import type { Session } from "./corpus.ts";

/* -- the apps --------------------------------------------------------------------- */

/** What a window drew that the replay takes as recorded rather than recomputing. */
interface Recorded {
	holding: string;
	chrome: string[];
	body: string[];
}

const drawn = new WeakMap<WindowState, Recorded>();
const patched = new Set<string>();

/**
 * Point an app's drawing hooks at what was recorded, except where the budget
 * changes the answer: the editor's regions, and every stand-down line, are
 * drawn by the app itself.
 */
function patch(app: AppDef): void {
	if (patched.has(app.name)) return;
	patched.add(app.name);
	const real = { status: app.status, chrome: app.chrome, body: app.body, collapsed: app.collapsed };
	// The journal draws its page from its buffer and its budget, so it is drawn by
	// the app wherever it has a body to draw it with, status and all.
	const drawsPage = app.name === "journal" && real.body !== undefined;
	app.status = (win, ctx) =>
		drawsPage ? (real.status?.(win, ctx) ?? "") : (drawn.get(win)?.holding ?? real.status?.(win, ctx) ?? "");
	if (real.chrome) app.chrome = (win) => drawn.get(win)?.chrome ?? [];
	if (real.body && app.name !== "editor" && !drawsPage) app.body = (win) => drawn.get(win)?.body ?? [];
	if (real.collapsed) {
		const own = real.collapsed;
		app.collapsed = (win, ctx) => {
			try {
				return own(win, ctx);
			} catch {
				return `${win.title || app.name} · ${win.lines.length} line(s) — ${NO_ROOM}; \`focus ${win.id}\` to bring it back`;
			}
		};
	}
}

let installed = false;

/** Register every app the corpus may name — the bundled set and the shipped manifests — and a blank for any other. */
export async function installReplayApps(names: Iterable<string> = []): Promise<void> {
	if (!installed) {
		await installApps();
		installed = true;
	}
	for (const name of names) {
		if (!hasApp(name)) registerApps({ name, summary: "", verbs: [] });
		patch(getApp(name));
	}
}

/* -- the world, step by step ------------------------------------------------------------ */

/** One window as the world held it at one step: its content, and how it was being viewed. */
export interface WorldWindow {
	rec: FrameWindow;
	/** The whole buffer, or for an old frame the slice that was on screen (or last seen, if it had stood down). */
	lines: string[];
	state: Record<string, unknown>;
	anchor: Anchor;
	scroll: number;
	chrome: string[];
	body: string[];
}

export interface WorldStep {
	index: number;
	frame: Frame;
	windows: WorldWindow[];
	focus: string | null;
	/** Windows the agent acted on since the last step: new, focused, or changed by it. These come back from standing down. */
	touched: Set<string>;
}

const NUMBERED = /^\s*(\d+)│([\s\S]*)$/;

/** The editor's file, rebuilt from the numbered lines of its buffer: the regions it held, at the lines they came from. */
function editorState(rec: FrameWindow, lines: string[], workdir: string): Record<string, unknown> {
	const data = rec.data as { path?: string; total?: number; regions?: { from: number; to: number }[] } | undefined;
	const numbered = new Map<number, string>();
	let max = 0;
	for (const line of lines) {
		const match = NUMBERED.exec(line);
		if (!match) continue;
		const at = Number(match[1]);
		numbered.set(at, match[2] ?? "");
		if (at > max) max = at;
	}
	const said = Number(/\/(\d+)/.exec(rec.holding)?.[1] ?? 0);
	const total = data?.total ?? Math.max(max, said);
	const file: string[] = new Array(total).fill("");
	for (const [at, text] of numbered) if (at - 1 < total) file[at - 1] = text;
	let spans = data?.regions?.map((region) => ({ from: region.from, to: region.to }));
	if (!spans) {
		spans = [];
		for (const at of [...numbered.keys()].sort((a, b) => a - b)) {
			const last = spans.at(-1);
			if (last && last.to === at - 1) last.to = at;
			else spans.push({ from: at - 1, to: at });
		}
	}
	const titled = rec.title && rec.title !== "(empty)" && !rec.title.startsWith("(") ? resolve(workdir, rec.title) : "";
	const path = data && typeof data.path === "string" ? data.path : numbered.size ? titled : "";
	return { home: workdir, file: { path, lines: file, spans } };
}

function terminalState(rec: FrameWindow, workdir: string): Record<string, unknown> {
	const data = rec.data as Record<string, unknown> | undefined;
	if (data && typeof data.command === "string") return data;
	const command = rec.title.startsWith("$ ") ? rec.title.slice(2) : undefined;
	return { cwd: workdir, command, code: Number(/exit (-?\d+)/.exec(rec.holding)?.[1] ?? 0) };
}

/** A stood-down window's one line, in any generation of frame. */
function wasCollapsed(rec: FrameWindow): boolean {
	if (rec.collapsed !== undefined) return rec.collapsed;
	return rec.lines.length === 1 && /no room to show|to bring (it|them) back/.test(rec.lines[0] ?? "");
}

/** The lines an app drew above its content, read off a recorded block whose buffer is known. */
function chromeOf(rec: FrameWindow): string[] | undefined {
	if (!rec.buffer || wasCollapsed(rec) || !rec.lines.length) return undefined;
	const first = rec.from >= 1 ? rec.buffer[rec.from - 1] : undefined;
	const out: string[] = [];
	for (const line of rec.lines) {
		if (line.startsWith("⋮ ") || (first !== undefined && line === first) || out.length >= 5) break;
		out.push(line);
	}
	return out.length === rec.lines.length ? [] : out;
}

/** Turn a session's frames back into worlds: what every window held, and what the agent touched. */
export function worldsOf(session: Session): WorldStep[] {
	const lastContent = new Map<string, string[]>();
	const lastChrome = new Map<string, string[]>();
	const lastBody = new Map<string, string[]>();
	const steps: WorldStep[] = [];
	let previous: Map<string, WorldWindow> = new Map();
	for (const [index, frame] of session.frames.entries()) {
		const windows: WorldWindow[] = [];
		for (const rec of frame.windows) {
			const app = hasApp(rec.app) ? getApp(rec.app) : undefined;
			const anchor: Anchor = app?.defaults?.anchor ?? "top";
			let lines: string[];
			let scroll = 0;
			if (Array.isArray(rec.buffer)) {
				lines = rec.buffer;
				if (anchor === "bottom") scroll = rec.to > 0 ? Math.max(0, rec.buffered - rec.to) : 0;
				else scroll = Math.max(0, rec.from - 1);
			} else if (wasCollapsed(rec) || !rec.onScreen) {
				lines = lastContent.get(rec.id) ?? [];
			} else {
				lines = rec.lines;
			}
			lastContent.set(rec.id, lines);
			const chrome = app?.chrome ? (chromeOf(rec) ?? lastChrome.get(rec.id) ?? []) : [];
			lastChrome.set(rec.id, chrome);
			const body = app?.body && !wasCollapsed(rec) && rec.lines.length ? rec.lines : (lastBody.get(rec.id) ?? []);
			lastBody.set(rec.id, body);
			const state =
				rec.app === "editor"
					? editorState(rec, lines, session.workdir)
					: rec.app === "terminal"
						? terminalState(rec, session.workdir)
						: ((rec.data as Record<string, unknown> | undefined) ?? {});
			windows.push({ rec, lines, state, anchor, scroll, chrome, body });
		}
		const focus = frame.windows.find((win) => win.focused)?.id ?? null;
		const touched = new Set<string>();
		if (focus) touched.add(focus);
		for (const win of windows) {
			const before = previous.get(win.rec.id);
			if (!before) touched.add(win.rec.id);
			else if (!win.rec.locked && before.lines.join("\n") !== win.lines.join("\n")) touched.add(win.rec.id);
		}
		steps.push({ index, frame, windows, focus, touched });
		previous = new Map(windows.map((win) => [win.rec.id, win]));
	}
	return steps;
}

/* -- policies ------------------------------------------------------------------------- */

/** Tokens a window would need for its whole buffer: the allocator's own estimate (layout.ts `demand`). */
export function demand(lines: string[]): number {
	return lines.reduce((sum, line) => sum + lineCost(line), 0) + 40;
}

export interface PolicyCtx {
	/** The step each window was last touched by the agent, for least-recently-used orderings. */
	lastUsed: Map<string, number>;
}

export type Policy = (ws: Workspace, ctx: PolicyCtx) => void;

/**
 * The simple alternative: each kind of window may take up to a fixed share of
 * the screen, and when the capped demands still do not fit, the least recently
 * used window stands down until they do. Never a locked window (the agent's
 * memory and the task) and never the focused one; sticky, like the current
 * rule, so the comparison is about who gets what rather than about churn.
 */
export const CAPS: Record<string, number> = {
	editor: 0.25,
	terminal: 0.15,
	files: 0.08,
	browser: 0.2,
	journal: 0.12,
	notes: 0.06,
	tasks: 0.06,
	problem: 0.2,
	chat: 0.15,
	turn: 0.04,
	board: 0.08,
};
const DEFAULT_CAP = 0.1;

const caps: Policy = (ws, ctx) => {
	const screen = ws.data.viewport.budget;
	const windows = ws.onScreen();
	for (const win of windows) {
		if (win.fixed != null) win.budget = clampBudget(win.fixed, screen);
		else if (win.collapsed) win.budget = COLLAPSED_BUDGET;
		else win.budget = clampBudget(Math.min(demand(win.lines), (CAPS[win.app] ?? DEFAULT_CAP) * screen), screen);
	}
	let total = windows.reduce((sum, win) => sum + win.budget, 0);
	const candidates = windows
		.filter((win) => !win.locked && !win.collapsed && win.fixed == null && win.id !== ws.data.focus)
		.sort((a, b) => (ctx.lastUsed.get(a.id) ?? 0) - (ctx.lastUsed.get(b.id) ?? 0));
	for (const win of candidates) {
		if (total <= screen) break;
		total -= win.budget - COLLAPSED_BUDGET;
		win.collapsed = true;
		win.budget = COLLAPSED_BUDGET;
	}
};

const current: Policy = (ws) => ws.allocateBudgets();

/** The water-fill alone: every window shrinks, none stands down. Isolates what standing down buys. */
const squeeze: Policy = (ws) => {
	setMinContentSource(() => 0);
	try {
		ws.allocateBudgets();
	} finally {
		setMinContentSource((win) => getApp(win.app).defaults?.minContent ?? 0);
	}
};

/**
 * The stand-down rule taken to its end: the current allocator, but a window
 * that can stand down does so unless it can be shown whole. Isolates the one
 * threshold the comparison with `caps` turns on — `minContent`, below which
 * a window is a tease, is 900 tokens for an editor, so a crowded screen keeps
 * every file at part of its length rather than fewer files at all of theirs.
 */
const whole: Policy = (ws) => {
	setMinContentSource((win) => ((getApp(win.app).defaults?.minContent ?? 0) > 0 ? demand(win.lines) : 0));
	try {
		ws.allocateBudgets();
	} finally {
		setMinContentSource((win) => getApp(win.app).defaults?.minContent ?? 0);
	}
};

/**
 * The current allocator, with one input changed: who stands down first is
 * the window the agent last touched longest ago, not the one whose block last
 * changed longest ago. A block changes when its share moves, and its share
 * moves whenever a neighbour's does, so on a crowded screen "least recently
 * changed" stops meaning "least recently worked on".
 */
const touched: Policy = (ws, ctx) => {
	const changed = new Map(ws.windows.map((win) => [win.id, win.changedAt]));
	for (const win of ws.windows) win.changedAt = ctx.lastUsed.get(win.id) ?? win.changedAt;
	try {
		ws.allocateBudgets();
	} finally {
		for (const win of ws.windows) win.changedAt = changed.get(win.id) ?? win.changedAt;
	}
};

/**
 * What a window can use: its demand, under its app's ceiling, never below the
 * smallest window (layout.ts `want`).
 */
function wantOf(win: WindowState): number {
	const ceiling = getApp(win.app).defaults?.maxContent ?? 0;
	const asked = Math.max(MIN_WINDOW_BUDGET, demand(win.lines));
	return ceiling > 0 ? Math.min(asked, ceiling) : asked;
}

/**
 * The current allocator, with what a stand-down frees poured only into the
 * windows still short of what they can use. As written, the freed budget is
 * shared by weight among every survivor, so windows already whole are given
 * more than they can draw while the starved one stays cut.
 */
const refill: Policy = (ws) => {
	ws.allocateBudgets();
	const shown = ws.onScreen().filter((win) => win.fixed == null && !win.collapsed);
	let pool = 0;
	for (const win of shown) {
		const most = wantOf(win);
		if (win.budget > most) {
			pool += win.budget - most;
			win.budget = most;
		}
	}
	let hungry = shown.filter((win) => win.budget < wantOf(win) - 1);
	while (pool > 1 && hungry.length) {
		const weights = hungry.reduce((sum, win) => sum + Math.max(1, win.weight), 0);
		let handed = 0;
		for (const win of hungry) {
			const take = Math.min((pool * Math.max(1, win.weight)) / weights, wantOf(win) - win.budget);
			win.budget += take;
			handed += take;
		}
		pool -= handed;
		if (handed < 1) break;
		hungry = hungry.filter((win) => win.budget < wantOf(win) - 1);
	}
	for (const win of shown) win.budget = Math.round(win.budget);
};

export const POLICIES: Record<string, Policy> = { current, caps, squeeze, whole, touched, refill };

/* -- painting --------------------------------------------------------------------------- */

export interface Block {
	id: string;
	app: string;
	locked: boolean;
	collapsed: boolean;
	budget: number;
	/** What the allocator would grant it with room to spare: its whole buffer, and a little. */
	demand: number;
	/** The lines under the bar, as the model would read them. */
	body: string[];
	tokens: number;
}

export interface Painted {
	step: WorldStep;
	/** The header, the apps and the windows, in paint order. */
	screen: string;
	/** The screen as a model would be sent it: with the status line under the windows, warnings left out. */
	prompt: string;
	tokens: number;
	/** Where in `prompt` the tail begins, the first window that paints last: where core writes its cache entry. */
	tail: number;
	/** The windows' content, title bars left out: what the allocator divides `budget` into. */
	content: number;
	/** The screen budget it was painted at. */
	budget: number;
	blocks: Map<string, Block>;
}

/** The screen budget a step is painted at. */
export type Budget = (frame: Frame) => number;

/** Each step at the budget it was recorded at. */
export const recorded: Budget = (frame) => frame.viewport.budget;

const overheads = new Map<string, number>();

/**
 * Each step at what a `--context` setting leaves for windows: the context, less
 * the system prompt and tool schemas for that step's apps as the code now
 * counts them — the same subtraction a live run makes.
 */
export function atContext(context: number): Budget {
	return (frame) => {
		const apps = frame.apps ?? [];
		const key = apps.join(",");
		let overhead = overheads.get(key);
		if (overhead === undefined) {
			overhead = overheadTokens(apps);
			overheads.set(key, overhead);
		}
		return Math.max(MIN_WINDOW_BUDGET, context - overhead);
	};
}

/** What a run of the replay keeps per window between steps: what the live workspace keeps. */
interface Carried {
	collapsed: boolean;
	block: string;
	changedAt: number;
}

/** A scratch workspace to paint in. Never saved; its directory is removed by `dispose`. */
export function scratchWorkspace(): { ws: Workspace; dispose: () => void } {
	const root = mkdtempSync(join(tmpdir(), "longrun-"));
	const ws = Workspace.create(
		envStore(root),
		"replay",
		{ provider: "faux", model: null, workdir: root, apps: [], order: "stable" },
		root,
	);
	return { ws, dispose: () => rmSync(root, { recursive: true, force: true }) };
}

function live(world: WorldWindow, carried: Carried | undefined): WindowState {
	const { rec } = world;
	const win: WindowState = {
		id: rec.id,
		app: rec.app,
		title: rec.title,
		budget: rec.budget,
		weight: rec.weight,
		fixed: rec.fixed,
		anchor: world.anchor,
		scroll: world.scroll,
		collapsed: carried?.collapsed ?? false,
		locked: rec.locked,
		lines: world.lines,
		state: structuredClone(world.state),
		blockHash: "",
		// A window seen for the first time keeps the step it opened at, as `openWindow` sets it.
		changedAt: carried?.changedAt ?? rec.changedAt,
	};
	drawn.set(win, { holding: rec.holding, chrome: world.chrome, body: world.body });
	return win;
}

function header(frame: Frame): string[] {
	const parts = [frame.workdir === undefined ? "WORKSPACE" : `WORKSPACE · workdir ${frame.workdir}`];
	const apps = frame.apps ? appsBlockFor(frame.apps) : [];
	if (apps.length) parts.push(apps.join("\n"));
	return parts;
}

/**
 * Paint every step of a session under one policy at one budget, handing each
 * painted screen to `visit`. Stand-downs, damage and paint order carry from
 * step to step as they do live; a window the agent touched comes back.
 */
export function paintSession(
	session: Session,
	worlds: WorldStep[],
	ws: Workspace,
	policy: Policy,
	budget: Budget,
	visit: (painted: Painted) => void,
): void {
	const carried = new Map<string, Carried>();
	const lastUsed = new Map<string, number>();
	ws.data.interactive = session.interactive;
	ws.data.config.workdir = session.workdir;
	for (const world of worlds) {
		const windows = world.windows.map((entry) => live(entry, carried.get(entry.rec.id)));
		for (const win of windows) {
			if (!world.touched.has(win.id)) continue;
			win.collapsed = false;
			lastUsed.set(win.id, world.index);
		}
		ws.data.windows = windows;
		ws.data.focus = world.focus;
		ws.data.step = world.frame.step;
		ws.data.config.apps = world.frame.apps ?? [];
		ws.data.viewport.budget = budget(world.frame);
		// Damage is stamped before the screen is painted, as the fresh context does:
		// a window that changed since the last screen paints last on this one.
		policy(ws, { lastUsed });
		for (const win of windows) {
			const { bar, body } = renderBlock(ws, win);
			const text = [bar, ...body].join("\n");
			const before = carried.get(win.id);
			if (before?.block === text) continue;
			win.changedAt = world.frame.step;
			carried.set(win.id, { collapsed: Boolean(win.collapsed), block: text, changedAt: win.changedAt });
		}
		policy(ws, { lastUsed });
		const order = paintOrder(ws, windows, "stable");
		const blocks = new Map<string, Block>();
		const texts: string[] = [];
		for (const win of order) {
			const { bar, body } = renderBlock(ws, win);
			const text = [bar, ...body].join("\n");
			texts.push(text);
			blocks.set(win.id, {
				id: win.id,
				app: win.app,
				locked: win.locked,
				collapsed: Boolean(win.collapsed),
				budget: win.budget,
				demand: demand(win.lines),
				body,
				tokens: estimateTokens(text),
			});
			carried.set(win.id, { collapsed: Boolean(win.collapsed), block: text, changedAt: win.changedAt });
		}
		const top = header(world.frame).join("\n\n");
		const screen = `${[top, texts.join("\n\n")].join("\n\n")}\n`;
		// As `renderScreen` finds it: the first window that paints last, or the status line.
		const first = order.findIndex((win) => {
			const flag = getApp(win.app).defaults?.volatile;
			return flag === "interactive" ? ws.data.interactive === true : flag === true;
		});
		const tail =
			top.length +
			2 +
			(first < 0 ? texts.join("\n\n").length + 2 : texts.slice(0, first).reduce((n, text) => n + text.length + 2, 0));
		// The status line as the live screen draws it, with the idle and stall
		// warnings left out: they are read off an action history a frame does not keep.
		ws.data.recent = [];
		ws.data.lastChangeStep = ws.data.step;
		const prompt = `${screen.trimEnd()}\n\n${screenStatus(ws, order, true).join("\n")}\n`;
		const content = [...blocks.values()].reduce((sum, block) => sum + estimateTokens(block.body.join("\n")), 0);
		visit({
			step: world,
			screen,
			prompt,
			tail,
			tokens: estimateTokens(screen),
			content,
			budget: ws.data.viewport.budget,
			blocks,
		});
	}
}

/**
 * How faithfully the replay paints what was recorded: each frame with whole
 * buffers, at its own budget and with its own stand-downs, through the current
 * policy, block against recorded block.
 */
export interface Fidelity {
	windows: number;
	sameBody: number;
	sameBudget: number;
	/** Windows drawn differently, by app. */
	differ: Record<string, number>;
	/** Of those, the ones holding a line the renderer now cuts at 4,000 characters, as it did not when they were recorded. */
	longLines: number;
}

export function fidelity(
	session: Session,
	worlds: WorldStep[],
	ws: Workspace,
	onDiffer?: (recordedLines: string[], replayed: string[], rec: FrameWindow) => void,
): Fidelity {
	const out: Fidelity = { windows: 0, sameBody: 0, sameBudget: 0, differ: {}, longLines: 0 };
	ws.data.interactive = session.interactive;
	ws.data.config.workdir = session.workdir;
	for (const world of worlds) {
		if (!world.windows.every((entry) => Array.isArray(entry.rec.buffer))) continue;
		const windows = world.windows.map((entry) =>
			live(entry, { collapsed: wasCollapsed(entry.rec), block: "", changedAt: entry.rec.changedAt }),
		);
		ws.data.windows = windows;
		ws.data.focus = world.focus;
		ws.data.config.apps = world.frame.apps ?? [];
		ws.data.viewport.budget = world.frame.viewport.budget;
		ws.allocateBudgets();
		for (const [i, win] of windows.entries()) {
			const rec = world.windows[i]?.rec as FrameWindow;
			out.windows += 1;
			const body = renderBlock(ws, win).body;
			if (body.join("\n") === rec.lines.join("\n")) out.sameBody += 1;
			else {
				out.differ[rec.app] = (out.differ[rec.app] ?? 0) + 1;
				if (win.lines.some((line) => line.length > 4000)) out.longLines += 1;
				onDiffer?.(rec.lines, body, rec);
			}
			if (win.budget === rec.budget) out.sameBudget += 1;
		}
	}
	return out;
}
