/** API keys: the providers this app offers, and the one file it keeps them in.
 *
 * bottega resolves keys from the process environment — pi reads `OPENROUTER_API_KEY`
 * and the rest itself — so "adding a key" here is writing a line to
 * `~/.bottega/.env` and setting the variable in this process, which the store
 * does in one call. There is no second store and no format of our own; the
 * file is the same one `store.ts` reads and writes, which is what keeps the
 * CLI and the desktop talking to the same providers.
 *
 * The list is curated rather than pi's whole catalog. pi ships thirty-eight
 * providers, most of which are enterprise front ends (Bedrock, Vertex, Azure,
 * Copilot) or token plans that want more than a pasted string. A key dialog
 * offering all of them is a dialog nobody reads to the end of. Anything not on
 * this list still works — put its variable in the environment and `catalog()`
 * picks it up, because the model list is filtered by which providers have auth,
 * not by this table.
 */

import { existsSync, readFileSync } from "node:fs";
import { keyVar } from "@bottega/core/store.ts";
import { keysFile, parseDotenv, writeKeyVar } from "@bottega/host/store.ts";
import { hasChatGPTLogin } from "./chatgpt.ts";
import { allModels } from "./models.ts";
import {
	APIS,
	type CustomApi,
	customProviders,
	defaultMaxTokens,
	providerId,
	writeCustomProviders,
} from "./providers.ts";
import { readSettings, updateSettings } from "./settings.ts";

/** One endpoint of a brand: the variable pi reads its key from, and where to get one. */
export interface Service {
	id: string;
	/** Which of the brand's endpoints this is, for a brand with more than one. */
	where?: string;
	host?: string;
	env: string;
	/** The model a new session on this service starts with. */
	model: string;
	console: string | null;
}

/** A provider as a person knows it: one row, however many endpoints it runs. */
export interface Brand {
	id: string;
	name: string;
	services: Service[];
}

/**
 * The providers worth putting in front of somebody — as brands, each with the
 * services it actually runs.
 *
 * A brand is not always one endpoint. Five of these run a mainland-China service
 * and an international one: separate hosts, separate consoles, separate accounts,
 * and a key issued by one that the other rejects. pi models them as separate
 * providers, correctly; a list that shows only one of each is a list that cannot
 * describe half its users, and one that shows both as unrelated rows makes you
 * guess which of two identically-named entries you have an account with.
 *
 * So the row is the brand and the choice is the service, asked once, when the
 * key is added — because that is the moment the answer is known.
 *
 * `env` is pi's own variable, not a name invented here: it has to be, because pi
 * is what reads it. Two services can share one — Moonshot does — and that is the
 * case this file exists to handle: one key then configures both endpoints as far
 * as pi can tell, and only the person knows which of them will answer.
 */
export const PROVIDERS: Brand[] = [
	{
		id: "openrouter",
		name: "OpenRouter",
		services: [
			{
				id: "openrouter",
				env: "OPENROUTER_API_KEY",
				model: "moonshotai/kimi-k3",
				console: "https://openrouter.ai/settings/keys",
			},
		],
	},
	{
		id: "anthropic",
		name: "Anthropic",
		services: [
			{
				id: "anthropic",
				env: "ANTHROPIC_API_KEY",
				model: "claude-opus-5",
				console: "https://console.anthropic.com/settings/keys",
			},
		],
	},
	{
		id: "openai",
		name: "OpenAI",
		services: [
			{ id: "openai", env: "OPENAI_API_KEY", model: "gpt-5.6-sol", console: "https://platform.openai.com/api-keys" },
		],
	},
	{
		id: "google",
		name: "Google",
		services: [
			{
				id: "google",
				env: "GEMINI_API_KEY",
				model: "gemini-3.1-pro-preview",
				console: "https://aistudio.google.com/apikey",
			},
		],
	},
	{
		id: "xai",
		name: "xAI",
		services: [{ id: "xai", env: "XAI_API_KEY", model: "grok-4.5", console: "https://console.x.ai" }],
	},
	{
		id: "deepseek",
		name: "DeepSeek",
		services: [
			{
				id: "deepseek",
				env: "DEEPSEEK_API_KEY",
				model: "deepseek-v4-pro",
				console: "https://platform.deepseek.com/api_keys",
			},
		],
	},
	{
		id: "moonshot",
		name: "Moonshot",
		services: [
			{
				id: "moonshotai",
				where: "international",
				host: "api.moonshot.ai",
				env: "MOONSHOT_API_KEY",
				model: "kimi-k3",
				console: "https://platform.moonshot.ai/console/api-keys",
			},
			{
				id: "moonshotai-cn",
				where: "mainland China",
				host: "api.moonshot.cn",
				env: "MOONSHOT_API_KEY",
				model: "kimi-k3",
				console: "https://platform.moonshot.cn/console/api-keys",
			},
			// A third thing under the same brand, and the only one of the three with
			// a variable of its own: the coding subscription rather than the API.
			{
				id: "kimi-coding",
				where: "coding plan",
				host: "api.kimi.com",
				env: "KIMI_API_KEY",
				model: "kimi-for-coding",
				console: null,
			},
		],
	},
	{
		id: "zhipu",
		name: "Z.AI",
		services: [
			{
				id: "zai",
				where: "international",
				host: "api.z.ai",
				env: "ZAI_API_KEY",
				model: "glm-5.3",
				console: "https://z.ai/manage-apikey/apikey-list",
			},
			{
				id: "zai-coding-cn",
				where: "mainland China",
				host: "open.bigmodel.cn",
				env: "ZAI_CODING_CN_API_KEY",
				model: "glm-5.3",
				console: "https://open.bigmodel.cn",
			},
		],
	},
	{
		id: "qwen",
		name: "Qwen",
		services: [
			{
				id: "qwen-token-plan",
				where: "international",
				host: "ap-southeast-1",
				env: "QWEN_TOKEN_PLAN_API_KEY",
				model: "qwen3.7-max",
				console: "https://bailian.console.alibabacloud.com",
			},
			{
				id: "qwen-token-plan-cn",
				where: "mainland China",
				host: "cn-beijing",
				env: "QWEN_TOKEN_PLAN_CN_API_KEY",
				model: "qwen3.7-max",
				console: "https://bailian.console.aliyun.com",
			},
		],
	},
	{
		id: "minimax",
		name: "MiniMax",
		services: [
			{
				id: "minimax",
				where: "international",
				host: "api.minimax.io",
				env: "MINIMAX_API_KEY",
				model: "MiniMax-M3",
				console: "https://platform.minimax.io",
			},
			{
				id: "minimax-cn",
				where: "mainland China",
				host: "api.minimaxi.com",
				env: "MINIMAX_CN_API_KEY",
				model: "MiniMax-M3",
				console: "https://platform.minimaxi.com",
			},
		],
	},
	{
		id: "xiaomi",
		name: "Xiaomi",
		services: [
			{
				id: "xiaomi",
				where: "direct",
				host: "api.xiaomimimo.com",
				env: "XIAOMI_API_KEY",
				model: "mimo-v2.6-pro",
				console: null,
			},
			{
				id: "xiaomi-token-plan-cn",
				where: "plan, mainland China",
				host: "token-plan-cn",
				env: "XIAOMI_TOKEN_PLAN_CN_API_KEY",
				model: "mimo-v2.6-pro",
				console: null,
			},
			{
				id: "xiaomi-token-plan-sgp",
				where: "plan, Singapore",
				host: "token-plan-sgp",
				env: "XIAOMI_TOKEN_PLAN_SGP_API_KEY",
				model: "mimo-v2.6-pro",
				console: null,
			},
			{
				id: "xiaomi-token-plan-ams",
				where: "plan, Amsterdam",
				host: "token-plan-ams",
				env: "XIAOMI_TOKEN_PLAN_AMS_API_KEY",
				model: "mimo-v2.6-pro",
				console: null,
			},
		],
	},
];

/**
 * Which of a brand's services this key is for.
 *
 * Three answers, in order of how much they know:
 *
 *   chosen      somebody said, and it was written down
 *   configured  exactly one service's variable is set, so the key names itself
 *   ambiguous   the set variable serves more than one service — Moonshot's case,
 *               where `MOONSHOT_API_KEY` configures both endpoints and only the
 *               account holder knows which will answer
 *
 * The third is why this function exists. Left alone it is a provider that
 * appears twice in the picker and answers on one of them, which from the outside
 * is an unexplainable 401.
 */
/** One of a brand's endpoints as the picker lists it. */
export interface KeyService {
	id: string;
	where: string;
	host: string | null;
	configured: boolean;
}

/** A provider a key can be added for, resolved to the one service it configures. */
export interface Offered {
	id: string;
	name: string;
	/** The pi provider this key configures — what the picker and a workspace's `provider` actually name. */
	provider: string;
	env: string;
	model: string | null;
	console: string | null;
	where: string | null;
	host: string | null;
	ambiguous: boolean;
	custom: boolean;
	api: CustomApi | undefined;
	baseUrl: string | undefined;
	services: KeyService[];
	/** Endpoints of the same brand this key also configures, which the picker must not offer. */
	shadowed: string[];
}

/** One row of the key panel: never the key itself, `hint` is enough to tell two apart. */
export interface KeyStatus {
	id: string;
	name: string;
	env: string;
	console: string | null;
	model: string | null;
	custom: boolean;
	service: string;
	where: string | null;
	host: string | null;
	services: KeyService[];
	ambiguous: boolean;
	/** The protocol's label, for an endpoint of your own. */
	api: string | undefined;
	baseUrl: string | undefined;
	/** "file": written here and editable here. "env": exported in the shell. null: no key. */
	source: "file" | "env" | null;
	hint: string;
}

/** What describing an endpoint of your own has to say. */
export interface EndpointSpec {
	name: string;
	api: string;
	baseUrl: string;
	key?: string;
	models?: string[];
	context?: number;
	reasoning?: boolean;
}

function serviceOf(brand: Brand): { service: Service; ambiguous: boolean } {
	const chosen = readSettings().services[brand.id];
	const picked = brand.services.find((service) => service.id === chosen);
	if (picked) return { service: picked, ambiguous: false };
	const live = brand.services.filter((service) => process.env[service.env]);
	const first = live[0];
	if (!first) return { service: brand.services[0] as Service, ambiguous: false };
	const sharing = live.filter((service) => service.env === first.env);
	return { service: first, ambiguous: sharing.length > 1 };
}

/** Say which service a brand's key is for. Remembered, because pi cannot tell. */
export function setService(brandId: string, serviceId: string): KeyStatus[] {
	const brand = PROVIDERS.find((entry) => entry.id === brandId);
	if (!brand) throw new Error(`unknown provider '${brandId}'`);
	if (!brand.services.some((service) => service.id === serviceId)) {
		throw new Error(`'${brandId}' has no service '${serviceId}'`);
	}
	updateSettings((settings) => {
		settings.services[brandId] = serviceId;
	});
	return keyStatus();
}

/**
 * Every provider this app can be asked for a key for: the brands it offers, each
 * resolved to the one service the key is for, and the endpoints this machine has
 * been told about.
 *
 * Read each time rather than cached — a custom endpoint can be added and a
 * service chosen while the app is running, and a list that was right at import
 * time would not know.
 */
export function offered(): Offered[] {
	return [
		...PROVIDERS.map((brand) => {
			const { service, ambiguous } = serviceOf(brand);
			return {
				id: brand.id,
				name: brand.name,
				provider: service.id,
				env: service.env,
				model: service.model,
				console: service.console,
				where: service.where ?? null,
				host: service.host ?? null,
				ambiguous,
				custom: false,
				api: undefined,
				baseUrl: undefined,
				services: brand.services.map((entry) => ({
					id: entry.id,
					where: entry.where ?? brand.name,
					host: entry.host ?? null,
					configured: Boolean(process.env[entry.env]),
				})),
				// As far as pi can tell this key configures these too; they are a
				// different account's.
				shadowed: brand.services
					.filter((entry) => entry.id !== service.id && entry.env === service.env)
					.map((entry) => entry.id),
			};
		}),
		...customProviders().map((provider) => ({
			id: provider.id,
			provider: provider.id,
			name: provider.name,
			env: keyVar(provider.id),
			model: provider.models[0]?.id ?? null,
			console: null,
			custom: true,
			api: provider.api,
			baseUrl: provider.baseUrl,
			where: null,
			host: null,
			ambiguous: false,
			services: [],
			shadowed: [],
		})),
	];
}

const find = (id: string): Offered | undefined => offered().find((provider) => provider.id === id);

function readFile(): string {
	try {
		const file = keysFile();
		return existsSync(file) ? readFileSync(file, "utf8") : "";
	} catch {
		return ""; // an unreadable store means no stored keys, not a dead app
	}
}

/** `sk-or-…4f2c`: enough to recognise which key it is, not enough to use it. */
function hint(key: string): string {
	if (key.length <= 8) return "…";
	return `${key.slice(0, 6)}…${key.slice(-4)}`;
}

/**
 * What the page is allowed to know about the keys: which providers are
 * configured, from where, and enough of each key to tell two of them apart.
 *
 * Never the key itself. The renderer has no use for it — every request is made
 * in the main process — and a secret that never crosses the bridge cannot leak
 * through the page. `source` says "env" for a variable exported in the shell,
 * which wins over the file at every launch — so editing it here would be a lie.
 */
export function keyStatus(): KeyStatus[] {
	const stored = parseDotenv(readFile());
	return offered().map((provider) => {
		const live = process.env[provider.env];
		const saved = stored[provider.env];
		const source = !live ? null : saved && saved === live ? "file" : "env";
		return {
			id: provider.id,
			name: provider.name,
			env: provider.env,
			console: provider.console,
			model: provider.model,
			custom: Boolean(provider.custom),
			// Which of the brand's services this key is for, and what else it could
			// have been. The panel needs both: one to say, one to offer.
			service: provider.provider,
			where: provider.where,
			host: provider.host,
			services: provider.services,
			ambiguous: Boolean(provider.ambiguous) && Boolean(live),
			api: provider.api ? APIS[provider.api]?.label : undefined,
			baseUrl: provider.baseUrl,
			source,
			hint: live ? hint(live) : "",
		};
	});
}

/** Is any provider usable at all? What the empty state asks. A ChatGPT login is one, with no key. */
export function anyKey(): boolean {
	return offered().some((provider) => Boolean(process.env[provider.env])) || hasChatGPTLogin();
}

/** Save a key, and make it true of this process as well as of the file. */
export function setKey(id: string, key: string, service?: string): KeyStatus[] {
	// Which service, before which variable: for a brand whose endpoints share a
	// key the answer cannot be recovered from the key itself, and this is the one
	// moment somebody knows it.
	if (service && PROVIDERS.some((brand) => brand.id === id)) setService(id, service);
	const provider = find(id);
	if (!provider) throw new Error(`unknown provider '${id}'`);
	const value = String(key ?? "").trim();
	if (!value) throw new Error("that is an empty key");
	// A pasted key with a newline in it is a paste that went wrong, and it would
	// be written as a line the file cannot read back.
	if (/[\r\n]/.test(value)) throw new Error("that key has a line break in it");
	writeKeyVar(provider.env, value);
	return keyStatus();
}

/** Forget a key: out of the file, and out of this process. */
export function removeKey(id: string): KeyStatus[] {
	const provider = find(id);
	if (!provider) throw new Error(`unknown provider '${id}'`);
	writeKeyVar(provider.env, null);
	// The service it was for goes with it: a remembered choice about a key that is
	// gone is a fact about nothing, and it would outlive the next key.
	if (PROVIDERS.some((brand) => brand.id === id)) {
		updateSettings((settings) => {
			delete settings.services[id];
		});
	}
	return keyStatus();
}

// -- endpoints this machine has been told about -------------------------------

const isApi = (api: string): api is CustomApi => api in APIS;

/**
 * Add a compatible endpoint: your own proxy, a gateway, a box on the network.
 *
 * Everything here is a fact pi cannot guess — what it is called, where it is,
 * which of the three protocols it speaks, what it will answer to — so all of it
 * is asked for, and none of it is inferred from a URL. The definition goes to
 * `~/.bottega/settings.json` under `endpoints` and the key to `~/.bottega/.env`
 * beside every other key; from there it is a provider like any pi ships.
 */
export function addProvider({
	name,
	api,
	baseUrl,
	key,
	models,
	context,
	reasoning = false,
}: EndpointSpec): KeyStatus[] {
	const title = String(name ?? "").trim();
	if (!title) throw new Error("give it a name");
	const id = providerId(title);
	if (!id) throw new Error("that name has no letters or digits in it");
	// Against everything, not just the custom ones: an id pi already uses would
	// be registered and then skipped, which is a provider that quietly is not
	// there. Better to say so while somebody is looking at the form.
	if (allModels().getProvider(id)) throw new Error(`'${id}' is taken — pick another name`);

	if (!isApi(api)) throw new Error(`unknown protocol '${api}'`);
	const url = String(baseUrl ?? "")
		.trim()
		.replace(/\/$/, "");
	if (!/^https?:\/\/.+/.test(url)) throw new Error("the base URL must start with http:// or https://");

	const window = Number(context) || 128_000;
	const ids = [...new Set((models ?? []).map((model) => String(model).trim()).filter(Boolean))];
	if (!ids.length) throw new Error("name at least one model");

	writeCustomProviders([
		...customProviders(),
		{
			id,
			name: title,
			api,
			baseUrl: url,
			models: ids.map((model) => ({
				id: model,
				context: window,
				maxTokens: defaultMaxTokens(window),
				reasoning: Boolean(reasoning),
			})),
		},
	]);
	// The key last: a definition with no key is a provider that shows up asking
	// for one, which is a recoverable state. A key with no definition is litter.
	const secret = String(key ?? "").trim();
	if (secret) setKey(id, secret);
	return keyStatus();
}

/** Forget an endpoint: its definition, and the key that went with it. */
export function removeProvider(id: string): KeyStatus[] {
	const provider = customProviders().find((entry) => entry.id === id);
	if (!provider) throw new Error(`no custom provider '${id}'`);
	writeCustomProviders(customProviders().filter((entry) => entry.id !== id));
	writeKeyVar(keyVar(id), null);
	return keyStatus();
}

/**
 * Ask an endpoint what it serves.
 *
 * Every one of these protocols has a models endpoint, because the SDKs have a
 * `list()`. It is offered rather than required: a gateway may not implement it,
 * or may not let this key call it, and typing three model ids is not hard —
 * so a failure here is reported and nothing else happens.
 */
export async function probeModels({
	api,
	baseUrl,
	key,
}: Pick<EndpointSpec, "api" | "baseUrl" | "key">): Promise<string[]> {
	if (!isApi(api)) throw new Error(`unknown protocol '${api}'`);
	const shape = APIS[api];
	const url = String(baseUrl ?? "")
		.trim()
		.replace(/\/$/, "");
	if (!/^https?:\/\/.+/.test(url)) throw new Error("the base URL must start with http:// or https://");
	const response = await fetch(shape.list(url), {
		headers: shape.headers(String(key ?? "").trim()),
		signal: AbortSignal.timeout(10_000),
	});
	if (!response.ok) throw new Error(`${response.status} ${response.statusText || "from the endpoint"}`);
	const body = (await response.json()) as unknown;
	// `{ data: [{ id }] }` is what both protocols answer. A gateway that answers
	// a bare array is close enough to read.
	const data = body && typeof body === "object" && "data" in body ? (body as { data: unknown }).data : undefined;
	const list: unknown[] = Array.isArray(body) ? body : Array.isArray(data) ? data : [];
	const ids = list
		.map((entry) => (typeof entry === "string" ? entry : (entry as { id?: unknown } | null)?.id))
		.filter((id): id is string => typeof id === "string");
	if (!ids.length) throw new Error("the endpoint listed no models");
	return ids.sort((a, b) => a.localeCompare(b));
}
