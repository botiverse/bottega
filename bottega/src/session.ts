/** A session with a person: lines in, steps run, whatever it said back out.
 *
 * The loop lives here and the front end is a presenter: it is handed what
 * happened and decides how it looks. Nothing in this file draws anything. The
 * desktop's main process is the presenter today; the shape is kept so that a
 * second one would be a second renderer of the same conversation, not a second
 * copy of it.
 */

import { newSession, personActs, setApps } from "@bottega/core/actions.ts";
import { type AppEvent, ctxOf, getApp, hasApp, missingConfig, type Turn } from "@bottega/core/app.ts";
import { hasFeature } from "@bottega/core/features.ts";
import { type Arrival, listen, noticed, notify, waking } from "@bottega/core/inbox.ts";
import { TurnProgress } from "@bottega/core/progress.ts";
import { renderWorkspace } from "@bottega/core/render.ts";
import { conversationApp, isSpeaking, personSays, transcript } from "@bottega/core/roles.ts";
import type { Workspace } from "@bottega/core/workspace.ts";
import type { ToolCall } from "@earendil-works/pi-ai";
import { type Progress, stepWithRetries } from "./loop.ts";

/** One line of the journal, as the app records it. */
export interface Entry {
	id: string;
	step: number;
	tool: string;
	args: string;
	note: string;
}

/** An entry as the action it records, for asking the conversation whether it was speech. */
function asAction(entry: Entry): { name: string; arguments?: Record<string, unknown> } {
	try {
		return { name: entry.tool, arguments: JSON.parse(entry.args || "{}") };
	} catch {
		return { name: entry.tool };
	}
}

/**
 * Something long enough to want its own screen.
 *
 * `kind` rather than a rendered string, because how it is shown is the
 * presenter's business: the desktop puts it up as a sheet over the chat.
 */
export interface Doc {
	kind: "screen" | "journal";
	title: string;
	body: string;
}

/**
 * What it is doing right now, for a front end to say in its own words.
 *
 * `text` is the sentence as a status line would print it. The rest is the same
 * fact as structure, because a graphical front end wants to write "Running
 * pytest -q" and should not have to parse that back out of a status line.
 */
export interface Doing {
	text: string;
	/** The tool this step is on, once it has a name. Absent means: thinking. */
	action?: string;
	arguments?: Record<string, unknown>;
}

/** What a front end has to be able to do with what happens. */
export interface Presenter {
	/** Somebody said something — the person or the agent. */
	turn(turn: Turn): void;
	/** One action the agent took, when the front end is showing them. */
	action?(entry: Entry): void;
	/** The harness's own aside: an error, a stop, a note about a session. */
	note(text: string): void;
	/** Put a document in front of the person. */
	show(doc: Doc): void | Promise<void>;
	/** What it is doing right now, or null when it stops doing anything. */
	busy?(what: Doing | null): void;
	/** `/new` replaced the workspace: forget what was shown of the last one. */
	reset?(ws: Workspace): void;
}

export interface SessionOptions {
	/** Steps the agent may take per message before it has to come back. */
	maxSteps: number;
	/**
	 * Turns the world may start in a row while the person gives the agent
	 * nothing. Past it, what arrives still reaches the screen, and waits for
	 * the person to start the next turn: two agents that wake each other must
	 * not do it all night. Default 10, a guess; nothing has measured it.
	 */
	autoTurns?: number;
	/** How long a burst of events is given to land together before it wakes the agent, in ms. Default 1500. */
	gatherMs?: number;
	/**
	 * The session may start with no conversation, and take one when the person first speaks (`hear`). A host
	 * whose every input is an event, as Raft's daemon is, never speaks as the person: its session would carry an
	 * empty conversation, and the verbs to speak into it, on every step. Off, a session without one is refused.
	 */
	conversationOnDemand?: boolean;
}

/**
 * The front end's own verbs, which never reach the agent.
 *
 * A table rather than a switch, because it is read two ways: dispatched here,
 * and listed when a line names a verb that is not one of them.
 */
export const COMMANDS: { name: string; description: string; run(session: Session): void | Promise<void> }[] = [
	{
		name: "screen",
		description: "the exact context the agent sees this turn",
		run: (session) =>
			session.present({
				kind: "screen",
				title: "the screen the agent sees",
				body: renderWorkspace(session.ws),
			}),
	},
	{
		name: "journal",
		description: "everything it has done, in full",
		run: (session) =>
			session.present({ kind: "journal", title: "everything it has done", body: journalText(session.entries()) }),
	},
	{
		name: "new",
		description: "start a fresh session here (this one stays in `bottega list`)",
		run: (session) => session.startFresh(),
	},
];

export class Session {
	ws: Workspace;
	private readonly view: Presenter;
	private readonly options: SessionOptions;
	/** Lines typed but not yet handed to the agent. */
	private readonly queue: string[] = [];
	/**
	 * What the person did to the world, waiting to be applied: between steps
	 * while the agent is working, at once when it is not. A change under a
	 * running step would be a screen that disagrees with the state it was drawn
	 * from.
	 */
	private readonly acts: ToolCall[] = [];
	/** Ends the idle wait, whoever has something: the person, the world, leaving. */
	private wake: (() => void) | undefined;
	/** Ends the gathering before a turn the world starts; only the person and leaving do. */
	private hurry: (() => void) | undefined;
	private unlisten: () => void;
	/** Turns the world started since the person last gave the agent something. */
	private woken = 0;
	/**
	 * The world may not start a turn until the person speaks: they stopped the
	 * agent, or the last turn failed — and a failing provider must not be
	 * retried by every event that arrives.
	 */
	private held = false;
	/** Said once that the world is being kept waiting, so it is not said for every event. */
	private told = false;
	private running = false;
	private quit = false;
	private stopping: AbortController | undefined;
	/** The last conversation turn the person has been shown, by id. */
	private lastTurn = "";
	private shownEntries = 0;

	constructor(ws: Workspace, view: Presenter, options: SessionOptions) {
		this.ws = ws;
		this.view = view;
		this.options = options;
		Session.attach(ws, !options.conversationOnDemand);
		this.unlisten = listen(ws.root, () => this.heard());
		// Whatever the workspace already holds has been seen: the front end draws
		// the conversation and the journal from the windows themselves, so only
		// what happens from here on is news.
		this.caughtUp();
	}

	/** Everything said and done so far counts as shown. */
	private caughtUp(): void {
		this.lastTurn = transcript(this.ws).at(-1)?.id ?? "";
		this.shownEntries = this.entries().length;
	}

	/**
	 * Take a workspace over, and record that somebody is talking to it.
	 *
	 * The flag is written into the workspace rather than held here because it
	 * changes the *screen*: a session with a person in it is one where the
	 * conversation changes at both ends of every turn, and a window like that is
	 * painted last. `bottega render` on the saved session then shows what the agent
	 * actually saw, instead of what a batch run would have.
	 */
	private static attach(ws: Workspace, needsConversation: boolean): void {
		ws.data.interactive = true;
		// Saved now rather than at the first message: a session somebody opened and
		// then closed without typing is still a session with a person in it, and
		// `bottega render` on it should show the screen that person would have seen.
		ws.save();
		if (needsConversation && !conversationApp(ws.data.config.apps))
			throw new Error("this workspace has no conversation — put an app that holds one in --apps, such as `chat`");
	}

	/** Everything the agent has done, as the journal projects it. */
	entries(): Entry[] {
		const journal = this.ws.windows.find((win) => win.app === "journal");
		if (!journal) return [];
		const view = { from: 0, to: 0, total: 0, cost: 0 };
		const shown = (getApp(journal.app).snapshot?.(journal, { ...ctxOf(this.ws), view }) ?? {}) as {
			entries?: Entry[];
		};
		return shown.entries ?? [];
	}

	/** Whether the agent is mid-turn, which is what makes esc mean "stop". */
	get busy(): boolean {
		return this.running;
	}

	/** A line the person typed. Queued, because one may arrive mid-step. */
	submit(line: string): void {
		this.queue.push(line);
		this.held = false;
		this.attended();
	}

	/**
	 * The person acts on an app — marks a task done, closes a window. Applied at
	 * the next safe moment, and the agent is woken to look, the way a message
	 * wakes it: the world changed, and it should see.
	 */
	act(call: ToolCall): void {
		this.acts.push(call);
		this.attended();
	}

	/** The person gave the agent something: the world's run of turns starts again from none. */
	private attended(): void {
		this.woken = 0;
		this.told = false;
		this.wake?.();
		this.hurry?.();
	}

	/**
	 * Something happened that the agent did not do and the person did not say:
	 * into this session's inbox, signed by `app`. What it asks for — a window
	 * drawn again, a line on the screen, a turn — is the event's `urgency`.
	 */
	notify(app: string, event: AppEvent): void {
		notify(this.ws.root, app, event);
	}

	/**
	 * The app an event comes from, turned on if this session lacks it: an event signed by an app is read and
	 * answered through that app, and without it the line the event leaves points at nothing. Only an app bottega
	 * has, and one that needs nothing the person has not given it. Says whether it came on.
	 */
	async bring(app: string): Promise<boolean> {
		const apps = this.ws.data.config.apps;
		if (apps.includes(app) || !hasApp(app) || missingConfig(this.ws.store, getApp(app)).length) return false;
		await setApps(this.ws, [...apps, app]);
		this.ws.save();
		return true;
	}

	/** The person is about to speak: `app`, which holds a conversation, turned on if this session holds none. Says whether it came on. */
	async hear(app: string): Promise<boolean> {
		return !conversationApp(this.ws.data.config.apps) && this.bring(app);
	}

	/** The words a host handed over with `app`'s event, for the app to keep what they name (`AppDef.noticed`). */
	noticed(app: string, line: string): void {
		noticed(this.ws, app, line);
	}

	/** The inbox rang. Whether it is worth a turn is the loop's to decide; a turn under way sees it at its next step. */
	private heard(): void {
		if (!this.running) this.wake?.();
	}

	/**
	 * What the world has said that should start a turn now: events that wake,
	 * not yet on a screen the agent stepped from — unless the person stopped
	 * it, or the world has had its run of turns.
	 */
	private called(): Arrival[] {
		const events = waking(this.ws);
		if (!events.length) return [];
		const cap = this.options.autoTurns ?? AUTO_TURNS;
		const why = this.held
			? "you stopped the agent"
			: this.woken >= cap
				? `${cap} turn(s) in a row were started by events and none by you`
				: "";
		if (!why) return events;
		if (!this.told) {
			this.told = true;
			this.view.note(`(${heading(events)} — not waking the agent: ${why}; it sees this when you next say something)`);
		}
		return [];
	}

	/**
	 * A turn the world starts. The events are given a moment to land together,
	 * so a burst is one screen and one turn; then the agent looks — unless the
	 * person spoke meanwhile, and it is their turn instead.
	 */
	private async rouse(): Promise<void> {
		await new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, this.options.gatherMs ?? GATHER_MS);
			this.hurry = () => {
				clearTimeout(timer);
				resolve();
			};
		});
		this.hurry = undefined;
		if (this.quit || this.queue.length || this.acts.length) return;
		const events = this.called();
		if (!events.length) return;
		this.woken += 1;
		this.view.note(`(woken by ${heading(events)})`);
		await this.turn();
	}

	/** Apply what the person did, and say so where they can see it. */
	private async perform(): Promise<boolean> {
		let any = false;
		for (const call of this.acts.splice(0)) {
			const result = await personActs(this.ws, call);
			this.ws.save();
			this.view.note(`(user · ${call.name} → ${result.note.replace(/^w\d+: /, "")})`);
			any = true;
		}
		if (any) this.drain();
		return any;
	}

	/** Stop the model call in flight. Waiting for the turn to end is not a stop. */
	interrupt(): boolean {
		if (!this.running) return false;
		this.held = true;
		this.told = false;
		this.stopping?.abort();
		return true;
	}

	/**
	 * Leaving. At least as forceful as stopping, which it was not.
	 *
	 * This used to set the flag and wake the idle wait — enough for a session
	 * sitting at the prompt, and nothing at all for one mid-request: `quit` is
	 * next read *after* `step()` returns, so leaving cost whatever was left of a
	 * model call. Measured at up to the ninety-second watchdog for a provider
	 * that had gone quiet, and "as long as the answer takes" for one that had
	 * not, while `interrupt` — the weaker verb — ended the same call at once.
	 *
	 * Abandoning the call is safe because a step writes the workspace once, after
	 * its actions: a call dropped here leaves nothing half-done. What is lost is
	 * a reply that nobody was going to read.
	 */
	leave(): void {
		this.quit = true;
		this.unlisten();
		this.stopping?.abort();
		this.wake?.();
		this.hurry?.();
	}

	present(doc: Doc): void {
		void this.view.show(doc);
	}

	/**
	 * Another session here, and this one stays where `bottega list` can find it.
	 *
	 * Emptying the workspace in place was the old verb, and it had to destroy a
	 * conversation to produce a blank screen.
	 */
	async startFresh(): Promise<void> {
		const fresh = await newSession(this.ws);
		this.ws = fresh;
		Session.attach(fresh, !this.options.conversationOnDemand);
		this.unlisten();
		// A `/new` read after leaving still makes the session, but nobody is listening for it.
		this.unlisten = this.quit ? () => {} : listen(fresh.root, () => this.heard());
		this.caughtUp();
		this.view.reset?.(fresh);
		this.view.note(`(new session ${fresh.name} — the last one is in \`bottega list\`)`);
	}

	/** Post a line into the chat window the agent reads. */
	private say(text: string): void {
		personSays(this.ws, text, this.ws.data.step);
		this.ws.save();
		this.drain();
	}

	/**
	 * A slash command, or false if the line is for the agent.
	 *
	 * A leading `//` is not a command: it is how you say a line that begins with a
	 * slash and means it.
	 */
	private async handle(line: string): Promise<boolean> {
		if (!line.startsWith("/") || line.startsWith("//")) return false;
		const [verb] = line.slice(1).split(/\s+/);
		const command = COMMANDS.find((entry) => entry.name === verb);
		if (!command) {
			this.view.note(`unknown command '${line}' — ${COMMANDS.map((entry) => `/${entry.name}`).join(", ")}`);
			return true;
		}
		// Awaited, because `/new` replaces the workspace and the next line typed
		// belongs to whichever session it ends up in. Fired and forgotten, a `/new`
		// followed immediately by anything else raced it.
		await command.run(this);
		return true;
	}

	/**
	 * Show what the conversation has gained since the person last looked.
	 *
	 * Derived from the window rather than accumulated beside it: a second copy of
	 * a conversation is a copy that can disagree with it, and this one cannot,
	 * because there is nothing to disagree with.
	 */
	private drain(): void {
		const turns = transcript(this.ws);
		const from = this.lastTurn ? turns.findIndex((turn) => turn.id === this.lastTurn) + 1 : 0;
		for (const turn of turns.slice(from)) this.view.turn(turn);
		this.lastTurn = turns[turns.length - 1]?.id ?? this.lastTurn;

		const done = this.entries();
		if (this.view.action) {
			// Speaking is already in the conversation; saying it twice reads as the
			// agent repeating itself.
			for (const entry of done.slice(this.shownEntries)) {
				if (!isSpeaking(this.ws.data.config.apps, asAction(entry))) this.view.action(entry);
			}
		}
		this.shownEntries = done.length;
	}

	/** What it is doing right now, in its own words. */
	private doing(): string {
		const done = this.entries();
		const last = done[done.length - 1];
		if (!last) return `working · step ${this.ws.data.step + 1}`;
		const detail = last.args.length > 48 ? `${last.args.slice(0, 48)}…` : last.args;
		return `${last.tool}${detail ? ` ${detail}` : ""}`;
	}

	/**
	 * The loop: a line, then steps until it yields, then back for the next line.
	 *
	 * Lines that arrive *during* a run are drained at each step boundary, which is
	 * what makes steering possible — by the time a turn ends, the thing worth
	 * stopping has already happened. The world may start a turn too: an event
	 * that wakes, arriving while nothing else is pending — including one that
	 * landed during the last step of a turn, after its screen was drawn.
	 */
	async run(): Promise<void> {
		for (;;) {
			if (!this.queue.length && !this.acts.length) {
				if (this.quit) break;
				if (this.called().length) {
					await this.rouse();
					continue;
				}
				await new Promise<void>((resolve) => {
					this.wake = resolve;
				});
				this.wake = undefined;
				continue;
			}
			const acted = await this.perform();
			const line = this.queue.shift();
			if (line !== undefined) {
				if (await this.handle(line)) continue;
				this.say(line);
			} else if (!acted) continue;
			if (this.running) continue;
			await this.turn();
		}
	}

	/**
	 * The agent's turn: steps until it yields, is stopped, or runs out.
	 *
	 * Lines and acts that arrive during it are applied at each step boundary,
	 * and what the turn amounted to is said at the end — before the status goes
	 * idle, because a front end that takes "idle" as "the turn is over" would
	 * print a note after it.
	 */
	private async turn(): Promise<void> {
		this.running = true;
		// "Did it say anything" is a question about the conversation, so ask the
		// conversation rather than counting callbacks.
		const before = transcript(this.ws).length;
		const cap = this.options.maxSteps;
		// With `progress-cap`, a turn at the cap goes on while its steps keep turning something up.
		const turnUp = hasFeature(this.ws.data.config.features, "progress-cap") ? new TurnProgress(this.ws) : undefined;
		let taken = 0;
		let ended = false;
		let atCap = false;
		try {
			for (; taken < cap || (turnUp?.goesOn(taken, cap) ?? false); taken += 1) {
				await this.perform();
				for (const queued of this.queue.splice(0)) {
					if (!(await this.handle(queued))) this.say(queued);
				}
				if (this.quit) {
					ended = true;
					break;
				}
				// While the call is in flight the journal holds only what the *last*
				// step did, so showing it here reports finished work as work in
				// progress — a stalled request read as an agent repeating its last
				// action forever. Name the step instead, and let the front end say
				// how long it has been.
				this.view.busy?.({ text: `thinking · step ${this.ws.data.step + 1}` });
				this.stopping = new AbortController();
				const report = await stepWithRetries(
					this.ws,
					this.stopping.signal,
					(progress) => this.progressing(progress),
					(said) => this.view.note(`(${said})`),
				);
				this.drain();
				turnUp?.observe(this.ws, taken + 1);
				this.view.busy?.({ text: this.doing() });
				if (report.idle || this.stopping.signal.aborted) {
					ended = true;
					break;
				}
			}
			// The steps ran out with the turn still open. A turn an error ends past
			// the cap was not stopped by it: on the dogfood host (2026-10-28) two
			// that the network cut at 41 and 44 steps were told the cap had found
			// them going quiet.
			atCap = !ended;
		} catch (error) {
			// A stop the person asked for is not an error to report back to them.
			if (!this.stopping?.signal.aborted) {
				this.view.note(`(the agent hit an error: ${error instanceof Error ? error.message : String(error)})`);
				this.held = true;
				this.told = false;
			}
		}
		this.running = false;
		// Both of these are the agent's doing, not the person's, so say them
		// rather than letting the prompt come back in silence. The cap is said
		// whatever the agent said before it: a progress line promises more, and on
		// the dogfood host (2026-10-27) one that said "I'll fix it and commit"
		// was the last the person heard — the run stopped at the cap 26 steps
		// later, and they were not told.
		// A session with no conversation (a host's that only reports events) answers through its other apps, so
		// it never "says" anything here, and there is no line to say "continue" in: Raft showed a turn that had
		// posted its answer as one that "hasn't said anything".
		const talks = conversationApp(this.ws.data.config.apps) !== undefined;
		const spoke = transcript(this.ws).length > before;
		if (!this.quit) {
			if (atCap) this.view.note(capped(taken, cap, talks ? spoke : undefined));
			else if (talks && !spoke) this.view.note("(the agent stopped without saying anything)");
		}
		this.view.busy?.(null);
	}

	/**
	 * What it is producing, as it produces it. The status line used to show the
	 * last thing the *previous* step did, so a four-minute answer read as an
	 * agent repeating itself; a character count that climbs reads as an agent
	 * writing.
	 */
	private progressing(progress: Progress): void {
		const step = ` · step ${this.ws.data.step + 1}`;
		// Once the call has a name, the name is the news — whether the model is
		// still writing its arguments or the tool is already running.
		if (progress.action) {
			const detail = callArgs(JSON.stringify(progress.arguments ?? {}));
			this.view.busy?.({
				text: `${progress.action}${detail ? ` ${detail}` : ""}${step}`,
				action: progress.action,
				arguments: progress.arguments,
			});
			return;
		}
		const size = progress.chars > 999 ? `${(progress.chars / 1000).toFixed(1)}k` : `${progress.chars}`;
		this.view.busy?.({ text: `thinking${step} · ${size} chars` });
	}
}

/**
 * What the person is told when a run stops at the cap rather than at the agent's own end. `spoke` is whether it
 * said anything in the conversation, undefined when the session has none.
 */
function capped(steps: number, cap: number, spoke: boolean | undefined): string {
	const silent = spoke === false ? ", and hasn't said anything" : "";
	const then = spoke === undefined ? "" : ' — say "continue" and it goes on from where it is';
	const why =
		steps === cap
			? "the most one message gives it"
			: steps >= TurnProgress.ceiling(cap)
				? "the most one message gives it while its steps keep turning something up"
				: `past the ${cap} one message gives it, once its steps stopped turning anything up`;
	return `(stopped at ${steps} steps, ${why}, before it finished its turn${silent}${then})`;
}

/**
 * One tool call's arguments, for a person rather than for a parser.
 *
 * The stored form is the JSON that was sent, and half its width is punctuation:
 * `{"window":"w5","to":"74"}` says `w5` and `74`. Keys that the tool's own name
 * already implies are dropped — `sh` takes a command, `read` takes a path — and
 * the rest keep theirs, because `to=74` means nothing without the `to`.
 */
function callArgs(raw: string): string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw || "{}");
	} catch {
		return raw;
	}
	if (!parsed || typeof parsed !== "object") return raw;
	return Object.entries(parsed as Record<string, unknown>)
		.map(([key, value]) => {
			const text = typeof value === "string" ? value : JSON.stringify(value);
			const short = text.length > 72 ? `${text.slice(0, 72)}…` : text;
			return OBVIOUS.has(key) ? short : `${key}=${short}`;
		})
		.join("  ")
		.replace(/\n/g, " ⏎ ");
}

/** Turns the world may start in a row with nothing from the person, and how long a burst gathers. */
const AUTO_TURNS = 10;
const GATHER_MS = 1500;

/** What woke the agent, for the person: the latest word on each subject, two at most. */
function heading(events: Arrival[]): string {
	const latest = new Map<string, Arrival>();
	for (const event of events) {
		const key = `${event.app}\n${event.subject}`;
		// Deleted and set again, so the order is the order of the latest word.
		latest.delete(key);
		latest.set(key, event);
	}
	const said = [...latest.values()].map((event) => `${event.app}: ${event.line}`);
	return said.length > 2 ? `${said.slice(-2).join("; ")} and ${said.length - 2} more` : said.join("; ");
}

/** Argument names a tool's own name already tells you. */
const OBVIOUS = new Set(["command", "text", "path", "pattern", "target", "summary", "note"]);

/**
 * The activity log, grouped by step.
 *
 * The grouping is the point. Everything in one step was issued at once and could
 * not inform anything else in it — that is the rule the agent is told and the
 * one a person is trying to check when they open this — and a flat list of calls
 * hides exactly that, since `s29.1` and `s29.2` differ by one character.
 */
function journalText(entries: Entry[]): string {
	if (!entries.length) return "(nothing done yet)";
	const out: string[] = [];
	let step = -1;
	for (const entry of entries) {
		if (entry.step !== step) {
			step = entry.step;
			out.push(`${out.length ? "\n" : ""}── step ${step} ${"─".repeat(48)}`);
		}
		// `think` carries its whole content in the note and nothing in its
		// arguments, so printing the two on separate lines left the tool sitting
		// alone above a blank. Anything with no arguments takes its first line of
		// note up beside its name.
		const shown = callArgs(entry.args);
		const note = entry.note.split("\n");
		const head = shown || (note.shift() ?? "");
		out.push(`  ${entry.tool.padEnd(13)} ${head}`);
		for (const line of note) out.push(`  ${" ".repeat(13)} ${line}`);
	}
	return out.join("\n");
}
