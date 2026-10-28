/** The dogfood host, end to end on the offline provider: tasks in, answers out, idle, woken, judged, stopped.
 *
 *     node --test dogfood/host.test.ts
 *
 * The host runs as it does in its container — its own process, its state in a
 * folder — and the test speaks to it the way `df.ts` does, through that folder.
 * The model is `faux`, so each turn the agent takes is one the test queued.
 */

import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { notify } from "@bottega/core/inbox.ts";
import { events, nextTask, post, readNew, status, waitIdle } from "./df.ts";

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A host on the offline provider, in a fresh state folder or the one a host before it used. */
function host(
	extra: string[] = [],
	again?: string,
): { root: string; state: string; child: ChildProcess; alive: () => boolean; exited: Promise<number | null> } {
	const root = again ?? mkdtempSync(join(tmpdir(), "dogfood-"));
	const state = join(root, "state");
	if (!again) {
		roots.push(root);
		mkdirSync(join(state, "home"), { recursive: true });
		mkdirSync(join(root, "project"));
	}
	const child = spawn(
		process.execPath,
		[
			join(import.meta.dirname, "host.ts"),
			"--state",
			state,
			"--workdir",
			join(root, "project"),
			"--provider",
			"faux",
			"--model",
			"faux",
			...extra,
		],
		{ env: { ...process.env, BOTTEGA_HOME: join(state, "home") }, stdio: ["ignore", "ignore", "pipe"] },
	);
	let alive = true;
	const exited = new Promise<number | null>((done) =>
		child.on("exit", (code) => {
			alive = false;
			done(code);
		}),
	);
	return { root, state, child, alive: () => alive, exited };
}

/** One scripted turn: say this to the person, then wait. */
const reply = (text: string) =>
	`json: ${JSON.stringify({
		calls: [
			{ name: "chat_post", arguments: { text } },
			{ name: "wait", arguments: {} },
		],
	})}`;

const up = async (state: string) => {
	for (let tries = 0; tries < 100 && !status(state); tries += 1) await new Promise((done) => setTimeout(done, 100));
	assert.ok(status(state), "the host wrote its status");
};

const agentSaid = (state: string) => readNew(state).filter((line) => line.startsWith("agent"));

test("tasks in, answers out; idle, woken by the person and by the inbox; judged; stopped", async () => {
	const { state, alive, exited } = host();
	await up(state);

	assert.equal(nextTask(state), "T1");
	post(state, { say: "hello", task: "T1", round: 0, sentAt: Date.now(), script: [reply("hello back")] });
	let s = await waitIdle(state, 30, alive);
	assert.equal(s?.state, "idle");
	assert.deepEqual(agentSaid(state), ["agent [T1] (step 1): hello back"]);
	post(state, { verdict: { task: "T1", verdict: "accepted" } });

	// Idle, then a second task, sent back once before it is accepted.
	assert.equal(nextTask(state), "T2");
	post(state, { say: "do the thing", task: "T2", round: 0, sentAt: Date.now(), script: [reply("done, I think")] });
	await waitIdle(state, 30, alive);
	assert.deepEqual(agentSaid(state), ["agent [T2] (step 2): done, I think"]);
	post(state, {
		verdict: { task: "T2", verdict: "rework", note: "not quite" },
		say: "not quite",
		task: "T2",
		round: 1,
		sentAt: Date.now(),
		script: [reply("fixed")],
	});
	await waitIdle(state, 30, alive);
	assert.deepEqual(agentSaid(state), ["agent [T2] (step 3): fixed"]);
	post(state, { verdict: { task: "T2", verdict: "accepted" } });

	// Idle, then the world says something: the inbox wakes it without the person.
	post(state, { script: [reply("saw the build")] });
	await new Promise((done) => setTimeout(done, 600));
	const { root } = JSON.parse(readFileSync(join(state, "session.json"), "utf8")) as { root: string };
	notify(root, "ci", { subject: "build", line: "build 42 failed", urgency: "wake" });
	await new Promise((done) => setTimeout(done, 2000));
	s = await waitIdle(state, 30, alive);
	assert.ok(agentSaid(state).some((line) => line.endsWith("saw the build")));
	assert.equal(s?.age, 4);
	assert.equal(s?.tasks, 2);

	post(state, { stop: true });
	assert.equal(await exited, 0);
	assert.equal(status(state)?.state, "stopped");

	// The one log holds the account: steps against the session's age, rounds, verdicts, the host's life.
	const log = events(state);
	const steps = log.filter((event) => event.kind === "step");
	assert.deepEqual(
		steps.map((event) => [event.step, event.task]),
		[
			[1, "T1"],
			[2, "T2"],
			[3, "T2"],
			[4, "T2"],
		],
	);
	assert.ok(steps.every((event) => typeof event.ms === "number" && typeof event.prompt === "number"));
	const rounds = log.filter((event) => event.kind === "task_round");
	assert.deepEqual(
		rounds.slice(0, 3).map((event) => [event.task, event.round]),
		[
			["T1", 0],
			["T2", 0],
			["T2", 1],
		],
	);
	assert.ok(rounds.every((event) => event.firstReplyS !== null && event.finalPostS >= event.firstReplyS));
	assert.deepEqual(
		log.filter((event) => event.kind === "verdict").map((event) => [event.task, event.verdict]),
		[
			["T1", "accepted"],
			["T2", "rework"],
			["T2", "accepted"],
		],
	);
	assert.deepEqual(
		log.filter((event) => ["host_start", "host_exit", "crash"].includes(event.kind)).map((event) => event.kind),
		["host_start", "host_exit"],
	);
	// The box's tools as the host found them in the project (here, this machine's): pnpm among them, for the git hooks.
	const tools = log.find((event) => event.kind === "host_start")?.tools;
	assert.deepEqual(Object.keys(tools), ["node", "pnpm", "git", "python3", "rg", "curl"]);
	assert.match(tools.pnpm, /^\d+\.\d+/);
	assert.match(tools.git, /^\d+\.\d+/);
});

test("a host that went away without a clean end is a crash, logged when the next one starts", async () => {
	const first = host();
	await up(first.state);
	post(first.state, { say: "hello", task: "T1", round: 0, sentAt: Date.now(), script: [reply("hi")] });
	await waitIdle(first.state, 30, first.alive);
	// Killed, as a container is when the machine runs out of memory: no clean end is written.
	first.child.kill("SIGKILL");
	await first.exited;
	const second = host([], first.root);
	for (let tries = 0; tries < 100; tries += 1) {
		if (events(second.state).filter((event) => event.kind === "host_start").length === 2) break;
		await new Promise((done) => setTimeout(done, 100));
	}
	const crash = events(second.state).find((event) => event.kind === "crash");
	assert.equal(crash?.lastState, "idle");
	assert.equal(crash?.lastStep, 1);
	// The second host carries the account on: the same session, its age, its task.
	post(second.state, { say: "still there?", task: "T2", round: 0, sentAt: Date.now(), script: [reply("yes")] });
	const s = await waitIdle(second.state, 30, second.alive);
	assert.equal(s?.age, 2);
	assert.equal(s?.tasks, 2);
	post(second.state, { stop: true });
	assert.equal(await second.exited, 0);
});

test("a cost cap stops the host as the first step past it begins", async () => {
	const { state, exited } = host(["--cap", "0"]);
	await up(state);
	post(state, { say: "hello", task: "T1", round: 0, sentAt: Date.now(), script: [reply("never said")] });
	assert.equal(await exited, 0);
	assert.equal(status(state)?.state, "capped");
	const said = readNew(state);
	assert.ok(!said.some((line) => line.includes("never said")), said.join("\n"));
	assert.ok(
		events(state).some((event) => event.kind === "capped"),
		"the cap is on the log",
	);
});

test("a run that uses up its steps is a step cap, though the agent spoke on the way", async () => {
	const { state, alive, exited } = host(["--max-steps", "3"]);
	await up(state);
	// It says it has started, then works on past the limit: the desktop stays quiet, since it spoke.
	const script = [
		'action: chat_post {"text": "on it"}\naction: ls {"path": "."}',
		...Array(2).fill('action: ls {"path": "."}'),
	];
	post(state, { say: "look around", task: "T1", round: 0, sentAt: Date.now(), script });
	await waitIdle(state, 30, alive);
	assert.deepEqual(agentSaid(state), ["agent [T1] (step 1): on it"]);
	// A run that ends its turn on its last allowed step is not one.
	const yields = [...Array(2).fill('action: ls {"path": "."}'), 'action: chat_post {"text": "done"}\naction: wait {}'];
	post(state, { say: "and again", task: "T2", round: 0, sentAt: Date.now(), script: yields });
	await waitIdle(state, 30, alive);
	post(state, { stop: true });
	assert.equal(await exited, 0);

	const log = events(state);
	assert.deepEqual(
		log.filter((event) => event.kind === "step_cap").map((event) => [event.task, event.round, event.steps]),
		[["T1", 0, 3]],
	);
	assert.deepEqual(
		log.filter((event) => event.kind === "task_round").map((event) => [event.task, event.steps, event.capped]),
		[
			["T1", 3, true],
			["T2", 3, false],
		],
	);
});

test("a feature named at the start is the session's, and each host start logs it", async () => {
	const { root, state, exited } = host(["--feature", "keep-answers-1"]);
	await up(state);
	post(state, { stop: true });
	assert.equal(await exited, 0);
	const { root: home } = JSON.parse(readFileSync(join(state, "session.json"), "utf8")) as { root: string };
	const made = JSON.parse(readFileSync(join(home, "workspace.json"), "utf8")) as { config: { features?: string[] } };
	assert.deepEqual(made.config.features, ["keep-answers-1"]);
	// A host started again on the same session, named nothing, runs it as it was made.
	const again = host([], root);
	await up(again.state);
	post(again.state, { stop: true });
	assert.equal(await again.exited, 0);
	assert.deepEqual(
		events(state)
			.filter((event) => event.kind === "host_start")
			.map((event) => event.features),
		[["keep-answers-1"], ["keep-answers-1"]],
	);
});
