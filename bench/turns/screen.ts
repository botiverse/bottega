/** Print the screen a scenario ends on: what the model under test reads.
 *
 *     node screen.ts greet-answered [--prompt] [--feature turn-procedure]
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_APPS, installStandardApps } from "@bottega/apps/index.ts";
import { bootstrapWorkspace, personActs } from "@bottega/core/actions.ts";
import { fauxTurnLine } from "@bottega/core/faux.ts";
import { isFeature } from "@bottega/core/features.ts";
import { notify } from "@bottega/core/inbox.ts";
import { systemPrompt } from "@bottega/core/prompt.ts";
import { renderWorkspace } from "@bottega/core/render.ts";
import { personSays } from "@bottega/core/roles.ts";
import { envStore } from "@bottega/core/store.ts";
import { step } from "bottega/loop.ts";
import { SCENARIOS } from "./scenarios.ts";

installStandardApps();
const id = process.argv[2] ?? "greet-answered";
const scenario = SCENARIOS.find((entry) => entry.id === id);
if (!scenario) throw new Error(`no scenario ${id}`);
const root = mkdtempSync(join(tmpdir(), "turn-screen-"));
const workdir = join(root, "project");
mkdirSync(workdir, { recursive: true });
for (const [name, body] of Object.entries(scenario.files ?? {})) {
	mkdirSync(join(workdir, name, ".."), { recursive: true });
	writeFileSync(join(workdir, name), body);
}
const ws = await bootstrapWorkspace(
	"turn",
	{
		provider: "faux",
		model: "faux",
		workdir,
		apps: [...DEFAULT_APPS],
		order: "stable",
		contextBudget: scenario.contextBudget ?? 64_000,
	},
	{ store: envStore(root), cwd: workdir, budget: scenario.contextBudget ? scenario.contextBudget - 5_500 : 40_000 },
);
for (const item of scenario.history) {
	if ("user" in item) personSays(ws, item.user, ws.data.step);
	else if ("person" in item)
		await personActs(ws, { type: "toolCall", id: "t", name: item.person.name, arguments: item.person.arguments });
	else {
		ws.pushScript(fauxTurnLine(item.turn));
		await step(ws);
	}
}
// What arrives before the first step is on the first screen the model reads.
for (const event of scenario.events?.filter((entry) => entry.beforeStep <= 1) ?? []) {
	if (event.user) personSays(ws, event.user, ws.data.step);
	if (event.person)
		await personActs(ws, { type: "toolCall", id: "t", name: event.person.name, arguments: event.person.arguments });
	if (event.notify) {
		const { app, ...said } = event.notify;
		notify(ws.root, app, said);
	}
}
const wanted = process.argv.flatMap((arg, at) => (arg === "--feature" ? [process.argv[at + 1] ?? ""] : []));
ws.data.config.features = wanted.filter(isFeature);
if (process.argv.includes("--prompt")) {
	const prompt = systemPrompt(ws.data.config.apps, undefined, ws.data.config.features);
	console.log(prompt.slice(prompt.indexOf("# Your turn")));
	console.log(`\n${"=".repeat(78)}\n`);
}
console.log(renderWorkspace(ws));
rmSync(root, { recursive: true, force: true });
