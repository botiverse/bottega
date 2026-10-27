/** What a run was billed, from its answers' ids and OpenRouter's records of them. */

import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { answersOf, billed, billsOf } from "./billed.ts";

function jsonl(path: string, rows: unknown[]): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
}

/** A stand-in for OpenRouter: a record for every id it knows, counting what it is asked. */
function openRouter(records: Record<string, { cost: number; provider: string }>) {
	const asked: string[] = [];
	const get = (async (url: string) => {
		const id = new URL(url).searchParams.get("id") ?? "";
		asked.push(id);
		const record = records[id];
		if (!record) return new Response("{}", { status: 404 });
		const data = {
			total_cost: record.cost,
			provider_name: record.provider,
			native_tokens_prompt: 100,
			native_tokens_cached: 50,
			native_tokens_completion: 10,
		};
		return new Response(JSON.stringify({ data }));
	}) as typeof fetch;
	return { get, asked };
}

test("a bottega run is billed by its frames' ids, each looked up once", async () => {
	const dir = mkdtempSync(join(tmpdir(), "billed-"));
	jsonl(join(dir, "projects", "p", "marathon", "frames.jsonl"), [
		{ step: 1, usage: { cost: 0.001 }, responseId: "gen-1" },
		{ step: 2, usage: { cost: 0.002 }, responseId: "gen-2" },
		// From before frames kept the id: counted, never billed.
		{ step: 3, usage: { cost: 0.004 } },
	]);
	const { get, asked } = openRouter({
		"gen-1": { cost: 0.006, provider: "DeepInfra" },
		"gen-2": { cost: 0.009, provider: "DeepInfra" },
	});

	const answers = answersOf(dir);
	const run = billed(answers, await billsOf(dir, answers, "key", get));
	assert.equal(run.answers, 3);
	assert.equal(run.billedAnswers, 2);
	assert.ok(Math.abs(run.billed - 0.015) < 1e-12);
	assert.ok(Math.abs(run.recorded - 0.003) < 1e-12, "the recorded price of the billed answers only");
	assert.deepEqual(run.providers, { DeepInfra: 2 });

	await billsOf(dir, answers, "key", get);
	assert.deepEqual(asked, ["gen-1", "gen-2"], "a bill on file is not fetched again");
	assert.equal(readFileSync(join(dir, "billed.jsonl"), "utf8").trim().split("\n").length, 2);
});

test("a pi-loop run is read from its session alone, not from the frames it also writes", async () => {
	const dir = mkdtempSync(join(tmpdir(), "billed-"));
	const answer = (id: string, cost: number) => ({
		type: "message",
		message: { role: "assistant", responseId: id, usage: { cost: { total: cost } } },
	});
	jsonl(join(dir, "pi", "session", "s.jsonl"), [
		{ type: "session" },
		answer("gen-a", 0.001),
		{ type: "message", message: { role: "user" } },
		answer("gen-b", 0.002),
	]);
	jsonl(join(dir, "projects", "p", "marathon", "frames.jsonl"), [
		{ step: 1, usage: { cost: 0.001 }, responseId: "gen-a" },
	]);
	const { get } = openRouter({ "gen-a": { cost: 0.004, provider: "Chutes" } });

	const answers = answersOf(dir);
	assert.equal(answers.length, 2);
	const run = billed(answers, await billsOf(dir, answers, "key", get));
	assert.equal(run.billedAnswers, 1, "a record not out yet is left for the next look");
	assert.deepEqual(run.providers, { Chutes: 1 });
});

test("a log is read a piece at a time, and a line still being written waits for the next look", () => {
	const dir = mkdtempSync(join(tmpdir(), "billed-"));
	const frames = join(dir, "projects", "p", "marathon", "frames.jsonl");
	// A month's frames outgrow the longest string node can hold; this line alone spans two pieces.
	jsonl(frames, [{ step: 1, windows: "x".repeat(20_000_000), usage: { cost: 0.001 }, responseId: "gen-1" }]);
	assert.deepEqual(answersOf(dir), [{ id: "gen-1", recorded: 0.001 }]);

	appendFileSync(frames, `${JSON.stringify({ step: 2, usage: { cost: 0.002 }, responseId: "gen-2" })}\n{"step":3,"usa`);
	assert.deepEqual(
		answersOf(dir).map((answer) => answer.id),
		["gen-1", "gen-2"],
	);
	appendFileSync(frames, `ge":{"cost":0.004},"responseId":"gen-3"}\n`);
	assert.deepEqual(
		answersOf(dir).map((answer) => answer.id),
		["gen-1", "gen-2", "gen-3"],
	);
});

test("a lookup the network drops is left for the next look, not the end of the guard", async () => {
	const dir = mkdtempSync(join(tmpdir(), "billed-"));
	jsonl(join(dir, "projects", "p", "marathon", "frames.jsonl"), [
		{ step: 1, usage: { cost: 0.001 }, responseId: "gen-1" },
	]);
	const answers = answersOf(dir);
	const dropped = (async () => {
		throw new TypeError("fetch failed");
	}) as typeof fetch;
	assert.equal((await billsOf(dir, answers, "key", dropped)).size, 0);

	const { get } = openRouter({ "gen-1": { cost: 0.004, provider: "DeepInfra" } });
	assert.equal(billed(answers, await billsOf(dir, answers, "key", get)).billedAnswers, 1);
});
