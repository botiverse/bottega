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

/** What a crew keeps running for one agent: its workspace, a way to leave, and when it has. */
export interface Running {
	readonly ws: Workspace;
	leave(): void;
	done: Promise<void>;
}

/**
 * Bring one agent's session to life. `working` is to be told whenever it
 * starts or stops working, and writes that to the hub, where the roster reads it.
 */
export type Start = (ws: Workspace, name: string, working: (now: boolean) => void) => Running;

/** What a crew of plain sessions is told to show, for one agent. */
export type View = (agent: string) => Presenter;

/** Run each agent in a `Session` of its own, shown through `view`: the command line's crew, and the tests'. */
export function sessions(view: View, options: SessionOptions): Start {
	return (ws, name, working) => {
		const shown = view(name);
		let busy = false;
		// Each callback forwarded by name: a presenter may be a class, whose
		// methods a spread would leave behind.
		const session = new Session(
			ws,
			{
				turn: (turn) => shown.turn(turn),
				note: (text) => shown.note(text),
				show: (doc) => shown.show(doc),
				...(shown.action ? { action: (entry) => shown.action?.(entry) } : {}),
				...(shown.reset ? { reset: (fresh) => shown.reset?.(fresh) } : {}),
				busy: (what) => {
					shown.busy?.(what);
					// Only the change: `busy` fires on every token streamed.
					if (Boolean(what) === busy) return;
					busy = Boolean(what);
					working(busy);
				},
			},
			options,
		);
		return {
			get ws() {
				return session.ws;
			},
			leave: () => session.leave(),
			done: session.run(),
		};
	};
}

export class Crew {
	readonly hub: Hub;
	private readonly base: WorkspaceConfig;
	private readonly start: Start;
	private readonly live = new Map<string, Running>();
	private timer: NodeJS.Timeout | undefined;
	private syncing: Promise<void> = Promise.resolve();

	/**
	 * `base` is what an agent with no starter to copy is configured like — the
	 * project's working directory, a model — and `start` runs one agent's session.
	 */
	constructor(base: WorkspaceConfig, start: Start) {
		this.base = base;
		this.hub = new Hub(Workspace.projectDir(bottegaStore(), base.workdir));
		this.start = start;
	}

	/** What runs an agent, if this crew runs it. */
	session(name: string): Running | undefined {
		return this.live.get(name);
	}

	/** Open a session for every agent that should run and does not; leave the ones that were stopped. */
	sync(): Promise<void> {
		// Said, not swallowed: an agent whose session cannot be opened is an agent
		// that will never answer, and the host is the only one who can say so.
		this.syncing = this.syncing
			.then(() => this.once())
			.catch((error) => {
				console.error(
					`the crew could not bring every agent up: ${error instanceof Error ? error.message : String(error)}`,
				);
			});
		return this.syncing;
	}

	private async once(): Promise<void> {
		for (const agent of this.hub.agents()) {
			const running = this.live.get(agent.name);
			if (agent.stopped) {
				if (running) {
					running.leave();
					this.live.delete(agent.name);
				}
				continue;
			}
			if (running) continue;
			const ws = await openAgent(this.hub, agent, this.baseFor(agent));
			this.live.set(
				agent.name,
				this.start(ws, agent.name, (now) => {
					try {
						this.hub.setAgent(agent.name, { state: now ? "working" : "idle", stateAt: Date.now() });
					} catch {
						// The hub refusing a state is no reason to stop working.
					}
				}),
			);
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
		for (const running of leaving) running.leave();
		await Promise.all(leaving.map(({ done }) => done.catch(() => {})));
	}
}
