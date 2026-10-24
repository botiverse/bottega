/** The agents app: the agents of a project, and the way to start and stop one.
 *
 * An agent is a session that does not end, with a charter and a name
 * (`docs/agents.md`). Starting one writes it into the project's hub with the
 * charter it is held to; a host opens its session. Asking it something is not
 * a verb of this app: it is writing to it in its direct topic, where its answer
 * comes back and wakes you. What this app adds is the roster — every agent,
 * what it is for, whether it is working, and the last thing it said to you —
 * drawn from the hub at every render, so it is never a stale copy.
 */

import { type AppDef, type Ctx, Type, verb } from "@bottega/core/app.ts";
import { type Agent, type Hub, hubOf, PERSON } from "@bottega/hub/index.ts";

const NAME = "agents";
/** How long a host's word that an agent is working is believed without another. */
const WORKING_FOR_MS = 10 * 60_000;

function where(ctx: Ctx): { hub: Hub; me: string } {
	const hub = hubOf(ctx.ws);
	return { hub, me: ctx.actor === "user" ? PERSON : hub.identityOf(ctx.ws.name) };
}

const clip = (text: string, width: number) => {
	const line = text.replace(/\s+/g, " ").trim();
	return line.length > width ? `${line.slice(0, width - 1)}…` : line;
};

function clock(at: number): string {
	const when = new Date(at * 1000);
	return `${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}`;
}

/** Where an agent stands, in a word. */
function state(agent: Agent): string {
	if (agent.stopped) return "stopped";
	if (!agent.session) return "asleep — no host has opened it";
	if (agent.state === "working" && Date.now() - (agent.stateAt ?? 0) < WORKING_FOR_MS) return "working";
	return "idle";
}

/** One agent, as the roster shows it to `me`. */
function line(hub: Hub, agent: Agent, me: string): string {
	const head = `@${agent.name}${agent.name === me ? " (you)" : ""} — ${clip(agent.charter.split("\n")[0] ?? "", 60)}`;
	const parts = [head, state(agent)];
	if (agent.name !== me) {
		const direct = hub.topic(`dm-${[agent.name, me].sort().join("-")}`);
		const last = direct ? [...hub.history(direct.id)].reverse().find((said) => said.who === agent.name) : undefined;
		if (last) parts.push(`last to you ${clock(last.at)}: "${clip(last.text, 70)}"`);
	}
	return parts.join(" · ");
}

export const agents: AppDef = {
	name: NAME,
	label: "Agents",
	about: "The project's agents: each owns a matter, under a charter you write.",
	summary:
		"the project's agents, each owning a matter under its charter: who is working, and what each last said to you",
	defaults: { budget: 300, locked: true, volatile: true },
	openAtStart: "",
	verbs: [
		verb({
			name: "start",
			description:
				"Start an agent to own a matter: a name, and a charter saying what it is responsible for and the rules " +
				"it keeps. Then write to it in its direct topic.",
			params: Type.Object({
				name: Type.String({ description: "Its name, lowercase: 'ci', 'release-notes'." }),
				charter: Type.String({
					description: "What it is responsible for and the rules it keeps, as you would brief a colleague.",
				}),
			}),
			run({ name, charter }, ctx) {
				const { hub, me } = where(ctx);
				const agent = hub.addAgent(name, charter, me);
				if (me !== PERSON) hub.direct(me, agent.name);
				return `@${agent.name} started — a host opens its session; write to it with topics_post @${agent.name} "…"`;
			},
		}),
		verb({
			name: "stop",
			description: "Stop an agent you started; its session stays, asleep, and what it said stays in its topics.",
			params: Type.Object({ name: Type.String({ description: "The agent: '@ci'." }) }),
			run({ name }, ctx) {
				const { hub, me } = where(ctx);
				const agent = hub.agent(name);
				if (!agent) throw new Error(`no agent ${name}`);
				if (me !== PERSON && agent.by !== me) throw new Error(`@${agent.name} was started by @${agent.by}, not you`);
				hub.setAgent(agent.name, { stopped: true });
				return `@${agent.name} stopped`;
			},
		}),
		verb({
			name: "list",
			description: "Look at the roster again. It is drawn fresh at every step anyway.",
			navigation: true,
			run(_args, ctx) {
				const { hub } = where(ctx);
				const running = hub.agents().filter((agent) => !agent.stopped);
				return `${running.length} agent(s) running`;
			},
		}),
	],
	open(_arg, win) {
		win.title = "who owns what";
	},
	status(_win, ctx) {
		const running = hubOf(ctx.ws)
			.agents()
			.filter((agent) => !agent.stopped).length;
		return running ? `${running} running` : "none";
	},
	body(_win, ctx) {
		const { hub, me } = where(ctx);
		const all = hub.agents();
		if (!all.length) return [`(no agents yet — ${NAME}_start gives a matter an owner)`];
		const ordered = [...all.filter((agent) => !agent.stopped), ...all.filter((agent) => agent.stopped)];
		return ordered.map((agent) => line(hub, agent, me));
	},
};
