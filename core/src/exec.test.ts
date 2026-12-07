import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { ExecError, run } from "./exec.ts";

describe("a program run", () => {
	let ambientRunAs: string | undefined;
	beforeEach(() => {
		ambientRunAs = process.env.BOTTEGA_RUN_AS;
		delete process.env.BOTTEGA_RUN_AS;
	});
	afterEach(() => {
		if (ambientRunAs === undefined) delete process.env.BOTTEGA_RUN_AS;
		else process.env.BOTTEGA_RUN_AS = ambientRunAs;
	});

	test("that exits before reading its input fails by its exit code, and this process lives on", async () => {
		// More than a pipe holds, so the write is still going when the reader is
		// gone and the pipe answers EPIPE: `git` outside a repository, on Linux.
		const input = "x".repeat(1 << 20);
		assert.equal(await run(["true"], { input }), "");
		await assert.rejects(run(["false"], { input }), /false exited 1/);
	});

	test("that refuses keeps what it printed beside the refusal", async () => {
		const failed = await run(["sh", "-c", "echo held; echo 'not sent' >&2; exit 3"]).catch((error: unknown) => error);
		assert.ok(failed instanceof ExecError);
		assert.equal(failed.message, "not sent");
		assert.equal(failed.printed, "held\n");
	});

	test("clamps a huge generic-exec timeout to Node's timer limit", async () => {
		const delays: number[] = [];
		const original = globalThis.setTimeout;
		globalThis.setTimeout = ((callback: (...args: unknown[]) => void, delay = 0, ...args: unknown[]) => {
			delays.push(delay);
			return original(callback, delay, ...args);
		}) as typeof setTimeout;
		try {
			assert.equal(await run(["true"], { seconds: 1e10 }), "");
			assert.deepEqual(delays, [2_147_483_647]);
		} finally {
			globalThis.setTimeout = original;
		}
	});
});
