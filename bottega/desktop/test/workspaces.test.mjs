import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "bottega-workspace-rail-"));
const workdir = join(root, "project");
process.env.BOTTEGA_HOME = join(root, "home");
process.env.OPENROUTER_API_KEY ??= "not-a-real-key";

const { Workspace } = await import("@bottega/core/workspace.ts");
const { bottegaStore } = await import("@bottega/host/store.ts");
const { sessionsIn } = await import("../main/workspaces.js");

after(() => rmSync(root, { recursive: true, force: true }));

test("atomic workspace replacement preserves a never-run chat's creation time", async (t) => {
	const ws = Workspace.create(
		bottegaStore(),
		"never-run",
		{ provider: "faux", model: "faux", workdir, apps: [], order: "stable" },
		workdir,
	);
	const born = statSync(ws.root).birthtimeMs;
	if (born > 0) {
		const before = sessionsIn(workdir).find((session) => session.id === ws.name)?.at;
		assert.equal(before, born);

		await new Promise((resolve) => setTimeout(resolve, 30));
		ws.data.step = 1;
		ws.save();
		const after = sessionsIn(workdir).find((session) => session.id === ws.name)?.at;
		assert.equal(after, before, "replacing workspace.json moved a chat that had not run");
	} else {
		t.diagnostic("filesystem reports birthtimeMs = 0; skipping birthtime stability check");
	}

	ws.appendFrame({ step: 1 });
	const worked = statSync(join(ws.root, "frames.jsonl")).mtimeMs;
	assert.equal(sessionsIn(workdir).find((session) => session.id === ws.name)?.at, worked);
});
