/** #ops, the team channel of the stream: people and other agents post here, and so may the agent.
 *
 * A bench-local app on the channels framework, solo like `chat` but not the
 * conversation: the owed-reply guard watches the person's DM only, as a
 * channel in a real Slack would not be watched. Its log is a file beside the
 * session; what somebody else says is appended, the window drawn again, and
 * the inbox told, so the turn window points at it before the next step.
 */

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Backend, Message } from "@bottega/channels/backend.ts";
import { channelsApp, redraw } from "@bottega/channels/index.ts";
import { ctxOf, registerApps, type Urgency, type Workspace } from "@bottega/core/app.ts";
import { notify } from "@bottega/core/inbox.ts";

const NAME = "team";
const CHANNEL = "ops";

/** How the agent is named in the channel, as `chat` names it. */
const AGENT = "agent (you)";

interface Line {
	who: string;
	text: string;
	step: number;
	at: number;
}

const pathOf = (ws: Workspace) => join(ws.root, "team.jsonl");

/** Everything said in #ops, oldest first. */
export function teamLog(ws: Workspace): Line[] {
	const path = pathOf(ws);
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as Line);
}

function append(ws: Workspace, who: string, text: string, step: number): void {
	appendFileSync(pathOf(ws), `${JSON.stringify({ who, text, step, at: Date.now() } satisfies Line)}\n`);
}

const asMessages = (lines: Line[]): Message[] =>
	lines.map((line, n) => ({ ts: String(n + 1), who: line.who === "agent" ? AGENT : line.who, text: line.text }));

const backend: Backend = {
	name: NAME,
	label: "Team",
	about: "#ops, the team's channel.",
	description:
		"#ops, the team's channel: colleagues and other agents post here, and a message meant for you names " +
		"@bottega — the `agent (you):` lines are what you have said",
	solo: true,
	defaults: { budget: 300, locked: true, maxContent: 8_000, minContent: 120 },
	async channels() {
		return [{ id: CHANNEL, name: CHANNEL, member: true }];
	},
	async history({ ws }, _channel, limit) {
		const lines = teamLog(ws);
		return asMessages(limit > 0 ? lines.slice(-limit) : lines);
	},
	async post({ ws, step }, _channel, text) {
		append(ws, "agent", text, step);
	},
};

export const team = { ...channelsApp(backend), openAtStart: CHANNEL };
registerApps(team);

/** Somebody else posts in #ops: into the log, onto the window, and a pointer in the turn window. */
export function teamSays(ws: Workspace, who: string, text: string, urgency: Urgency): void {
	append(ws, who, text, ws.data.step);
	redraw(backend, ctxOf(ws, "user", team), asMessages(teamLog(ws)));
	notify(ws.root, NAME, { subject: `#${CHANNEL}`, line: `${who}: ${text}`, urgency, from: who });
}
