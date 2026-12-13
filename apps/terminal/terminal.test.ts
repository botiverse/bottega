/** The terminal's timeout has to end the call, not just the process.
 *
 *     node --test terminal.test.ts
 *
 * A command that starts something and leaves it running — a server, a watcher —
 * is ordinary agent behaviour, and it used to cost the whole run: killing bash
 * left the grandchild holding the pipe, `close` never fired, and the step waited
 * forever. On kv-store-grpc that burned 28 of a 30-minute budget in one call.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { applyAction, openWindow, recordStep } from "@bottega/core/actions.ts";
import { accountOf, type JsonObject, registerApps } from "@bottega/core/app.ts";
import { stall } from "@bottega/core/render.ts";
import { envStore } from "@bottega/core/store.ts";
import { Workspace, type WorkspaceConfig } from "@bottega/core/workspace.ts";
import { childEnv, terminal } from "./index.ts";

registerApps(terminal);

const roots: string[] = [];

// Sessions live under a home directory, and a test's must not be the person's:
// without this every temporary workspace leaves a project directory behind in
// ~/.bottega, and a suite that has run a few hundred times leaves a few hundred.

async function fixture(): Promise<Workspace> {
	const root = mkdtempSync(join(tmpdir(), "viewport-sh-"));
	roots.push(root);
	const config: WorkspaceConfig = {
		provider: "faux",
		model: "faux",
		workdir: root,
		apps: ["terminal"],
		order: "stable",
	};
	return Workspace.create(envStore(root), "sh", config, root);
}

/** The window the last command ran in — there is one per command. */
function lastTerminal(ws: Workspace) {
	const all = ws.windows.filter((win) => win.app === "terminal");
	return all[all.length - 1];
}

async function sh(ws: Workspace, command: string, timeout?: number): Promise<string> {
	const args: JsonObject = { command };
	if (timeout !== undefined) args.timeout_seconds = timeout;
	const result = await applyAction(ws, { type: "toolCall", id: "t", name: "sh", arguments: args });
	return result.note;
}

async function shRecordingTimers(
	ws: Workspace,
	command: string,
	timeout?: number,
): Promise<{ note: string; delays: number[] }> {
	const delays: number[] = [];
	const original = globalThis.setTimeout;
	globalThis.setTimeout = ((callback: (...args: unknown[]) => void, delay = 0, ...args: unknown[]) => {
		delays.push(delay);
		return original(callback, delay, ...args);
	}) as typeof setTimeout;
	try {
		return { note: await sh(ws, command, timeout), delays };
	} finally {
		globalThis.setTimeout = original;
	}
}

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("sh", () => {
	test("a directory that goes away cannot take anything with it", async () => {
		const ws = await fixture();
		// `cd` somewhere and delete it — ordinary agent behaviour, and it used to
		// end the run, because the next command inherited the dead path and the
		// check ran before the command that would have escaped it. Nothing is
		// inherited now, so there is nothing to go stale.
		await sh(ws, "mkdir -p gone && cd gone");
		await sh(ws, "rm -rf gone");
		const note = await sh(ws, "pwd");
		assert.match(note, /exit 0/, `a deleted directory reached the next command: ${note}`);
	});

	test("a command does not see the keys the harness runs on", async () => {
		const ws = await fixture();
		process.env.OPENROUTER_API_KEY = "sk-or-not-for-the-agent";
		process.env.BOTTEGA_KEY_SLACK_TOKEN = "xoxb-not-for-the-agent";
		process.env.BOTTEGA_TEST_PLAIN = "an ordinary variable";
		try {
			await sh(ws, "env");
			const shown = lastTerminal(ws)?.lines.join("\n") ?? "";
			assert.doesNotMatch(shown, /sk-or-not-for-the-agent/, "a provider key reached the command");
			assert.doesNotMatch(shown, /xoxb-not-for-the-agent/, "an app's secret reached the command");
			assert.match(shown, /BOTTEGA_TEST_PLAIN=an ordinary variable/, "a plain variable was withheld");
			assert.match(shown, /^PATH=/m, "the path was withheld");
		} finally {
			delete process.env.OPENROUTER_API_KEY;
			delete process.env.BOTTEGA_KEY_SLACK_TOKEN;
			delete process.env.BOTTEGA_TEST_PLAIN;
		}
	});

	test("but a directory the agent names by hand is checked", async () => {
		const ws = await fixture();
		await assert.rejects(() => openWindow(ws, "terminal", "/no/such/place"), /not a directory/);
	});

	test("`set -x` does not corrupt the working directory", async () => {
		const ws = await fixture();
		// Bash traces the `printf` this appends, and that trace contains the marker
		// mid-line. Finding it anywhere in the text made the directory
		// `/tmp\n+ exit 0`, and then every command after this one failed for the
		// rest of the run — measured on configure-git-webserver, which viewport has
		// never passed.
		await sh(ws, "set -x\necho hello");
		const after = await sh(ws, "pwd");
		assert.match(after, /exit 0/, `a traced command broke the shell: ${after}`);
		const win = lastTerminal(ws);
		assert.ok(win);
		assert.doesNotMatch(String(win.state.cwd ?? ""), /\n/, "the recorded directory has a newline in it");
	});

	test("returns at the timeout even when a child outlives the shell", async () => {
		const ws = await fixture();
		const started = Date.now();
		// `sleep` inherits stdout and survives a kill aimed at bash alone, so the
		// stream stays open and `close` never arrives. The call must end anyway.
		const note = await sh(ws, "sleep 300 & echo started; wait", 3);
		const elapsed = (Date.now() - started) / 1000;

		assert.ok(elapsed < 20, `waited ${elapsed.toFixed(1)}s instead of timing out at 3s`);
		assert.match(note, /exit 124/);
	});

	test("the killed command says so on screen", async () => {
		const ws = await fixture();
		await sh(ws, "sleep 300 & echo started; wait", 3);
		const terminal = lastTerminal(ws);
		assert.ok(terminal);
		assert.match(terminal.lines.join("\n"), /killed after 3s/);
	});

	test("a server started in the background returns at once, keeps running, and says where it writes", async () => {
		const ws = await fixture();
		const started = Date.now();
		// No redirection: the server writes where the command does. That used to
		// hold the call to its timeout and then kill the server with it.
		const note = await sh(ws, "(sleep 1; echo late) & echo started", 30);
		const elapsed = (Date.now() - started) / 1000;
		assert.ok(elapsed < 1, `waited ${elapsed.toFixed(1)}s for a command whose shell had exited`);
		assert.match(note, /exit 0/);
		const screen = lastTerminal(ws)?.lines.join("\n") ?? "";
		assert.match(screen, /started/);
		const log = /goes to (\S+)\]/.exec(screen)?.[1];
		assert.ok(log, `the window does not say where the background output goes:\n${screen}`);
		await new Promise((resolve) => setTimeout(resolve, 1500));
		assert.match(await sh(ws, `cat ${log}`, 10), /exit 0/);
		assert.match(lastTerminal(ws)?.lines.join("\n") ?? "", /late/, "the background process did not survive the call");
	});

	test("a command that reads its input hears end-of-file rather than waiting to be killed", async () => {
		const ws = await fixture();
		const started = Date.now();
		assert.match(await sh(ws, "cat; echo read-nothing", 30), /exit 0/);
		assert.ok((Date.now() - started) / 1000 < 5, "`cat` waited on an input nobody will give");
	});

	test("a shell killed by a signal is not reported as a success", async () => {
		const ws = await fixture();
		assert.doesNotMatch(await sh(ws, "kill -9 $$", 10), /exit 0/);
	});

	test("an ordinary command is unaffected", async () => {
		const ws = await fixture();
		assert.match(await sh(ws, "echo hello", 10), /exit 0/);
	});

	test("a failing command still reports its status", async () => {
		const ws = await fixture();
		assert.match(await sh(ws, "false", 10), /exit 1/);
	});

	test("`cd` reaches the rest of its own command and nothing after it", async () => {
		const ws = await fixture();
		// One command, so the `cd` is in effect for the `basename` beside it.
		assert.match(await sh(ws, "mkdir -p sub && cd sub && basename $PWD", 10), /exit 0/);
		assert.match(lastTerminal(ws)?.lines.join("\n") ?? "", /sub/);

		// A separate command, so it is not.
		await sh(ws, "basename $PWD", 10);
		assert.doesNotMatch(lastTerminal(ws)?.lines.join("\n") ?? "", /^sub$/m, "a `cd` carried past its own command");
	});
});

describe("sh deadline timeouts", () => {
	test("caps an omitted timeout without adding a ticking note when the command finishes", async () => {
		const ws = await fixture();
		ws.data.deadline = { at: Date.now() + 90_000, seconds: 90 };
		const { note, delays } = await shRecordingTimers(ws, "true");
		assert.deepEqual(delays, [60_000]);
		assert.equal(note, "exit 0, 0 line(s) of output");
	});

	test("reports the cap when a capped omitted timeout actually fires", async () => {
		const ws = await fixture();
		ws.data.deadline = { at: Date.now() + 90_000, seconds: 90 };
		const delays: number[] = [];
		const original = globalThis.setTimeout;
		globalThis.setTimeout = ((callback: (...args: unknown[]) => void, delay = 0, ...args: unknown[]) => {
			delays.push(delay);
			return original(callback, delay === 60_000 ? 50 : delay, ...args);
		}) as typeof setTimeout;
		try {
			const note = await sh(ws, "sleep 30");
			assert.deepEqual(delays, [60_000]);
			assert.match(note, /^exit 124, .* \(timeout capped to 60s: \d+ min left in the run\)$/);
		} finally {
			globalThis.setTimeout = original;
		}
	});

	test("preserves stall detection for repeated failing default commands near the deadline", async () => {
		const ws = await fixture();
		let remainingSec = 300;
		for (let step = 1; step <= 6; step += 1) {
			ws.data.deadline = { at: Date.now() + remainingSec * 1000, seconds: 900 };
			const call = { type: "toolCall" as const, id: `c${step}`, name: "sh", arguments: { command: "false" } };
			const result = await applyAction(ws, call);
			await recordStep(ws, step, "", [{ name: "sh", arguments: call.arguments, note: result.note }]);
			ws.data.step = step;
			remainingSec -= 5;
		}
		assert.equal(stall(ws).repeats, 6);
		const refused = await applyAction(ws, {
			type: "toolCall",
			id: "c7",
			name: "sh",
			arguments: { command: "false" },
		});
		assert.match(refused.note, /^\[refused\] sh has run 6 times/);
	});

	test("caps an explicit 120 second timeout and reports the cap", async () => {
		const ws = await fixture();
		ws.data.deadline = { at: Date.now() + 90_000, seconds: 90 };
		const { note, delays } = await shRecordingTimers(ws, "true", 120);
		assert.deepEqual(delays, [60_000]);
		assert.match(note, /\(timeout capped to 60s: \d+ min left in the run\)$/);
	});

	test("keeps an explicit 5 second timeout below the cap", async () => {
		const ws = await fixture();
		ws.data.deadline = { at: Date.now() + 90_000, seconds: 90 };
		const { note, delays } = await shRecordingTimers(ws, "true", 5);
		assert.deepEqual(delays, [5_000]);
		assert.doesNotMatch(note, /timeout capped/);
	});

	test("keeps the omitted timeout when there is no deadline", async () => {
		const ws = await fixture();
		const { note, delays } = await shRecordingTimers(ws, "true");
		assert.deepEqual(delays, [120_000]);
		assert.doesNotMatch(note, /timeout capped/);
	});

	test("rejects non-positive timeouts and clamps huge ones below Node's 32-bit timer overflow", async () => {
		const ws = await fixture();
		assert.match(await sh(ws, "true", 0), /sh failed: timeout_seconds must be a positive number/);
		assert.match(await sh(ws, "true", -5), /sh failed: timeout_seconds must be a positive number/);
		const { note, delays } = await shRecordingTimers(ws, "true", 1e10);
		assert.match(note, /exit 0/);
		assert.deepEqual(delays, [2_147_483_647]);
	});
});

describe("commands as another account", () => {
	const root = mkdtempSync(join(tmpdir(), "viewport-sh-"));
	roots.push(root);
	const passwd = join(root, "passwd");
	writeFileSync(passwd, "root:x:0:0:root:/root:/bin/bash\nwork:x:1000:1000::/home/work:/bin/bash\n");

	test("the account is read from the machine's own list, and one that is not there is an error", () => {
		assert.deepEqual(accountOf("work", passwd), { name: "work", uid: 1000, gid: 1000, home: "/home/work" });
		assert.equal(accountOf(undefined, passwd), undefined);
		assert.throws(() => accountOf("nobody-here", passwd), /no such account/);
	});

	test("its commands get its home and name, and nothing of the harness's own", () => {
		const before = process.env.BOTTEGA_CLOSED;
		process.env.BOTTEGA_CLOSED = "/var/lib/bottega";
		try {
			const env = childEnv(accountOf("work", passwd), {
				PATH: "/usr/bin",
				HOME: "/root",
				OPENROUTER_API_KEY: "k",
				BOTTEGA_HOME: "/var/lib/bottega/state/home",
				BOTTEGA_RUN_AS: "work",
				COREPACK_HOME: "/var/lib/bottega/state/corepack",
				HTTP_PROXY: "http://gate:8888",
			});
			assert.deepEqual(env, {
				PATH: "/usr/bin",
				HOME: "/home/work",
				USER: "work",
				LOGNAME: "work",
				HTTP_PROXY: "http://gate:8888",
			});
		} finally {
			if (before === undefined) delete process.env.BOTTEGA_CLOSED;
			else process.env.BOTTEGA_CLOSED = before;
		}
	});

	test("with no account named, a command keeps the harness's environment but for the keys", () => {
		const env = childEnv(undefined, { HOME: "/root", OPENROUTER_API_KEY: "k", BOTTEGA_HOME: "/h" });
		assert.deepEqual(env, { HOME: "/root", BOTTEGA_HOME: "/h" });
	});
});
