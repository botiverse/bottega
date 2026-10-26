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
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from "node:fs";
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
			"3",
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
	// Two: a turn that ends with the task unanswered is held open once.
	assert.equal(fromFile.steps, 2);

	// The trajectory is the other half of the contract: the meta that makes a
	// recording replayable, and one trace line per step.
	assert.ok(existsSync(join(traceDir, "meta.json")), "no meta.json");
	const trace = readFileSync(join(traceDir, "trace.jsonl"), "utf8").trim().split("\n");
	assert.deepEqual(
		trace.map((line) => JSON.parse(line).step),
		[1, 2],
	);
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

test("agents and topics from the command line: a mention in a topic wakes the agent, and its answer lands there", async () => {
	const home = mkdtempSync(join(tmpdir(), "bottega-home-"));
	const workdir = realpathSync(mkdtempSync(join(tmpdir(), "bottega-work-")));
	const env = { ...process.env, BOTTEGA_HOME: home };
	const cli = (...args: string[]) =>
		spawnSync(process.execPath, [join(import.meta.dirname, "cli.ts"), ...args], {
			encoding: "utf8",
			env,
			cwd: workdir,
		});
	const ok = (run: ReturnType<typeof cli>) => {
		assert.equal(run.status, 0, run.stderr || run.stdout);
		return run.stdout;
	};

	assert.match(
		ok(cli("agents", "start", "lead", "--charter", "Own the release.", "--provider", "faux")),
		/^@lead started in session agent-lead/,
	);
	ok(cli("topics", "create", "release", "--members", "lead"));
	ok(cli("script", "agent-lead", 'action: topics_post {"channel": "#release", "text": "all green, ready to tag"}'));
	assert.match(ok(cli("agents", "list")), /^@lead — Own the release\. · idle/m);

	const crew = spawn(process.execPath, [join(import.meta.dirname, "cli.ts"), "agents", "run"], { env, cwd: workdir });
	let printed = "";
	crew.stdout.on("data", (chunk) => {
		printed += chunk;
	});
	try {
		await new Promise<void>((ready) => crew.stdout.once("data", () => ready()));
		assert.match(ok(cli("topics", "post", "#release", "@lead are we ready?")), /posted to #release — for @lead/);
		for (
			let waited = 0;
			waited < 15_000 && !/ready to tag/.test(cli("topics", "show", "release").stdout);
			waited += 200
		) {
			await new Promise<void>((resolve) => setTimeout(resolve, 200));
		}
		const shown = ok(cli("topics", "show", "release"));
		assert.match(shown, /\d\d:\d\d user: @lead are we ready\?\n\d\d:\d\d lead: all green, ready to tag\n/);
		// The crew's own output arrives on this process's loop, which spawnSync held.
		for (let waited = 0; waited < 5_000 && !/woken by/.test(printed); waited += 50) {
			await new Promise<void>((resolve) => setTimeout(resolve, 50));
		}
		assert.match(printed, /\[@lead\] \(woken by topics: #release: @user mentioned you/);
	} finally {
		crew.kill("SIGINT");
		await new Promise<void>((done) => crew.once("exit", () => done()));
	}
});
