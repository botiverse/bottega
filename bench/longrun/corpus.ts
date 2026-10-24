/** The recorded sessions the replay reads: every `frames.jsonl` under the paths it is given.
 *
 * A frame is the screen one step was decided on, and since 2026-09-09 it also
 * carries every window's whole buffer (`buffer`) and its app's projection of
 * its state (`data`) — the world, not just the part of it the model saw.
 * Older frames hold only the slice that was on screen; the replay treats that
 * slice as the world, which is a lower bound on what was there.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { Frame } from "@bottega/core/trajectory.ts";

export interface Session {
	name: string;
	path: string;
	frames: Frame[];
	/** A person was attached — the desktop's sessions — rather than a task handed over once. */
	interactive: boolean;
	/** The workdir the session ran in, as its header names it. */
	workdir: string;
	/** `tb-64k` or `tb-16k` by the trial's own screen budget, `desktop`, or `marathon` for this bench's own runs. */
	group: string;
	/** Every window's buffer was recorded, not only what was on screen. */
	complete: boolean;
}

export function readFrames(path: string): Frame[] {
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as Frame)
		.sort((a, b) => a.step - b.step);
}

/** Every frames.jsonl under a directory, however deep. */
export function findFrames(dir: string, out: string[] = []): string[] {
	if (!existsSync(dir)) return out;
	if (!statSync(dir).isDirectory()) {
		if (basename(dir) === "frames.jsonl") out.push(dir);
		return out;
	}
	for (const entry of readdirSync(dir)) {
		if (entry === "node_modules" || entry.startsWith(".")) continue;
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) findFrames(path, out);
		else if (entry === "frames.jsonl") out.push(path);
	}
	return out;
}

/** `<project>/<session>` for the desktop's, `<job>/<task>` for a Terminal-Bench trial. */
export function sessionName(path: string): string {
	const dir = dirname(path);
	if (basename(dir) === "trajectory") {
		const task = basename(dirname(dirname(dir)));
		const job = basename(dirname(dirname(dirname(dir))));
		return `${job}/${task}`;
	}
	const marathon = /\/longrun\/\.runs\/([^/]+)\//.exec(path);
	if (marathon) return `marathon/${marathon[1]}`;
	return `${basename(dirname(dir)).replace(/^Users-[^-]+-(Projects-)?/, "")}/${basename(dir)}`;
}

export function loadSession(path: string, minFrames = 3): Session | undefined {
	const frames = readFrames(path);
	if (frames.length < minFrames) return undefined;
	const interactive = !path.includes("/agent/trajectory/");
	const budget = frames[0]?.viewport.budget ?? 0;
	return {
		name: sessionName(path),
		path,
		frames,
		interactive,
		workdir: frames.find((frame) => frame.workdir)?.workdir ?? "",
		group: path.includes("/longrun/.runs/")
			? "marathon"
			: interactive
				? "desktop"
				: budget > 30_000
					? "tb-64k"
					: "tb-16k",
		complete: frames.every((frame) => frame.windows.every((win) => Array.isArray(win.buffer))),
	};
}

export function loadSessions(paths: string[], minFrames = 3): Session[] {
	return paths
		.flatMap((path) => findFrames(resolve(path)))
		.map((path) => loadSession(path, minFrames))
		.filter((session): session is Session => session !== undefined);
}
