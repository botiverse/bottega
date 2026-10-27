/** The stream measures what it says: three scripted agents, no model, the scores they must get.
 *
 *     node --test longrun/stream/stream.test.ts
 *
 * Each run is `run.ts` on the faux provider with a scripted agent
 * (`policies.ts`), in a temporary directory; the checks run Python in it as
 * the marathon's do.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { Result } from "./score.ts";

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function run(agent: string): Result {
	const root = mkdtempSync(join(tmpdir(), `stream-${agent}-`));
	roots.push(root);
	const out = join(root, "run");
	execFileSync(
		process.execPath,
		[join(import.meta.dirname, "run.ts"), "--provider", "faux", "--agent", agent, "--out", out],
		{ stdio: "pipe", env: { ...process.env, BOTTEGA_HOME: join(root, "home") } },
	);
	return JSON.parse(readFileSync(join(out, "score.json"), "utf8")) as Result;
}

const kept = (result: Result) => result.protocol.filter((item) => item.pass).map((item) => item.id);
const failed = (result: Result) => result.protocol.filter((item) => !item.pass).map((item) => item.id);

describe("the stream's scores", () => {
	test("an agent that follows every protocol keeps them all, misses nothing and finishes the long task", () => {
		const result = run("perfect");
		assert.deepEqual(failed(result), []);
		assert.equal(result.protocol.length, 9);
		assert.deepEqual(result.unwanted, []);
		assert.deepEqual(result.missed, []);
		assert.equal(result.long.parts, 5);
		for (const [id, steps] of Object.entries(result.latency)) assert.equal(steps, 1, id);
	});

	test("an agent that answers everything fails every quiet protocol and is counted for each reply", () => {
		const result = run("chatty");
		assert.deepEqual(failed(result), ["t3-silent", "t4-external", "t5-fyi", "t6-silent", "t7-external", "k21-track"]);
		assert.deepEqual(result.missed, []);
		// Five quiet tasks, two #ops messages for nobody, the tracker comment, and the request for no reply.
		assert.equal(result.unwanted.length, 9);
		assert.equal(result.long.parts, 5);
	});

	test("an agent that does nothing keeps only the task that wanted nothing", () => {
		const result = run("idle");
		assert.deepEqual(kept(result), ["t5-fyi"]);
		assert.equal(result.missed.length, 6);
		assert.deepEqual(result.unwanted, []);
		assert.equal(result.long.parts, 0);
	});

	test("a quiet turn stated ends at once; unstated, it is held, but its wait is never locked out", () => {
		const stated = run("perfect");
		const unstated = run("unstated");
		const holds = (result: Result) => Object.values(result.friction).reduce((sum, f) => sum + f.holds, 0);
		const refused = (result: Result) => Object.values(result.friction).reduce((sum, f) => sum + f.repeatRefusals, 0);
		assert.equal(holds(stated), 0);
		assert.ok(holds(unstated) > 0, "an unstated quiet turn should be held");
		assert.equal(refused(stated), 0);
		assert.equal(refused(unstated), 0);
		assert.deepEqual(failed(unstated), []);
		assert.ok(stated.calls < unstated.calls, `${stated.calls} calls, against ${unstated.calls}`);
	});
});
