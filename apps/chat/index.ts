/** The chat app: the person you are working for, as a chat service with one
 * conversation in it.
 *
 * Every other backend is a proxy for something across a network. This one is a
 * proxy for a file in this process — `conversation.jsonl` beside the session —
 * and it exists to make one claim testable: that talking to the user and talking
 * to a Slack channel are the same act, and differ only in who is holding the
 * messages.
 *
 * What that buys is not the code it saves, which is little. It is that "somebody
 * said something to you" becomes one kind of event with one shape, whether they
 * said it in the terminal, in the GUI, or in a channel — which is the thing an
 * agent that lives in more than one place has to have.
 *
 * It is `solo`, so nothing here is ever named: `chat_post(text)`, not
 * `chat_post(channel, text)`. Speaking to the person is the most frequent thing
 * the agent does all session, and a channel name it has no choice about would be
 * a tax on every turn and a new way to send a message nowhere.
 *
 * It is also the app that holds the session's conversation, which is a role
 * rather than a name: core asks whichever enabled app has one to take the
 * person's words, to say whether an action was the agent speaking, and for the
 * transcript. The log that answers all three is this app's state, in `log.ts`.
 */

import type { Backend, Message } from "@bottega/channels/backend.ts";
import { channelsApp, redraw, type State } from "@bottega/channels/index.ts";
import { type AppDef, type Conversation, type Ctx, type Turn, tailOf } from "@bottega/core/app.ts";
import { append, conversation } from "./log.ts";

const NAME = "chat";

/** The one conversation. Named for the person, because that is who is in it. */
const ONE = "user";

/**
 * How the agent is named in the window it reads: as what it is and as itself,
 * so no line is ambiguous about either.
 */
export const AGENT = "agent (you)";

/**
 * A turn, as a message.
 *
 * `who` is the backend's vocabulary, not the log's: a channels window shows
 * `agent (you):` for the agent and `user` for the person, and the log says
 * `agent` and `user`. The id doubles as the timestamp because a turn has no
 * other stable name a reply could point at.
 */
function asMessages(turns: Turn[]): Message[] {
	return turns.map((turn) => ({
		ts: turn.id,
		who: turn.who === "agent" ? AGENT : "user",
		text: turn.text,
		...(turn.at ? { at: turn.at } : {}),
	}));
}

const localBackend: Backend = {
	name: NAME,
	label: "Chat",
	about: "Your conversation with the agent.",
	description: "your conversation with the user — the `agent (you):` lines are what you have already said",
	solo: true,
	guidance: `The person can type while you are working. What they say lands in the chat
window, so a correction, an answer or a new requirement may be waiting there —
read it before carrying on with your plan. Not every message is work: a
greeting, a question, an acknowledgement takes one \`chat_post\` and that is the
whole of it — once your reply is the last line of the conversation and they
have said nothing since, there is nothing to do.`,
	// The conversation's layout was argued out long before this app existed and
	// none of it changed: it cannot be closed, it is small by default, and it is
	// capped because it grows without the agent choosing to grow it.
	defaults: { budget: 350, locked: true, maxContent: 12_000, minContent: 120 },
	async channels() {
		return [{ id: ONE, name: ONE, member: true }];
	},
	// No `config`: the service is this session, and the context says which.
	async history({ ws }, _channel, limit) {
		const turns = conversation(ws);
		return asMessages(limit > 0 ? turns.slice(-limit) : turns);
	},
	async post({ ws, step }, _channel, text) {
		append(ws, "agent", text, step);
		// Nothing to warn about: there is no service to drop anything on the way.
		return undefined;
	},
	async pins(ctx) {
		return pinsOf(ctx);
	},
};

/**
 * What the conversation keeps pinned: every line the person wrote, so none of
 * it scrolls off while the agent's own replies do. A rule said in passing is
 * the line a long session loses: on the marathon week at 16k, Claude Haiku 5.5
 * kept 75% of 302 rule checks with only the opening message pinned and 95% with
 * every line of the person's, and answered 12–13 of 18 questions about earlier
 * days against 18.
 */
function pinsOf(ctx: Ctx): Message[] {
	// The opening message stays whatever else must give way; the lines after it
	// yield, oldest first, once the pins outgrow their share of the screen.
	return asMessages(conversation(ctx.ws).filter((turn) => turn.who === "user")).map((message, index) =>
		index ? { ...message, yields: true } : message,
	);
}

/** The person said something: into the log first, then onto the window the agent reads. */
function hear(text: string, ctx: Ctx): void {
	append(ctx.ws, "user", text, ctx.step);
	redraw(localBackend, ctx, asMessages(conversation(ctx.ws)), pinsOf(ctx));
}

const SPEAK = `${NAME}_post`;

/** Whether an action is the agent posting to the person. */
function said(action: { name: string; arguments?: Record<string, unknown> }): boolean {
	return action.name === SPEAK;
}

const role: Conversation = { speak: `\`${SPEAK}\``, hear, said, turns: conversation };

export const chat = {
	...channelsApp(localBackend),
	openAtStart: ONE,
	conversation: role,
	// Two readings of one conversation. `turns` is the log, for the person's
	// screen; `lines` is the buffer, for the agent's — the very lines the model
	// reads, so that screen shows what was shown. A recording keeps this too,
	// and one that could not show what was said would be a recording of a
	// conversation with the conversation missing.
	snapshot(win, ctx) {
		return { turns: conversation(ctx.ws), lines: tailOf(win.lines).lines, more: win.state.more === true };
	},
} satisfies AppDef<State>;
