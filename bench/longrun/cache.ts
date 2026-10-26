/** What a provider's prompt cache would read of each screen, worked out from the screens alone.
 *
 * Two caches, because the providers bottega runs on keep two kinds:
 *
 *   marks    Anthropic's: an entry exists only where an earlier request put a
 *            breakpoint, and is read only by a request whose text up to there is
 *            the same. Core places the breakpoints (`placeMarks`), so this runs
 *            core's own placement over the replayed screens: what is in front of
 *            the read mark is read, what lies between it and the last mark is
 *            written, and what comes after is sent uncached.
 *   prefix   DeepSeek's and Kimi's: any prefix an earlier request shared is read.
 *            Taken over the last eight screens.
 *
 * Screen tokens only: the system prompt and the tool schemas are the same on
 * every step and read under both. Checked against billing: on a Haiku run
 * through OpenRouter (58 steps) the marks model read 3.5% of the screen where
 * Anthropic billed 3.8%, and priced it at 114.5% of sending it uncached, as
 * billed; on DeepSeek the prefix model reads 5–9 points more than was billed.
 */

import { createHash } from "node:crypto";
import { type CacheEntry, commonPrefix, placeMarks } from "@bottega/core/context.ts";
import { estimateTokens } from "@bottega/core/render.ts";

export interface CacheTally {
	/** Screen tokens sent. */
	tokens: number;
	/** Of those, read under marks, written under marks, and read by a longest-prefix cache. */
	read: number;
	written: number;
	prefix: number;
}

export const emptyCache = (): CacheTally => ({ tokens: 0, read: 0, written: 0, prefix: 0 });

/** What a screen's input costs, as a share of sending it all uncached: Anthropic's five-minute cache, DeepSeek's. */
export function costs(tally: CacheTally): { marks: number; prefix: number } {
	const total = Math.max(1, tally.tokens);
	const uncached = tally.tokens - tally.read - tally.written;
	return {
		marks: (0.1 * tally.read + 1.25 * tally.written + uncached) / total,
		prefix: (0.1 * tally.prefix + (tally.tokens - tally.prefix)) / total,
	};
}

function hash(text: string, at: number): string {
	return createHash("sha1").update(text.slice(0, at)).digest("hex").slice(0, 16);
}

/** One session's caches: hand it each prompt, with the offset its tail begins at, in order. */
export function cacheModel(): (prompt: string, tail: number, into: CacheTally) => void {
	let entries: CacheEntry[] = [];
	const recent: string[] = [];
	return (prompt, tail, into) => {
		const shared = commonPrefix(recent.at(-1) ?? "", prompt);
		const placed = placeMarks(entries, prompt, shared, tail);
		// The deepest mark that sits on an entry an earlier screen wrote, and this one agrees with.
		let read = 0;
		for (const entry of entries)
			if (entry.at > read && placed.marks.includes(entry.at) && entry.hash === hash(prompt, entry.at)) read = entry.at;
		entries = placed.entries;
		const last = Math.max(0, ...placed.marks);
		const prefix = Math.max(0, ...recent.map((earlier) => commonPrefix(earlier, prompt)));
		recent.push(prompt);
		if (recent.length > 8) recent.shift();
		into.tokens += estimateTokens(prompt);
		into.read += estimateTokens(prompt.slice(0, read));
		into.written += last > read ? estimateTokens(prompt.slice(read, last)) : 0;
		into.prefix += estimateTokens(prompt.slice(0, prefix));
	};
}
