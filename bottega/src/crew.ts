/** A project's agents, brought to life: a session for each, listening, in one process.
 *
 * The hub records that an agent exists (`@bottega/hub`); this is the host that
 * opens its session and keeps it running, so a message addressed to it wakes
 * it. An agent started by another agent is noticed on the next look at the hub
 * and opened with its starter's model; one that is stopped is left. Each runs
 * in its own `Session`, so a stop, a failure or a run of turns the world
 * started is handled for each as it is for a chat.
 */

import { watchTopics } from "@bottega/app-topics/index.ts";
import { AGENT_APPS } from "@bottega/apps/index.ts";
import { applyAction } from "@bottega/core/actions.ts";
import { Workspace, type WorkspaceConfig } from "@bottega/core/workspace.ts";
import { bottegaStore } from "@bottega/host/store.ts";
import { type Agent, Hub, PERSON } from "@bottega/hub/index.ts";
import { createWorkspace } from "./config.ts";
import { type Presenter, Session, type SessionOptions } from "./session.ts";

/** The session an agent lives in: the one it has, or a new one made like `base`. */
export async function openAgent(hub: Hub, agent: Agent, base: WorkspaceConfig): Promise<Workspace> {
	if (agent.session) return Workspace.open(bottegaStore(), agent.session, base.workdir);
	// The model is the starter's; the apps are an agent's, and whatever else the starter had.
	const config: WorkspaceConfig = { ...base, apps: [...new Set([...AGENT_APPS, ...base.apps])] };
	const ws = await createWorkspace(`agent-${agent.name}`, config);
	hub.setAgent(agent.name, { session: ws.name });
	// Its first conversation is with whoever started it, and the first thing it
	// will be asked arrives there: open, so it is not a step away.
	if (agent.by !== PERSON && hub.agent(agent.by)) {
		await applyAction(ws, {
			type: "toolCall",
			id: "start",
			name: "topics_open",
			arguments: { channel: `@${agent.by}` },
		});
		watchTopics(ws);
		ws.save();
	}
	// Last, so what it was told while it had no session lands on a screen that
	// already shows where.
	hub.attach(agent.name, ws.name);
	return ws;
}

/** What a crew is told to show, for one agent. */
export type View = (agent: string) => Presenter;

export class Crew {
	readonly hub: Hub;
	private readonly base: WorkspaceConfig;
	private readonly view: View;
	private readonly options: SessionOptions;
	private readonly live = new Map<string, { session: Session; done: Promise<void> }>();
	private timer: NodeJS.Timeout | undefined;
	private syncing: Promise<void> = Promise.resolve();

	/** `base` is what an agent with no starter to copy is configured like: the project's working directory, a model. */
	constructor(base: WorkspaceConfig, view: View, options: SessionOptions) {
		this.base = base;
		this.hub = new Hub(Workspace.projectDir(bottegaStore(), base.workdir));
		this.view = view;
		this.options = options;
	}

	/** The running session of an agent, if this crew runs it. */
	session(name: string): Session | undefined {
		return this.live.get(name)?.session;
	}

	/** Open a session for every agent that should run and does not; leave the ones that were stopped. */
	sync(): Promise<void> {
		this.syncing = this.syncing.then(() => this.once()).catch(() => {});
		return this.syncing;
	}

	private async once(): Promise<void> {
		for (const agent of this.hub.agents()) {
			const running = this.live.get(agent.name);
			if (agent.stopped) {
				if (running) {
					running.session.leave();
					this.live.delete(agent.name);
				}
				continue;
			}
			if (running) continue;
			const ws = await openAgent(this.hub, agent, this.baseFor(agent));
			const session = new Session(ws, this.watched(agent.name), this.options);
			this.live.set(agent.name, { session, done: session.run() });
		}
	}

	/** An agent is configured like the one that started it, when that one has a session. */
	private baseFor(agent: Agent): WorkspaceConfig {
		const starter = this.hub.agent(agent.by);
		if (!starter?.session) return this.base;
		try {
			return Workspace.open(bottegaStore(), starter.session, this.base.workdir).data.config;
		} catch {
			return this.base;
		}
	}

	/** The view of one agent, with its working and idle written to the hub for the roster. */
	private watched(name: string): Presenter {
		const view = this.view(name);
		let working = false;
		// Each callback forwarded by name: a presenter may be a class, whose
		// methods a spread would leave behind.
		return {
			turn: (turn) => view.turn(turn),
			note: (text) => view.note(text),
			show: (doc) => view.show(doc),
			...(view.action ? { action: (entry) => view.action?.(entry) } : {}),
			...(view.reset ? { reset: (ws) => view.reset?.(ws) } : {}),
			busy: (what) => {
				view.busy?.(what);
				// Only the change is written: `busy` fires on every token streamed.
				if (Boolean(what) === working) return;
				working = Boolean(what);
				try {
					this.hub.setAgent(name, { state: working ? "working" : "idle", stateAt: Date.now() });
				} catch {
					// The hub refusing a state is no reason to stop working.
				}
			},
		};
	}

	/** Keep looking at the hub for agents started or stopped since. */
	watch(everyMs = 1000): void {
		void this.sync();
		this.timer = setInterval(() => void this.sync(), everyMs);
	}

	/** Leave every session, and wait for each to stop. */
	async stop(): Promise<void> {
		if (this.timer) clearInterval(this.timer);
		await this.syncing;
		const leaving = [...this.live.values()];
		this.live.clear();
		for (const { session } of leaving) session.leave();
		await Promise.all(leaving.map(({ done }) => done.catch(() => {})));
	}
}
