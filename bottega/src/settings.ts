/** bottega's settings: `~/.bottega/settings.json`, everything about bottega that is not a secret.
 *
 * Three things live here. The endpoints somebody added by hand — a proxy, a
 * gateway, a box on the network — with their models. Which of a brand's
 * services a shared key is for, where one variable serves several (Moonshot's
 * key reaches two hosts). And what a new session starts with unless told
 * otherwise, of what only a person can choose: the model, the apps and the
 * reasoning effort. How much the screen holds is bottega's to set, not a
 * setting; a file that still names it is read without it.
 * None of that is a secret, so none of it belongs in the key file, which is
 * chmod 600 and holds nothing but keys. A file that can be diffed, hand-edited
 * and synced is a different kind of file from one that must never leave the
 * machine, and the two used to be one.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { bottegaHome } from "@bottega/host/store.ts";
import { THINKING_LEVELS, type Thinking } from "./runtime.ts";

/** A model on an endpoint somebody added: what it is called and what it can hold. */
export interface EndpointModel {
	id: string;
	context: number;
	maxTokens: number;
	reasoning: boolean;
	/** Whether it reads images. Absent: text only, the safe guess for a model nobody described. */
	images?: boolean;
}

/** An endpoint pi has no entry for, as a provider of its own. */
export interface Endpoint {
	id: string;
	name: string;
	/** Which wire protocol the endpoint speaks; one of `APIS` in `providers.ts`. */
	api: string;
	baseUrl: string;
	models: EndpointModel[];
}

/** What a new session starts with. Every field is optional: absent means bottega's own default. */
/** What a new session starts with. Every field is optional: absent means bottega's own default. */
export interface Defaults {
	provider?: string;
	model?: string;
	apps?: string[];
	/** The context a session works within, in tokens; absent, the model's whole window. */
	context?: number;
	/** Reasoning effort for new sessions; absent means the front end's own default. */
	thinking?: Thinking;
}
export interface Settings {
	endpoints: Endpoint[];
	/** Brand id → service id, for a brand whose one key reaches several hosts. */
	services: Record<string, string>;
	defaults: Defaults;
}

export function settingsFile(): string {
	return join(bottegaHome(), "settings.json");
}

const EMPTY: Settings = { endpoints: [], services: {}, defaults: {} };

function isEndpoint(value: unknown): value is Endpoint {
	const entry = value as Partial<Endpoint> | null;
	return Boolean(
		entry &&
			typeof entry.id === "string" &&
			typeof entry.name === "string" &&
			typeof entry.baseUrl === "string" &&
			typeof entry.api === "string" &&
			Array.isArray(entry.models),
	);
}

/**
 * The settings, as written. A file that is missing, or that is not what this
 * expects, reads as empty rather than as an error: settings are a convenience,
 * and a person who has mangled the file by hand should still be able to open
 * the app and fix it from there.
 */
export function readSettings(): Settings {
	const file = settingsFile();
	if (!existsSync(file)) return structuredClone(EMPTY);
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<Settings> | null;
		if (!parsed || typeof parsed !== "object") return structuredClone(EMPTY);
		const services: Record<string, string> = {};
		for (const [brand, service] of Object.entries(parsed.services ?? {})) {
			if (typeof service === "string") services[brand] = service;
		}
		const given = (parsed.defaults ?? {}) as Record<string, unknown>;
		const defaults: Defaults = {};
		if (typeof given.provider === "string") defaults.provider = given.provider;
		if (typeof given.model === "string") defaults.model = given.model;
		if (Array.isArray(given.apps)) defaults.apps = given.apps.filter((app): app is string => typeof app === "string");
		if (typeof given.context === "number" && Number.isSafeInteger(given.context) && given.context > 0)
			defaults.context = given.context;
		if (typeof given.thinking === "string" && (THINKING_LEVELS as readonly string[]).includes(given.thinking))
			defaults.thinking = given.thinking as Thinking;
		return {
			endpoints: (Array.isArray(parsed.endpoints) ? parsed.endpoints : []).filter(isEndpoint),
			services,
			defaults,
		};
	} catch {
		return structuredClone(EMPTY);
	}
}

function writeSettings(settings: Settings): void {
	const file = settingsFile();
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	writeFileSync(file, `${JSON.stringify(settings, null, "\t")}\n`);
}

/** Read, change, write. The change sees the settings as they are on disk now. */
export function updateSettings(change: (settings: Settings) => void): Settings {
	const settings = readSettings();
	change(settings);
	writeSettings(settings);
	return settings;
}
