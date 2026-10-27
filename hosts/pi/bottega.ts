/** bottega as a pi extension: pi's loop, pi's screen, the world from core.
 *
 * pi owns the model call, the TUI, the session file and the retries. This
 * extension owns what the model *sees*: before every call it throws pi's
 * transcript away and hands over one rendered screen of the workspace's
 * windows, exactly as bottega's own loop would. The tools are core's, registered
 * under their own names (five of them shadow pi's builtins), and each one
 * applies its action to the workspace the way the loop does. What pi keeps in
 * its session file is the person's messages and the model's replies — a
 * transcript for a person to scroll — while the workspace on disk is the
 * record the agent runs on, frames and journal included.
 *
 * So a step here is the same step as in bottega: `beginStep` before the call,
 * `finishStep` after the turn. What differs is who asks the model.
 *
 *     pi -e path/to/bottega.ts
 *
 * Headless, it also honours the runtime contract a bench relies on: with
 * `BOTTEGA_TRACE_DIR` set every step is traced, and with `BOTTEGA_RESULT_FILE`
 * set the run's summary is written when the agent settles — the same files a
 * `bottega solve` leaves, so the same reader measures both.
 *
 *     BOTTEGA_RESULT_FILE=result.json pi -p -e path/to/bottega.ts "the task" < /dev/null
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_APPS } from "@bottega/apps/index.ts";
import { bootstrapWorkspace, personActs, toolsFor } from "@bottega/core/actions.ts";
import { type Action, getApp, missingConfig } from "@bottega/core/app.ts";
import type { Feature } from "@bottega/core/features.ts";
import { overheadTokens, systemPrompt } from "@bottega/core/prompt.ts";
import { resultFile, summarize, traceMeta, writeResult } from "@bottega/core/record.ts";
import { renderWorkspace } from "@bottega/core/render.ts";
import { isSpeaking, personSays } from "@bottega/core/roles.ts";
import { applyCall, type BegunStep, beginStep, finishStep, runEnded, settledOutcome } from "@bottega/core/step.ts";
import { envStore, type Store } from "@bottega/core/store.ts";
import { scaleOf, startCount } from "@bottega/core/tokens.ts";
import {
	DEFAULT_CONTEXT_BUDGET,
	screenBudget,
	steadyBudget,
	Workspace,
	type WorkspaceConfig,
} from "@bottega/core/workspace.ts";
import { installApps } from "@bottega/host/apps.ts";
import { hostStore } from "@bottega/host/store.ts";
import { familyRatios, rememberTokens, tokenPrior } from "@bottega/host/tokens.ts";
import type { JsonObject, ToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

/** What `BOTTEGA_CONTEXT` asks the request to cost, as `bottega --context` does; a bench sets it so two runtimes get one screen. */
function contextAsked(): number | undefined {
	const raw = Number(process.env.BOTTEGA_CONTEXT);
	return Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

// The machine's whole set, assembled once for every host: the standard apps, the ones that ship, the ones installed.
await installApps();

/** The provider name a workspace carries when pi asks the model. */
const PROVIDER = "pi";

/**
 * A fresh screen every step. Core's default, the screen kept as a transcript
 * within a turn, was measured in bottega's own loop and never under pi's,
 * whose loop owns the turn; until it is, this runtime keeps what it was
 * measured with.
 */
const FEATURES: Feature[] = ["fresh-screen"];

/**
 * The apps a session gets: every standard one, and Slack when it is configured
 * — its settings are what its schema declares, and this runtime's store is the
 * environment, so that means `BOTTEGA_KEY_SLACK_TOKEN` is set — or exactly what
 * `BOTTEGA_APPS` names, which is how a bench hands every runtime the same set.
 * Nothing else is configured; this runtime exists to show the apps run anywhere
 * and to run the local ones on a bench. The tools are core's, one per verb of
 * every standard app, fixed at load from the same app set the workspace gets.
 */
function appsFor(): string[] {
	const named = process.env.BOTTEGA_APPS?.split(",")
		.map((name) => name.trim())
		.filter(Boolean);
	if (named?.length) return named;
	return missingConfig(store(), getApp("slack")).length === 0 ? [...DEFAULT_APPS, "slack"] : [...DEFAULT_APPS];
}

/**
 * How big a screen this session may draw: core's two bounds, with the model
 * pi is running rather than one looked up in a catalog. The policy is the
 * model's whole window — this runtime has no `--context`, and a person using
 * pi is not sweeping a hyperparameter — so the physics is what binds.
 */
function screenFor(ctx: ExtensionContext, ws: Workspace): number {
	const { config, tokens } = ws.data;
	return screenBudget(
		{ ...config, model: ctx.model, tokens: tokens ? scaleOf(tokens) : null },
		overheadTokens(config.apps, config.instructions, config.features),
	);
}

/**
 * Count the session's tokens for the model pi is running, keyed as bottega
 * keys them, `<provider>/<model>`, so the two front ends share what the
 * machine learned — or, off the machine, start from the model's family and
 * keep nothing. A model pi swapped in starts a count of its own; pi's offline
 * stand-in, whose counts are made up, starts none.
 */
function countTokens(ctx: ExtensionContext, ws: Workspace): void {
	const model = ctx.model && ctx.model.provider !== "faux" ? `${ctx.model.provider}/${ctx.model.id}` : null;
	if (!model) delete ws.data.tokens;
	else if (ws.data.tokens?.model !== model) {
		ws.data.tokens = startCount(model, onTheMachine() ? tokenPrior(model) : familyRatios(model));
	}
}

/**
 * Where this extension keeps its sessions: under pi's own directory, because a
 * pi user configures pi, not another program. What a person has told an app —
 * a token, an endpoint — is the machine's, so it is the same here as in the
 * desktop. `PI_BOTTEGA_HOME` moves the sessions; moved on its own, with
 * `BOTTEGA_HOME` left alone, this is a test or a bench container, configured
 * by its environment and touching nothing of the person's.
 */
function store(): Store {
	const moved = process.env.PI_BOTTEGA_HOME;
	if (!onTheMachine()) return envStore(moved as string);
	return hostStore(moved ?? join(homedir(), ".pi", "agent", "bottega"));
}

/** Whether this is a person's pi, sharing the machine's store, rather than a test or a bench container. */
function onTheMachine(): boolean {
	return !process.env.PI_BOTTEGA_HOME || Boolean(process.env.BOTTEGA_HOME);
}

/** One workspace per pi session, in this extension's store. */
async function openWorkspace(ctx: ExtensionContext): Promise<Workspace> {
	const name = `pi-${ctx.sessionManager.getSessionId()}`;
	// Open what exists; create only what does not. A workspace that exists and
	// fails to open is a person's session with something wrong in it, and the
	// error is the right answer — not a fresh workspace quietly put in its place.
	if (Workspace.sessions(store(), ctx.cwd).some((session) => session.id === name)) {
		const ws = Workspace.open(store(), name, ctx.cwd);
		// The model may have changed since the session was last open; the screen
		// budget follows it.
		ws.data.config.model = ctx.model?.id ?? ws.data.config.model;
		ws.data.config.contextBudget = contextAsked() ?? ctx.model?.contextWindow ?? DEFAULT_CONTEXT_BUDGET;
		// A session kept before the default changed carries no features, which now means the other context.
		ws.data.config.features = FEATURES;
		countTokens(ctx, ws);
		ws.data.viewport.budget = screenFor(ctx, ws);
		return ws;
	}
	const config: WorkspaceConfig = {
		provider: PROVIDER,
		model: ctx.model?.id ?? null,
		workdir: ctx.cwd,
		apps: appsFor(),
		order: "stable",
		contextBudget: contextAsked() ?? ctx.model?.contextWindow ?? DEFAULT_CONTEXT_BUDGET,
		instructions: null,
		features: FEATURES,
	};
	// Sized once it is counting, which takes a workspace to count in.
	const ws = await bootstrapWorkspace(name, config, { store: store(), cwd: ctx.cwd });
	countTokens(ctx, ws);
	ws.data.viewport.budget = screenFor(ctx, ws);
	ws.save();
	return ws;
}

/** What a chat post says, without the verb. */
function spoken(args: Record<string, unknown>): string {
	return String(args.input ?? "").replace(/^\s*post\b\s*/, "");
}

/** The arguments of a call on one line, for the row the TUI draws. */
function argsLine(args: Record<string, unknown>): string {
	return Object.entries(args)
		.map(([key, value]) => {
			const text = typeof value === "string" ? value : JSON.stringify(value);
			const flat = text.replace(/\s+/g, " ");
			return `${key}=${flat.length > 60 ? `${flat.slice(0, 57)}…` : flat}`;
		})
		.join(" ");
}

export default function (pi: ExtensionAPI) {
	// The app set is the environment's to name, read when the extension is
	// loaded into pi; the tools follow it, so a bench that names three apps
	// hands the model three apps' tools.
	const tools = toolsFor(appsFor());
	const toolNames = tools.map((tool) => tool.name);
	let ws: Workspace | undefined;
	/** The step in flight: begun at the last `context`, finished at `turn_end`. */
	let begun: BegunStep | undefined;
	let actions: Action[] = [];
	/** Why the world says the run is over, once it does; what the summary reports. */
	let ended: string | null = null;
	let traced = false;
	/** A turn started by the person acting on an app, not by their saying anything. */
	let waking = false;
	const apps = () => ws?.data.config.apps ?? DEFAULT_APPS;

	function status(ctx: ExtensionContext): void {
		if (!ws) return;
		const screen = begun ? begun.total : 0;
		ctx.ui.setStatus(
			"bottega",
			`bottega · step ${ws.data.step} · ${ws.onScreen().length} windows · screen ${screen}/${ws.data.viewport.budget}`,
		);
	}

	// core's tools, one for one. Five of them shadow pi's builtins by name, which
	// is the point: the system prompt is core's and names them; the renderers are
	// ours because pi's expect the shape of its own results.
	for (const tool of tools) {
		pi.registerTool({
			name: tool.name,
			label: tool.name,
			description: tool.description,
			// The same TypeBox schema, typed by two packages that each vendor their
			// own TypeBox; structurally identical, nominally strangers.
			parameters: tool.parameters as never,
			async execute(toolCallId, params) {
				if (!ws) throw new Error("bottega: no workspace open for this session");
				const args = (params ?? {}) as JsonObject;
				const call: ToolCall = { type: "toolCall", id: toolCallId, name: tool.name, arguments: args };
				// Applied now, saved at `turn_end`: `finishStep` writes the workspace
				// once the step is whole, so a call that lands and a turn that then
				// fails leave the file where the last finished step left it.
				const applied = await applyCall(ws, tools, call);
				actions.push(applied);
				// Speaking is an action in the chat app, and the model's loose text is
				// nobody's message — so what the person should read is the post, shown
				// in pi's transcript as a message of its own rather than as a tool row.
				if (isSpeaking(apps(), applied) && !applied.note.includes("rejected")) {
					pi.sendMessage({ customType: "bottega-chat", content: spoken(args), display: true });
				}
				return { content: [{ type: "text", text: applied.note }], details: {} };
			},
			renderCall(args, theme) {
				const a = (args ?? {}) as Record<string, unknown>;
				if (isSpeaking(apps(), { name: tool.name, arguments: a }))
					return new Text(`${theme.fg("accent", "chat")} ${spoken(a)}`, 0, 0);
				return new Text(`${theme.fg("accent", tool.name)} ${argsLine(a)}`, 0, 0);
			},
			renderResult(result, _options, theme) {
				const first = result.content[0];
				const note = first && first.type === "text" ? first.text : "";
				return new Text(theme.fg("muted", note), 0, 0);
			},
		});
	}

	pi.on("session_start", async (_event, ctx) => {
		ws = await openWorkspace(ctx);
		begun = undefined;
		actions = [];
		pi.setActiveTools(toolNames);
		status(ctx);
	});

	pi.on("session_shutdown", async () => {
		ws?.save();
	});

	// Nothing accumulates, so there is nothing to compact. pi's threshold is
	// measured on its own transcript, which the model never sees.
	pi.on("session_before_compact", async () => ({ cancel: true }));

	// The person spoke: into the chat window, where the agent will see it. Unless
	// the turn was started by `/act`, which already put what they did where the
	// agent will see it — the journal and the app's window — and said nothing.
	pi.on("before_agent_start", async (event, ctx) => {
		if (!ws) ws = await openWorkspace(ctx);
		// A new run is a new step: a screen rendered for a call that never came
		// back — an abort — is not what the model should see now.
		begun = undefined;
		ended = null;
		if (waking) waking = false;
		// pi also starts a run for a custom message sent with `triggerTurn`; that
		// is not the person speaking, and it has no prompt to post.
		else if (event.messageType === "user" && event.prompt.trim()) {
			personSays(ws, event.prompt, ws.data.step);
			ws.save();
			// Stamp the recording with what this run is, once, before the first
			// step — what `bottega solve` does, so a trace from here replays the same.
			if (!traced) {
				traced = true;
				traceMeta(ws, event.prompt);
			}
		}
		return {
			systemPrompt: systemPrompt(
				ws.data.config.apps,
				ws.data.config.instructions ?? undefined,
				ws.data.config.features,
			),
		};
	});

	// Before every model call: what core's context strategy shaped — one screen
	// and nothing else, or a kept transcript and the changes. A retry of the same
	// step reuses what it already rendered.
	pi.on("context", async (_event, ctx) => {
		if (!ws) return;
		if (!begun) begun = beginStep(ws);
		status(ctx);
		return { messages: begun.messages };
	});

	// The model answered and its tools ran: the step is over, record it. pi
	// ends the run itself when the agent yields; when the agent circles, the
	// world says so and this is where the run is ended for it — the render has
	// warned it for several steps already, and the rest of the budget is not
	// worth spending on the same call with the same result.
	pi.on("turn_end", async (event, ctx) => {
		if (!ws || !begun) return;
		const message = event.message;
		if (message.role !== "assistant") return;
		const report = await finishStep(ws, begun, { message, actions });
		// What the step taught about the model, kept for the next session and
		// spent on the next screen.
		if (ws.data.tokens) {
			if (onTheMachine()) rememberTokens(ws.data.tokens);
			ws.data.viewport.budget = steadyBudget(ws.data.viewport.budget, screenFor(ctx, ws));
			ws.save();
		}
		const called = actions.length > 0;
		begun = undefined;
		actions = [];
		status(ctx);
		ended = runEnded(report);
		if (ended && !report.idle) {
			ctx.ui.notify(`bottega: ${ended} — stopping the run`, "warning");
			ctx.abort();
		} else if (ended && called) {
			// The agent yielded with `wait`. pi ends a run when a turn made no
			// calls; this one did, so it would call the model again with the
			// tool's result. The world has ended the run: stop pi's loop for it.
			ctx.abort();
		}
	});

	// The run is over: leave the summary a bench reads, if one was asked for.
	// `agent_end` may fire before a retry or a queued follow-up, and the file is
	// rewritten each time, so what is left is the state at the last ending. A
	// run the world did not end — the person did, or pi did — is reported by
	// whether the agent ever spoke, the way a yielded one is. With no file asked
	// for, nothing is summed: the sum reads every frame, which in a session that
	// never stops is past what one string can hold.
	pi.on("agent_end", async () => {
		if (!ws) return;
		ws.save();
		if (resultFile()) writeResult(summarize(ws, ended ?? settledOutcome(ws.data.spoke ?? false), ws.data.step));
	});

	// The person's hands on an app, from the terminal: `/act board add "ship 0.2"`.
	// The same door the agent's actions go through, marked as theirs, and a turn
	// for the agent to look at what changed — through the user-prompt path, since
	// that is the one that carries core's system prompt.
	pi.registerCommand("act", {
		description: 'Act on an app as yourself: /act <app> <input>, e.g. /act board add "write the changelog"',
		handler: async (args, ctx) => {
			if (!ws) {
				ctx.ui.notify("bottega: no workspace yet", "warning");
				return;
			}
			const m = /^\s*(\S+)\s+([\s\S]*)$/.exec(args);
			if (!m) {
				ctx.ui.notify("usage: /act <app> <input>", "warning");
				return;
			}
			const [, app = "", input = ""] = m;
			// Not in the middle of the agent's step: the world changes between
			// steps, as it does on the desktop, so what the agent looked at when
			// it decided is what it acted on.
			await ctx.waitForIdle();
			const call: ToolCall = { type: "toolCall", id: `act-${Date.now()}`, name: "app", arguments: { app, input } };
			// A refusal is a line in the app's own window, as it is for the agent,
			// and the journal has the act either way — so the world changed, and
			// the agent is woken to look, refusal included, as on the desktop.
			const result = await personActs(ws, call);
			ws.save();
			ctx.ui.notify(result.note, "info");
			waking = true;
			pi.sendUserMessage(`(user · ${app} ${input.trim()})`);
		},
	});

	// The agent's screen, as text: the very prompt the next call would carry.
	pi.registerCommand("screen", {
		description: "What the agent is looking at: its screen, as the model reads it",
		handler: async (_args, ctx) => {
			if (!ws) {
				ctx.ui.notify("bottega: no workspace yet", "warning");
				return;
			}
			pi.sendMessage({ customType: "bottega-screen", content: renderWorkspace(ws), display: true });
		},
	});

	pi.registerCommand("bottega", {
		description: "Where this session's workspace is, and how big its screen is",
		handler: async (_args, ctx) => {
			if (!ws) {
				ctx.ui.notify("bottega: no workspace yet", "warning");
				return;
			}
			const lines = [
				`workspace ${ws.root}`,
				`step ${ws.data.step} · ${ws.windows.length} windows (${ws.onScreen().length} on screen) · screen budget ${ws.data.viewport.budget} tokens`,
				`apps ${ws.data.config.apps.join(", ")}`,
			];
			ctx.ui.notify(lines.join("\n"), "info");
		},
	});
}
