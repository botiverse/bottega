/** Workspaces as files: making one, describing one, listing them.
 *
 * Split from `agent.js` because these are questions about a *directory* — what
 * chats are in it, what a new one should be configured with, which providers
 * there is a key for — and none of them need a running agent. `agent.js` is the
 * other half: one live session and the events it produces. They were one file
 * doing four jobs, and the rail's listing kept being read as part of the loop.
 */

import { statSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_APPS } from "@bottega/apps/index.ts";
import { getApp, knownApps, missingConfig, usageOf } from "@bottega/core/app.ts";
import { openingLine } from "@bottega/core/roles.ts";
import { Workspace } from "@bottega/core/workspace.ts";
import { installApps, remoteApps, signedIn } from "@bottega/host/apps.ts";
import { bottegaStore } from "@bottega/host/store.ts";
import { CHATGPT_MODEL, CHATGPT_PROVIDER, hasChatGPTLogin } from "../../src/chatgpt.ts";
import { createWorkspace as newWorkspace, newWorkspaceConfig, screenFor as screenOf } from "../../src/config.ts";
import { offered } from "../../src/keys.ts";
import { allModels, FAUX_PROVIDER } from "../../src/models.ts";
import { THINKING_LEVELS } from "../../src/runtime.ts";
import { readSettings } from "../../src/settings.ts";

await installApps();

/**
 * A context is a budget, not a capacity, and 64k is a working desk.
 *
 * bottega's own default is 256k because a harness being measured should be given
 * the whole window. Somebody talking to an agent wants the cheaper, faster,
 * sharper screen — and the point of this experiment is that a bounded screen
 * forces useful choices, which a quarter-million-token one does not.
 */
export const DEFAULT_CONTEXT = 64_000;

/** A person is waiting on the answer and wants it thought about; the bench's `off` is `config.ts`'s to explain. */
const DEFAULT_THINKING = "medium";

/**
 * Whichever offered provider has a key, and the best model it has.
 *
 * A person opening this app has not passed `--provider`, and asking them to
 * before they can say anything is the kind of thing a harness does and an app
 * does not. `PROVIDERS` is already in the order they are worth reaching for, so
 * this is the first one that can answer — and the model each one defaults to is
 * `keys.ts`'s to say, beside the key that unlocks it.
 */
function defaultTarget() {
	const ready = offered().find((provider) => process.env[provider.env]);
	// `provider`, not `id`: a row is a brand and pi's provider is the service the
	// key is for — `moonshot` is what the panel calls it, `moonshotai-cn` is what
	// a workspace has to say.
	if (ready) return { provider: ready.provider, model: ready.model };
	// No key, but a ChatGPT plan Codex is signed in to: that is a provider too,
	// and the one somebody with no key most likely already pays for.
	return hasChatGPTLogin() ? { provider: CHATGPT_PROVIDER, model: CHATGPT_MODEL } : null;
}

/**
 * How much screen a configuration affords. A session made before contexts were
 * recorded carries none, and gets this front end's default rather than bottega's.
 */
export function screenFor(config) {
	return screenOf({ ...config, contextBudget: config.contextBudget ?? DEFAULT_CONTEXT });
}

/**
 * A fresh session in `workdir`, with the model and apps picked for it — over
 * the settings — on a working desk of a context with reasoning on, which are
 * this front end's to set and nobody's to pick. Without a provider picked
 * anywhere, the keys on this machine choose one, because a person opening an
 * app has not passed `--provider`, and asking them to before they can say
 * anything is the kind of thing a harness does and an app does not.
 */
export async function createWorkspace(workdir, choice = {}) {
	const config = newWorkspaceConfig(
		{
			provider: choice.provider,
			model: choice.model,
			thinking: choice.thinking,
			workdir,
			apps: choice.apps,
			instructions: choice.instructions,
		},
		readSettings(),
		{ contextBudget: DEFAULT_CONTEXT, thinking: DEFAULT_THINKING, suggest: defaultTarget },
	);
	return newWorkspace(Workspace.newSessionId(), config);
}

/**
 * The providers there is a key for, and what each of them offers.
 *
 * Only the configured ones — a list of forty providers you cannot use is a list
 * nobody reads — plus the offered ones that have no key yet, named but empty.
 * Those are the point of `wants`: a provider that is missing from the picker
 * reads as unsupported, and the whole reason there is one provider on this
 * machine and not four is that nobody was ever asked for the other three keys.
 *
 * `faux` is always there, because it needs nothing.
 */
export async function catalog() {
	const models = allModels();
	const providers = [...models.getProviders()];
	const configured = await Promise.all(
		providers.map(async (provider) => {
			try {
				return (await models.checkAuth(provider.id)) ? provider.id : null;
			} catch {
				return null; // a provider that cannot be asked is simply not offered
			}
		}),
	);
	const usable = new Set(configured.filter(Boolean));
	// One key, two endpoints, one account. Moonshot resolves `moonshotai` and
	// `moonshotai-cn` from the same variable, so pi reports both as configured and
	// exactly one of them will answer. Offering both is offering a 401 nobody can
	// diagnose; the panel asked which, and this is where the answer is spent.
	for (const brand of offered()) {
		for (const shadowed of brand.shadowed ?? []) usable.delete(shadowed);
	}
	const list = providers
		.filter((provider) => usable.has(provider.id))
		.map((provider) => ({
			id: provider.id,
			name: provider.name ?? provider.id,
			models: [...models.getModels(provider.id)]
				.map((model) => ({
					id: model.id,
					context: model.contextWindow ?? 0,
					reasoning: Boolean(model.reasoning),
				}))
				.sort((a, b) => a.id.localeCompare(b.id)),
		}));
	list.push({
		id: FAUX_PROVIDER,
		name: "faux — offline, scripted",
		models: [{ id: FAUX_PROVIDER, context: 0, reasoning: false }],
	});
	// Named by brand, because that is the name somebody recognises and the one the
	// key panel will ask about. Choosing one opens the panel, not the picker.
	const wants = offered()
		.filter((provider) => !usable.has(provider.provider))
		.map((provider) => ({ id: provider.id, name: provider.name }));
	const defaults = readSettings().defaults;
	// The model Settings › New chats chose, while its provider can still answer;
	// otherwise what the keys suggest. Both the page and a new chat start from it.
	const chosen = list.some((provider) => provider.id === defaults.provider)
		? { provider: defaults.provider, model: defaults.model ?? null }
		: null;
	return {
		providers: list,
		wants,
		suggested: chosen ?? defaultTarget(),
		defaults: {
			apps: defaults.apps ?? [...DEFAULT_APPS],
			thinking: defaults.thinking ?? DEFAULT_THINKING,
		},
		thinkingLevels: [...THINKING_LEVELS],
		// Every app this build knows and offers to a person — not one that is
		// `unlisted`, which a bench turns on by name. The conversation cannot be
		// dropped: a session nobody can talk to is not a session. One still
		// missing a setting it declared required cannot be added until it has it,
		// and the sheet says which.
		apps: knownApps()
			.filter((name) => !getApp(name).unlisted)
			.map((name) => {
				const app = getApp(name);
				const remote = remoteApps().includes(name);
				return {
					id: name,
					label: app.label ?? name.charAt(0).toUpperCase() + name.slice(1),
					about: app.about ?? app.summary,
					required: Boolean(app.conversation),
					missing: missingConfig(bottegaStore(), app),
					// A remote server is signed in to, in the browser, rather than given a key.
					signIn: remote,
					signedIn: remote && signedIn(name, bottegaStore()),
					// An app behind the text door has no panel of its own; the page draws the door.
					...(app.installable ? { usage: app.verbs.map(usageOf) } : {}),
				};
			}),
	};
}

/**
 * When this chat last *did* something.
 *
 * Not the session directory's mtime, which is what `Workspace.sessions` sorts
 * by: merely opening a chat writes `workspace.json` (bottega records that somebody
 * is in the room), so a rail ordered by that reshuffles itself every time you
 * click it — the list moves under the pointer for no reason anybody can see.
 * `frames.jsonl` gains a line per step and is touched by nothing else, so it is
 * the honest answer to "has anything happened here".
 */
function activeAt(root, fallback) {
	try {
		return statSync(join(root, "frames.jsonl")).mtimeMs;
	} catch {
		// Nothing has ever run here, so the only honest time is when it was made.
		// Not `workspace.json`'s mtime — that is `Workspace.sessions`'s answer, and
		// it is exactly the one that moves when you merely open the chat.
		try {
			const born = statSync(join(root, "workspace.json")).birthtimeMs;
			return born || fallback;
		} catch {
			return fallback;
		}
	}
}

/** Chats in a directory, most recently *worked in* first. */
export function sessionsIn(workdir) {
	return Workspace.sessions(bottegaStore(), workdir)
		.map((session) => {
			let opening = "";
			let model = "";
			try {
				const ws = Workspace.open(bottegaStore(), session.id, workdir);
				model = ws.data.config.model ?? ws.data.config.provider;
				// From the log, not from the chat window's state. The conversation used
				// to live in that window and this read it directly; when it moved out,
				// every chat in the rail was titled "New chat" — including the ones with
				// a first message showing in the header two inches above.
				opening = openingLine(ws, 90);
			} catch {
				// A half-written session directory should not take the rail down with it.
			}
			return { id: session.id, at: activeAt(session.root, session.at), opening, model };
		})
		.sort((a, b) => b.at - a.at);
}

/**
 * Every directory bottega has been run in, in a fixed order.
 *
 * Alphabetical, deliberately: a project is a place, and a list of places that
 * rearranges itself is one you have to re-read every time you look at it. Only
 * the chats inside a project move, and only when one of them does something.
 */
export function projects() {
	return Workspace.projectRoots(bottegaStore())
		.map((root) => ({ workdir: root, sessions: sessionsIn(root) }))
		.filter((project) => project.sessions.length)
		.sort((a, b) => a.workdir.localeCompare(b.workdir));
}
