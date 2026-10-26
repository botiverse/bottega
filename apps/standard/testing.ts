/** What every test of the standard apps starts from: a workspace on a throwaway project, and the doors into it.
 *
 * Sessions live under a home directory, and a test's must not be the person's:
 * without a store of its own every temporary workspace leaves a project
 * directory behind in ~/.bottega, and a suite that has run a few hundred times
 * leaves a few hundred. So each fixture is a fresh temporary root holding both
 * the project and the store, and every root is removed when the file's tests
 * are done.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { applyAction, bootstrapWorkspace, openWindow, personActs } from "@bottega/core/actions.ts";
import { getApp, type JsonObject } from "@bottega/core/app.ts";
import type { Feature } from "@bottega/core/features.ts";
import { envStore } from "@bottega/core/store.ts";
import type { WindowState, Workspace, WorkspaceConfig } from "@bottega/core/workspace.ts";
import { DEFAULT_APPS, installStandardApps } from "./index.ts";

installStandardApps();

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

export interface FixtureOptions {
	/** The apps the workspace has. Absent, every standard app. */
	apps?: string[];
	/** Files to put in the project, by path relative to it. */
	files?: Record<string, string>;
	/** The screen budget, in tokens. Absent, the workspace's own default. */
	budget?: number;
	/** The context length the run was asked to occupy. */
	contextBudget?: number;
	/** Features the workspace turns on. */
	features?: Feature[];
	/**
	 * Which apps open their first window, in this order. Absent, every app that
	 * opens one at the start of a run does; `[]` opens nothing.
	 */
	windows?: string[];
}

export interface Fixture {
	ws: Workspace;
	/** The temporary root: the project and the store both live under it. */
	root: string;
	/** The project the workspace works in. */
	workdir: string;
}

/** A workspace on a throwaway project, configured the way every test here configures one. */
export async function fixture(options: FixtureOptions = {}): Promise<Fixture> {
	const root = mkdtempSync(join(tmpdir(), "bottega-test-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	for (const [name, body] of Object.entries(options.files ?? {})) {
		mkdirSync(join(workdir, name, ".."), { recursive: true });
		writeFileSync(join(workdir, name), body);
	}
	const config: WorkspaceConfig = {
		provider: "faux",
		model: "faux",
		workdir,
		apps: options.apps ?? [...DEFAULT_APPS],
		order: "stable",
		...(options.contextBudget !== undefined ? { contextBudget: options.contextBudget } : {}),
		...(options.features ? { features: options.features } : {}),
	};
	const bare = options.windows !== undefined;
	const ws = await bootstrapWorkspace("test", config, {
		store: envStore(root),
		budget: options.budget,
		cwd: workdir,
		bare,
	});
	for (const app of options.windows ?? []) await openWindow(ws, app, getApp(app).openAtStart ?? "");
	return { ws, root, workdir };
}

const call = (name: string, args: JsonObject) => ({
	type: "toolCall" as const,
	id: "t",
	name,
	arguments: args,
});

/** Dispatch a tool call exactly as the loop would for the agent, and return its note. */
export async function act(ws: Workspace, name: string, args: JsonObject = {}): Promise<string> {
	return (await applyAction(ws, call(name, args))).note;
}

/** The same call, done by the person: attributed to them, and written into the journal as theirs. */
export async function person(ws: Workspace, name: string, args: JsonObject = {}): Promise<string> {
	return (await personActs(ws, call(name, args))).note;
}

/** The first window of an app, which for a singleton app is the only one. */
export function windowOf(ws: Workspace, app: string): WindowState {
	const win = ws.windows.find((entry) => entry.app === app);
	assert.ok(win, `no ${app} window`);
	return win;
}

/** The block a window renders into, so an assertion cannot match another window. */
export function block(screen: string, id: string): string {
	const start = screen.indexOf(`─── ${id} `);
	assert.notEqual(start, -1, `window ${id} is not on the screen:\n${screen}`);
	const next = screen.indexOf("\n─── ", start + 1);
	return screen.slice(start, next === -1 ? undefined : next);
}
