import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { counted, observe, startCount } from "@bottega/core/tokens.ts";
import { FAMILIES, familyRatios, rememberTokens, tokenPrior, tokensFile, UNKNOWN_FAMILY } from "./tokens.ts";

const home = mkdtempSync(join(tmpdir(), "bottega-tokens-"));
process.env.BOTTEGA_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));

test("a model this machine has not counted starts from its family, whichever way it is named", () => {
	const claude = FAMILIES.find((entry) => entry.family === "claude")?.ratios;
	assert.deepEqual(familyRatios("openrouter/anthropic/claude-haiku-5.5"), claude);
	assert.deepEqual(familyRatios("anthropic/claude-opus-5"), claude);
	assert.deepEqual(familyRatios("openrouter/~anthropic/claude-fable-latest"), claude);
	assert.equal(familyRatios("openrouter/deepseek/deepseek-v4.1-flash").screen, 1.35);
	assert.equal(familyRatios("kimi-coding/k3-256k").overhead, 1.01);
	assert.deepEqual(familyRatios("openrouter/qwen/qwen3.8-27b"), UNKNOWN_FAMILY);
	assert.deepEqual(tokenPrior("openrouter/deepseek/deepseek-v4.1-flash"), familyRatios("deepseek"));
});

test("what a session learned is where the next one starts", () => {
	const model = "openrouter/deepseek/deepseek-v4.1-flash";
	const truth = { overhead: 1.2, screen: 1.5 };
	let count = startCount(model, tokenPrior(model));
	for (const screen of [400, 3_000, 9_000, 9_000, 9_000]) {
		count = observe(count, { overhead: 6_800, screen, counted: counted(truth, 6_800, screen) });
	}
	rememberTokens(count);
	const next = tokenPrior(model);
	assert.ok(Math.abs(counted(next, 6_800, 9_000) - counted(truth, 6_800, 9_000)) < 150, JSON.stringify(next));
	// The family is still where an unrelated model starts.
	assert.deepEqual(tokenPrior("openrouter/openai/gpt-6-luna"), familyRatios("openai/gpt-6-luna"));
	const kept = JSON.parse(readFileSync(tokensFile(), "utf8"));
	assert.equal(kept[model].steps, 5);
});

test("a record that cannot be trusted is no record", () => {
	writeFileSync(tokensFile(), JSON.stringify({ "acme/claude-x": { overhead: -1, screen: 0 } }));
	assert.deepEqual(tokenPrior("acme/claude-x"), familyRatios("claude"));
	writeFileSync(tokensFile(), "{ torn");
	assert.deepEqual(tokenPrior("acme/claude-x"), familyRatios("claude"));
});
