/** Running a program on this machine: the failures that come from the program, not the caller. */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { run } from "./exec.ts";

describe("a program run", () => {
	test("that exits before reading its input fails by its exit code, and this process lives on", async () => {
		// More than a pipe holds, so the write is still going when the reader is
		// gone and the pipe answers EPIPE: `git` outside a repository, on Linux.
		const input = "x".repeat(1 << 20);
		assert.equal(await run(["true"], { input }), "");
		await assert.rejects(run(["false"], { input }), /false exited 1/);
	});
});
