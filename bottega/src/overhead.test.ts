/** A budget for the harness's own overhead.
 *
 * The screen budget bounds what the *workspace* costs, and the allocator makes
 * windows compete for it. Nothing bounded the other half — the system prompt and
 * the tool schemas — even though that half is paid on every single request and
 * grows every time an app is added. An app that ships three tools and a
 * paragraph of prompt has spent real context before the agent does anything.
 *
 * So the same discipline applies here: a ceiling, and a breakdown when it is
 * breached, so whoever busts it can see who is spending. Raising the number is a
 * decision, not an accident.
 *
 *     node --test src/overhead.test.ts
 */

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { DEFAULT_APPS, installStandardApps } from "@bottega/apps/index.ts";
import { toolsFor, wmTools } from "@bottega/core/actions.ts";
import { getApp, toolOf } from "@bottega/core/app.ts";
import { systemPrompt } from "@bottega/core/prompt.ts";
import { estimateTokens } from "@bottega/core/render.ts";
import { counted, ESTIMATED } from "@bottega/core/tokens.ts";
import { affordableScreen } from "@bottega/core/workspace.ts";
import { familyRatios, UNKNOWN_FAMILY } from "@bottega/host/tokens.ts";
import { knownModel, screenBudget } from "./models.ts";

installStandardApps();
// What this machine has learned of a model is the machine's; these are about a
// model as its family was measured.
process.env.BOTTEGA_HOME = mkdtempSync(join(tmpdir(), "bottega-overhead-"));

/**
 * What the harness may spend before the agent has seen anything.
 *
 * Measured at 7,282 (3,051 prompt + 4,231 schemas) on 2026-09-09, when every
 * verb of the eight standard apps became a tool of its own so that a small
 * model is never asked to compose a line of text; 4,738 before that; 7,502 on
 * 2026-09-13 with the turn's catalog entry and its `wait`; 6,676 later that
 * day, when the prompt stopped repeating what the tool schemas already say.
 * The headroom is deliberate but small — a few verbs' worth. Past that,
 * something has to earn its place by displacing something else.
 */
const CEILING = 8000;

function schemaTokens(tools: readonly unknown[]): number {
	return estimateTokens(JSON.stringify(tools));
}

/** Who is spending, most expensive first — printed only when the test fails. */
function breakdown(apps: string[]): string {
	const rows: [string, number][] = [
		["system prompt", estimateTokens(systemPrompt(apps))],
		["window controls", schemaTokens(wmTools(apps))],
	];
	for (const name of apps) {
		const app = getApp(name);
		if (app.installable) continue;
		const tools = app.verbs.map((verb) => toolOf(app, verb));
		if (tools.length) rows.push([`${name} tools`, schemaTokens(tools)]);
	}
	rows.sort((a, b) => b[1] - a[1]);
	return rows.map(([name, cost]) => `    ${name.padEnd(20)} ${cost}`).join("\n");
}

describe("the harness pays for its own context too", () => {
	test("the system prompt and every tool schema fit in the fixed budget", () => {
		const apps = DEFAULT_APPS;
		const prompt = estimateTokens(systemPrompt(apps));
		const schemas = schemaTokens(toolsFor(apps));
		const total = prompt + schemas;
		assert.ok(
			total <= CEILING,
			`fixed overhead is ${total} tok, over the ${CEILING} ceiling\n${breakdown(apps)}\n` +
				"  Either cut something, or raise CEILING deliberately and say why.",
		);
	});

	test("the screen budget comes from the model, and leaves room for its answer", () => {
		const base = {
			provider: "openrouter",
			workdir: ".",
			apps: DEFAULT_APPS,
			order: "stable" as const,
			instructions: null,
		};
		const overhead = estimateTokens(systemPrompt(DEFAULT_APPS)) + schemaTokens(toolsFor(DEFAULT_APPS));

		// A 1M model should be given most of a million, not a constant picked when
		// context windows were smaller — that constant is four fifths waste here
		// and an overflow on a model with a 200k window.
		const big = affordableScreen(knownModel({ ...base, model: "anthropic/claude-opus-5" }), overhead);
		assert.ok(big && big > 500_000, `expected a 1M model to get a large screen, got ${big}`);
		assert.ok(big < 1_000_000 - overhead, "the model's own output has to fit too");

		// Unknown model, or the offline provider: fall back rather than guess.
		assert.equal(knownModel({ ...base, provider: "faux", model: "faux" }), null);
		assert.equal(knownModel({ ...base, model: "nothing/at-all" }), null);
	});

	test("a small context is a small screen, not a small screen minus a reserve", () => {
		const base = {
			provider: "openrouter",
			workdir: ".",
			apps: DEFAULT_APPS,
			order: "stable" as const,
			instructions: null,
		};
		const overhead = estimateTokens(systemPrompt(DEFAULT_APPS)) + schemaTokens(toolsFor(DEFAULT_APPS));
		const model = "anthropic/claude-opus-5";

		// `--context 32000` asks the request to cost about 32,000 tokens, and that
		// is all it means. A quarter of it used to be held back for the model's
		// reply — against an accumulation that cannot happen here, since the reply
		// is thrown away at the end of the turn and never enters another prompt —
		// and the rule fell hardest on exactly the setting this experiment is about.
		// The tokens are the model's: Claude counts the same request 1.4–1.9 times
		// what the estimate does.
		const claude = familyRatios(`openrouter/${model}`);
		const small = screenBudget({ ...base, model, contextBudget: 32_000 }, overhead);
		const request = counted(claude, overhead, small);
		assert.ok(
			request <= 32_000 && request > 31_997,
			`a screen the model can hold should cost what was asked for, not ${request}`,
		);

		// What the model can hold still binds, and binds first when it is the
		// smaller number: a million-token policy on a million-token model has to
		// leave room for the answer inside *the model's* window.
		const huge = screenBudget({ ...base, model, contextBudget: 1_000_000 }, overhead);
		assert.ok(huge < 1_000_000 - overhead, "the model's own output has to fit inside its window");

		// With no model to ask, there is no physics to clamp against, and only
		// then is anything held back: a quarter of a small context. The offline
		// provider's counts are made up, so its tokens are the estimate's.
		const reserved = 32_000 - 8_000;
		const blind = screenBudget({ ...base, provider: "faux", model: "faux", contextBudget: 32_000 }, overhead);
		assert.equal(
			counted(ESTIMATED, overhead, blind),
			reserved,
			"an unknown model is the one case that still needs a reserve",
		);
		const stranger = screenBudget({ ...base, model: "acme/nobody-has-heard-of-this", contextBudget: 32_000 }, overhead);
		assert.ok(
			Math.abs(counted(UNKNOWN_FAMILY, overhead, stranger) - reserved) <= 2,
			"a model that is not in the catalog is an unknown model",
		);

		// And a catalogued *name* is not a catalogued *server*: `--base-url` points
		// it at something this catalog has never asked about.
		const proxied = screenBudget(
			{ ...base, model, runtime: { baseUrl: "http://a-proxy.internal/v1" }, contextBudget: 32_000 },
			overhead,
		);
		assert.ok(
			Math.abs(counted(claude, overhead, proxied) - reserved) <= 2,
			"a base-url override means the window in the catalog describes a different machine",
		);
	});

	test("an app that is switched off costs nothing", () => {
		const withNotes = DEFAULT_APPS;
		const without = withNotes.filter((app) => app !== "notes");
		const cost = (apps: string[]) => estimateTokens(systemPrompt(apps)) + schemaTokens(toolsFor(apps));

		// Not a tautology: the prompt describes apps in prose as well as listing
		// them, and `close` grows a parameter when notes exist. A feature that
		// leaks into the prompt of a workspace that disabled it is a feature the
		// A/B arm cannot actually remove — and then the experiment measures nothing.
		assert.ok(cost(without) < cost(withNotes), "disabling notes did not make the prompt any cheaper");
		assert.doesNotMatch(systemPrompt(without), /notes_add/);
		const close = toolsFor(without).find((tool) => tool.name === "close");
		assert.ok(close, "close should exist regardless");
		assert.deepEqual(Object.keys((close.parameters as { properties: object }).properties), ["target"]);
	});
});
