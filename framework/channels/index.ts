/** channels — a *kind* of app: somebody else's chat service, projected into windows.
 *
 * The premise is the harness's own, applied to something the harness does not
 * own. A window here is not a log of what the agent fetched; it is a **view of a
 * channel**, re-derived from the service whenever it is touched. Reading a
 * channel twice does not produce two windows, and a message posted by anyone —
 * the agent, or a person, while the agent was doing something else — appears
 * because the window is redrawn from the service, not because something was
 * appended to it.
 *
 * That is the whole reason this is an app and not four shell commands. `sh slack
 * ...` would work, and its output would land in a terminal window that is a
 * *transcript* of one fetch: stale the moment it is written, duplicated by the
 * next fetch, and costing tokens for both copies. The projection costs one
 * window per channel, forever.
 *
 * ## The service is not in the workspace
 *
 * Channels, messages and user names are *cached* in window state and are always
 * a snapshot. Nothing here is a record: the record is the service's. So a stale
 * window is a correctness question, not a memory question, and the answer is
 * `refresh` rather than a bigger buffer.
 *
 * ## One of these per service, not one with a switch
 *
 * `channelsApp(backend)` builds an app; `slack` is what you get when you hand it
 * the Slack adapter, and a future `discord` is the same call with a different
 * one. They share every line below and differ only in the questions the adapter
 * knows how to ask. Two services at once is two apps, and `--apps` — which
 * already decides what a session can do — is what says so.
 */

import {
	type ActCtx,
	type AppDef,
	appState,
	type Ctx,
	empty,
	hasFeature,
	lineCost,
	NO_ROOM,
	noSuch,
	replaceBuffer,
	result,
	type Schema,
	type Settings,
	sliceUnder,
	stateString,
	Type,
	takeWithin,
	type Verb,
	verb,
	type WindowState,
} from "@bottega/core/app.ts";
import type { Backend, Channel, Message } from "./backend.ts";

/** How much of a channel one window asks for. An app-level policy, not a service's. */
const PAGE = 50;

/**
 * How much of one pinned message a window draws, past which a pointer to
 * `find` stands in: a quarter of the screen, so a long brief is whole on a
 * large one, and never less than this.
 */
const PIN_TOKENS = 600;

/** How much of a pinned message the workspace file keeps. */
const PIN_KEPT = 200_000;

/**
 * How far back `find` reaches.
 *
 * It is a filter over history rather than a search API, because the two services
 * this has to serve disagree about whether one exists: the local conversation is
 * a file and can be read whole, Slack's `search.messages` needs a user token
 * this app does not ask for. So `find` reaches as far as history does and says
 * so, which is honest and is already more than the window can show.
 */
const REACH = 500;

/** A window is one of three things, and it says which in its own state. */
type Kind = "list" | "channel" | "thread";

/** What a window of this app keeps. Every field is optional: an older session may lack any of them. */
export type State = {
	kind?: Kind;
	/** The service's id of the channel a channel or thread window shows. */
	channel?: string;
	/** The channel's name, kept from `open` so the title survives a directory that has not been fetched. */
	name?: string;
	/** The `ts` heading a thread window. */
	root?: string;
	/** The `ts` behind each `[n]` on screen, in order. */
	ids?: string[];
	/** Under `stable-handles`: each message on the page with the handle it was first shown with, and the last one given. */
	handles?: [string, number][];
	last?: number;
	/** Whether the window starts in the middle of the channel. */
	more?: boolean;
	/**
	 * What is pinned in the channel: each message as the lines the window draws
	 * for it, and where those start in the buffer (-1 when it is older than the
	 * page). See `pinned`.
	 */
	pins?: { ts: string; at: number; count?: number; lines?: string[]; yields?: boolean }[];
	/** On the home window: the directory, the user map, and whom the service declined to name. */
	channels?: Channel[];
	users?: Record<string, string>;
	unnamed?: string[];
};

/**
 * Which of the three windows this is. A solo service has no list, so a window
 * of its that never said — one from before windows said — is the conversation.
 */
function kindOf<K extends Schema | undefined>(backend: Backend<K>, win: WindowState): Kind {
	const kind = stateString(win, "kind", backend.solo ? "channel" : "list");
	return kind === "channel" || kind === "thread" ? kind : "list";
}

/* ── the service ──────────────────────────────────────────────────────────── */

/**
 * The app's front door: the channel list, or in a solo service the one
 * conversation, which then carries everything a list window would have.
 *
 * It holds everything shared between windows — the channel directory, the user
 * map — because that state belongs to the *connection* and not to any one
 * channel. `primary` is what tells core this is the window a verb addresses
 * when three channels are also open.
 */
function home<K extends Schema | undefined>(ctx: ActCtx<Settings<K>>): Promise<WindowState> {
	return ctx.windowFor((win) => win.primary === true, "");
}

function directory(home: WindowState): Channel[] {
	return appState<Channel[]>(home, "channels", () => [], Array.isArray);
}

function names(home: WindowState): Record<string, string> {
	return appState<Record<string, string>>(
		home,
		"users",
		() => ({}),
		(value) => typeof value === "object" && value !== null && !Array.isArray(value),
	);
}

/** Refresh the channel directory from the service. */
async function fetchChannels<K extends Schema | undefined>(
	backend: Backend<K>,
	ctx: Ctx<Settings<K>>,
	home: WindowState,
): Promise<Channel[]> {
	const channels = await backend.channels(ctx);
	home.state.channels = channels;
	return channels;
}

/**
 * The channel the agent named.
 *
 * `#eng`, `eng` and `C0123ABCD` all work: a person types the first, a CLI prints
 * the third, and refusing either would make the agent guess which spelling this
 * app wanted. The directory is fetched once if it has never been.
 */
async function find<K extends Schema | undefined>(
	backend: Backend<K>,
	ctx: Ctx<Settings<K>>,
	home: WindowState,
	named: string,
): Promise<Channel> {
	const wanted = named.replace(/^#/, "").trim();
	let known = directory(home);
	const match = () => known.find((ch) => ch.name === wanted || ch.id === wanted);
	let found = match();
	if (!found && !known.length) {
		known = await fetchChannels(backend, ctx, home);
		// Fetched for the app's own sake, but the window showing it is on the
		// screen: leaving it saying "(no channels)" when the directory is loaded
		// would be the app knowing something the agent cannot see.
		renderList(backend, ctx, home);
		found = match();
	}
	if (found) return found;
	// An id the directory does not list is still worth trying: a DM, or a channel
	// outside the token's scopes to enumerate but not to read.
	if (/^[A-Z][A-Z0-9]{6,}$/.test(wanted)) return { id: wanted, name: wanted };
	throw noSuch(
		"channel",
		named,
		known.map((ch) => `#${ch.name}`),
	);
}

/**
 * Fill in the names a service left as ids, and the mentions inside the text.
 *
 * One fetch of the whole user list, kept on the home window, rather than one
 * lookup per unfamiliar id: a busy channel is thirty ids, and thirty round trips
 * to render one window would make the projection cost more than the transcript
 * it replaces.
 */
async function resolveNames<K extends Schema | undefined>(
	backend: Backend<K>,
	ctx: Ctx<Settings<K>>,
	home: WindowState,
	messages: Message[],
): Promise<void> {
	if (!backend.users) return;
	const known = names(home);
	// Whom the service has already declined to name: a deactivated account, a bot
	// outside the directory. Without this the fetch is retried on every render of
	// every window that message appears in, forever, and never succeeds.
	const missing = appState<string[]>(home, "unnamed", () => [], Array.isArray);
	const wanted = [...new Set(messages.map((m) => m.who))].filter((who) => !known[who] && !missing.includes(who));
	if (!wanted.length) return;
	try {
		Object.assign(known, await backend.users(ctx));
	} catch {
		// A token without `users:read` can still read channels, and a window full
		// of user ids is worth more than an error where the messages should be.
	}
	for (const who of wanted) if (!known[who]) missing.push(who);
}

/* ── rendering ────────────────────────────────────────────────────────────── */

/**
 * How a verb is spelled in a hint, for the model that reads the window.
 *
 * An installable app is reached through the text tool — `app(slack, "open
 * #eng")` — so its hints show the line to type, argument and all. A standard
 * app's verbs are named tools, and a tool is called by name with its parameters
 * filled in from the schema, so its hint is the name alone.
 */
function hint<K extends Schema | undefined>(backend: Backend<K>, verb: string, args = ""): string {
	if (backend.installable) return `app(${backend.name}, "${args ? `${verb} ${args}` : verb}")`;
	return `${backend.name}_${verb}`;
}

/**
 * The channel list, with the ones already on screen marked.
 *
 * The mark is the point. A directory of two hundred names is a phone book; what
 * makes it a *window* is that it says which of them this workspace is currently
 * paying to show, so the agent can see its own footprint and close what it is
 * done with without hunting through window ids.
 */
function renderList<K extends Schema | undefined>(backend: Backend<K>, ctx: Ctx<Settings<K>>, home: WindowState): void {
	// Nothing to list, and the window it would overwrite is the conversation.
	if (backend.solo) return;
	const channels = directory(home);
	// No title: the app's name is already the service's, and a bar reading
	// `w1 slack · slack` says it twice.
	home.title = "";
	if (!channels.length) {
		replaceBuffer(home, empty("no channels", `${hint(backend, "list")} to fetch them`));
		return;
	}
	const open = openChannels(backend, ctx);
	replaceBuffer(
		home,
		channels
			.map((ch) => {
				const where = open.get(ch.id);
				// The topic belongs to the channel and the window id belongs to this
				// screen, so the name reads first, then what it is for, then where it
				// already is — and a channel that is not open ends after its topic.
				//
				// `not joined` is the exception worth interrupting that order for: it
				// is not a property of the channel but of what this token may do with
				// it, and an agent that reads it here does not spend a call finding out.
				const shut = ch.member === false ? " · not joined" : "";
				return `#${ch.name}${ch.topic ? ` — ${ch.topic}` : ""}${shut}${where ? ` → ${where}` : ""}`;
			})
			.join("\n"),
	);
}

/** `#eng → w7` for every channel this workspace is already showing. */
function openChannels<K extends Schema | undefined>(backend: Backend<K>, ctx: Ctx<Settings<K>>): Map<string, string> {
	const open = new Map<string, string>();
	for (const win of ctx.ws.windows) {
		if (win.app === backend.name && kindOf(backend, win) === "channel") open.set(stateString(win, "channel"), win.id);
	}
	return open;
}

function clock(at?: number): string {
	if (!at) return "";
	const when = new Date(at * 1000);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${pad(when.getHours())}:${pad(when.getMinutes())}`;
}

function day(at?: number): string {
	if (!at) return "";
	return new Date(at * 1000).toISOString().slice(0, 10);
}

/**
 * A channel, as lines.
 *
 * `[n]` is the handle a reply needs, and it is a *position in this window*
 * rather than the service's own id — which is a 17-character float that the
 * agent would have to copy exactly, once per message, at a cost of about a
 * hundred tokens a screen. The window keeps the mapping; the agent counts.
 * Under `stable-handles` the number is the one the window gave the message
 * when it first showed it (`handlesFor`).
 */
function render(
	win: WindowState,
	messages: Message[],
	who: Record<string, string>,
	stable: boolean,
	more = false,
	pins: Message[] = [],
): void {
	win.state.ids = messages.map((m) => m.ts);
	const handles = handlesFor(win, messages, stable);
	if (!messages.length) {
		replaceBuffer(win, empty("nothing said here yet"));
		return;
	}
	const mention = (text: string) => text.replace(/<@([^>|]+)(?:\|[^>]*)?>/g, (_, id: string) => `@${who[id] ?? id}`);
	const said = (message: Message) =>
		`${clock(message.at)} ${who[message.who] ?? message.who}: ${mention(message.text)}`;
	const starts = new Map<string, number>();
	const lines: string[] = [];
	let date = "";
	messages.forEach((message, index) => {
		const on = day(message.at);
		if (on && on !== date) {
			date = on;
			lines.push(`── ${on} ──`);
		}
		const thread = message.replies ? ` (${message.replies} ${message.replies === 1 ? "reply" : "replies"})` : "";
		starts.set(message.ts, lines.join("\n").split("\n").length - (lines.length ? 0 : 1));
		lines.push(`[${handles[index]}] ${said(message)}${thread}`);
	});
	// A copy of each pinned message in the workspace file, bounded: past this it
	// could never be drawn anyway.
	// A pin on this page is drawn from the buffer it is already in. Only one older
	// than the page is copied into the workspace file, bounded: past this it
	// could never be drawn anyway.
	win.state.pins = pins.map((m) => {
		const at = starts.get(m.ts);
		const lines = said({ ...m, text: m.text.slice(0, PIN_KEPT) }).split("\n");
		const yields = m.yields ? { yields: true } : {};
		return at === undefined ? { ts: m.ts, at: -1, lines, ...yields } : { ts: m.ts, at, count: lines.length, ...yields };
	});
	// Not a line in the buffer. It was, and the buffer's first line is the first
	// thing a tight budget drops — so the one notice whose whole job is to say
	// "there is more behind this" was reliably the part that fell off. It is
	// chrome: fixed under the title bar, outside the scroll region.
	win.state.more = more;
	replaceBuffer(win, lines.join("\n"));
}

/**
 * Each message's handle: its place on the page, or under `stable-handles` the
 * number the window gave it when it first showed it, kept while it is on the
 * page. Counted from the top, a full page that takes one message more moves
 * every handle by one, so every line differs from the one shown before, and a
 * change that carries the lines not shown before carries the whole
 * conversation again: on screen-compaction's DeepSeek week at 256k, 577 of
 * the 1,233 estimated tokens a step's change carried.
 */
function handlesFor(win: WindowState, messages: Message[], stable: boolean): number[] {
	if (!stable) {
		delete win.state.handles;
		delete win.state.last;
		return messages.map((_, index) => index + 1);
	}
	const given = new Map(appState<[string, number][]>(win, "handles", () => [], Array.isArray));
	let last = appState<number>(win, "last", () => 0, Number.isInteger);
	const handles = messages.map((m) => {
		const handle = given.get(m.ts);
		if (handle !== undefined) return handle;
		last += 1;
		return last;
	});
	win.state.handles = messages.map((m, index) => [m.ts, handles[index] as number]);
	win.state.last = last;
	return handles;
}

/** Whether this workspace numbers a message once (`stable-handles`). */
function stableHandles(ctx: Ctx): boolean {
	return hasFeature(ctx.ws.data.config.features, "stable-handles");
}

/**
 * Something was said in a solo service's one conversation by someone other than
 * the agent — the person, through whatever front end — and the window has to
 * show it before the agent's next look.
 *
 * The one door for that, so the app holding the conversation does not draw its
 * own window: the line the person typed and the line the agent fetched are
 * rendered by the same code and look identical. Synchronous, because the
 * service whose conversation this is lives in this process and has the history
 * to hand. Nothing to draw on is not an error: the history has it, and the
 * window will show it when one is opened.
 */
export function redraw<K extends Schema | undefined>(
	backend: Backend<K>,
	ctx: Ctx<Settings<K>>,
	history: Message[],
	pins: Message[] = [],
): void {
	const win = ctx.ws.windows.find((w) => w.app === backend.name && w.primary === true);
	if (!win) return;
	// A session from before this format titled the window with the channel's
	// name; a solo service's one window is named by its app alone.
	win.title = "";
	const shown = history.slice(-PAGE);
	render(win, shown, names(win), stableHandles(ctx), history.length > shown.length, pins);
	win.scroll = 0;
}

/* ── the windows a verb acts on ───────────────────────────────────────────── */

async function channelWindow<K extends Schema | undefined>(
	backend: Backend<K>,
	ctx: ActCtx<Settings<K>>,
	channel: Channel,
): Promise<WindowState> {
	// One conversation, one window, and it is the one that was already there.
	if (backend.solo) {
		const win = await home(ctx);
		win.state.kind = "channel";
		win.state.channel = channel.id;
		// A session from before this format titled the window with the channel's
		// name; a solo service's one window is named by its app alone.
		win.title = "";
		return win;
	}
	const win = await ctx.windowFor(
		(win) => kindOf(backend, win) === "channel" && stateString(win, "channel") === channel.id,
		`#${channel.name}`,
	);
	win.state.channel = channel.id;
	return win;
}

async function threadWindow<K extends Schema | undefined>(
	backend: Backend<K>,
	ctx: ActCtx<Settings<K>>,
	channel: Channel,
	ts: string,
): Promise<WindowState> {
	const found = ctx.ws.windows.find(
		(win) =>
			win.app === backend.name &&
			kindOf(backend, win) === "thread" &&
			stateString(win, "channel") === channel.id &&
			stateString(win, "root") === ts,
	);
	if (found) return found;
	const win = await ctx.open(`#${channel.name}`);
	win.state.kind = "thread";
	win.state.channel = channel.id;
	win.state.root = ts;
	win.title = `#${channel.name} thread`;
	return win;
}

/**
 * Read a channel, or a thread inside one. Touches no window.
 *
 * Separate from the rendering so that a refused read leaves nothing behind. It
 * was the other way round — open the window, then fill it — and a channel the
 * token could not read left an empty window titled with it, saying "(not read
 * yet)" forever: a window the agent pays for every turn, standing for something
 * it will never be shown. A window is a consequence of a *successful* act.
 */
async function fetchMessages<K extends Schema | undefined>(
	backend: Backend<K>,
	ctx: Ctx<Settings<K>>,
	home: WindowState,
	channel: string,
	root?: string,
	limit = PAGE,
): Promise<Message[] & { more?: boolean }> {
	if (root && !backend.replies) throw new Error(`${backend.name} has no threads`);
	// One over the page, so "is there more behind this" is answered rather than
	// guessed. A window that starts in the middle without saying so is
	// indistinguishable, from the agent's side, from a conversation that started
	// there — and it will answer as if the earlier half does not exist.
	const raw = root
		? await (backend.replies as NonNullable<Backend<K>["replies"]>)(ctx, channel, root, limit + 1)
		: await backend.history(ctx, channel, limit + 1);
	const messages = raw.length > limit ? raw.slice(raw.length - limit) : raw;
	await resolveNames(backend, ctx, home, messages);
	return Object.assign(messages, { more: raw.length > limit });
}

/** How many older messages the fetch had to leave behind, as a flag. */
function moreBehind(messages: Message[]): boolean {
	return (messages as Message[] & { more?: boolean }).more === true;
}

/** What is pinned in a channel. Extra: a token that may not read pins still reads the channel. */
async function pinsOf<K extends Schema | undefined>(
	backend: Backend<K>,
	ctx: Ctx<Settings<K>>,
	channel: string,
): Promise<Message[]> {
	return backend.pins ? backend.pins(ctx, channel).catch(() => []) : [];
}

/** Re-read one channel or thread window that is already open. */
async function project<K extends Schema | undefined>(
	backend: Backend<K>,
	ctx: Ctx<Settings<K>>,
	home: WindowState,
	win: WindowState,
): Promise<number> {
	const root = stateString(win, "root");
	const messages = await fetchMessages(backend, ctx, home, stateString(win, "channel"), root || undefined);
	// A thread's pins are its channel's, drawn in the channel's window.
	const pins = root ? [] : await pinsOf(backend, ctx, stateString(win, "channel"));
	render(win, messages, names(home), stableHandles(ctx), moreBehind(messages), pins);
	win.scroll = 0;
	return messages.length;
}

/**
 * The window already showing a channel — for the verbs that address a message by
 * its position in one. `[3]` means nothing without a screen to count on, so
 * these do not open a window on the way past: they say to open it.
 */
function shown<K extends Schema | undefined>(
	backend: Backend<K>,
	ctx: Ctx<Settings<K>>,
	channel: Channel,
): WindowState {
	if (backend.solo) {
		const only = ctx.ws.windows.find((w) => w.app === backend.name && w.primary === true);
		if (only) return only;
	}
	const win = ctx.ws.windows.find(
		(w) => w.app === backend.name && kindOf(backend, w) === "channel" && stateString(w, "channel") === channel.id,
	);
	if (!win) {
		throw new Error(
			`#${channel.name} is not open — ${hint(backend, "open", `#${channel.name}`)} first, then point at a message`,
		);
	}
	return win;
}

/** The `ts` behind a `[n]` the agent pointed at. */
function messageAt(win: WindowState, n: number): string {
	const handles = win.state.handles as [string, number][] | undefined;
	if (handles) {
		const hit = handles.find(([, handle]) => handle === n);
		if (hit) return hit[0];
		const shown = handles.length ? `[${handles[0]?.[1]}]..[${handles.at(-1)?.[1]}]` : "nothing";
		throw new Error(`no message [${n}] in ${win.id} — it shows ${shown}`);
	}
	const ids = appState<string[]>(win, "ids", () => [], Array.isArray);
	if (!Number.isInteger(n) || n < 1 || n > ids.length) {
		throw new Error(`no message [${n}] in ${win.id} — it shows [1]..[${ids.length}]`);
	}
	return ids[n - 1] as string;
}

/* ── the app ──────────────────────────────────────────────────────────────── */

const channelParam = Type.String({ description: "The channel: '#eng', 'eng', or the service's id for it." });
const handleParam = Type.Number({ description: "A message by its handle on screen: 2 for the line marked [2]." });

/**
 * What the app can do, which depends on whether it has channels.
 *
 * A solo service has nothing to name, so nothing of its takes a channel — and
 * that matters more than it looks: speaking to the person is the most frequent
 * thing the agent does all session, and making it name a channel it has no
 * choice about would be a tax on every turn plus a new way to fail.
 */
function verbsFor<K extends Schema | undefined>(backend: Backend<K>): Verb<any, State, Settings<K>>[] {
	type Act = ActCtx<Settings<K>, State>;

	/** Say it in a channel — the one named, or a solo service's only one. */
	const post = async (named: string | undefined, text: string, ctx: Act): Promise<string> => {
		const at = await home(ctx);
		const channel = await target(backend, ctx, at, named);
		const message = textArg(text, "say");
		await backend.post(ctx, channel.id, message);
		// Read it back rather than appending it. What the service accepted is
		// the truth — it may have rewritten the text, and it certainly assigned
		// the id a reply will need.
		const win = await channelWindow(backend, ctx, channel);
		await project(backend, ctx, at, win);
		ctx.focus(win);
		const where = backend.solo ? "sent" : `sent to #${channel.name}`;
		return `${where} (${message.length} chars) — ${win.id}`;
	};

	/** Search a channel's history, into a window of its own. */
	const search = async (named: string | undefined, text: string, ctx: Act): Promise<string> => {
		const at = await home(ctx);
		const channel = await target(backend, ctx, at, named);
		const query = textArg(text, "look for").trim();
		const wanted = query.toLowerCase();
		const deep = await fetchMessages(backend, ctx, at, channel.id, undefined, REACH);
		const hits = deep.filter((message) => message.text.toLowerCase().includes(wanted));
		const label = backend.solo ? `${backend.name} "${query}"` : `#${channel.name} "${query}"`;
		// A window of its own, so the conversation stays where it was.
		// Filtering it in place would hide the last thing anyone said, which is
		// usually the part being answered.
		const win = await result(ctx, backend.name, label, `find:${channel.id}:${wanted}`);
		render(win, hits, names(at), stableHandles(ctx));
		if (!hits.length) replaceBuffer(win, `(nothing in the last ${deep.length} messages matches ${label})`);
		win.scroll = 0;
		ctx.focus(win);
		return `${hits.length} of the last ${deep.length} message(s) match ${label} — in ${win.id}`;
	};

	const refresh = async (ctx: Act): Promise<string> => {
		const at = await home(ctx);
		// Not a search's window: it answers one question, and asking it again is
		// what refreshes it. Re-read here, it became a copy of the conversation.
		const open = ctx.ws.windows.filter(
			(win) => win.app === backend.name && kindOf(backend, win) !== "list" && win.result === undefined,
		);
		let total = 0;
		for (const win of open) total += await project(backend, ctx, at, win);
		if (directory(at).length) {
			await fetchChannels(backend, ctx, at);
			renderList(backend, ctx, at);
		}
		return open.length
			? `re-read ${open.length} window(s), ${total} message(s)`
			: `nothing open to re-read — ${hint(backend, "open", "#channel")}`;
	};

	if (backend.solo) {
		return [
			verb({
				name: "post",
				description: "Say it to them; this is the only thing they ever see. The conversation window shows it.",
				params: Type.Object({ text: Type.String({ description: "What to say." }) }),
				run: ({ text }, ctx: Act) => post(undefined, text, ctx),
			}),
			verb({
				name: "find",
				description: "Search the conversation. The matches open in a window of their own.",
				params: Type.Object({ query: Type.String({ description: "Text to look for, case-insensitively." }) }),
				navigation: true,
				run: ({ query }, ctx: Act) => search(undefined, query, ctx),
			}),
			verb({
				name: "refresh",
				description: "Re-read the conversation.",
				navigation: true,
				run: (_args, ctx: Act) => refresh(ctx),
			}),
		];
	}
	return [
		verb({
			name: "list",
			description: "Fetch the channel list, or refresh it. The list window shows it.",
			navigation: true,
			async run(_args, ctx: Act) {
				const at = await home(ctx);
				const channels = await fetchChannels(backend, ctx, at);
				renderList(backend, ctx, at);
				ctx.focus(at);
				return `${channels.length} channel(s) in ${at.id}`;
			},
		}),
		verb({
			name: "open",
			description: "Show a channel's recent messages in a window of its own.",
			params: Type.Object({ channel: channelParam }),
			navigation: true,
			async run({ channel: named }, ctx: Act) {
				const at = await home(ctx);
				const channel = await find(backend, ctx, at, named);
				// Read first. Nothing is opened for a channel that refuses to be read.
				const messages = await fetchMessages(backend, ctx, at, channel.id);
				const win = await channelWindow(backend, ctx, channel);
				render(
					win,
					messages,
					names(at),
					stableHandles(ctx),
					moreBehind(messages),
					await pinsOf(backend, ctx, channel.id),
				);
				win.scroll = 0;
				renderList(backend, ctx, at);
				ctx.focus(win);
				return `#${channel.name}: ${messages.length} message(s) in ${win.id}`;
			},
		}),
		verb({
			name: "join",
			description: "Become able to read and post in a channel the list marks `not joined`.",
			params: Type.Object({ channel: channelParam }),
			async run({ channel: named }, ctx: Act) {
				const at = await home(ctx);
				const channel = await find(backend, ctx, at, named);
				if (!backend.join) throw new Error(`${backend.name} has no way to join a channel by itself`);
				await backend.join(ctx, channel.id);
				// The directory holds `member`, and it just changed.
				await fetchChannels(backend, ctx, at);
				renderList(backend, ctx, at);
				return `joined #${channel.name} — ${hint(backend, "open", `#${channel.name}`)} to read it`;
			},
		}),
		verb({
			name: "post",
			description: "Say something in a channel. Its window shows the message as the service kept it.",
			params: Type.Object({ channel: channelParam, text: Type.String({ description: "What to say." }) }),
			run: ({ channel, text }, ctx: Act) => post(channel, text, ctx),
		}),
		verb({
			name: "find",
			description: "Search a channel's history. The matches open in a window of their own.",
			params: Type.Object({
				channel: channelParam,
				query: Type.String({ description: "Text to look for, case-insensitively." }),
			}),
			navigation: true,
			run: ({ channel, query }, ctx: Act) => search(channel, query, ctx),
		}),
		verb({
			name: "thread",
			description: "Open the thread hanging off a message, in a window of its own. The channel has to be open.",
			params: Type.Object({ channel: channelParam, n: handleParam }),
			navigation: true,
			async run({ channel: named, n }, ctx: Act) {
				const at = await home(ctx);
				const channel = await find(backend, ctx, at, named);
				const ts = messageAt(shown(backend, ctx, channel), n);
				const messages = await fetchMessages(backend, ctx, at, channel.id, ts);
				const win = await threadWindow(backend, ctx, channel, ts);
				render(win, messages, names(at), stableHandles(ctx), moreBehind(messages));
				win.scroll = 0;
				ctx.focus(win);
				return `#${channel.name} thread: ${messages.length} message(s) in ${win.id}`;
			},
		}),
		verb({
			name: "reply",
			description: "Say something in the thread under a message. The thread window shows it.",
			params: Type.Object({
				channel: channelParam,
				n: handleParam,
				text: Type.String({ description: "What to say." }),
			}),
			async run({ channel: named, n, text }, ctx: Act) {
				const at = await home(ctx);
				const channel = await find(backend, ctx, at, named);
				const message = textArg(text, "say");
				const ts = messageAt(shown(backend, ctx, channel), n);
				await backend.post(ctx, channel.id, message, ts);
				const win = await threadWindow(backend, ctx, channel, ts);
				const count = await project(backend, ctx, at, win);
				// The channel changed too: the message this hangs off now carries one
				// more reply, and its window is still showing the count from before.
				// A projection that refreshes only what the verb was aimed at leaves a
				// number on screen that is quietly wrong, which is worse than stale —
				// nothing about it looks stale.
				await project(backend, ctx, at, shown(backend, ctx, channel));
				ctx.focus(win);
				return `replied in #${channel.name} [${n}] — ${count} message(s) in ${win.id}`;
			},
		}),
		verb({
			name: "refresh",
			description: "Re-read every channel and thread window that is open, and the list.",
			navigation: true,
			run: (_args, ctx: Act) => refresh(ctx),
		}),
	];
}

/** The channel a verb acts on: the one named, or a solo service's only one. */
async function target<K extends Schema | undefined>(
	backend: Backend<K>,
	ctx: Ctx<Settings<K>>,
	home: WindowState,
	named: string | undefined,
): Promise<Channel> {
	if (backend.solo) {
		const only = (await fetchChannels(backend, ctx, home))[0];
		if (!only) throw new Error(`${backend.name} has no conversation`);
		return only;
	}
	return find(backend, ctx, home, named ?? "");
}

function textArg(text: string, what: string): string {
	if (!text.trim()) throw new Error(`nothing to ${what}`);
	return text;
}

export function channelsApp<K extends Schema | undefined = undefined>(backend: Backend<K>): AppDef<State, K> {
	const earlier = (win: WindowState<State>) =>
		win.state.more === true ? [`⋯ earlier messages before [1] — \`${hint(backend, "find", "…")}\` reaches them`] : [];
	// The service's settings are the app's: the schema goes up as declared, and
	// the check against the service goes up as one function, so a runtime with a
	// settings page has both without knowing what a backend is.
	const { config, verify } = backend;
	return {
		name: backend.name,
		label: backend.label,
		about: backend.about,
		...(backend.installable ? { installable: true } : {}),
		...(config ? { config } : {}),
		...(verify ? { verify: (candidate: Settings<K>) => verify.call(backend, candidate) } : {}),
		// The second half is about *channels*, so a service that has none does not get
		// it. It read "one window lists them, one per channel you open" above a chat
		// with exactly one conversation in it, which is the catalog describing a
		// screen the agent will never see.
		...(backend.guidance ? { guidance: backend.guidance } : {}),
		summary: backend.solo
			? backend.description
			: `${backend.description}. One window lists them, one per channel you open, each a live view rather ` +
				"than a copy of what you last fetched",
		defaults: {
			budget: backend.defaults?.budget ?? 700,
			anchor: "bottom",
			// Interactive for the same reason the conversation is: how often a channel
			// changes is a fact about whether anyone is talking, not about the app.
			volatile: "interactive",
			minContent: backend.defaults?.minContent ?? 200,
			...(backend.defaults?.locked ? { locked: true } : {}),
			...(backend.defaults?.maxContent ? { maxContent: backend.defaults.maxContent } : {}),
		},
		verbs: verbsFor(backend),

		open(arg, win) {
			const named = arg.trim();
			if (backend.solo) {
				// Both windows at once: the messages, and everything belonging to the
				// connection that a list window would otherwise have held.
				win.state.kind = "channel";
				win.primary = true;
				win.anchor = "bottom";
				win.title = "";
				replaceBuffer(win, empty("nothing said yet", `${hint(backend, "post")} to speak`));
				return;
			}
			if (!named) {
				// The home window. Anchored to the top: a channel list is read from the
				// top and does not grow at the bottom the way a conversation does.
				win.state.kind = "list";
				win.primary = true;
				win.anchor = "top";
				win.weight = 250;
				win.title = "";
				replaceBuffer(win, empty("no channels", `${hint(backend, "list")} to fetch them`));
				return;
			}
			win.state.kind = "channel";
			win.state.name = named.replace(/^#/, "");
			win.title = `#${named.replace(/^#/, "")}`;
			replaceBuffer(win, empty("not read yet"));
		},

		/**
		 * That the window starts in the middle, where it does.
		 *
		 * It has to be said, and it has to be said *here*: from the agent's side a
		 * conversation shown from its middle is indistinguishable from one that began
		 * there, and it will answer as though the earlier half does not exist.
		 */
		chrome(win) {
			return earlier(win);
		},

		/**
		 * What the people in the channel pinned — for the local conversation, the
		 * person's opening message — drawn on every step above everything else,
		 * since that is where a standing rule is said. Before the opening message
		 * was kept in sight, a rule said once first thing on the marathon day at
		 * 16k was on the screen at 19-23% of steps; kept, at all of them.
		 */
		pinned(win, ctx, room) {
			// Only the conversation's own window: a search's answer, or any other
			// window of a solo service, would draw the same pins again. A copy in each
			// cost the marathon week up to a fifth of every screen.
			if (win.result !== undefined || (backend.solo && !win.primary)) return [];
			const most = Math.min(room, Math.max(PIN_TOKENS, Math.floor(ctx.ws.data.viewport.budget / 4)));
			// A pin the conversation still shows is read where it was said; only one
			// that has scrolled out of the window, or whose window stood down, is
			// drawn here. Drawing them all here leaves the newest request a stub at
			// the end of the chat: Haiku then re-read the chat three steps running
			// before it worked, at 59% more calls a day.
			const first = win.collapsed ? Number.POSITIVE_INFINITY : sliceUnder(win, earlier(win)).above;
			const out = ((win.state as State).pins ?? []).filter((pin) => pin.at < 0 || pin.at < first);
			const drawn = out.map((pin) => {
				// From the buffer, the `[n] ` handle off its first line: the handle belongs to the page.
				const lines =
					pin.lines ??
					win.lines
						.slice(pin.at, pin.at + (pin.count ?? 1))
						.map((line, i) => (i ? line : line.replace(/^\[\d+\] /, "")));
				const shown = takeWithin(lines, most);
				const cut = shown.length < lines.length || shown.at(-1) !== lines[shown.length - 1];
				const block = [
					`pinned · ${shown[0] ?? ""}`,
					...shown.slice(1),
					...(cut ? [`  ⋯ cut — \`${hint(backend, "find", "…")}\` reaches the rest`] : []),
				];
				return { pin, block, cost: block.reduce((sum, line) => sum + lineCost(line), 0) };
			});
			// Within the room core gives: the oldest that may yield go first, and a
			// pin somebody declared does not go at all.
			let total = drawn.reduce((sum, entry) => sum + entry.cost, 0);
			const kept = drawn.filter((entry) => {
				if (total <= room || !entry.pin.yields) return true;
				total -= entry.cost;
				return false;
			});
			return kept.flatMap((entry) => entry.block);
		},

		/**
		 * No count of messages. What a conversation window is about is what was
		 * said, and how many things were said is not a fact the agent acts on: it
		 * reads the lines, and the `[n]` handles, the clip marks and the chrome
		 * already say whether there is more above or below than it can see. A
		 * total in the title bar also changed on every message, which is a title
		 * bar in front of its own content twitching for nothing.
		 */
		status(win) {
			const kind = kindOf(backend, win);
			if (kind === "list") return `${directory(win).length} channels`;
			if (kind === "thread") return "thread";
			return "";
		},

		collapsed(win) {
			const kind = kindOf(backend, win);
			const back = `\`focus ${win.id}\` to bring it back`;
			if (kind === "list") return `the channel list — ${NO_ROOM}; ${back}`;
			const what = backend.solo ? "the conversation" : win.title;
			return `${what} — ${NO_ROOM}; ${back}`;
		},
	};
}
