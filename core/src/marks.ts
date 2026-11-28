/**
 * Core's cache marks, put on the request pi-ai built.
 *
 * Core cuts the screen into blocks and marks the ones a cache entry should
 * end at (`TextBlock.cacheControl`, `context.ts`). pi-ai's converters do not
 * read such a mark: they place their own breakpoints, on the system prompt,
 * the last tool and the last message, and drop the field. So the marks go on
 * afterwards, through pi-ai's `onPayload`, once the request has its
 * provider's shape:
 *
 * - each marked block's text gets the `cache_control` pi-ai put elsewhere in
 *   the same request, so a mark has the request's own lifetime;
 * - in a message that holds one of core's marks, pi-ai's own mark is taken
 *   off, so the entry ends where core placed it and the request stays within
 *   Anthropic's four breakpoints;
 * - a request pi-ai put no mark on (a provider without them, or caching
 *   turned off) is left as it is.
 *
 * It replaces a patch to pi-ai's converters, which a package that runs on
 * whichever pi-ai its host installed cannot carry.
 *
 * A block is found again by its text and by how many user blocks with the
 * same text came before it, which pi-ai's converters keep: they carry each
 * user block across in order, and only drop empty ones, which core never
 * marks. Both shapes that put marks on text blocks are handled: Anthropic's
 * messages (`system`, `messages`, `tools`) and the OpenAI chat format some
 * routers read Anthropic's marks in (`messages` with a `system` message).
 */

import type { Message } from "@earendil-works/pi-ai";

interface Part {
	type?: string;
	text?: string;
	cache_control?: unknown;
}

interface PayloadMessage {
	role?: string;
	content?: unknown;
}

/** pi-ai's own clean-up of a text, so a block is matched as it was sent: unpaired surrogates removed. */
const sanitized = (text: string): string =>
	text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");

/** Walks user text in order, numbering each occurrence of the same text. */
function occurrences(): (text: string) => string {
	const seen = new Map<string, number>();
	return (text) => {
		const n = seen.get(text) ?? 0;
		seen.set(text, n + 1);
		return `${n}\u0000${text}`;
	};
}

/** The blocks core marked, each as its text and occurrence. */
function marked(messages: Message[]): Set<string> {
	const key = occurrences();
	const wanted = new Set<string>();
	for (const message of messages) {
		if (message.role !== "user") continue;
		if (typeof message.content === "string") {
			key(sanitized(message.content));
			continue;
		}
		for (const block of message.content as (Part & { cacheControl?: true })[]) {
			if (block.type !== "text" || typeof block.text !== "string") continue;
			const at = key(sanitized(block.text));
			if (block.cacheControl) wanted.add(at);
		}
	}
	return wanted;
}

const parts = (content: unknown): Part[] => (Array.isArray(content) ? (content as Part[]) : []);

/** The mark pi-ai put on this request, wherever it put one. */
function piMark(payload: { system?: unknown; tools?: unknown; messages: PayloadMessage[] }): unknown {
	for (const part of parts(payload.system)) if (part?.cache_control) return part.cache_control;
	for (const tool of parts(payload.tools)) if (tool?.cache_control) return tool.cache_control;
	for (const message of payload.messages)
		for (const part of parts(message?.content)) if (part?.cache_control) return part.cache_control;
	return undefined;
}

/**
 * The request with core's marks on it, or `undefined` to send it as pi-ai
 * built it: pi-ai's `onPayload` contract. Changes the payload in place.
 */
export function placeCacheMarks(messages: Message[], payload: unknown): unknown {
	const wanted = marked(messages);
	if (wanted.size === 0) return undefined;
	const body = payload as { system?: unknown; tools?: unknown; messages?: unknown } | null;
	if (!body || !Array.isArray(body.messages)) return undefined;
	const request = body as { system?: unknown; tools?: unknown; messages: PayloadMessage[] };
	const mark = piMark(request);
	if (!mark) return undefined;

	const key = occurrences();
	for (const message of request.messages) {
		if (message?.role !== "user") continue;
		if (typeof message.content === "string") {
			key(message.content);
			continue;
		}
		const placed = new Set<Part>();
		for (const part of parts(message.content)) {
			if (part?.type !== "text" || typeof part.text !== "string") continue;
			if (!wanted.has(key(part.text))) continue;
			part.cache_control = mark;
			placed.add(part);
		}
		if (placed.size === 0) continue;
		for (const part of parts(message.content)) if (!placed.has(part)) delete part.cache_control;
	}
	return request;
}
