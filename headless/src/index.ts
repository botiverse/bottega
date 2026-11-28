/**
 * bottega for a program that runs agents: one session, driven over JSON lines.
 *
 * A host runs a session in its own process, `node <CLI> serve` (or `bottega
 * serve` on the path), or in its own, by handing `serve` two streams. Either
 * way the lines are the same; the README lists them, and
 * `bottega/src/serve.ts`, which runs them, describes them in full.
 *
 * Every signature here is written out, so the declaration file this module
 * compiles to names nothing but Node's types.
 */

import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
	bottegaVersion,
	SERVE_PROTOCOL,
	SERVED_FEATURES as served,
	serve as serveLines,
} from "../../bottega/src/serve.ts";
// By path, not by package: the package is these sources bundled, and a workspace dependency on them would be
// published as a dependency on packages npm does not have.
import { installApps } from "../../framework/host/apps.ts";

/**
 * Run one session over these streams: commands in, what happened out. Resolves
 * when the session has ended, after `dispose` or when `input` ends. A process
 * that runs one this way routes its own requests: the command line sends them
 * through the proxy its environment names, and this does not.
 */
export async function serve(input: Readable, output: Writable): Promise<void> {
	await installApps();
	await serveLines(input, output);
}

/** The version of the lines, as `ready` reports it. */
export const PROTOCOL: number = SERVE_PROTOCOL;

/** What a session runs on when its host names no features. */
export const SERVED_FEATURES: readonly string[] = served;

/** This package's version. */
export const VERSION: string = bottegaVersion();

/** The command line's file, for a host that starts a session as `node <CLI> serve`. */
export const CLI: string = fileURLToPath(new URL("./cli.js", import.meta.url));
