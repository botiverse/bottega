/** How the screen is divided among the windows.
 *
 * A water-fill: every window on screen asks for what its content is worth,
 * bounded below by what its app says is the least worth showing and above by
 * what it could possibly use, and the screen budget is poured across them in
 * proportion to weight until it runs out. What does not fit is stood down to a
 * line, never dropped — the state behind a window is intact; only its share of
 * the screen went. Kept apart from the store in workspace.ts because the two
 * change for different reasons: this when a measurement says the screen should
 * be divided differently, that when what is kept on disk does.
 */

import { carryRoom, roomFromStale } from "./features.ts";
import { COLLAPSED_BUDGET, clampBudget, MIN_WINDOW_BUDGET, type WindowState, type Workspace } from "./workspace.ts";

/**
 * The smallest budget at which a window's full form is still worth rendering.
 *
 * Supplied by the render layer rather than read from the app registry directly,
 * because `apps/` imports this module and the cycle would be real. The default
 * says "always worth it", which is what every window did before this existed.
 */
let minContentOf: (win: WindowState) => number = () => 0;

export function setMinContentSource(fn: (win: WindowState) => number): void {
	minContentOf = fn;
}

/** The ceiling on what a window may ask for, for the few that need one. */
let maxContentOf: (win: WindowState) => number = () => 0;

export function setMaxContentSource(fn: (win: WindowState) => number): void {
	maxContentOf = fn;
}

/** What a window's pinned lines cost (`AppDef.pinned`), from the same registry. */
let pinnedOf: (win: WindowState, ws: Workspace) => number = () => 0;

export function setPinnedSource(fn: (win: WindowState, ws: Workspace) => number): void {
	pinnedOf = fn;
}

/**
 * The screen the windows divide: what is left once every pin is paid for,
 * and the room `keep-answers-*` holds back for what is carried after a whole
 * screen (`carryRoom`), unless `stale-room` takes that room from the stale
 * windows instead (`drawable`). Pins are drawn whatever a window is given, so
 * they come off the top, from the whole budget as before.
 */
function room(ws: Workspace): number {
	const pins = ws.onScreen().reduce((sum, win) => sum + pinnedOf(win, ws), 0);
	const features = ws.data.config.features;
	const carried = roomFromStale(features) ? 0 : carryRoom(features, ws.data.viewport.budget);
	return Math.max(MIN_WINDOW_BUDGET, ws.data.viewport.budget - pins - carried);
}

/**
 * What the open windows may draw before the least recently changed stand down:
 * the screen, or with `stale-room` the screen less the room for the history.
 * The windows are divided as if there were no room, so none that stays open is
 * cut for it; the room comes from the windows the agent left alone longest,
 * standing down to their title line, as when the screen is full. Taken from
 * every window's share instead, as `carry-room-*` did, it cut the file being
 * read to a page, and the agent paged: on the dogfood host 29–37 steps did
 * nothing but scroll, against 2 without the room.
 */
function drawable(ws: Workspace, screen: number): number {
	const features = ws.data.config.features;
	if (!roomFromStale(features)) return screen;
	return Math.max(MIN_WINDOW_BUDGET, screen - carryRoom(features, ws.data.viewport.budget));
}

/** The window opened last, by its number: it was focused as it opened, and is what the agent last asked to see. */
function newest(ws: Workspace): string | undefined {
	const opened = (win: WindowState) => Number(win.id.slice(1)) || 0;
	let best: WindowState | undefined;
	for (const win of ws.onScreen()) if (!best || opened(win) > opened(best)) best = win;
	return best?.id;
}

/**
 * Tokens a window would need to render its whole buffer — its demand in the
 * budget water-fill. Approximate (buffer only, ignoring app chrome) and kept in
 * this module so allocation does not have to reach into rendering, plus a little
 * headroom so a window that just fits is not left one line short.
 */
function demand(win: WindowState): number {
	const content = win.lines.reduce((sum, line) => sum + Math.max(1, Math.ceil((line.length + 1) / 4)), 0);
	return content + HEADROOM;
}

const HEADROOM = 40;

/**
 * Share the context budget across the visible windows, writing each one's
 * effective `budget`. Called before every render, so the numbers on the
 * title bars are always the ones actually in force.
 *
 * Fixed windows take their fixed amount off the top; the rest is divided
 * among the dynamic windows in proportion to weight, each capped at what it can
 * actually use and floored so none is unreadably small. A lone editor is *meant*
 * to fill the screen — that is the point, not a hazard — so the only ceiling is
 * the context window itself: the same window is small when the screen is crowded
 * and as large as the whole budget when nothing else competes.
 */
export function allocateBudgets(ws: Workspace): void {
	// The floor gives every window kept open at least MIN_WINDOW_BUDGET, which its
	// share did not always pay for: with seventy windows open on a 6,437-token
	// screen each share was under a hundred tokens, the floor made it three
	// hundred, and the screen came to 11,370. So when what the open windows will
	// draw is more than the screen, the least recently changed ones that may stand
	// down do — not locked, not the one in focus, not one too small to free
	// anything — until it is `MARGIN` of the screen, and the screen is divided
	// again. Past that are the floors of the windows that may not stand down,
	// which the screen owes them whatever it holds. With `stale-room` the same
	// stand-down makes the room, and the newest window does not stand down either.
	const screen = drawable(ws, room(ws));
	const kept = roomFromStale(ws.data.config.features) ? newest(ws) : undefined;
	for (;;) {
		divide(ws);
		const open = ws.onScreen();
		const drawn = open.reduce((sum, win) => sum + draws(win), 0);
		if (drawn <= screen) return;
		const excess = drawn - screen * MARGIN;
		const yielding = open
			.filter(
				(win) => win.fixed == null && !win.collapsed && !win.locked && win.id !== ws.data.focus && win.id !== kept,
			)
			.filter((win) => draws(win) > 2 * COLLAPSED_BUDGET)
			.sort((a, b) => a.changedAt - b.changedAt);
		if (!yielding.length) return;
		let freed = 0;
		for (const win of yielding) {
			if (freed >= excess) break;
			freed += draws(win) - COLLAPSED_BUDGET;
			win.collapsed = true;
		}
	}
}

/**
 * How far below the screen a stand-down for the floors goes: room for the next
 * few windows to open before another one has to stand down. Each stand-down
 * rewrites a window near the front of the paint order, where the oldest
 * windows are, so they are better done a few at a time than one every step:
 * on the marathon at 16k, standing down to exactly the screen kept 52.0% of
 * each screen for the cache, to 80% of it 56.9%, against 57.6% before.
 */
const MARGIN = 0.8;

/**
 * A cut window's budget, down to the power of two below it.
 *
 * A share moves whenever any window's does — one opens, one grows a line —
 * and a cut window drawn at a new share rewrites text the model was already
 * shown, though nothing in the window changed: on a Haiku marathon through
 * OpenRouter, a 17,000-token terminal re-cut on every step as the chat and the
 * journal grew wrote 72% of each screen to the cache and read 4% of it back.
 * On a power of two the cut moves only when the share has halved or doubled.
 */
function snap(tokens: number): number {
	if (tokens <= MIN_WINDOW_BUDGET) return tokens;
	return Math.max(MIN_WINDOW_BUDGET, 2 ** Math.floor(Math.log2(tokens)));
}

/** What a window will draw at its budget: no more than its content, nothing past its title when stood down. */
function draws(win: WindowState): number {
	return win.collapsed ? COLLAPSED_BUDGET : Math.min(win.budget, demand(win) - HEADROOM);
}

function divide(ws: Workspace): void {
	const visible = ws.onScreen();
	const fixed = visible.filter((win) => win.fixed != null);
	const dynamic = visible.filter((win) => win.fixed == null);
	// The screen budget is every window's real ceiling: none can render more
	// than the whole context window holds.
	const screen = room(ws);

	for (const win of fixed) win.budget = clampBudget(win.fixed ?? MIN_WINDOW_BUDGET, screen);
	const spent = fixed.reduce((sum, win) => sum + win.budget, 0);
	let pool = Math.max(0, screen - spent);

	// Water-filling: hand out the pool in proportion to weight, but never more
	// than a window can actually use — a three-line chat does not need an
	// editor's worth of tokens, and the surplus should fill the editor. Cap at
	// demand, return the overflow, repeat until nobody wants more.
	// Demand, with a ceiling for the windows that grow on their own. Water-filling
	// caps a share at what a window can use, so a window whose content grows every
	// step asks for more every step and — on a screen with room to spare — gets
	// it, forever.
	const want = new Map(
		dynamic.map((win) => {
			const ceiling = maxContentOf(win);
			const asked = Math.max(MIN_WINDOW_BUDGET, demand(win));
			return [win.id, ceiling > 0 ? Math.min(asked, ceiling) : asked];
		}),
	);
	const budget = new Map(dynamic.map((win) => [win.id, 0]));
	let active = [...dynamic];
	while (pool > 1 && active.length) {
		const totalWeight = active.reduce((sum, win) => sum + Math.max(1, win.weight), 0);
		let handedOut = 0;
		const next: WindowState[] = [];
		for (const win of active) {
			const share = (pool * Math.max(1, win.weight)) / totalWeight;
			const current = budget.get(win.id) ?? 0;
			const ceiling = want.get(win.id) ?? MIN_WINDOW_BUDGET;
			const take = Math.min(share, ceiling - current);
			budget.set(win.id, current + take);
			handedOut += take;
			if (current + take < ceiling - 1) next.push(win);
		}
		pool -= handedOut;
		// No progress (everyone capped) — stop rather than spin.
		if (handedOut < 1) break;
		active = next;
	}
	// Collapse rather than starve — and decided on the *share*, before the floor.
	//
	// Water-filling alone has one move when the screen cannot hold everything:
	// make everyone smaller. Past a point that is the wrong move — six files at
	// a sixth of a budget each is six slivers, none of them readable, at the
	// same price as three whole ones. The floor that guarantees every window
	// something was papering over this: it kept handing out 300 tokens to
	// windows that needed 3000, which is not "something", it is a tease.
	//
	// So a window whose share cannot reach the minimum its app calls useful
	// stands down to one line, and what it frees is shared out again. Least
	// recently changed first, so the window being worked on is the last to go:
	// the same locality the paint order runs on.
	// Standing down is *sticky*, and that is a cache decision rather than a
	// display one. Decided afresh every render, a window that stood down under
	// pressure springs back open the moment a neighbour closes — rewriting text
	// the model has already been shown, in a window it never touched. Reuse is
	// prefix-only, so everything painted behind it pays for that. A collapsed
	// window comes back when the *agent* returns to it and not before: a window
	// that changed is the hot one, sorted to the end of the paint order, where
	// rewriting it costs nothing behind it.
	//
	// This is the terminal's sticky folding lifted a level. The terminal needed
	// it because it was the one big window; every window needs it once every file
	// and every command is one.
	const share = (win: WindowState) => budget.get(win.id) ?? 0;
	let spare = 0;
	for (const win of dynamic) {
		if (!win.collapsed) continue;
		spare += Math.max(0, share(win) - COLLAPSED_BUDGET);
		budget.set(win.id, COLLAPSED_BUDGET);
	}
	// Only a *starved* window stands down. A window that got everything it
	// asked for is not starved however small that was: a two-line file needs
	// forty tokens, and collapsing it because forty is under some minimum would
	// hide a file that was rendering perfectly well. The bar to clear is
	// whichever is smaller — what it wants, or what its app calls useful.
	const floorFor = (win: WindowState) => Math.min(minContentOf(win), want.get(win.id) ?? 0);
	// Never the focused window. It is the one the agent just asked for by name,
	// and standing it down is how "`focus w6` to bring it back" became a lie —
	// focusing cleared the flag and the very same allocation set it again. If
	// the screen cannot fit it even with everything else stood down, it renders
	// starved rather than hidden: a sliver of what was asked for beats a line
	// about what was not.
	const candidates = dynamic
		.filter((win) => win.id !== ws.data.focus && minContentOf(win) > 0 && share(win) < floorFor(win))
		.sort((a, b) => a.changedAt - b.changedAt);
	for (const win of candidates) {
		if (share(win) + spare >= floorFor(win)) {
			// It fits once the freed budget is counted, so nothing more stands down.
			break;
		}
		win.collapsed = true;
		spare += Math.max(0, share(win) - COLLAPSED_BUDGET);
		budget.set(win.id, COLLAPSED_BUDGET);
	}
	// What standing down freed goes to the windows still short of what they can
	// use, by weight, none past its want. Shared among every survivor, it gave
	// windows already whole more than they could draw while the one that was cut
	// stayed cut.
	let hungry = dynamic.filter((win) => !win.collapsed && share(win) < (want.get(win.id) ?? 0) - 1);
	while (spare > 1 && hungry.length) {
		const totalW = hungry.reduce((sum, win) => sum + Math.max(1, win.weight), 0);
		let handed = 0;
		for (const win of hungry) {
			const take = Math.min((spare * Math.max(1, win.weight)) / totalW, (want.get(win.id) ?? 0) - share(win));
			budget.set(win.id, share(win) + take);
			handed += take;
		}
		spare -= handed;
		if (handed < 1) break;
		hungry = hungry.filter((win) => share(win) < (want.get(win.id) ?? 0) - 1);
	}
	// Every cut window snaps (`snap`) but the one in focus, the window being
	// worked on: it changes anyway, and it is where the next step looks. What the
	// snapping leaves over makes cut windows whole, the nearest to whole first,
	// because a whole window draws the same at any budget from then on; what is
	// left after that stays unspent. Replayed over every corpus, the screen's
	// cost under Anthropic's cache fell 9–22% and under DeepSeek's 8–19%, and the
	// needs shown held or rose.
	const isCut = (win: WindowState) => !win.collapsed && share(win) < (want.get(win.id) ?? 0) - 1;
	let left = 0;
	for (const win of dynamic) {
		if (!isCut(win) || win.id === ws.data.focus) continue;
		const snapped = snap(share(win));
		left += share(win) - snapped;
		budget.set(win.id, snapped);
	}
	const short = dynamic
		.filter(isCut)
		.map((win) => ({ win, deficit: (want.get(win.id) ?? 0) - share(win) }))
		.sort((a, b) => a.deficit - b.deficit);
	for (const { win, deficit } of short) {
		if (deficit > left) break;
		budget.set(win.id, want.get(win.id) ?? 0);
		left -= deficit;
	}
	for (const win of dynamic) {
		win.budget = win.collapsed ? COLLAPSED_BUDGET : clampBudget(budget.get(win.id) ?? MIN_WINDOW_BUDGET, screen);
	}

	// Off-screen windows keep a nominal budget so their title bars read sanely
	// if inspected directly; they render nothing until visible.
	for (const win of ws.data.windows) {
		if (!visible.includes(win)) win.budget = clampBudget(win.weight);
	}
}
