/** The headless command as a bench sees it.
 *
 * Three readers parse what `solve` leaves behind — the task runner, the
 * Terminal-Bench adapter and the trial reader — and none of them can notice a
 * rename or a dropped field. So this drives the real command, on the offline
 * provider, and checks the two things they depend on: one marker line on
 * stdout, and a result file with every field of `RunResult`.
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RESULT_MARKER } from "@bottega/core/record.ts";

const RESULT_KEYS = [
	"outcome",
	"steps",
	"input_tokens",
	"output_tokens",
	"cache_read",
	"cache_write",
	"cost_usd",
	"peak_prompt_tokens",
];

test("solve leaves the marker line and the result file a bench reads", () => {
	const home = mkdtempSync(join(tmpdir(), "bottega-home-"));
	const workdir = mkdtempSync(join(tmpdir(), "bottega-work-"));
	const logs = mkdtempSync(join(tmpdir(), "bottega-logs-"));
	const resultFile = join(logs, "bottega-result.json");
	const traceDir = join(logs, "trajectory");

	// The faux provider with no script answers one empty turn, which is a run
	// that ends idle after a single step — the cheapest complete run there is.
	const run = spawnSync(
		process.execPath,
		[
			join(import.meta.dirname, "cli.ts"),
			"solve",
			"--provider",
			"faux",
			"--model",
			"faux",
			"--steps",
			"8",
			"--workdir",
			workdir,
			"--",
			"say nothing",
		],
		{
			encoding: "utf8",
			env: { ...process.env, BOTTEGA_HOME: home, BOTTEGA_RESULT_FILE: resultFile, BOTTEGA_TRACE_DIR: traceDir },
		},
	);
	assert.equal(run.status, 0, run.stderr);

	const markers = run.stdout.split("\n").filter((line) => line.startsWith(`${RESULT_MARKER} `));
	assert.equal(markers.length, 1, run.stdout);
	const fromStdout = JSON.parse((markers[0] as string).slice(RESULT_MARKER.length + 1));

	assert.ok(existsSync(resultFile), "the result file was not written");
	const fromFile = JSON.parse(readFileSync(resultFile, "utf8"));
	assert.deepEqual(fromFile, fromStdout, "stdout and the file disagree");
	assert.deepEqual(Object.keys(fromFile).sort(), [...RESULT_KEYS].sort());
	for (const key of RESULT_KEYS.filter((k) => k !== "outcome")) {
		assert.equal(typeof fromFile[key], "number", `${key} is not a number`);
	}
	assert.equal(fromFile.outcome, "idle");
	// Five: a turn that ends with the task unanswered is held open four times.
	assert.equal(fromFile.steps, 5);

	// The trajectory is the other half of the contract: the meta that makes a
	// recording replayable, and one trace line per step.
	assert.ok(existsSync(join(traceDir, "meta.json")), "no meta.json");
	const trace = readFileSync(join(traceDir, "trace.jsonl"), "utf8").trim().split("\n");
	assert.deepEqual(
		trace.map((line) => JSON.parse(line).step),
		[1, 2, 3, 4, 5],
	);
});

test("budget reports the same estimates in JSON and in the human table", (t) => {
	const home = mkdtempSync(join(tmpdir(), "bottega-home-"));
	const workdir = realpathSync(mkdtempSync(join(tmpdir(), "bottega-work-")));
	t.after(() => {
		rmSync(home, { recursive: true, force: true });
		rmSync(workdir, { recursive: true, force: true });
	});
	const cli = (...args: string[]) =>
		spawnSync(process.execPath, [join(import.meta.dirname, "cli.ts"), ...args], {
			encoding: "utf8",
			env: { ...process.env, BOTTEGA_HOME: home },
			cwd: workdir,
		});
	const solved = cli("solve", "--provider", "faux", "--model", "faux", "--steps", "1", "--workdir", workdir, "--", "x");
	assert.equal(solved.status, 0, solved.stderr);
	const [slug] = readdirSync(join(home, "projects"));
	assert.ok(slug, "solve left no project");
	const project = join(home, "projects", slug);
	const session = readdirSync(project).find((entry) => existsSync(join(project, entry, "workspace.json")));
	assert.ok(session, "solve left no session");

	const json = cli("budget", session, "--json");
	assert.equal(json.status, 0, json.stderr);
	assert.equal(json.stdout.trim().split("\n").length, 1);
	const { windows, estimated, billed } = JSON.parse(json.stdout);
	assert.ok(windows.length > 0);
	assert.ok(windows.some((row: { visible: boolean }) => row.visible));
	assert.equal(estimated.fixedTokens, estimated.systemTokens + estimated.schemaTokens);
	assert.equal(estimated.promptTokens, estimated.workspaceTokens + estimated.fixedTokens);
	assert.equal(
		estimated.unboundedBufferTokens,
		windows.reduce((sum: number, row: { bufferTokens: number }) => sum + row.bufferTokens, 0),
	);
	const human = cli("budget", session);
	assert.equal(human.status, 0, human.stderr);
	assert.match(human.stdout, /^window +app +state +budget/);
	assert.ok(human.stdout.includes(`= ~${estimated.promptTokens}`));
	assert.equal(billed.steps, 1);
	assert.ok(billed.inputTokens > 0);
	assert.ok(human.stdout.includes(`billed so far: in=${billed.inputTokens} out=${billed.outputTokens}`));
});

test("notify reaches a session from outside it, and the session's screen points at it", () => {
	const home = mkdtempSync(join(tmpdir(), "bottega-home-"));
	// Real, because a session is found from the directory a command runs in, as the system names it.
	const workdir = realpathSync(mkdtempSync(join(tmpdir(), "bottega-work-")));
	const env = { ...process.env, BOTTEGA_HOME: home };
	const cli = (...args: string[]) =>
		spawnSync(process.execPath, [join(import.meta.dirname, "cli.ts"), ...args], {
			encoding: "utf8",
			env,
			cwd: workdir,
		});

	const solved = cli("solve", "--provider", "faux", "--model", "faux", "--steps", "1", "--workdir", workdir, "--", "x");
	assert.equal(solved.status, 0, solved.stderr);
	const project = readdirSync(join(home, "projects")).map((slug) => join(home, "projects", slug))[0] as string;
	const session = readdirSync(project).find((entry) => existsSync(join(project, entry, "workspace.json")));
	assert.ok(session, "solve left no session");

	const told = cli("notify", session, "run 4812 failed — `sh gh run view 4812`", "--app", "ci", "--urgency", "wake");
	assert.equal(told.status, 0, told.stderr);
	assert.match(told.stdout, /← ci: run 4812 failed .* \(wake\)/);
	assert.match(cli("render", session).stdout, /\nci: run 4812 failed — `sh gh run view 4812`\nyou/);
	assert.equal(cli("notify", session, "x", "--urgency", "loud").status, 2, "an urgency it does not know is refused");
});

test("solve takes task-specific instructions from a file and keeps them with the session", () => {
	const home = mkdtempSync(join(tmpdir(), "bottega-home-"));
	const workdir = mkdtempSync(join(tmpdir(), "bottega-work-"));
	const file = join(mkdtempSync(join(tmpdir(), "bottega-extra-")), "skills.md");
	writeFileSync(file, "<available_skills>\n  <skill><name>fit</name></skill>\n</available_skills>\n");
	const run = spawnSync(
		process.execPath,
		[join(import.meta.dirname, "cli.ts"), "solve", "--provider", "faux", "--model", "faux", "--steps", "1"].concat([
			"--instructions-file",
			file,
			"--workdir",
			workdir,
			"--",
			"x",
		]),
		{ encoding: "utf8", env: { ...process.env, BOTTEGA_HOME: home } },
	);
	assert.equal(run.status, 0, run.stderr);
	const project = readdirSync(join(home, "projects")).map((slug) => join(home, "projects", slug))[0] as string;
	const session = readdirSync(project).find((entry) => existsSync(join(project, entry, "workspace.json")));
	assert.ok(session, "solve left no session");
	const saved = JSON.parse(readFileSync(join(project, session, "workspace.json"), "utf8"));
	assert.equal(saved.config.instructions, readFileSync(file, "utf8"));
});

test("doorbell opens a session's door on a local port, and a Raft wake through it is on the session's screen", async () => {
	const home = mkdtempSync(join(tmpdir(), "bottega-home-"));
	const workdir = realpathSync(mkdtempSync(join(tmpdir(), "bottega-work-")));
	const env = { ...process.env, BOTTEGA_HOME: home, BOTTEGA_DOORBELL_TOKEN: "s3cret" };
	const script = join(import.meta.dirname, "cli.ts");
	const cli = (...args: string[]) =>
		spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env, cwd: workdir });
	assert.equal(
		cli("solve", "--provider", "faux", "--model", "faux", "--steps", "1", "--workdir", workdir, "--", "x").status,
		0,
	);
	const project = readdirSync(join(home, "projects")).map((slug) => join(home, "projects", slug))[0] as string;
	const session = readdirSync(project).find((entry) => existsSync(join(project, entry, "workspace.json")));
	assert.ok(session, "solve left no session");

	const door = spawn(process.execPath, [script, "doorbell", session], { env, cwd: workdir });
	try {
		const url = await new Promise<string>((found, failed) => {
			let said = "";
			door.stdout.on("data", (chunk: Buffer) => {
				said += chunk.toString("utf8");
				const at = /doorbell at (http:\/\/127\.0\.0\.1:\d+)/.exec(said);
				if (at?.[1]) found(at[1]);
			});
			door.once("exit", (code) => failed(new Error(`doorbell left with ${code}: ${said}`)));
		});
		const wake = {
			schema: "raft-channel-wake.v1",
			attemptId: "a1",
			eventId: "e1",
			messageId: "m1",
			agentId: "agent-1",
			profile: "bottega",
			coreSessionId: "c1",
			adapterInstance: "default",
			occurredAt: "2026-11-11T01:00:00.000Z",
		};
		const post = (token: string) =>
			fetch(`${url}/raft/wake`, {
				method: "POST",
				headers: { "content-type": "application/json", "x-raft-bridge-token": token },
				body: JSON.stringify(wake),
			});
		assert.equal((await post("guess")).status, 401, "the token comes from the environment");
		assert.deepEqual(await (await post("s3cret")).json(), { ok: true, runtimeSession: session });
		assert.match(
			cli("render", session).stdout,
			/\nraft: something new waits in your Raft inbox — `raft inbox check` lists it\nyou/,
		);
	} finally {
		door.kill();
	}
});
