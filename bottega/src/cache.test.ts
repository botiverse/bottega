/** Core's cache breakpoints reach the request, on both paths a Claude model takes.
 *
 * Core cuts the screen into blocks and flags where an entry should be written
 * (`context.ts`); `core/src/marks.ts` turns the flag into `cache_control` on
 * the request pi-ai built, and takes pi-ai's own breakpoint off the last block.
 * pi sends a Claude model over its Anthropic Messages converter or its OpenAI
 * completions one depending on the catalog entry, and when the marks reached
 * only the second (a patch to pi-ai, 2026-09), they were dropped on the first
 * without a sound: every screen was written whole on every step and never
 * read. These tests build the request as the loop does and stop before it is
 * sent.
 *
 *     node --test src/cache.test.ts
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { placeCacheMarks } from "@bottega/core/marks.ts";
import type { Api, Model } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

const STOP = new Error("stop before sending");

/** The request pi would send for one user message cut into a marked block and an unmarked tail. */
async function payload(
	api: ReturnType<typeof anthropicMessagesApi>,
	model: Model<Api>,
): Promise<Record<string, unknown>> {
	let captured: Record<string, unknown> | undefined;
	const context = {
		systemPrompt: "system",
		messages: [
			{
				role: "user" as const,
				content: [
					{ type: "text" as const, text: "the windows that hold still", cacheControl: true },
					{ type: "text" as const, text: "the status line" },
				],
				timestamp: 0,
			},
		],
		tools: [],
	};
	const stream = api.streamSimple(
		model,
		context as never,
		{
			apiKey: "test",
			onPayload: (params: unknown) => {
				captured = (placeCacheMarks(context.messages as never, params) ?? params) as Record<string, unknown>;
				throw STOP;
			},
		} as never,
	);
	await stream.result().catch(() => undefined);
	assert.ok(captured, "pi never built the request");
	return captured;
}

/** The user message's text parts, as the request carries them. */
function userParts(params: Record<string, unknown>): { text: string; cache_control?: unknown }[] {
	const messages = params.messages as { role: string; content: unknown }[];
	const user = messages.find((message) => message.role === "user");
	assert.ok(user && Array.isArray(user.content), "no user message with parts");
	return user.content as { text: string; cache_control?: unknown }[];
}

const claude = (api: Api): Model<Api> =>
	({
		id: "anthropic/claude-haiku-5.5",
		name: "Claude Haiku 5.5",
		provider: "openrouter",
		api,
		baseUrl: api === "anthropic-messages" ? "https://openrouter.ai/api" : "https://openrouter.ai/api/v1",
		reasoning: false,
		input: ["text"],
		cost: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
		contextWindow: 200_000,
		maxTokens: 8_000,
	}) as Model<Api>;

describe("core's cache breakpoints reach the request", () => {
	for (const [name, api] of [
		["Anthropic Messages", anthropicMessagesApi()],
		["OpenAI completions", openAICompletionsApi()],
	] as const) {
		test(`over ${name}, the marked block carries the breakpoint and the tail does not`, async () => {
			const parts = userParts(
				await payload(api, claude(name === "Anthropic Messages" ? "anthropic-messages" : "openai-completions")),
			);
			assert.equal(parts.length, 2);
			assert.ok(parts[0]?.cache_control, "core's mark was dropped");
			assert.equal(parts[1]?.cache_control ?? null, null, "pi marked the status line as well");
		});
	}
});
