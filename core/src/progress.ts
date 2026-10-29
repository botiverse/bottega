/** Whether a turn is still turning something up, and so goes on past the step cap.
 *
 * A runtime caps a turn at so many steps, and a turn that reaches the cap is
 * stopped wherever it is. That is right for a turn going round in circles and
 * wrong for one in the middle of its work: on the dogfood host, the cut work
 * was carried into the next message's turn, which began on the backlog. What
 * tells the two apart here is what the screen shows. A turn that reads, runs
 * and edits brings lines to its windows that they have not held before; one
 * that asks the same things again brings back what it was already shown.
 *
 * Only the windows the agent works in count. A locked window — its notes, its
 * plan, its journal, the conversation — changes because the agent wrote to it
 * or because a step was taken, and neither is news about the work.
 *
 * Measured on deepseek-v4.1-flash, 25 dogfood tasks. Replayed on five
 * sessions (2026-10-27/28), 9 of the 10 turns stopped at 30 steps would have
 * finished the work they carried into the next turn, at 32–54 steps; the
 * tenth stops at 38. Live, three sessions a side against the plain cap
 * (2026-10-28): the plain cap stopped 6 turns, whose work was committed one
 * to three turns later, or in one session not before the network went down
 * two turns on; with this, no turn was stopped and every task was committed,
 * for 13% less billed. No turn that ended on its own went past 30, so that
 * difference is the model's, not this: the two that did go past were cut by
 * the network at 41 and 44. What it cannot tell
 * apart is a turn going round in circles that keeps meeting new lines: with
 * a room for the history, where agents paged, 10 of 17 replayed turns ran on
 * for 174 steps without committing.
 */

import type { Workspace } from "./workspace.ts";

/** Lines a step must bring that the turn has not shown, to count as turning something up. */
const NEW_LINES = 10;

/** How many steps past the cap a turn may go without turning anything up. */
const QUIET_STEPS = 5;

/** The most steps a turn gets, as a multiple of the cap. */
const CEILING = 2;

/** What a turn's windows have shown so far, and the step it last showed something new. */
export class TurnProgress {
	private readonly seen = new Set<string>();
	/**
	 * How many steps the turn had taken when one last turned something up.
	 * None has yet, and its start is not one: under a cap of fewer than five
	 * steps, a turn that found nothing would otherwise go on.
	 */
	private found = Number.NEGATIVE_INFINITY;

	/** A turn starts on what is already on screen, and none of that is news. */
	constructor(ws: Workspace) {
		this.fresh(ws);
	}

	/** After a step: `taken` counts the turn's steps, this one included. */
	observe(ws: Workspace, taken: number): void {
		if (this.fresh(ws) >= NEW_LINES) this.found = taken;
	}

	/** Whether a turn that has taken `taken` steps goes on past a cap of `cap`: while it keeps turning something up, to twice the cap. */
	goesOn(taken: number, cap: number): boolean {
		return taken < cap * CEILING && taken - this.found < QUIET_STEPS;
	}

	/** The most a turn gets under a cap of `cap`. */
	static ceiling(cap: number): number {
		return cap * CEILING;
	}

	/** Lines the agent's windows hold that none of them held before in this turn. */
	private fresh(ws: Workspace): number {
		let count = 0;
		for (const win of ws.windows) {
			if (win.locked) continue;
			for (const line of win.lines) {
				const key = gist(line);
				if (key === undefined || this.seen.has(key)) continue;
				this.seen.add(key);
				count += 1;
			}
		}
		return count;
	}
}

/**
 * A line as itself, whatever path, line number or margin leads it: a file
 * read again through `grep -n` or `cat -n` is not news. Lines of under four
 * characters — braces, separators, a blank — say nothing either way.
 */
function gist(line: string): string | undefined {
	const text = line
		.trim()
		.replace(/^(?:[\w./-]+[:-]\d+[:-]|\d+\s*[│|\t:-])\s?/, "")
		.trim();
	return text.length < 4 ? undefined : text;
}
