/** What this machine knows about how each model counts tokens.
 *
 * Core learns, step by step, how many of the provider's tokens one estimated
 * token is (`@bottega/core/tokens.ts`), and has to start somewhere. Where it
 * starts is a host's to say, because it names models: what a session on this
 * machine last learned of the model, kept in `tokens.json` beside the key
 * file, or failing that what its family was measured at. Every host on a
 * machine shares the file, as it shares the apps' settings, because how a
 * model counts is the model's and not the front end's.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { scaleOf, type TokenCount, type TokenRatios } from "@bottega/core/tokens.ts";
import { bottegaHome } from "@bottega/install/index.ts";

/** Where what was learned is kept: `{ "<provider>/<model>": { overhead, screen, steps, at } }`. */
export function tokensFile(): string {
	return join(bottegaHome(), "tokens.json");
}

/**
 * Each family's ratios, fitted as core fits them on every recorded step of
 * 2026-10-23 and 24 that had the provider's count (`bench/tokens`): 306 on
 * Claude Haiku, Sonnet and Opus 5.5, which count alike; 686 on DeepSeek V4.1
 * Flash; 330 on GPT-6 Astra, Luna and 6.1 Sol; 84 on Kimi K3. Matched against
 * `<provider>/<model>`.
 */
export const FAMILIES: readonly { family: string; match: RegExp; ratios: TokenRatios }[] = [
	{ family: "claude", match: /claude|anthropic/i, ratios: { overhead: 1.43, screen: 1.87 } },
	{ family: "deepseek", match: /deepseek/i, ratios: { overhead: 1.09, screen: 1.35 } },
	{ family: "gpt", match: /gpt|openai/i, ratios: { overhead: 0.86, screen: 1.26 } },
	{ family: "kimi", match: /kimi|moonshot/i, ratios: { overhead: 1.01, screen: 1.31 } },
];

/**
 * A model of no family measured: the four families' geometric mean, near
 * enough that the first steps are not far out, which is all a prior has to do.
 */
export const UNKNOWN_FAMILY: TokenRatios = { overhead: 1.08, screen: 1.43 };

interface Learned extends TokenRatios {
	/** Steps of evidence behind it, in the session that last wrote it. */
	steps: number;
	/** When it was last written, as an ISO date. */
	at: string;
}

function readLearned(): Record<string, Learned> {
	const file = tokensFile();
	if (!existsSync(file)) return {};
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, Learned>) : {};
	} catch {
		// A torn write: the family's ratios are a fine place to start again from.
		return {};
	}
}

function sane(entry: Learned | undefined): entry is Learned {
	return (
		!!entry &&
		Number.isFinite(entry.overhead) &&
		Number.isFinite(entry.screen) &&
		entry.overhead > 0.2 &&
		entry.screen > 0.2 &&
		entry.overhead < 5 &&
		entry.screen < 5
	);
}

/** The ratios a model's family was measured at, or the unknown family's. */
export function familyRatios(model: string): TokenRatios {
	return FAMILIES.find((entry) => entry.match.test(model))?.ratios ?? UNKNOWN_FAMILY;
}

/** Where counting a model's tokens starts: what this machine learned of it, else its family. */
export function tokenPrior(model: string): TokenRatios {
	const learned = readLearned()[model];
	return sane(learned) ? { overhead: learned.overhead, screen: learned.screen } : familyRatios(model);
}

/**
 * Keep what a session has learned of its model, for the next session to start
 * from. The ratios only: a ceiling is a refusal from one server, and another
 * session may be talking to another one.
 */
export function rememberTokens(count: TokenCount): void {
	if (!count.steps) return;
	const { overhead, screen } = scaleOf(count);
	const all = readLearned();
	all[count.model] = {
		overhead: Number(overhead.toFixed(4)),
		screen: Number(screen.toFixed(4)),
		steps: count.steps,
		at: new Date().toISOString().slice(0, 10),
	};
	const file = tokensFile();
	mkdirSync(dirname(file), { recursive: true });
	// Two sessions finishing a step at once each write the whole file; a rename
	// lands one of them whole rather than both of them torn.
	const temp = `${file}.${process.pid}`;
	writeFileSync(temp, `${JSON.stringify(all, null, "\t")}\n`);
	renameSync(temp, file);
}
