/** Core's cache marks on a request pi-ai built: where they land, and what they take off.
 *
 * The requests here are written out in each provider's shape, as pi-ai's
 * converters leave them; `bottega/src/cache.test.ts` has pi-ai build them.
 *
 *     node --test src/marks.test.ts
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import { placeCacheMarks } from "./marks.ts";

const MARK = { type: "ephemeral" };
const user = (content: Message["content"]): Message => ({ role: "user", content, timestamp: 0 }) as Message;
const cut = (...parts: [string, boolean][]) =>
	parts.map(([text, mark]) => (mark ? { type: "text", text, cacheControl: true } : { type: "text", text })) as never;

type Part = { type: string; text?: string; cache_control?: unknown };
const marksOf = (message: { content: unknown }) =>
	(message.content as Part[]).map((part) => (part.cache_control ? part.text : null)).filter(Boolean);

describe("core's marks on Anthropic's messages", () => {
	test("the marked blocks carry pi-ai's mark, and pi-ai's own leaves a message that has core's", () => {
		const messages = [user("hello"), user(cut(["head ", true], ["middle ", true], ["tail", false]))];
		const payload = {
			system: [{ type: "text", text: "system", cache_control: MARK }],
			messages: [
				{ role: "user", content: "hello" },
				{
					role: "user",
					content: [
						{ type: "text", text: "head " },
						{ type: "text", text: "middle " },
						{ type: "text", text: "tail", cache_control: MARK },
					],
				},
			],
			tools: [{ name: "t", cache_control: MARK }],
		};
		const placed = placeCacheMarks(messages, payload) as typeof payload;
		assert.deepEqual(marksOf(placed.messages[1] as never), ["head ", "middle "]);
		assert.equal(placed.system[0]?.cache_control, MARK, "the system prompt keeps pi-ai's mark");
	});

	test("pi-ai's mark on a later message stays: core's are in another", () => {
		const messages = [user(cut(["screen ", true], ["rest", false])), user("person says hi")];
		const payload = {
			messages: [
				{
					role: "user",
					content: [
						{ type: "text", text: "screen " },
						{ type: "text", text: "rest" },
					],
				},
				{ role: "user", content: [{ type: "text", text: "person says hi", cache_control: MARK }] },
			],
		};
		const placed = placeCacheMarks(messages, payload) as typeof payload;
		assert.deepEqual(marksOf(placed.messages[0] as never), ["screen "]);
		assert.deepEqual(marksOf(placed.messages[1] as never), ["person says hi"]);
	});

	test("of two blocks with the same text, the one core marked", () => {
		const messages = [user(cut(["same", false], [" x", false])), user(cut(["same", true], [" y", false])), user("go")];
		const payload = {
			messages: [
				{
					role: "user",
					content: [
						{ type: "text", text: "same" },
						{ type: "text", text: " x" },
					],
				},
				{
					role: "user",
					content: [
						{ type: "text", text: "same" },
						{ type: "text", text: " y" },
					],
				},
				{ role: "user", content: [{ type: "text", text: "go", cache_control: MARK }] },
			],
		};
		const placed = placeCacheMarks(messages, payload) as typeof payload;
		assert.deepEqual(
			placed.messages.map((message) => marksOf(message as never)),
			[[], ["same"], ["go"]],
		);
	});

	test("a block whose text pi-ai cleaned of an unpaired surrogate", () => {
		const lone = String.fromCharCode(0xd83d);
		const messages = [user(cut([`half ${lone} emoji `, true], ["end", false]))];
		const payload = {
			messages: [
				{
					role: "user",
					content: [
						{ type: "text", text: "half  emoji " },
						{ type: "text", text: "end", cache_control: MARK },
					],
				},
			],
		};
		const placed = placeCacheMarks(messages, payload) as typeof payload;
		assert.deepEqual(marksOf(placed.messages[0] as never), ["half  emoji "]);
	});
});

describe("core's marks on the OpenAI chat format", () => {
	test("they take the lifetime pi-ai gave its own", () => {
		const long = { type: "ephemeral", ttl: "1h" };
		const messages = [user(cut(["screen ", true], ["rest", false]))];
		const payload = {
			messages: [
				{ role: "system", content: [{ type: "text", text: "system", cache_control: long }] },
				{
					role: "user",
					content: [
						{ type: "text", text: "screen " },
						{ type: "text", text: "rest", cache_control: long },
					],
				},
			],
		};
		const placed = placeCacheMarks(messages, payload) as typeof payload;
		assert.deepEqual(marksOf(placed.messages[1] as never), ["screen "]);
		assert.deepEqual((placed.messages[1]?.content as Part[] | undefined)?.[0]?.cache_control, long);
	});
});

describe("a request left as pi-ai built it", () => {
	test("when pi-ai put no mark on it: a provider without them, or caching off", () => {
		const messages = [user(cut(["screen ", true], ["rest", false]))];
		const payload = {
			messages: [
				{ role: "system", content: "system" },
				{
					role: "user",
					content: [
						{ type: "text", text: "screen " },
						{ type: "text", text: "rest" },
					],
				},
			],
		};
		assert.equal(placeCacheMarks(messages, payload), undefined);
		assert.equal((payload.messages[1]?.content as Part[] | undefined)?.[0]?.cache_control, undefined);
	});

	test("when core marked nothing", () => {
		const payload = { messages: [{ role: "user", content: [{ type: "text", text: "a", cache_control: MARK }] }] };
		assert.equal(placeCacheMarks([user("a")], payload), undefined);
	});
});
