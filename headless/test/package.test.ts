/** The built package, as a host gets it: `dist/`, run by plain Node, nothing from the source tree.
 *
 *     node build.ts && node --test test/package.test.ts
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, type Readable, type Writable } from "node:stream";
import { after, describe, test } from "node:test";

const here = join(import.meta.dirname, "..");
const cli = join(here, "dist/cli.js");
const { version } = JSON.parse(readFileSync(join(here, "package.json"), "utf8")) as { version: string };

const made: string[] = [];
const scratch = (prefix: string) => {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	made.push(dir);
	return dir;
};
after(() => {
	for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
// The machine's bottega home is not the test's: its sessions and keys stay where they are.
const home = scratch("bottega-home-");
process.env.BOTTEGA_HOME = home;

type Line = Record<string, unknown>;

/** A host's end of a session: commands in, the lines it wrote back, read as they come. */
function host(input: Writable, output: Readable) {
	const lines: Line[] = [];
	const waiting: (() => void)[] = [];
	let rest = "";
	output.on("data", (chunk: Buffer) => {
		rest += chunk.toString("utf8");
		for (let end = rest.indexOf("\n"); end >= 0; end = rest.indexOf("\n")) {
			lines.push(JSON.parse(rest.slice(0, end)) as Line);
			rest = rest.slice(end + 1);
		}
		for (const wake of waiting.splice(0)) wake();
	});
	const until = async (test: (line: Line) => boolean): Promise<Line> => {
		for (;;) {
			const found = lines.find(test);
			if (found) return found;
			await new Promise<void>((resolve) => waiting.push(resolve));
		}
	};
	let calls = 0;
	const call = async (method: string, fields: Line = {}): Promise<Line> => {
		calls += 1;
		const id = `c${calls}`;
		input.write(`${JSON.stringify({ id, method, ...fields })}\n`);
		return until((line) => line.type === "response" && line.id === id);
	};
	return { lines, until, call };
}

// The single file, alone in a directory: what a host that carries bottega in its own executable runs.
const alone = join(scratch("bottega-single-"), "bottega.cjs");
copyFileSync(join(here, "dist/bottega.cjs"), alone);

for (const [what, entry] of [
	["the command line", cli],
	["the command line in one file, alone", alone],
] as const)
	describe(what, () => {
		test("says the package's version", () => {
			const run = spawnSync(process.execPath, [entry, "--version"], { encoding: "utf8" });
			assert.equal(run.stdout.trim(), version);
		});

		test("serves a session: open with a shipped manifest's app, a turn, dispose", async () => {
			const child = spawn(process.execPath, [entry, "serve"], { stdio: ["pipe", "pipe", "inherit"] });
			const at = host(child.stdin, child.stdout);
			assert.equal((await at.until((line) => line.type === "ready")).version, version);
			const opened = await at.call("open", {
				cwd: scratch("bottega-project-"),
				provider: "faux",
				model: "faux",
				apps: ["chat", "github"],
			});
			assert.deepEqual((opened.result as Line | undefined)?.apps, ["chat", "github"], JSON.stringify(opened.error));
			await at.call("prompt", { text: "hello" });
			assert.equal((await at.until((line) => line.type === "turn_ended")).outcome, "completed");
			assert.deepEqual((await at.call("dispose")).result, {});
			const code = await new Promise((resolve) => child.on("exit", resolve));
			assert.equal(code, 0);
		});
	});

describe("the module", () => {
	test("names what a host needs, and serves in its own process", async () => {
		const api = await import(join(here, "dist/index.js"));
		assert.equal(api.VERSION, version);
		assert.equal(api.CLI, cli);
		const input = new PassThrough();
		const output = new PassThrough();
		const done = api.serve(input, output) as Promise<void>;
		const at = host(input, output);
		assert.equal((await at.until((line) => line.type === "ready")).protocol, api.PROTOCOL);
		const opened = await at.call("open", { cwd: scratch("bottega-project-"), provider: "faux", model: "faux" });
		assert.match(String((opened.result as Line | undefined)?.sessionId), /^\d{4}-\d{4}-/);
		await at.call("dispose");
		await done;
	});

	test("its declarations name nothing from the source tree", () => {
		const types = readFileSync(join(here, "dist/index.d.ts"), "utf8");
		assert.doesNotMatch(types, /@bottega\/|from "bottega|\.ts"/);
	});
});
