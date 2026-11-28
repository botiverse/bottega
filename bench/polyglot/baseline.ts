/** A conventional message-list agent, for comparison.
 *
 * This exists so the benchmark can isolate the one variable that matters. Our
 * number on ten exercises cannot be meaningfully compared with a published
 * leaderboard figure over 225: different sample, different model, different edit
 * format, different scaffold. Running the *same model* on the *same tasks* under
 * two harnesses can only differ by the harness.
 *
 * So this is deliberately ordinary, and ordinary in the ways `viewport` is not:
 * every message is kept forever, tool results are appended verbatim, and tools
 * name what they act on (`edit_file(path, old, new)`) rather than inheriting it
 * from a UI. It is small on purpose — the point is a fair floor, not a good
 * agent.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { Type } from "@bottega/core/app.ts";
import {
	type AssistantMessage,
	type Context,
	type JsonObject,
	type Message,
	type Model,
	type Models,
	retryAssistantCall,
	type Tool,
	type ToolCall,
	type ToolResultMessage,
	validateToolCall,
} from "@earendil-works/pi-ai";

const MAX_OUTPUT = 8000;

export const BASELINE_PROMPT = `You are a coding agent working in a project directory.

Use the tools to read and change files. When the work is done, call \`done\` with
a short summary; say anything the user needs to hear with \`say\` first.

Be direct: read what you need, make the change, stop. Do not ask for permission.`;

const TOOLS: Tool[] = [
	{
		name: "list_files",
		description: "List the files in the project directory.",
		parameters: Type.Object({}),
	},
	{
		name: "read_file",
		description: "Read a text file, returning numbered lines.",
		parameters: Type.Object({ path: Type.String({ description: "Path relative to the project directory." }) }),
	},
	{
		name: "write_file",
		description: "Write a file, creating or overwriting it.",
		parameters: Type.Object({
			path: Type.String({ description: "Path relative to the project directory." }),
			content: Type.String({ description: "Full file content." }),
		}),
	},
	{
		name: "edit_file",
		description: "Replace an exact snippet in a file. The snippet must occur exactly once.",
		parameters: Type.Object({
			path: Type.String({ description: "Path relative to the project directory." }),
			old: Type.String({ description: "Exact text to replace." }),
			new: Type.String({ description: "Replacement text." }),
		}),
	},
	{
		name: "say",
		description: "Send a message to the user.",
		parameters: Type.Object({ text: Type.String({ description: "The message." }) }),
	},
	{
		name: "done",
		description: "Finish the turn.",
		parameters: Type.Object({ summary: Type.String({ description: "One line: what you did." }) }),
	},
];

function at(workdir: string, path: string): string {
	return isAbsolute(path) ? path : resolve(workdir, path);
}

function runTool(call: ToolCall, workdir: string, say: (text: string) => void): { output: string; done: boolean } {
	const args = call.arguments as Record<string, unknown>;
	try {
		switch (call.name) {
			case "list_files":
				return {
					output: readdirSync(workdir)
						.filter((n) => !n.startsWith("."))
						.join("\n"),
					done: false,
				};
			case "read_file": {
				const path = at(workdir, String(args.path));
				if (!existsSync(path) || !statSync(path).isFile()) return { output: `not a file: ${args.path}`, done: false };
				const lines = readFileSync(path, "utf8").split("\n");
				const width = String(lines.length).length;
				const body = lines.map((line, i) => `${String(i + 1).padStart(width)}│${line}`).join("\n");
				return { output: body.slice(0, MAX_OUTPUT), done: false };
			}
			case "write_file": {
				const path = at(workdir, String(args.path));
				mkdirSync(dirname(path), { recursive: true });
				writeFileSync(path, String(args.content));
				return { output: `wrote ${args.path}`, done: false };
			}
			case "edit_file": {
				const path = at(workdir, String(args.path));
				if (!existsSync(path)) return { output: `not a file: ${args.path}`, done: false };
				const body = readFileSync(path, "utf8");
				const old = String(args.old);
				const count = old ? body.split(old).length - 1 : 0;
				if (count === 0) return { output: "that text is not in the file", done: false };
				if (count > 1) return { output: `that text occurs ${count} times; add context`, done: false };
				writeFileSync(path, body.replace(old, String(args.new)));
				return { output: `edited ${args.path}`, done: false };
			}
			case "say":
				say(String(args.text));
				return { output: "sent", done: false };
			case "done":
				return { output: "ok", done: true };
			default:
				return { output: `unknown tool ${call.name}`, done: false };
		}
	} catch (error) {
		return { output: `error: ${error instanceof Error ? error.message : String(error)}`, done: false };
	}
}

/** Billed tokens, split so a cache miss is distinguishable from a long prompt. */
export interface Usage {
	fresh: number;
	cacheRead: number;
	cacheWrite: number;
	output: number;
}

export interface BaselineRun {
	steps: number;
	cost: number;
	said: string[];
	/** Tokens billed on the final turn — the transcript at its longest. */
	finalInput: number;
	usage: Usage;
}

/**
 * Run the baseline until it yields. `history` is carried across calls so a
 * follow-up message continues the same conversation, which is the whole point of
 * a message list.
 */
export async function runBaseline(
	models: Models,
	model: Model<never>,
	workdir: string,
	history: Message[],
	message: string,
	maxSteps: number,
): Promise<BaselineRun> {
	const said: string[] = [];
	const usage: Usage = { fresh: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
	let cost = 0;
	let steps = 0;
	let finalInput = 0;
	history.push({ role: "user", content: message, timestamp: Date.now() });

	for (; steps < maxSteps; steps += 1) {
		const context: Context = { systemPrompt: BASELINE_PROMPT, messages: history, tools: TOOLS };
		const assistant: AssistantMessage = await retryAssistantCall(
			// `Model<Api>` from the registry against the generic `completeSimple` wants
			// to know the API at the type level; the registry only knows it at runtime.
			() => models.completeSimple(model as never, context, { sessionId: "bench:baseline" }),
			{ enabled: true, maxRetries: 3, baseDelayMs: 1000 },
			undefined,
		);
		if (assistant.stopReason === "error" || assistant.stopReason === "aborted") {
			throw new Error(`baseline inference ${assistant.stopReason}: ${assistant.errorMessage ?? "no message"}`);
		}
		cost += assistant.usage?.cost.total ?? 0;
		usage.fresh += assistant.usage?.input ?? 0;
		usage.cacheRead += assistant.usage?.cacheRead ?? 0;
		usage.cacheWrite += assistant.usage?.cacheWrite ?? 0;
		usage.output += assistant.usage?.output ?? 0;
		finalInput = (assistant.usage?.input ?? 0) + (assistant.usage?.cacheRead ?? 0) + (assistant.usage?.cacheWrite ?? 0);
		history.push(assistant);

		const calls = (Array.isArray(assistant.content) ? assistant.content : []).filter(
			(block): block is ToolCall => block.type === "toolCall",
		);
		if (!calls.length) break;

		let finished = false;
		for (const call of calls) {
			let validated: JsonObject;
			try {
				validated = validateToolCall(TOOLS, call);
			} catch (error) {
				history.push(toolResult(call, `invalid arguments: ${error instanceof Error ? error.message : String(error)}`));
				continue;
			}
			const result = runTool({ ...call, arguments: validated }, workdir, (text) => said.push(text));
			history.push(toolResult(call, result.output));
			if (result.done) finished = true;
		}
		if (finished) {
			steps += 1;
			break;
		}
	}
	return { steps, cost, said, finalInput, usage };
}

function toolResult(call: ToolCall, output: string): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: call.id,
		toolName: call.name,
		content: [{ type: "text", text: output }],
		isError: false,
		timestamp: Date.now(),
	};
}

/**
 * Run an exercise's unittest module and return the failure output, if any.
 *
 * `docker` pins the interpreter so a score does not depend on whatever python
 * happens to be on the machine; `host` is faster and needs nothing installed.
 * A requested runner that is unavailable fails loudly rather than falling back —
 * a benchmark that silently changed environments would be worse than none.
 */
export function runTests(
	workdir: string,
	testModule: string,
	runner: "host" | "docker" = "host",
): { passed: boolean; output: string } {
	const result =
		runner === "docker"
			? spawnSync(
					"docker",
					[
						"run",
						"--rm",
						"--network",
						"none",
						"-v",
						`${workdir}:/work`,
						"-w",
						"/work",
						DOCKER_IMAGE,
						"python",
						"-m",
						"unittest",
						testModule,
					],
					{ encoding: "utf8" },
				)
			: spawnSync("python3", ["-m", "unittest", testModule], { cwd: workdir, encoding: "utf8" });

	if (runner === "docker" && result.error) {
		throw new Error(`--runner docker but docker is not usable: ${result.error.message}`);
	}
	const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
	return { passed: result.status === 0, output };
}

/** Pinned, so the same exercise scores the same on any machine. */
export const DOCKER_IMAGE = "python:3.12-slim";

export { join as joinPath };
