/** hub — where agents, topics and the person meet.
 *
 * Who is who (each agent's name and charter, and the session it lives in),
 * what is said where (topics and their histories), and who is told: a message
 * wakes whoever it is addressed to, and is drawn in for whoever is looking.
 * `docs/agents.md` is the argument; this is the local implementation, over
 * files in the project's directory, which a server can later stand in for
 * behind the same methods.
 *
 * The hub records; it runs nothing. Starting an agent writes its card, and a
 * host — the desktop, or `bottega agents run` — opens a session for it. What
 * the hub does do is write to sessions' inboxes, which is how a message
 * reaches an agent that is not looking.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type AppEvent, notify, projectDirOf, shared, type Workspace } from "@bottega/core/app.ts";

/** The person's name in every topic. One person for now; a server makes it one of several. */
export const PERSON = "user";
/** Names nobody may take: the person's, and the one that addresses everyone. */
const RESERVED = new Set([PERSON, "all", "you", "everyone"]);
const NAME = /^[a-z][a-z0-9-]{1,23}$/;
const TOPIC = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** How many agents may be running in a project at once. */
export const MAX_AGENTS = 8;
/**
 * How many agent-to-agent steps from the person's last word a message may be
 * and still wake anyone. A chain the person started — the lead asks two
 * agents, each reports back — is three; six is a conversation nobody is in.
 */
export const HOP_LIMIT = 6;
/** The app that holds topics, whose verbs a pointer line names. */
const APP = "topics";

export interface Agent {
	name: string;
	/** What it is responsible for and the rules it keeps, in the person's words. */
	charter: string;
	/** The session it lives in, once a host has opened one. */
	session?: string;
	/** Who started it: the person, or an agent's name. */
	by: string;
	at: number;
	stopped?: boolean;
	/** What its host last said it was doing, and when (epoch ms). */
	state?: "working" | "idle";
	stateAt?: number;
}

export interface Topic {
	id: string;
	/** A group topic's name, without `#`; a direct one's is its id. */
	name: string;
	members: string[];
	/** Two members, and every message is addressed to the other. */
	direct?: boolean;
	by: string;
	at: number;
}

export interface Said {
	/** The topic's own id for it: stable, unique, and the order it was said in. */
	ts: string;
	who: string;
	text: string;
	/** Unix seconds. */
	at: number;
	/** Agent-to-agent steps from the person's last word; absent is 0. */
	hops?: number;
}

/** A session showing a topic, in a window. */
interface Watch {
	topic: string;
	root: string;
	window: string;
}

const now = () => Math.floor(Date.now() / 1000);

/** The hub of the project a session belongs to. */
export function hubOf(ws: Workspace): Hub {
	return new Hub(projectDirOf(ws));
}

export class Hub {
	readonly project: string;
	readonly dir: string;
	private readonly agentsDoc;
	private readonly topicsDoc;
	private readonly watchingDoc;

	constructor(project: string) {
		this.project = project;
		this.dir = join(project, "hub");
		this.agentsDoc = shared<{ agents: Agent[] }>(join(this.dir, "agents.json"), () => ({ agents: [] }));
		this.topicsDoc = shared<{ topics: Topic[] }>(join(this.dir, "topics.json"), () => ({ topics: [] }));
		this.watchingDoc = shared<{ watching: Watch[] }>(join(this.dir, "watching.json"), () => ({ watching: [] }));
	}

	/** Changes whenever an agent or a topic does: what a window drawn from them compares. */
	stamp(): string {
		return `${this.agentsDoc.stamp()}|${this.topicsDoc.stamp()}`;
	}

	/* ── agents ─────────────────────────────────────────────────────────────── */

	agents(): Agent[] {
		return this.agentsDoc.read().agents;
	}

	agent(name: string): Agent | undefined {
		const wanted = name.replace(/^@/, "").trim();
		return this.agents().find((agent) => agent.name === wanted);
	}

	/** Declare an agent. A host opens its session; until one does, it is asleep. */
	addAgent(name: string, charter: string, by: string): Agent {
		const wanted = name.replace(/^@/, "").trim();
		if (!NAME.test(wanted)) throw new Error(`'${name}' is not a name: lowercase letters, digits and -, 2 to 24 long`);
		if (RESERVED.has(wanted)) throw new Error(`@${wanted} is reserved`);
		if (!charter.trim()) throw new Error("an agent needs a charter: what it is responsible for, and its rules");
		return this.agentsDoc.update(({ agents }) => {
			if (agents.some((agent) => agent.name === wanted)) throw new Error(`@${wanted} exists already`);
			const running = agents.filter((agent) => !agent.stopped).length;
			if (running >= MAX_AGENTS) throw new Error(`${running} agents are running here, the most a project has`);
			const agent: Agent = { name: wanted, charter: charter.trim(), by, at: now() };
			agents.push(agent);
			return agent;
		});
	}

	/** Change what is recorded of an agent: its session, its state, its charter, whether it is stopped. */
	setAgent(name: string, patch: Partial<Pick<Agent, "session" | "state" | "stateAt" | "charter" | "stopped">>): Agent {
		return this.agentsDoc.update(({ agents }) => {
			const agent = agents.find((entry) => entry.name === name.replace(/^@/, ""));
			if (!agent) throw new Error(`no agent @${name} (have: ${agents.map((a) => `@${a.name}`).join(", ") || "none"})`);
			Object.assign(agent, patch);
			if (patch.stopped === false) delete agent.stopped;
			return agent;
		});
	}

	/**
	 * A host has opened an agent's session. What was addressed to the agent
	 * while it had none is in its topics, unanswered; it is told now, one line
	 * per topic, as it would have been told then.
	 */
	attach(name: string, session: string): void {
		const agent = this.setAgent(name, { session });
		const root = this.rootOf(agent.name);
		if (!root) return;
		const watching = this.watchingDoc.read().watching;
		for (const topic of this.topics().filter((entry) => entry.members.includes(agent.name))) {
			const said = this.history(topic.id);
			const answered = said.map((entry) => entry.who).lastIndexOf(agent.name);
			const last = said
				.slice(answered + 1)
				.filter((entry) => this.addressed(topic, entry).has(agent.name))
				.at(-1);
			if (last) this.tell(topic, last, agent.name, root, true, watching);
		}
	}

	/** Who a session speaks as: the agent living in it, or, for a session that is not one, its own name. */
	identityOf(session: string): string {
		return this.agents().find((agent) => agent.session === session)?.name ?? session;
	}

	/** The directory of the session a name lives in, when it has one. */
	rootOf(name: string): string | undefined {
		if (name === PERSON) return undefined;
		const session = this.agent(name)?.session ?? name;
		const root = join(this.project, session);
		return existsSync(join(root, "workspace.json")) ? root : undefined;
	}

	/* ── topics ─────────────────────────────────────────────────────────────── */

	topics(): Topic[] {
		return this.topicsDoc.read().topics;
	}

	topic(id: string): Topic | undefined {
		return this.topics().find((topic) => topic.id === id);
	}

	/** Every topic a name can see: all of them for the person; for an agent, its own, and the group ones it may join. */
	visible(name: string): Topic[] {
		return this.topics().filter((topic) => name === PERSON || !topic.direct || topic.members.includes(name));
	}

	/** How a topic is called on someone's screen: `#eng`, or `@ci` for a direct one. */
	label(topic: Topic, viewer: string): string {
		if (!topic.direct) return `#${topic.name}`;
		const other = topic.members.find((member) => member !== viewer) ?? viewer;
		return `@${other}`;
	}

	/** A group topic; its maker and the person are always in it. */
	create(name: string, by: string, members: string[] = []): Topic {
		const wanted = name.replace(/^#/, "").trim();
		if (!TOPIC.test(wanted)) throw new Error(`'${name}' is not a topic name: lowercase letters, digits and -`);
		return this.topicsDoc.update(({ topics }) => {
			if (topics.some((topic) => topic.id === wanted)) throw new Error(`#${wanted} exists already`);
			const topic: Topic = {
				id: wanted,
				name: wanted,
				members: [...new Set([PERSON, by, ...members.map((member) => member.replace(/^@/, ""))])],
				by,
				at: now(),
			};
			topics.push(topic);
			return topic;
		});
	}

	/** The direct topic between two names, made the first time either writes to the other. */
	direct(a: string, b: string): Topic {
		const pair = [a, b].sort();
		const id = `dm-${pair.join("-")}`;
		const found = this.topic(id);
		if (found) return found;
		return this.topicsDoc.update(({ topics }) => {
			const again = topics.find((topic) => topic.id === id);
			if (again) return again;
			const topic: Topic = { id, name: id, members: pair, direct: true, by: a, at: now() };
			topics.push(topic);
			return topic;
		});
	}

	join(id: string, who: string): Topic {
		return this.topicsDoc.update(({ topics }) => {
			const topic = topics.find((entry) => entry.id === id);
			if (!topic) throw new Error(`no topic ${id}`);
			if (topic.direct && !topic.members.includes(who)) throw new Error("a direct topic has its two members");
			if (!topic.members.includes(who)) topic.members.push(who);
			return topic;
		});
	}

	private file(id: string): string {
		return join(this.dir, "topics", `${id}.jsonl`);
	}

	/** Everything said in a topic, oldest first. A torn last line is skipped, as in any log here. */
	history(id: string): Said[] {
		const path = this.file(id);
		if (!existsSync(path)) return [];
		const said: Said[] = [];
		for (const line of readFileSync(path, "utf8").split("\n")) {
			if (!line.trim()) continue;
			try {
				const entry = JSON.parse(line) as Said;
				if (typeof entry.text === "string" && typeof entry.who === "string") said.push(entry);
			} catch {
				// Half a line, from a writer that died mid-append.
			}
		}
		return said;
	}

	/** Changes when a topic's history does. */
	topicStamp(id: string): string {
		try {
			const stat = statSync(this.file(id));
			return `${stat.mtimeMs}:${stat.size}`;
		} catch {
			return "";
		}
	}

	/**
	 * Say something in a topic, and tell whoever it concerns: a wake for every
	 * agent it is addressed to — a mention, the other side of a direct topic,
	 * `@all` — unless it is too many hops from the person; the window drawn
	 * again, and nothing said, for every other member who is looking.
	 */
	post(id: string, from: string, text: string, hops = 0): Said {
		const topic = this.topic(id);
		if (!topic) throw new Error(`no topic ${id}`);
		if (!text.trim()) throw new Error("nothing to say");
		// Writing in a group topic is joining it; a direct one is closed.
		if (!topic.members.includes(from)) {
			if (topic.direct) throw new Error(`${this.label(topic, from)} is not yours to write in`);
			this.join(id, from);
			topic.members.push(from);
		}
		const said: Said = {
			ts: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
			who: from,
			text,
			at: now(),
			...(hops ? { hops } : {}),
		};
		mkdirSync(join(this.dir, "topics"), { recursive: true });
		appendFileSync(this.file(id), `${JSON.stringify(said)}\n`);
		this.route(topic, said);
		return said;
	}

	/** Who a message is addressed to, by name. */
	addressed(topic: Topic, said: Said): Set<string> {
		if (topic.direct) return new Set(topic.members.filter((member) => member !== said.who));
		const named = new Set(
			[...said.text.matchAll(/(?:^|[^\w@])@([a-z][a-z0-9-]*)/g)].map((match) => match[1] as string),
		);
		const out = new Set<string>();
		if (named.has("all") || named.has("everyone")) {
			for (const member of topic.members) if (member !== PERSON) out.add(member);
		}
		for (const name of named) {
			if (name === PERSON || this.agent(name)) out.add(name);
		}
		out.delete(said.who);
		return out;
	}

	private route(topic: Topic, said: Said): void {
		const addressed = this.addressed(topic, said);
		// Mentioning an agent in a topic it is not in brings it in: it can read
		// what it was mentioned in.
		for (const name of addressed) {
			if (!topic.members.includes(name) && name !== PERSON) {
				this.join(topic.id, name);
				topic.members.push(name);
			}
		}
		const watching = this.watchingDoc.read().watching;
		for (const member of topic.members) {
			if (member === said.who || member === PERSON) continue;
			const root = this.rootOf(member);
			if (root) this.tell(topic, said, member, root, addressed.has(member), watching);
		}
	}

	/**
	 * Tell one member's session about a message: a wake when it was addressed
	 * to them and is near enough the person, a pointer that did not wake when it
	 * is too far, the window drawn again and nothing said when it was not theirs.
	 */
	private tell(topic: Topic, said: Said, member: string, root: string, addressed: boolean, watching: Watch[]): void {
		const windows = watching
			.filter((entry) => entry.topic === topic.id && entry.root === root)
			.map((entry) => entry.window);
		const label = this.label(topic, member);
		const where = windows.length ? windows.join(", ") : `${APP}_open ${label}`;
		const hops = said.hops ?? 0;
		const event: AppEvent = {
			subject: label,
			line: "",
			urgency: "ambient",
			from: said.who,
			...(windows.length ? { refresh: windows } : {}),
			...(hops ? { hops } : {}),
		};
		if (addressed) {
			const what = topic.direct ? `@${said.who} wrote to you` : `${label}: @${said.who} mentioned you`;
			if (hops >= HOP_LIMIT) {
				// Not a wake: two agents this far from the person are talking to each
				// other, and only the person should decide that they go on.
				notify(root, APP, {
					...event,
					urgency: "notice",
					line: `${what}, ${hops} hops from the person, so it did not wake you — ${where}`,
				});
			} else notify(root, APP, { ...event, urgency: "wake", line: `${what} — ${where}` });
		} else if (windows.length) {
			notify(root, APP, { ...event, line: `${label}: @${said.who} wrote` });
		}
	}

	/* ── who is looking at what ────────────────────────────────────────────── */

	/** A session shows a topic in a window, and is to be told when it changes. */
	watch(topic: string, root: string, window: string): void {
		const known = this.watchingDoc
			.read()
			.watching.some((entry) => entry.topic === topic && entry.root === root && entry.window === window);
		if (known) return;
		this.watchingDoc.update(({ watching }) => {
			if (!watching.some((entry) => entry.topic === topic && entry.root === root && entry.window === window))
				watching.push({ topic, root, window });
		});
	}

	/** A session shows exactly these topic windows now; forget any other it was said to show. */
	watching(root: string, shown: { topic: string; window: string }[]): void {
		const current = this.watchingDoc.read().watching.filter((entry) => entry.root === root);
		const same =
			current.length === shown.length &&
			shown.every((want) => current.some((entry) => entry.topic === want.topic && entry.window === want.window));
		if (same) return;
		this.watchingDoc.update((doc) => {
			doc.watching = [
				...doc.watching.filter((entry) => entry.root !== root),
				...shown.map((want) => ({ ...want, root })),
			];
		});
	}
}
