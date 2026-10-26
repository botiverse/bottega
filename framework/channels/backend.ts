/** The backend contract: the least a chat service has to be able to say.
 *
 * `channels` projects a service it does not own into windows, and every service
 * spells the same few questions differently. This is the seam: an adapter
 * answers each question in the shapes below, and nothing above this line knows
 * what Slack is, while nothing below it knows what a window is.
 *
 * An adapter is only ever a *translation*. It does not decide what a window
 * shows, when to refresh, or what a channel is called on screen. That way a
 * second service is a file of API calls and JSON readers, and not a second copy
 * of the app.
 */

import { type Ctx, run as coreRun, setExec as coreSetExec, type Schema, type Settings } from "@bottega/core/app.ts";

export interface Channel {
	/** The service's own id. Every other call takes this, not the name. */
	id: string;
	/** What a person calls it, without a leading `#`. */
	name: string;
	topic?: string;
	/**
	 * Whether this token can actually read it.
	 *
	 * A directory listing and a reading right are different questions, and Slack
	 * answers the first for channels it will refuse the second on. Saying so in
	 * the list is the difference between an agent that picks a channel it can
	 * open and one that discovers the refusal one call at a time.
	 */
	member?: boolean;
}

export interface Message {
	/** The service's own id for this message — and the handle a reply needs. */
	ts: string;
	/**
	 * Who said it: a display name where the service hands one over, otherwise
	 * whatever id it gave. `users()` is what turns the second into the first, and
	 * the app does that mapping because it is the app that holds the cache.
	 */
	who: string;
	text: string;
	/** Seconds since the epoch, for rendering a time. */
	at?: number;
	/** How many replies hang off this message, when it heads a thread. */
	replies?: number;
	/** The `ts` of the message this one is a reply to, when it is inside a thread. */
	thread?: string;
	/**
	 * Of a pin (`Backend.pins`): one the window may let go of, oldest first,
	 * once pins outgrow their share of the screen — a line the person said in
	 * passing, as against one somebody pinned on purpose. It stays in the
	 * conversation, and `find` reaches it.
	 */
	yields?: boolean;
}

/**
 * What a chat service has to be able to do.
 *
 * These return *objects*, never a command line, because not every service is an
 * HTTP API behind `curl`: the conversation with the person is a log in this
 * process. What an adapter spawns, if anything, is its own business — Slack's
 * builds argv and hands it to `run` below, which is the seam the tests hold on
 * to, so a wrong query parameter or a mis-sorted history is still a failing
 * test.
 *
 * The `Ctx` argument is the hook's own: `ctx.config` holds the settings the
 * backend declared in `config`, resolved by the runtime — a token, an endpoint
 * — and `ctx.ws` is the session, for a backend whose store is this session:
 * the local one. Slack reads the first and ignores the second.
 */
export interface Backend<K extends Schema | undefined = undefined> {
	/** The app's name, which is the service's: `slack`. */
	name: string;
	/** The service's name for a person: `Slack`. */
	label?: string;
	/** What the service is, said to a person choosing whether a chat has it. */
	about?: string;
	/**
	 * One clause for the app catalog, saying what this service's channels *are*.
	 *
	 * The backend's to write, because this is the one thing two chat services do
	 * not share. Slack has public and private channels in a flat workspace;
	 * Discord has text channels grouped into categories inside a server, and a
	 * "channel" there is not quite the same object. The machinery above is
	 * identical for both, and the sentence introducing it is not.
	 */
	description: string;
	/** A paragraph the system prompt carries while the app is enabled: how to use it well. */
	guidance?: string;
	/**
	 * There is exactly one conversation here, so nothing has to name it.
	 *
	 * A chat with the person you are working for is a chat service with one DM in
	 * it, and every verb that takes a `<channel>` would be asking the agent to
	 * type the same word every time — on the single most frequent action it takes
	 * all session. So a solo service spells it `post <text>`, and has no channel
	 * list to open.
	 */
	solo?: boolean;
	/**
	 * The app is installed into a session rather than part of the standard set,
	 * so it is reached through the text tool — `app(slack, "open #eng")` —
	 * and adds no tool schemas of its own. Its verbs are the same; only the
	 * door differs, and the hints on its windows spell the door it has.
	 */
	installable?: boolean;
	/**
	 * What the service needs from the person — a token, an endpoint — as the
	 * schema `AppDef.config` takes: a `Type.Object`, each property with a `title`
	 * and a `description`, a secret marked `secret: true`. The runtime keeps and
	 * asks for them; every call below reads them as `ctx.config`.
	 */
	config?: K extends Schema ? K : Schema;
	/** Try a candidate settings object against the service: one line on success, a throw on refusal. */
	verify?(config: Settings<K>): Promise<string> | string;
	/** How this app's windows behave in the layout, where the default is wrong. */
	defaults?: Partial<AppDefaults>;

	channels(ctx: Ctx<Settings<K>>): Promise<Channel[]>;
	history(ctx: Ctx<Settings<K>>, channel: string, limit: number): Promise<Message[]>;
	/** Where a service has threads. A local chat does not, so it says nothing. */
	replies?(ctx: Ctx<Settings<K>>, channel: string, root: string, limit: number): Promise<Message[]>;
	/**
	 * Send it. Throwing is how a refusal arrives.
	 *
	 * Whatever a service answers has to be *read* rather than assumed, which is
	 * not obvious from here: `chat.postMessage` reports a refusal in the body with
	 * a 200 beside it, so an adapter that discards the answer reports a message
	 * that never left as sent, and the agent waits for a reply to it.
	 */
	post(ctx: Ctx<Settings<K>>, channel: string, text: string, thread?: string): Promise<void>;
	/**
	 * Become able to read a channel, where that is something an identity can do
	 * to itself. A Slack bot can join a public channel; nobody can self-join a
	 * private one, and Discord has no equivalent at all — hence optional.
	 */
	join?(ctx: Ctx<Settings<K>>, channel: string): Promise<void>;
	/** Who is who. Optional: a service whose messages carry names needs no map. */
	users?(ctx: Ctx<Settings<K>>): Promise<Record<string, string>>;
	/**
	 * What is pinned in a channel, oldest first: drawn in the channel's window on
	 * every step, whatever else it has room for (`AppDef.pinned`). The service's
	 * own pins for Slack; for the local conversation, its opening message.
	 * Optional: a service without pins says nothing.
	 */
	pins?(ctx: Ctx<Settings<K>>, channel: string): Promise<Message[]>;
}

/** The layout facts an app of this kind may override. */
interface AppDefaults {
	budget: number;
	locked: boolean;
	minContent: number;
	maxContent: number;
}

export class BackendError extends Error {}

/** How long any one call to the service may take before it is given up on. */
const TIMEOUT = 30;

/** A stand-in for the program, in this library's spelling: the seconds and the stdin as arguments. */
export type Exec = (argv: string[], seconds?: number, input?: string) => Promise<string>;

/**
 * Stand in for every program, or `null` to run them again. The seam is core's
 * (`setExec` in `@bottega/core/app.ts`); this spells it the way the adapters
 * here call it.
 */
export function setExec(fn: Exec | null): void {
	coreSetExec(fn ? (argv, options) => fn(argv, options.seconds, options.input) : null);
}

export function run(argv: string[], seconds = TIMEOUT, input?: string): Promise<string> {
	if (!argv.length) throw new BackendError("backend produced no command");
	return coreRun(argv, { seconds, input });
}
