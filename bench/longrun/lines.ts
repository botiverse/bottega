/** A log's JSON lines, read a piece at a time: what the billing check and the replay read runs with. */

import { closeSync, openSync, readSync } from "node:fs";

/** How much of a log is read at a time: a month's frames outgrow the longest string node can hold. */
const PIECE = 1 << 24;

/**
 * The JSON lines a log has gained past `seen.offset`, read a piece at a time.
 * The offset moves past each whole line, so a line still being written is read
 * on the next look.
 */
export function* lines(path: string, seen = { offset: 0 }): Generator<Record<string, unknown>> {
	const fd = openSync(path, "r");
	try {
		const piece = Buffer.alloc(PIECE);
		let partial: Buffer[] = [];
		for (let at = seen.offset; ; ) {
			const size = readSync(fd, piece, 0, PIECE, at);
			if (!size) break;
			const read = piece.subarray(0, size);
			let start = 0;
			for (let end = read.indexOf(10); end !== -1; start = end + 1, end = read.indexOf(10, start)) {
				const line = Buffer.concat([...partial, read.subarray(start, end)]).toString("utf8");
				partial = [];
				seen.offset = at + end + 1;
				let entry: Record<string, unknown>;
				try {
					entry = JSON.parse(line);
				} catch {
					continue;
				}
				yield entry;
			}
			partial.push(Buffer.from(read.subarray(start)));
			at += size;
		}
	} finally {
		closeSync(fd);
	}
}
