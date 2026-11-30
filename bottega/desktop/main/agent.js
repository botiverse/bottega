/** One live session: bottega's `Presenter`, over an IPC channel to the page.
 *
 * `Session` takes a `Presenter` — `turn`, `action`, `note`, `show`, `busy`,
 * `reset` — and this is the desktop's: every callback becomes an event, and
 * after each of them the workspace is snapshotted and sent to the page. There
 * is no second model of the agent's state anywhere in this app; there is one
 * workspace, and the page is a view of it, exactly as the prompt is.
 */

import { resolve } from "node:path";
import { setApps } from "@bottega/core/actions.ts";
import { getApp } from "@bottega/core/app.ts";
import { systemPrompt } from "@bottega/core/prompt.ts";
import { renderFrame, renderWorkspace } from "@bottega/core/render.ts";
import { transcript } from "@bottega/core/roles.ts";
import { Workspace } from "@bottega/core/workspace.ts";
import { bottegaStore } from "@bottega/host/store.ts";
import { fitScreen } from "../../src/config.ts";
import { runtimeOf, THINKING_LEVELS } from "../../src/runtime.ts";
import { Session } from "../../src/session.ts";
import { screenOf, snapshot, windowsOf } from "./snapshot.js";
import { createWorkspace, DEFAULT_CONTEXT } from "./workspaces.js";

/**
 * One open session, and the socket the page is on the other end of.
 *
 * Every presenter callback ends in `emit()`, which is throttled to a frame:
 * a step can produce a dozen actions at once and each of them changes the
 * workspace, but nobody needs to see twelve repaints.
 */
export class Agent {
	constructor(ws, notify) {
		this.ws = ws;
		this.workdir = ws.data.config.workdir;
		// Stable for the life of this chat, even across `/new`, because it is what
		// the rail is holding on to.
		this.key = Agent.keyFor(this.workdir, ws.name);
		this.notify = notify;
		this.busyText = null;
		this.feed = [];
		this.doc = null;
		this.pending = null;
		/** Monotonic, because the feed is trimmed and an index is not an identity. */
		this.said = 0;
		/** The step the spend figures were read at, so a repaint does not re-read. */
		this.spentAt = -1;
		this.spent = null;
		/** Cached `frames.jsonl`, keyed by session name and step so a scrub is not a re-parse. */
		this.framedAt = -1;
		this.framedName = null;
		this.framed = [];

		const view = {
			turn: () => this.emit(),
			action: (entry) => {
				this.said += 1;
				this.feed.push({
					kind: "action",
					id: `a${this.said}`,
					tool: entry.tool,
					args: entry.args,
					note: entry.note,
				});
				if (this.feed.length > 300) this.feed.splice(0, this.feed.length - 300);
				this.emit();
			},
			// An aside belongs where it happened, not at the end of the conversation:
			// "the agent stopped without saying anything" is about the exchange it
			// interrupted, and a later message must not push it down. `after` is how
			// many turns had been said when it was said, which is the only position
			// it has and enough to sort by.
			note: (text) => {
				this.said += 1;
				this.feed.push({
					kind: "note",
					id: `n${this.said}`,
					note: text,
					after: this.saidCount(),
				});
				this.emit();
			},
			show: (doc) => {
				this.doc = { kind: doc.kind, title: doc.title, body: doc.body };
				this.emit();
			},
			busy: (what) => {
				this.busyText = what;
				this.emit();
			},
			reset: (fresh) => {
				this.ws = fresh;
				this.feed = [];
				this.emit();
			},
		};
		// The page draws the conversation and the journal from the windows, so a
		// reopened chat announces nothing: the session counts what is already
		// there as shown, and only what happens from here on becomes an event.
		// No step cap: the person watching can stop a turn, and one going round in a circle is stopped by the
		// session itself. A cap of 30 cut work short far more often than it caught a loop.
		this.session = new Session(ws, view, { maxSteps: Number.POSITIVE_INFINITY });
		this.running = this.session.run();
	}

	/**
	 * How many turns have been said.
	 *
	 * Asked of whichever app holds the conversation, through core. This used to
	 * count an array inside the chat window's own state, and later read the log
	 * directly; both meant the desktop knew which app the person talks through,
	 * which is the one thing about the conversation it has no business knowing.
	 */
	saidCount() {
		return transcript(this.session.ws).length;
	}

	static keyFor(workdir, id) {
		return `${resolve(workdir)}::${id}`;
	}

	static async open({ workdir, session, choice }) {
		const dir = resolve(workdir);
		const ws = session ? Workspace.open(bottegaStore(), session, dir) : await createWorkspace(dir, choice);
		return ws;
	}

	/**
	 * What the person typed into the conversation. A line that starts with a
	 * slash and names an app of this chat that is reached through the text door
	 * — `/git log n=5` — is that app's verb, called as the agent would call it
	 * and recorded as the person's; everything else is said to the agent.
	 */
	submit(text) {
		const door = /^\/([a-z][a-z0-9-]*)(?:\s+([\s\S]*))?$/.exec(text.trim());
		const name = door?.[1] ?? "";
		if (door && this.session.ws.data.config.apps.includes(name) && getApp(name).installable) {
			this.act("app", { app: name, input: (door[2] ?? "").trim() });
			return;
		}
		this.session.submit(text);
		this.emit();
	}

	interrupt() {
		return this.session.interrupt();
	}

	/**
	 * The person acts on an app from the page. The session applies it when it
	 * is safe and wakes the agent to look.
	 * @param {string} name
	 * @param {import("@bottega/core/app.ts").JsonObject} args
	 */
	act(name, args) {
		this.session.act({ type: "toolCall", id: `u${Date.now()}`, name, arguments: args });
		return { ok: true };
	}

	/**
	 * Change what this chat is talking to, and what it may reach.
	 *
	 * Nothing has to be rebuilt: the workspace holds the apps and the screen is
	 * drawn from them each turn, so a new model simply answers the next one and
	 * the screen is fitted to what it can hold.
	 */
	async configure(patch) {
		const ws = this.session.ws;
		const config = ws.data.config;
		if (patch.provider) config.provider = patch.provider;
		if ("model" in patch) config.model = patch.model || null;
		if ("instructions" in patch) config.instructions = patch.instructions?.trim() || null;
		if ("thinking" in patch && patch.thinking !== undefined) {
			if (!THINKING_LEVELS.includes(patch.thinking)) {
				return { ok: false, error: `Unknown reasoning effort: ${patch.thinking}` };
			}
			config.runtime = { ...runtimeOf(config), thinking: patch.thinking === "off" ? null : patch.thinking };
		}
		if (patch.apps) {
			try {
				await setApps(ws, patch.apps);
			} catch (error) {
				return { ok: false, error: error instanceof Error ? error.message : String(error) };
			}
		}
		fitScreen(ws, { asked: true, context: DEFAULT_CONTEXT });
		ws.save();
		this.emit();
		return { ok: true };
	}

	/**
	 * One step as the API saw it: the prompt that went in, and what came back.
	 *
	 * `step` picks a completed frame. Omitted, this is the live workspace — the
	 * next prompt, which has no output yet.
	 */
	inspect(step) {
		const frames = this.cachedFrames();
		const { apps, instructions } = this.session.ws.data.config;
		const system = systemPrompt(apps, instructions ?? undefined);
		const steps = frames.map((frame) => frame.step);
		const pending = Boolean(this.busyText);
		if (step == null) {
			return {
				system,
				steps,
				step: null,
				live: true,
				pending,
				screen: renderWorkspace(this.session.ws),
				output: null,
				windows: null,
				screenView: null,
			};
		}
		const chosen = frames.find((frame) => frame.step === step);
		if (!chosen) return null;
		const windows = windowsOf(chosen.windows ?? []);
		return {
			system,
			steps,
			step: chosen.step,
			live: false,
			pending,
			// The same title bars and blocks the live screen is assembled from,
			// minus the status line, which a frame does not record.
			screen: renderFrame({ ...chosen, windows: chosen.windows ?? [] }),
			output: outputOf(chosen),
			windows,
			screenView: screenOf(windows, chosen.viewport?.budget ?? this.session.ws.data.viewport.budget),
		};
	}

	cachedFrames() {
		const ws = this.session.ws;
		if (this.framedAt === ws.data.step && this.framedName === ws.name) return this.framed;
		this.framedAt = ws.data.step;
		this.framedName = ws.name;
		this.framed = ws.frames();
		return this.framed;
	}

	dismissDoc() {
		this.doc = null;
	}

	async leave() {
		this.session.leave();
		await this.running.catch(() => {});
	}

	/**
	 * What this chat has spent, and how much of it the provider had cached.
	 *
	 * The two numbers this harness is *for*, by the same arithmetic `bottega budget`
	 * uses — a front end that drops them is asking a person to open a second
	 * window to see whether the last change helped. Read once per step rather
	 * than per repaint: it is a file.
	 */
	spending() {
		const step = this.session.ws.data.step;
		if (this.spentAt !== step) {
			this.spentAt = step;
			const usage = this.session.ws.totalUsage();
			const prompt = usage ? usage.input + usage.cacheRead + usage.cacheWrite : 0;
			this.spent = usage ? { cost: usage.cost.total, cached: prompt ? usage.cacheRead / prompt : 0 } : null;
		}
		return this.spent;
	}

	state() {
		// `session.ws` rather than `this.ws`: `/new` replaces the workspace, and a
		// page drawing the old one would be drawing a session nobody is in.
		return snapshot(this.session.ws, {
			spending: this.spending(),
			busy: this.busyText,
			feed: this.feed.slice(-120),
			doc: this.doc,
			steps: this.cachedFrames().map((frame) => frame.step),
		});
	}

	/**
	 * Something happened. Throttled to a frame: one step can produce a dozen
	 * actions and each of them changes the workspace, but nobody needs twelve
	 * repaints — and the snapshot itself is only taken if somebody is looking,
	 * which is the caller's business rather than this one's.
	 */
	emit() {
		if (this.pending) return;
		this.pending = setTimeout(() => {
			this.pending = null;
			this.notify(this.key);
		}, 40);
	}
}

function outputOf(frame) {
	return {
		step: frame.step,
		thinking: frame.thinking ?? "",
		text: frame.text ?? "",
		calls: (frame.actions ?? []).map((action) => ({
			name: action.name,
			arguments: action.arguments ?? {},
		})),
	};
}
