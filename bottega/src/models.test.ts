/** Which providers an OpenRouter request asks for: the precision floor unless a bench says otherwise.
 *
 *     node --test src/models.test.ts
 */

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import type { WorkspaceConfig } from "@bottega/core/workspace.ts";
import { resolveTarget, withoutPrecisionFloor } from "./models.ts";

process.env.BOTTEGA_HOME = mkdtempSync(join(tmpdir(), "bottega-models-"));
process.env.OPENROUTER_API_KEY = "sk-or-test";

const REFUSED =
	"404 No endpoints found for the request with quantization: fp8,fp16,bf16,fp32. To learn more about provider routing, visit: https://openrouter.ai/docs/guides/routing/provider-selection";

function target(model: string, provider = "openrouter") {
	return resolveTarget({ provider, model, workdir: "/tmp", apps: [], order: "stable" } as unknown as WorkspaceConfig)
		.model;
}

function routing(model: string, provider = "openrouter"): unknown {
	return (target(model, provider) as { compat?: { openRouterRouting?: unknown } }).compat?.openRouterRouting;
}

describe("OpenRouter routing", () => {
	afterEach(() => {
		delete process.env.BOTTEGA_OPENROUTER_ROUTING;
	});

	test("an open model asks for a provider at fp8 or finer, with fallback among them left on", () => {
		assert.deepEqual(routing("qwen/qwen3.8-27b"), { quantizations: ["fp8", "fp16", "bf16", "fp32"] });
	});

	test("a model with no endpoint on the floor is asked again without it, and not floored again", () => {
		const model = target("openai/gpt-6.1-sol");
		const routed = withoutPrecisionFloor(model, REFUSED);
		assert.ok(routed);
		const compat = (routed as { compat?: Record<string, unknown> }).compat ?? {};
		assert.equal(compat.openRouterRouting, undefined);
		assert.equal(compat.thinkingFormat, "openrouter", "the model's other switches are kept");
		assert.equal(routing("openai/gpt-6.1-sol"), undefined);
		assert.ok(routing("qwen/qwen3.8-27b"), "only the refused model loses the floor");
	});

	test("any other failure is not a reason to drop the floor", () => {
		const model = target("deepseek/deepseek-v4.1-flash");
		assert.equal(withoutPrecisionFloor(model, "429 rate limited"), null);
		assert.equal(withoutPrecisionFloor(model, undefined), null);
	});

	test("a bench's pin is sent as written and fails as written", () => {
		process.env.BOTTEGA_OPENROUTER_ROUTING = '{"order":["deepinfra/fp8"],"allow_fallbacks":false}';
		const model = target("deepseek/deepseek-v4.1-flash");
		assert.deepEqual(routing("deepseek/deepseek-v4.1-flash"), { order: ["deepinfra/fp8"], allow_fallbacks: false });
		assert.equal(withoutPrecisionFloor(model, REFUSED), null);
	});

	test("`default` leaves OpenRouter to route, and other providers are never given a preference", () => {
		process.env.BOTTEGA_OPENROUTER_ROUTING = "default";
		assert.equal(routing("qwen/qwen3.8-27b"), undefined);
		delete process.env.BOTTEGA_OPENROUTER_ROUTING;
		assert.equal(routing("faux", "faux"), undefined);
	});
});
