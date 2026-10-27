/** The exact text of each recorded session's last request, with what the provider counted for it.
 *
 * A session keeps the last screen it sent (`last-prompt.txt`); the system
 * prompt and the tool schemas are drawn again from its apps, and a session is
 * left out when the system prompt drawn now is not the one its frame recorded.
 * One JSON line per request, for `local_tokenizers.py`.
 *
 *     node bench/tokens/requests.ts bench/tasks/.runs > requests.jsonl
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { installStandardApps } from "@bottega/apps/index.ts";
import { toolsFor } from "@bottega/core/actions.ts";
import { systemPrompt } from "@bottega/core/prompt.ts";
import { estimateTokens } from "@bottega/core/render.ts";
import type { Frame } from "@bottega/core/trajectory.ts";
import type { WorkspaceConfig } from "@bottega/core/workspace.ts";

installStandardApps();

function sessions(root: string, out: string[] = []): string[] {
	for (const name of readdirSync(root)) {
		const path = join(root, name);
		let directory = false;
		try {
			directory = statSync(path).isDirectory();
		} catch {
			continue;
		}
		if (directory) sessions(path, out);
		else if (name === "last-prompt.txt" && existsSync(join(root, "usage.jsonl"))) out.push(root);
	}
	return out;
}

const last = (path: string) => readFileSync(path, "utf8").trim().split("\n").at(-1) ?? "{}";

for (const dir of process.argv.slice(2).flatMap((root) => sessions(root))) {
	const config = JSON.parse(readFileSync(join(dir, "workspace.json"), "utf8")).config as WorkspaceConfig;
	if (config.provider === "faux") continue;
	const usage = JSON.parse(last(join(dir, "usage.jsonl")));
	const frame = JSON.parse(last(join(dir, "frames.jsonl"))) as Frame;
	// An incremental context sends more than the last screen. Its frames say so; a
	// session's features do not, since what a session without any runs changed.
	if (frame.context?.mode === "incremental") continue;
	const screen = readFileSync(join(dir, "last-prompt.txt"), "utf8");
	const system = systemPrompt(config.apps, config.instructions ?? undefined, config.features);
	// Within a sentence of the prompt that was sent: close enough for a ratio, not for a byte count.
	const drawn = Math.abs(estimateTokens(system) - frame.systemTokens) <= 60;
	if (frame.step !== usage.step || !drawn || estimateTokens(screen) !== frame.promptTokens) continue;
	const tools = JSON.stringify(toolsFor(config.apps));
	const counted = usage.input + usage.cacheRead + (usage.cacheWrite ?? 0);
	console.log(JSON.stringify({ model: `${config.provider}/${config.model}`, system, tools, screen, counted }));
}
