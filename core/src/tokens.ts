/** How many of the provider's tokens one estimated token turns out to be.
 *
 * Everything on the screen is measured with `estimateTokens`, four characters
 * to a token, and that has to stay: the allocator shares a budget out window by
 * window, every step, and a real tokenizer for every model is neither available
 * nor cheap. But a context setting is a promise about what the provider counts,
 * and the estimate is not what it counts. Measured over 1,409 recorded steps on
 * 2026-10-24, a prompt the estimate called 64k was 1.8× that on Claude,
 * 1.3× on DeepSeek, 0.9× on GPT-6 at small screens.
 *
 * Two ratios, not one, because the request has two parts that count
 * differently. The fixed part — the system prompt and every tool schema — is
 * dense JSON that the provider re-renders in its own format; the screen is
 * prose, code and output. On Claude the first is counted 1.43–1.48× and the
 * second 1.81–1.84×, on DeepSeek 1.10× and 1.28–1.34×, so one ratio learned
 * on short tasks (1.47 on Claude) undercounts a full 64k screen (1.79) by a
 * sixth. Fitted as `overhead·o + screen·s`, both parts at once, a family's
 * steps were within 1% of the count at the median.
 *
 * Learned from the provider's own usage, step by step: each step is one
 * equation in the two unknowns, the fit forgets old steps geometrically so it
 * follows what the screen holds now, and it is pulled faintly toward a prior
 * so that it stays defined while the screen sits at its budget and every
 * equation says the same thing. Where the prior comes from — a family's
 * measured ratios, or what this machine learned of the model last time — is a
 * host's to say; core knows no model.
 */

/** Provider tokens per estimated token, for each part of a request. */
export interface TokenRatios {
	/** The system prompt and the tool schemas. */
	overhead: number;
	/** Everything in the messages: the screen, or under a record the record and the screen or its changes. */
	screen: number;
}

/** What a budget is converted by: the ratios, a ceiling the provider has set by refusing, and the screen's chrome. */
export interface TokenScale extends TokenRatios {
	/** The most the provider will take, in its own tokens, learned from a request it refused. */
	ceiling?: number;
	/**
	 * Estimated tokens of the screen that no window's budget pays for: the
	 * header, the apps block, a title bar per window. The allocator shares out
	 * window content only, so this comes off what it is handed. 880 of a 6,471
	 * screen with 43 windows open (2026-10-24), and growing with every window.
	 */
	chrome?: number;
}

/** A session's evidence of how its model counts. Kept in the workspace, so a session reopened resumes it. */
export interface TokenCount {
	/** The provider and model counted, as the host names them; a different model starts again. */
	model: string;
	/** Where the fit started, and what it holds to where the steps say nothing. */
	prior: TokenRatios;
	/**
	 * The decayed normal equations of the fit, in relative terms — each step's
	 * two parts as fractions of what was counted, so a 9k step and a 90k one
	 * weigh the same: Σo², Σos, Σs², Σo, Σs.
	 */
	sums: [number, number, number, number, number];
	/** Steps observed. */
	steps: number;
	ceiling?: number;
	/** The chrome of the last screen sent whole. */
	chrome?: number;
}

/** The estimate taken at its word: what a budget means with nothing learned. */
export const ESTIMATED: TokenRatios = { overhead: 1, screen: 1 };

/**
 * How much each step's evidence is kept at the next: 0.7 remembers about three
 * steps. Swept from 0.6 to 0.9 over 1,790 recorded steps; the recent bench
 * runs could not tell them apart, and the older desktop sessions, where a
 * count jumped by half mid-session as a provider changed how it reported,
 * could — 0.9 took fifteen steps to follow and missed by 9.4% at the 95th
 * percentile on Claude, 0.7 missed by 5.8%, and nothing else got worse.
 */
const KEEP = 0.7;

/**
 * How hard the fit holds to its prior, against about one step of evidence
 * per unit. Small, so three steps outweigh it three hundredfold, and non-zero,
 * so the direction no step informs — overhead against screen, when the screen
 * never changes size — stays at the prior instead of wandering.
 */
const PRIOR_WEIGHT = 0.01;

/** Start counting a model's tokens from a prior. */
export function startCount(model: string, prior: TokenRatios): TokenCount {
	return { model, prior: { ...prior }, sums: [0, 0, 0, 0, 0], steps: 0 };
}

/**
 * One step's evidence: what the request was estimated at, in its two parts, and
 * what the provider counted for it — input, cache reads and cache writes, which
 * between them are the whole prompt on every provider pi speaks to.
 *
 * A count wildly unlike the estimate is not evidence about a tokenizer: a
 * provider that reports nothing, or a stand-in that reports something else.
 * Those are left out rather than allowed to bend the fit.
 */
export function observe(count: TokenCount, step: { overhead: number; screen: number; counted: number }): TokenCount {
	const { overhead, screen, counted } = step;
	const estimated = overhead + screen;
	if (!(counted > 0) || estimated <= 0 || counted < estimated / 5 || counted > estimated * 5) return count;
	const o = overhead / counted;
	const s = screen / counted;
	const [oo, os, ss, so, sv] = count.sums;
	return {
		...count,
		sums: [KEEP * oo + o * o, KEEP * os + o * s, KEEP * ss + s * s, KEEP * so + o, KEEP * sv + s],
		steps: count.steps + 1,
	};
}

/** The ratios the evidence so far points to, and the ceiling, if the provider has set one. */
export function scaleOf(count: TokenCount): TokenScale {
	const [oo, os, ss, so, sv] = count.sums;
	const { overhead: po, screen: ps } = count.prior;
	const a = oo + PRIOR_WEIGHT;
	const d = ss + PRIOR_WEIGHT;
	const bo = so + PRIOR_WEIGHT * po;
	const bs = sv + PRIOR_WEIGHT * ps;
	const det = a * d - os * os;
	const overhead = (bo * d - os * bs) / det;
	const screen = (a * bs - os * bo) / det;
	// Only a provider reporting nonsense for several steps running could get
	// here, and then the prior is a better guess than a negative token.
	const ratios = overhead > 0.2 && screen > 0.2 && overhead < 5 && screen < 5 ? { overhead, screen } : count.prior;
	return {
		...ratios,
		...(count.ceiling ? { ceiling: count.ceiling } : {}),
		...(count.chrome ? { chrome: count.chrome } : {}),
	};
}

/** What the provider will count for a request of these estimated parts. */
export function counted(ratios: TokenRatios, overhead: number, screen: number): number {
	return Math.ceil(ratios.overhead * overhead + ratios.screen * screen);
}

/**
 * The provider refused a request as too large, so a third less than it is the
 * most this session asks for from now on. The model's catalogued window is
 * not always the window of the server that answered (2026-09-18: a 76k-token
 * screen refused against a 1M window), and only the refusal says so.
 */
export function refused(count: TokenCount, overhead: number, screen: number, floor: number): TokenCount {
	const asked = counted(scaleOf(count), overhead, screen);
	return { ...count, ceiling: Math.max(floor, Math.floor(asked * 0.66)) };
}
