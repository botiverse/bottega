/**
 * The files app and the places an operator closed (`BOTTEGA_CLOSED`): a listing does not open one, and a search
 * that starts above one does not go in.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { applyAction } from "@bottega/core/actions.ts";
import { type JsonObject, registerApps } from "@bottega/core/app.ts";
import { envStore } from "@bottega/core/store.ts";
import { Workspace, type WorkspaceConfig } from "@bottega/core/workspace.ts";
import { files } from "./index.ts";

registerApps(files);

const root = realpathSync(mkdtempSync(join(tmpdir(), "viewport-files-")));
const project = join(root, "project");
const state = join(root, "state");
mkdirSync(project);
mkdirSync(state);
writeFileSync(join(project, "notes.md"), "the needle is here\n");
writeFileSync(join(state, "frames.jsonl"), "the needle is here too\n");

let made = 0;
async function fixture(): Promise<Workspace> {
	made += 1;
	const config: WorkspaceConfig = {
		provider: "faux",
		model: "faux",
		workdir: project,
		apps: ["files"],
		order: "stable",
	};
	return Workspace.create(envStore(join(root, "home")), `files-${made}`, config, join(root, "home"));
}

async function call(ws: Workspace, name: string, args: JsonObject): Promise<string> {
	return (await applyAction(ws, { type: "toolCall", id: "t", name, arguments: args })).note;
}

const shown = (ws: Workspace) =>
	ws.windows
		.filter((win) => win.app === "files")
		.map((win) => win.lines.join("\n"))
		.join("\n");

const before = process.env.BOTTEGA_CLOSED;
after(() => {
	if (before === undefined) delete process.env.BOTTEGA_CLOSED;
	else process.env.BOTTEGA_CLOSED = before;
	rmSync(root, { recursive: true, force: true });
});

describe("a place the operator closed", () => {
	test("open, a search from above finds what is in it", async () => {
		delete process.env.BOTTEGA_CLOSED;
		const ws = await fixture();
		await call(ws, "grep", { pattern: "needle", path: root });
		assert.match(shown(ws), /frames\.jsonl/);
		assert.match(shown(ws), /notes\.md/);
	});

	test("closed, a listing of it is refused and a search from above passes it by", async () => {
		process.env.BOTTEGA_CLOSED = state;
		const ws = await fixture();
		assert.match(await call(ws, "ls", { path: state }), /permission denied/);
		assert.match(await call(ws, "ls", { path: "../state" }), /permission denied/);
		await call(ws, "grep", { pattern: "needle", path: root });
		assert.match(shown(ws), /notes\.md/);
		assert.doesNotMatch(shown(ws), /frames\.jsonl/);
		await call(ws, "glob", { pattern: "**/*.jsonl", path: root });
		assert.doesNotMatch(shown(ws), /frames\.jsonl/);
	});
});
