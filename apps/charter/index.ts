/** The charter app: what an agent is responsible for and the rules it keeps.
 *
 * Written by the person, kept by the project's hub, and on the agent's screen
 * for as long as the agent exists: locked, so it cannot be closed, and with
 * no smallest useful size, so the allocator never stands it down. That is the
 * point of it being a window. A standing rule said once in the conversation
 * scrolls off a small conversation window and is gone; in the charter it
 * stays at any budget, and an edit to it is on the very next screen.
 *
 * Read fresh at every render, so it never shows an older charter than the
 * hub holds. It has no verbs: the agent is held to it, and does not write it.
 */

import type { AppDef } from "@bottega/core/app.ts";
import { hubOf } from "@bottega/hub/index.ts";

export const charter: AppDef = {
	name: "charter",
	label: "Charter",
	about: "What this agent is responsible for, and the rules it keeps — written by you.",
	summary:
		"what you are responsible for and the rules you keep, written by the person: it stays on the screen, " +
		"and you neither close nor change it — when a request conflicts with it, say so",
	// An agent's, not a chat's: the host that opens an agent's session turns it on.
	unlisted: true,
	defaults: { budget: 300, locked: true },
	openAtStart: "",
	verbs: [],
	open(_arg, win) {
		win.title = "your charter";
	},
	status(_win, ctx) {
		const hub = hubOf(ctx.ws);
		const me = hub.identityOf(ctx.ws.name);
		return hub.agent(me) ? `@${me}` : "";
	},
	body(_win, ctx) {
		const hub = hubOf(ctx.ws);
		const agent = hub.agent(hub.identityOf(ctx.ws.name));
		if (!agent) return ["(this session is not an agent, so it has no charter)"];
		return agent.charter.split("\n");
	},
};
