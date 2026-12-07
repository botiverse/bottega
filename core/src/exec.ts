/** Running a program on this machine, for any app that does.
 *
 * One seam for every adapter that spawns something — `curl` against a
 * service, `gh`, `git`, a browser — so a test can stand in for the program
 * once and drive a whole app without it: verbs, windows, refreshes, the lot.
 * What a program is handed on stdin never appears on its command line, which
 * is how a bearer token stays out of `ps`; what it gets in its environment
 * is this process's without the harness's own secrets, which is how a key
 * stays out of a window.
 */

import { spawn } from "node:child_process";
import { asAccount, runAs, spawnAs } from "./operator.ts";

/** A program that failed. What it printed on stdout comes with the failure: a refusal can carry an answer. */
export class ExecError extends Error {
	/** What the program printed on stdout before it failed, whole. */
	readonly printed: string;
	constructor(message: string, printed = "") {
		super(message);
		this.printed = printed;
	}
}

export interface ExecOptions {
	/** Seconds before the program is killed and the call fails. */
	seconds?: number;
	/** Fed to the program on stdin, then closed. */
	input?: string;
	/** Where to run it. Absent, here. */
	cwd?: string;
	/** Added to the program's environment, over this process's: how an app's setting reaches the program it runs. */
	env?: Record<string, string>;
	/** The exit codes that are an answer and not a failure. Absent, zero alone: `grep` and `diff` say "no" with 1. */
	ok?: number[];
}

export type Exec = (argv: string[], options: Required<ExecOptions>) => Promise<string>;

const DEFAULT_SECONDS = 30;
/** Node timers overflow 32-bit signed integers past ~24.8 days and fire in 1 ms. */
const MAX_TIMEOUT_MS = 2_147_483_647;

/** The harness's own secrets, by the names its store writes them under. */
const SECRET = /^BOTTEGA_KEY_|_API_KEY$/;

/**
 * What points git at a repository other than the one in a child's working
 * directory. A git hook exports `GIT_DIR`, and a `git init` or a clone run
 * under it acts on the hook's own repository: the test suite, run by the
 * pre-push hook, re-initialised the checkout it was pushing from as bare.
 */
const GIT_LOCATING = new Set([
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_INDEX_FILE",
	"GIT_COMMON_DIR",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_NAMESPACE",
	"GIT_PREFIX",
]);

/**
 * This process's environment, without the keys, and without anything that points git somewhere else; as the
 * account the operator named for the agent's commands, when one is (`operator.ts`).
 */
export function childEnv(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const [name, value] of Object.entries(process.env)) {
		if (!SECRET.test(name) && !GIT_LOCATING.has(name)) env[name] = value;
	}
	return asAccount(env, runAs());
}

/** The first few places a program is looked for, so a missing one says where it is not. */
function pathSummary(): string {
	const dirs = (process.env.PATH ?? "").split(":").filter(Boolean);
	return dirs.length > 4 ? `${dirs.slice(0, 4).join(":")}:… (${dirs.length} dirs)` : dirs.join(":") || "empty";
}

let exec: Exec = spawnExec;

/** Stand in for every program, or `null` to run them again. */
export function setExec(fn: Exec | null): void {
	exec = fn ?? spawnExec;
}

/** Run one program and return what it printed; a non-zero exit is a thrown `ExecError` carrying stderr, and stdout as `printed`. */
export function run(argv: string[], options: ExecOptions = {}): Promise<string> {
	if (!argv.length) throw new ExecError("nothing to run");
	return exec(argv, {
		seconds: options.seconds ?? DEFAULT_SECONDS,
		input: options.input ?? "",
		cwd: options.cwd ?? process.cwd(),
		env: options.env ?? {},
		ok: options.ok ?? [0],
	});
}

function spawnExec(argv: string[], { seconds, input, cwd, env, ok }: Required<ExecOptions>): Promise<string> {
	return new Promise((done, fail) => {
		const child = spawn(argv[0] as string, argv.slice(1), {
			cwd,
			env: { ...childEnv(), ...env },
			stdio: ["pipe", "pipe", "pipe"],
			...spawnAs(runAs()),
		});
		// A program that exits without reading its input — `git` outside a
		// repository — closes the pipe under the write, and an EPIPE nobody
		// listens for ends this whole process. The exit code says what failed.
		child.stdin.on("error", () => {});
		child.stdin.end(input);
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		let settled = false;
		const timer = setTimeout(
			() => {
				if (settled) return;
				settled = true;
				child.kill("SIGKILL");
				fail(new ExecError(`${argv[0]} did not answer within ${seconds}s`));
			},
			Math.min(Math.round(seconds * 1000), MAX_TIMEOUT_MS),
		);
		child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
		child.on("error", (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			// The usual failure by a mile: the program is not installed. Say which,
			// because the person — or the agent — can fix that.
			const code = (error as NodeJS.ErrnoException).code;
			// Say where it was looked for: a program that is on the person's PATH
			// and not on this process's is the usual way "not installed" is wrong.
			fail(code === "ENOENT" ? new ExecError(`${argv[0]} is not installed (not on PATH: ${pathSummary()})`) : error);
		});
		child.on("close", (code) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			const stdout = Buffer.concat(out).toString();
			const stderr = Buffer.concat(err).toString();
			if (code === null || !ok.includes(code))
				return fail(
					new ExecError((stderr.trim() || stdout.trim() || `${argv[0]} exited ${code}`).slice(0, 4000), stdout),
				);
			done(stdout);
		});
	});
}
