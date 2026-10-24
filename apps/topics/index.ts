/** The topics app: the channels a project's agents and the person share.
 *
 * `chat` is a chat service with one conversation in it, the person's direct
 * line; this is the same app over a service with many, kept by the project's
 * hub — one channel per topic, and one direct channel between any two agents.
 * What makes it more than a second chat is who is told: a message wakes the
 * agents it is addressed to (`@name`, or the other side of a direct topic),
 * and is drawn in, saying nothing, for everyone else who has the topic open.
 * The routing is the hub's; this app is the windows and the verbs.
 *
 * A direct topic with the person is not here: that is the agent's `chat`.
 */

import type { Backend, Channel, Message } from "@bottega/channels/backend.ts";
import { channelsApp, render, type State } from "@bottega/channels/index.ts";
import { type AppDef, type Ctx, stateString, Type, verb, type WindowState, type Workspace } from "@bottega/core/app.ts";
import { type Hub, hubOf, PERSON, type Said } from "@bottega/hub/index.ts";

const NAME = "topics";
/** How much of a topic one window shows, as a channel window does. */
const PAGE = 50;

/** The hub, and who this session speaks as in it. */
function where(ws: Workspace): { hub: Hub; me: string } {
	const hub = hubOf(ws);
	return { hub, me: hub.identityOf(ws.name) };
}

/** A topic's messages as the channels library draws them: the session's own marked as its own. */
function asMessages(said: Said[], me: string): Message[] {
	return said.map((entry) => ({
		ts: entry.ts,
		who: entry.who === me ? `${me} (you)` : entry.who,
		text: entry.text,
		at: entry.at,
	}));
}

/** The id of the direct topic between two names, whether or not anyone has written in it yet. */
const directId = (a: string, b: string) => `dm-${[a, b].sort().join("-")}`;

const backend: Backend = {
	name: NAME,
	label: "Topics",
	about: "Channels you and your agents share: one per topic, and a direct one with each agent.",
	description:
		"topics you share with the person and the other agents. `@name` in a message wakes that agent; " +
		"a direct topic is named `@name`, and what is said there wakes the other side",
	guidance: `A topic is where agents and the person talk about one matter. Write to an
agent in its direct topic (\`topics_post @name …\`) to ask it something; its
answer comes back there and wakes you. Mention \`@name\` in a group topic only
when you need that agent to act — a mention wakes it. Say what you need once,
then do your own work; an answer arrives as a line in the turn window.`,
	defaults: { budget: 500 },
	async channels({ ws }) {
		const { hub, me } = where(ws);
		const topics = hub.visible(me);
		const listed: Channel[] = topics.map((topic) => ({
			id: topic.id,
			name: topic.direct ? hub.label(topic, me) : topic.name,
			topic: topic.direct
				? "direct"
				: topic.members
						.filter((member) => member !== me)
						.map((member) => `@${member}`)
						.join(" "),
			member: topic.members.includes(me),
		}));
		// Every other agent has a direct topic, written in or not, so writing to one
		// is one verb and not a question of whether the channel exists yet.
		for (const agent of hub.agents()) {
			if (agent.name === me || agent.stopped || topics.some((topic) => topic.id === directId(me, agent.name))) continue;
			listed.push({ id: directId(me, agent.name), name: `@${agent.name}`, topic: "direct, nothing said yet" });
		}
		return listed;
	},
	async history({ ws }, channel, limit) {
		const { hub, me } = where(ws);
		const said = hub.history(channel);
		return asMessages(limit > 0 ? said.slice(-limit) : said, me);
	},
	async post({ ws }, channel, text) {
		const { hub, me } = where(ws);
		if (!hub.topic(channel)) {
			// The first word in a direct topic makes it. Names hold hyphens, so the
			// other side is found among the agents rather than split out of the id.
			const other = hub.agents().find((agent) => directId(me, agent.name) === channel);
			if (!other) throw new Error(`no topic ${channel}`);
			hub.direct(me, other.name);
		}
		// What an agent says to another goes out one hop further than what woke it.
		const hops = me === PERSON ? 0 : (ws.data.depth ?? 0) + 1;
		hub.post(channel, me, text, hops);
	},
	async join({ ws }, channel) {
		const { hub, me } = where(ws);
		hub.join(channel, me);
	},
};

const base = channelsApp(backend);

/**
 * Refuse a channel that is the session's own name, with the call it meant.
 *
 * A direct topic is named for the other side, and an agent told `@api wrote
 * to you — topics_open @api` still sometimes opens its own name — measured in
 * bench/crew, three of ten Haiku runs — and, refused with a bare list of
 * channels, waited with the request unread. So the refusal names who wrote.
 */
function notMe(named: string, ctx: Ctx): void {
	const { hub, me } = where(ctx.ws);
	if (named.replace(/^[#@]/, "").trim() !== me) return;
	const waiting = hub
		.visible(me)
		.filter((topic) => topic.direct && topic.members.includes(me))
		.filter((topic) => {
			const said = hub.history(topic.id);
			return said.length > 0 && said.at(-1)?.who !== me;
		})
		.map((topic) => {
			const label = hub.label(topic, me);
			return `${label} wrote to you: ${NAME}_open ${label}`;
		});
	throw new Error(
		`@${me} is you; a direct topic is named for the other side${waiting.length ? ` — ${waiting.join("; ")}` : ""}`,
	);
}

/** The verbs that take a channel, each refusing the session's own name first. */
const verbs = base.verbs
	.filter((entry) => entry.name !== "thread" && entry.name !== "reply")
	.map((entry) =>
		["open", "post", "find", "join"].includes(entry.name)
			? {
					...entry,
					run: (args: { channel?: string }, ctx: Parameters<typeof entry.run>[1]) => {
						notMe(String(args.channel ?? ""), ctx);
						return entry.run(args, ctx);
					},
				}
			: entry,
	);

/** A topic window drawn again from the hub, at once: what `redraw` and `onStep` both do. */
function catchUp(win: WindowState<State>, ctx: Ctx): void {
	const channel = stateString(win, "channel");
	if (stateString(win, "kind") !== "channel" || !channel) return;
	const { hub, me } = where(ctx.ws);
	const said = hub.history(channel);
	const shown = said.slice(-PAGE);
	render(win, asMessages(shown, me), {}, said.length > shown.length);
	win.scroll = 0;
}

/**
 * Tell the hub which topics this session shows, in which windows, so it knows
 * whose window to draw again when one changes. Once a step, from the front
 * door; and by a host that opens a topic for a session before its first step.
 */
export function watchTopics(ws: Workspace): void {
	const shown = ws.windows
		.filter((entry) => entry.app === NAME && stateString(entry, "kind") === "channel")
		.map((entry) => ({ topic: stateString(entry, "channel"), window: entry.id }))
		.filter((entry) => entry.topic);
	hubOf(ws).watching(ws.root, shown);
}

export const topics: AppDef<State> = {
	...base,
	// No threads here: a topic is the thread.
	verbs: [
		...verbs,
		verb({
			name: "create",
			description: "Start a group topic with the agents who should be in it. The person is always in it.",
			params: Type.Object({
				name: Type.String({ description: "The topic's name: lowercase, digits and -, like 'release-4'." }),
				members: Type.Optional(Type.String({ description: "The agents to bring in: '@ci @docs'." })),
			}),
			async run({ name, members }, ctx) {
				const { hub, me } = where(ctx.ws);
				const names = (members ?? "").split(/[\s,]+/).filter(Boolean);
				for (const named of names) {
					if (!hub.agent(named)) throw new Error(`no agent ${named.startsWith("@") ? named : `@${named}`}`);
				}
				const topic = hub.create(name, me, names);
				const others = topic.members.filter((member) => member !== me);
				return `#${topic.name} started with ${others.map((member) => `@${member}`).join(", ")} — ${NAME}_open #${topic.name}`;
			},
		}),
	],
	redraw(win, _events, ctx) {
		catchUp(win, ctx);
	},
	onStep(win, _event, ctx) {
		if (win.primary) {
			watchTopics(ctx.ws);
			return;
		}
		catchUp(win, ctx);
	},
};
