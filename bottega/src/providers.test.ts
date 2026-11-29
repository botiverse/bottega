/** An endpoint of your own, from the file to a model you can send to.
 *
 * The interesting part is not the parsing — it is that a provider defined in a
 * JSON file has to arrive at `resolveTarget` indistinguishable from one pi
 * ships, or it works in the picker and fails at the first turn. So this asserts
 * the whole way through: definition, registration, auth, resolution, and the
 * screen budget the model's own numbers buy.
 *
 *     node --test src/providers.test.ts
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { DEFAULT_APPS, installStandardApps } from "@bottega/apps/index.ts";
import { bootstrapWorkspace } from "@bottega/core/actions.ts";
import { envStore, keyVar } from "@bottega/core/store.ts";
import { familyRatios } from "@bottega/host/tokens.ts";
import { fitScreen } from "./config.ts";
import { allModels, modelBound, resolveTarget, screenBudget } from "./models.ts";
import {
	APIS,
	type CustomProvider,
	customProviders,
	defaultMaxTokens,
	providerId,
	writeCustomProviders,
} from "./providers.ts";
import { settingsFile } from "./settings.ts";

installStandardApps();

process.env.BOTTEGA_HOME = mkdtempSync(join(tmpdir(), "bottega-providers-"));

const PROXY: CustomProvider = {
	id: "my-proxy",
	name: "My proxy",
	api: "openai-completions",
	baseUrl: "https://gateway.internal/v1",
	models: [{ id: "gpt-4o", context: 128_000, maxTokens: 16_000, reasoning: false }],
};
const BOX: CustomProvider = {
	id: "claude-box",
	name: "Claude box",
	api: "anthropic-messages",
	baseUrl: "https://claude.internal",
	models: [{ id: "big", context: 200_000, maxTokens: 32_000, reasoning: true }],
};

const base = {
	workdir: ".",
	apps: DEFAULT_APPS,
	order: "stable" as const,
	instructions: null,
};

describe("endpoints of your own", () => {
	test("an empty machine has none, and says so rather than throwing", () => {
		assert.deepEqual(customProviders(), []);
		// A file that is not JSON is a file somebody edited by hand and got wrong.
		// It must not be the reason the app cannot start.
		mkdirSync(dirname(settingsFile()), { recursive: true });
		writeFileSync(settingsFile(), "{ not json");
		assert.deepEqual(customProviders(), []);
	});

	test("a definition survives the round trip, and a broken entry is dropped", () => {
		writeCustomProviders([PROXY, BOX, { id: "junk" } as unknown as CustomProvider]);
		const read = customProviders();
		assert.deepEqual(
			read.map((entry) => entry.id),
			["my-proxy", "claude-box"],
		);
		assert.equal(read[0]?.models[0]?.context, 128_000);
	});

	test("each one becomes a provider with its models on the right protocol", () => {
		writeCustomProviders([PROXY, BOX]);
		const models = allModels();
		assert.equal(models.getProvider("my-proxy")?.name, "My proxy");
		const model = models.getModel("claude-box", "big");
		assert.equal(model?.api, "anthropic-messages");
		assert.equal(model?.baseUrl, "https://claude.internal");
		assert.equal(model?.contextWindow, 200_000);
		assert.equal(model?.reasoning, true);
	});

	test("the key is resolved from the variable the id derives", async () => {
		writeCustomProviders([PROXY]);
		delete process.env[keyVar("my-proxy")];
		assert.equal(await allModels().checkAuth("my-proxy"), undefined);
		process.env[keyVar("my-proxy")] = "sk-whatever";
		assert.equal((await allModels().checkAuth("my-proxy"))?.source, "BOTTEGA_KEY_MY_PROXY");
	});

	test("a workspace can be pointed at one, and the screen is sized from it", () => {
		writeCustomProviders([BOX]);
		const config = { ...base, provider: "claude-box", model: "big", contextBudget: 64_000 };
		const target = resolveTarget(config);
		assert.equal(target.model.provider, "claude-box");
		assert.equal(target.model.api, "anthropic-messages");
		// 64k asked for, 6k of overhead, and a 200k window that can hold all of it:
		// policy binds, not physics, and nothing is held back for the reply because
		// the model's own `maxTokens` is already outside the window's 64k share. The
		// 64k are Claude's tokens, which the name says this box serves.
		const claude = familyRatios("claude-box/big");
		assert.equal(screenBudget(config, 6000), Math.floor((64_000 - claude.overhead * 6000) / claude.screen));
	});

	test("the reply is kept the room a request asks for, not the catalog's whole allowance", () => {
		// OpenRouter's numbers for qwen3.8-27b: an allowance of 235,929 in a
		// window of 262,144. A request asks for at most 32,000, so a 64k session
		// is bound by its policy as with a model that lists 32,000.
		const window = { id: "big", context: 262_144, reasoning: true };
		writeCustomProviders([{ ...BOX, models: [{ ...window, maxTokens: 235_929 }] }]);
		const config = { ...base, provider: "claude-box", model: "big", contextBudget: 64_000 };
		const listed = screenBudget(config, 6000);
		writeCustomProviders([{ ...BOX, models: [{ ...window, maxTokens: 32_000 }] }]);
		assert.equal(listed, screenBudget(config, 6000));
		const claude = familyRatios("claude-box/big");
		assert.equal(listed, Math.floor((64_000 - claude.overhead * 6000) / claude.screen));
	});

	test("a model whose window sizes the screen under the context is kept with the session, and said once", async () => {
		// A window that holds the 64k asked for and not the reply as well.
		writeCustomProviders([{ ...BOX, models: [{ id: "big", context: 64_000, maxTokens: 32_000, reasoning: true }] }]);
		const root = mkdtempSync(join(tmpdir(), "bottega-bound-"));
		const config = { ...base, provider: "claude-box", model: "big", contextBudget: 64_000, workdir: root };
		const ws = await bootstrapWorkspace("bound", config, { store: envStore(root), cwd: root });
		const said: string[] = [];
		const error = console.error;
		console.error = (line: string) => said.push(line);
		try {
			fitScreen(ws);
			fitScreen(ws);
		} finally {
			console.error = error;
		}
		assert.ok(ws.data.viewport.bound !== undefined, "the bound is not kept with the session");
		assert.ok(ws.data.viewport.budget <= ws.data.viewport.bound, "the windows get more than the model leaves");
		assert.equal(said.length, 1, `said ${said.length} times`);
		assert.match(
			said[0] ?? "",
			/claude-box\/big leaves a screen of \d+ after its reply, under the \d+ a context of 64000/,
		);
		// A window with room for both: the context binds, and the bound goes.
		writeCustomProviders([BOX]);
		fitScreen(ws);
		assert.equal(ws.data.viewport.bound, undefined);
	});

	test("the models the project runs on are sized by their context in the catalog it ships", () => {
		// The floor model at the contexts it runs at, and the two above it at
		// theirs. A catalog that moves one under its context, as pi-ai 1.7 did
		// qwen3.8-27b, fails here rather than on a stage.
		const runs = [
			["qwen/qwen3.8-27b", 32_000],
			["qwen/qwen3.8-27b", 64_000],
			["deepseek/deepseek-v4.1-flash", 256_000],
			["anthropic/claude-opus-5.5", 256_000],
		] as const;
		for (const [model, context] of runs) {
			assert.ok(allModels().getModel("openrouter", model), `the catalog has no openrouter/${model}`);
			const config = { ...base, provider: "openrouter", model, contextBudget: context };
			assert.equal(modelBound(config, 14_000), null, `openrouter/${model} at ${context} is sized by the model`);
		}
	});

	test("a name pi already uses is extended, not replaced", () => {
		writeCustomProviders([
			{
				...PROXY,
				id: "openai",
				name: "openai",
				models: [{ id: "gpt-next", context: 128_000, maxTokens: 16_000, reasoning: false }],
			},
		]);
		const models = allModels();
		// Still OpenAI's own provider — a definition here extends the catalog, and
		// silently redefining a name in it is a debugging session nobody asked for.
		assert.ok(models.getModel("openai", "gpt-5.6-sol"));
		// The model it did not know is reachable, at the endpoint the entry named.
		assert.equal(models.getModel("openai", "gpt-next")?.baseUrl, PROXY.baseUrl);
	});

	test("a model reads images only where its entry says so", () => {
		writeCustomProviders([
			{ ...PROXY, models: [{ id: "vision", context: 128_000, maxTokens: 16_000, reasoning: false, images: true }] },
			BOX,
		]);
		const models = allModels();
		assert.deepEqual(models.getModel("my-proxy", "vision")?.input, ["text", "image"]);
		assert.deepEqual(models.getModel("claude-box", "big")?.input, ["text"]);
		assert.equal(customProviders()[0]?.models[0]?.images, true);
	});

	test("ids and reserves are derived, not invented", () => {
		assert.equal(providerId("My Proxy!"), "my-proxy");
		assert.equal(keyVar("my-proxy"), "BOTTEGA_KEY_MY_PROXY");
		// Room for a reply that scales with the window, and never all of a small one.
		assert.equal(defaultMaxTokens(128_000), 16_000);
		assert.equal(defaultMaxTokens(32_000), 4000);
		assert.equal(defaultMaxTokens(4000), 1024);
	});

	test("every protocol offered names an api pi implements", () => {
		writeCustomProviders(
			Object.keys(APIS).map((api, at) => ({
				id: `p${at}`,
				name: `p${at}`,
				api: api as CustomProvider["api"],
				baseUrl: "https://host/v1",
				models: [{ id: "m", context: 32_000, maxTokens: 4000, reasoning: false }],
			})),
		);
		const models = allModels();
		for (const [at, api] of Object.keys(APIS).entries()) {
			assert.equal(models.getModel(`p${at}`, "m")?.api, api);
		}
	});
});
