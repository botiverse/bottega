/** A context setting holds in the provider's tokens, not the estimate's.
 *
 * The fit is checked against steps made up from known ratios, because that is
 * the only way to know what it should have found; how well it does on recorded
 * steps is `bench/tokens`. Then the budget it feeds, and a step that teaches it.
 *
 *     node --test src/tokens.test.ts
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { bootstrapWorkspace } from "./actions.ts";
import { overheadTokens } from "./prompt.ts";
import { beginStep, finishStep } from "./step.ts";
import { envStore } from "./store.ts";
import {
	counted,
	ESTIMATED,
	observe,
	refused,
	scaleOf,
	startCount,
	type TokenCount,
	type TokenRatios,
} from "./tokens.ts";
import type { Frame } from "./trajectory.ts";
import { modelBound, screenBudget, steadyBudget } from "./workspace.ts";

const CLAUDE: TokenRatios = { overhead: 1.43, screen: 1.87 };
const PRIOR: TokenRatios = { overhead: 1.1, screen: 1.4 };
const OVERHEAD = 6_800;

/** Steps whose screens grow toward a budget and then sit at it, as a session's do, counted at `truth`. */
function session(truth: TokenRatios, screens: number[], count = startCount("acme/model", PRIOR)): TokenCount {
	let at = count;
	for (const screen of screens) {
		at = observe(at, { overhead: OVERHEAD, screen, counted: counted(truth, OVERHEAD, screen) });
	}
	return at;
}

const growing = [300, 900, 2_400, 6_000, 11_000, 17_000, 24_000, 29_000, 30_000, 30_000];

function near(actual: number, expected: number, within: number, what: string): void {
	assert.ok(Math.abs(actual - expected) <= within * expected, `${what}: ${actual.toFixed(4)}, expected ${expected}`);
}

describe("learning how a model counts", () => {
	test("with nothing counted yet, the count is its prior", () => {
		assert.deepEqual(scaleOf(startCount("acme/model", PRIOR)), PRIOR);
	});

	test("steps whose screens differ in size tell the two parts apart", () => {
		const { overhead, screen } = scaleOf(session(CLAUDE, growing));
		near(overhead, CLAUDE.overhead, 0.02, "overhead");
		near(screen, CLAUDE.screen, 0.02, "screen");
	});

	test("a screen that sits at its budget still predicts what the next request costs", () => {
		// Every equation says the same thing, so the parts cannot be told apart;
		// what is asked of the fit is the cost of the request it is about to size.
		const flat = session(CLAUDE, Array(12).fill(30_000));
		near(counted(scaleOf(flat), OVERHEAD, 30_000), counted(CLAUDE, OVERHEAD, 30_000), 0.005, "a full screen");
	});

	test("a model that starts counting differently is followed as its old steps fade", () => {
		const before = session(CLAUDE, growing);
		const changed = { overhead: CLAUDE.overhead, screen: 2.2 };
		const after = session(changed, Array(12).fill(30_000), before);
		near(counted(scaleOf(after), OVERHEAD, 30_000), counted(changed, OVERHEAD, 30_000), 0.01, "after the change");
	});

	test("a count nothing like the estimate is not evidence about a tokenizer", () => {
		const start = startCount("acme/model", PRIOR);
		assert.equal(observe(start, { overhead: OVERHEAD, screen: 1_000, counted: 0 }), start);
		assert.equal(observe(start, { overhead: OVERHEAD, screen: 1_000, counted: 900_000 }), start);
	});
});

describe("the screen budget in the model's tokens", () => {
	const model = { contextWindow: 200_000, maxTokens: 32_000 };

	test("what is asked for is what the provider counts", () => {
		const screen = screenBudget({ contextBudget: 64_000, model, tokens: CLAUDE }, OVERHEAD);
		const request = counted(CLAUDE, OVERHEAD, screen);
		assert.ok(request <= 64_000 && request > 63_997, `a 64k request cost ${request}`);
		// The estimate taken at its word is the screen it used to be, and on this
		// model a request of 1.8 times what was asked.
		const estimated = screenBudget({ contextBudget: 64_000, model }, OVERHEAD);
		assert.equal(estimated, screenBudget({ contextBudget: 64_000, model, tokens: ESTIMATED }, OVERHEAD));
		assert.ok(counted(CLAUDE, OVERHEAD, estimated) > 64_000 * 1.7);
	});

	test("what the model can hold binds in its tokens too", () => {
		const screen = screenBudget({ contextBudget: 1_000_000, model, tokens: CLAUDE }, OVERHEAD);
		assert.ok(counted(CLAUDE, OVERHEAD, screen) <= 200_000 - 32_000);
	});

	test("the model binds only where its window, less its reply, holds less than the context asks for", () => {
		assert.equal(modelBound({ contextBudget: 64_000, model, tokens: CLAUDE }, OVERHEAD), null);
		const tight = { contextBudget: 64_000, model: { contextWindow: 80_000, maxTokens: 32_000 }, tokens: CLAUDE };
		const bound = modelBound(tight, OVERHEAD);
		assert.ok(bound && bound.model < bound.policy, "a window that cannot hold the context and the reply binds");
		assert.equal(bound.model, screenBudget(tight, OVERHEAD));
		assert.equal(
			modelBound({ contextBudget: 64_000, tokens: CLAUDE }, OVERHEAD),
			null,
			"an unknown model binds nothing",
		);
		const whole = { contextBudget: 64_000, model: { contextWindow: 64_000, maxTokens: 32_000 }, tokens: CLAUDE };
		assert.equal(modelBound(whole, OVERHEAD), null, "a context at the model's whole window is the model's to size");
	});

	test("the screen's chrome, which no window's budget pays for, comes off what the windows are handed", () => {
		const bare = screenBudget({ contextBudget: 64_000, model, tokens: CLAUDE }, OVERHEAD);
		const chromed = screenBudget({ contextBudget: 64_000, model, tokens: { ...CLAUDE, chrome: 880 } }, OVERHEAD);
		assert.equal(chromed, bare - 880);
		assert.ok(counted(CLAUDE, OVERHEAD, chromed + 880) <= 64_000);
	});

	test("a running screen holds its budget while the count drifts, and never stays over it", () => {
		assert.equal(steadyBudget(10_000, 10_000), 10_000);
		assert.equal(steadyBudget(10_000, 10_400), 10_000, "a little more room is not worth re-cutting every window");
		assert.equal(steadyBudget(10_000, 10_600), Math.floor(10_600 * 0.98), "a lot more room is taken");
		assert.equal(
			steadyBudget(10_000, 9_990),
			Math.floor(9_990 * 0.98),
			"a budget over the target is a request over the context",
		);
		assert.ok(steadyBudget(400, 100) >= 300, "no screen is smaller than one window");
	});

	test("a request the provider refused is a ceiling the session keeps", () => {
		const count = refused(startCount("acme/model", CLAUDE), OVERHEAD, 60_000, 16_000);
		const scale = scaleOf(count);
		assert.equal(scale.ceiling, Math.floor(counted(CLAUDE, OVERHEAD, 60_000) * 0.66));
		const screen = screenBudget(
			{ contextBudget: 256_000, model: { contextWindow: 1_000_000 }, tokens: scale },
			OVERHEAD,
		);
		assert.ok(counted(scale, OVERHEAD, screen) <= (scale.ceiling ?? 0));
		assert.ok(screen < 60_000 * 0.7, `the screen came back at ${screen}`);
	});
});

describe("a step", () => {
	const roots: string[] = [];
	after(() => {
		for (const root of roots) rmSync(root, { recursive: true, force: true });
	});

	async function workspace() {
		const root = mkdtempSync(join(tmpdir(), "bottega-tokens-"));
		roots.push(root);
		const workdir = join(root, "project");
		mkdirSync(workdir, { recursive: true });
		const config = { provider: "acme", model: "model", workdir, apps: [], order: "stable" as const };
		return bootstrapWorkspace("tokens", config, { store: envStore(root), cwd: root });
	}

	/** A step answered with nothing, and the provider's count of what it was sent. */
	async function answered(
		ws: Awaited<ReturnType<typeof workspace>>,
		usage: (screen: number) => Record<string, number>,
	): Promise<number> {
		const begun = beginStep(ws);
		const message = {
			role: "assistant",
			content: [],
			usage: { output: 10, totalTokens: 0, cost: { total: 0 }, ...usage(begun.total) },
		} as unknown as AssistantMessage;
		await finishStep(ws, begun, { message, actions: [] });
		return begun.total;
	}

	test("teaches the count what the provider counted, cache writes included", async () => {
		const ws = await workspace();
		// The chrome is learned from a screen sent as the one message.
		ws.data.config.features = ["fresh-screen"];
		ws.data.tokens = startCount("acme/model", ESTIMATED);
		const overhead = overheadTokens([], null, ["fresh-screen"]);
		// Claude's way of reporting a prompt: the fixed part read from the cache,
		// the screen written to it, almost nothing as plain input.
		let written = 0;
		const screen = await answered(ws, (screen) => {
			written = Math.round(CLAUDE.screen * screen);
			return { input: 4, cacheRead: Math.round(CLAUDE.overhead * overhead) - 4, cacheWrite: written };
		});
		assert.equal(ws.data.tokens?.steps, 1);
		// One equation cannot say which part was undercounted, only by how much.
		const scale = scaleOf(ws.data.tokens as TokenCount);
		near(counted(scale, overhead, screen), counted(CLAUDE, overhead, screen), 0.01, "the request it was taught");
		const frame = ws.frames<Frame>().at(-1);
		assert.equal(frame?.usage?.cacheWrite, written, "the frame dropped what was written to the cache");
		// The header and the title bars, which the next screen's windows are handed less by.
		const bodies = frame?.windows.reduce((sum, win) => sum + (win.onScreen ? win.tokens : 0), 0) ?? 0;
		assert.equal(ws.data.tokens?.chrome, screen - bodies);
		assert.ok((ws.data.tokens?.chrome ?? 0) > 0);
	});

	test("teaches nothing to a session that is not counting", async () => {
		const ws = await workspace();
		await answered(ws, () => ({ input: 100, cacheRead: 0, cacheWrite: 0 }));
		assert.equal(ws.data.tokens, undefined);
	});

	test("the frame keeps the provider's id for the answer, by which its bill is looked up", async () => {
		const ws = await workspace();
		const begun = beginStep(ws);
		const message = {
			role: "assistant",
			content: [],
			responseId: "gen-1793037886-abc",
			usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 110, cost: { total: 0 } },
		} as unknown as AssistantMessage;
		await finishStep(ws, begun, { message, actions: [] });
		assert.equal(ws.frames<Frame>().at(-1)?.responseId, "gen-1793037886-abc");
		await answered(ws, () => ({ input: 100, cacheRead: 0, cacheWrite: 0 }));
		assert.equal(ws.frames<Frame>().at(-1)?.responseId, undefined, "an answer with no id gets none");
	});
});
