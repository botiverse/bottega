/** Program execution, child environments, and trace metadata on this machine. */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { childEnv, ExecError, run } from "./exec.ts";
import { TRACE_META, traceMeta } from "./record.ts";
import { envStore } from "./store.ts";
import { Workspace } from "./workspace.ts";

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

	test("childEnv filters secrets and Git locating variables without reading BOTTEGA_RUN_AS when account is explicit", () => {
		const before = process.env.BOTTEGA_RUN_AS;
		process.env.BOTTEGA_RUN_AS = "nonexistent-account-should-not-be-queried";
		try {
			const env = childEnv(undefined, {
				PATH: "/usr/bin",
				GIT_DIR: "/other/.git",
				GIT_WORK_TREE: "/other",
				GIT_INDEX_FILE: "/other/index",
				GIT_COMMON_DIR: "/other/.git",
				GIT_OBJECT_DIRECTORY: "/other/objects",
				GIT_ALTERNATE_OBJECT_DIRECTORIES: "/other/alt",
				GIT_NAMESPACE: "ns",
				GIT_PREFIX: "sub/",
				OPENROUTER_API_KEY: "secret",
				BOTTEGA_KEY_SLACK_TOKEN: "secret",
				PLAIN: "ok",
			});
			assert.deepEqual(env, { PATH: "/usr/bin", PLAIN: "ok" });
		} finally {
			if (before === undefined) delete process.env.BOTTEGA_RUN_AS;
			else process.env.BOTTEGA_RUN_AS = before;
		}
	});

	test("traceMeta records the harness commit even when GIT_DIR points elsewhere", (t) => {
		let expectedHead: string;
		try {
			expectedHead = execFileSync("git", ["rev-parse", "HEAD"], {
				cwd: import.meta.dirname,
				encoding: "utf8",
				env: childEnv(),
			}).trim();
		} catch {
			t.skip("the source checkout has no resolvable Git HEAD");
			return;
		}
		const root = mkdtempSync(join(tmpdir(), "bottega-record-git-"));
		const decoy = join(root, "decoy");
		const trace = join(root, "trace");
		const beforeGitDir = process.env.GIT_DIR;
		const beforeTraceDir = process.env.BOTTEGA_TRACE_DIR;
		try {
			execFileSync("git", ["init", "--quiet", decoy], { env: childEnv() });
			writeFileSync(join(decoy, "file.txt"), "decoy\n");
			execFileSync("git", ["-C", decoy, "add", "file.txt"], { env: childEnv() });
			execFileSync(
				"git",
				[
					"-C",
					decoy,
					"-c",
					"user.name=test",
					"-c",
					"user.email=test@example.com",
					"-c",
					"commit.gpgsign=false",
					"commit",
					"-q",
					"-m",
					"decoy",
				],
				{ env: childEnv() },
			);
			const decoyHead = execFileSync("git", ["-C", decoy, "rev-parse", "HEAD"], {
				encoding: "utf8",
				env: childEnv(),
			}).trim();
			assert.notEqual(decoyHead, expectedHead);

			process.env.GIT_DIR = join(decoy, ".git");
			process.env.BOTTEGA_TRACE_DIR = trace;
			const ws = Workspace.create(
				envStore(join(root, "store")),
				"meta",
				{ provider: "faux", model: "faux", workdir: root, apps: [], order: "stable" },
				root,
			);
			traceMeta(ws, "task");
			const meta = JSON.parse(readFileSync(join(trace, TRACE_META), "utf8")) as { commit: string | null };
			assert.equal(meta.commit, expectedHead);
		} finally {
			if (beforeGitDir === undefined) delete process.env.GIT_DIR;
			else process.env.GIT_DIR = beforeGitDir;
			if (beforeTraceDir === undefined) delete process.env.BOTTEGA_TRACE_DIR;
			else process.env.BOTTEGA_TRACE_DIR = beforeTraceDir;
			rmSync(root, { recursive: true, force: true });
		}
	});
});
