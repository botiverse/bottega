import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { envStore } from "./store.ts";
import { Workspace } from "./workspace.ts";

test("a failed workspace write leaves the previous snapshot readable", (t) => {
	const root = fs.mkdtempSync(join(tmpdir(), "bottega-workspace-save-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const store = envStore(root);
	const ws = Workspace.create(
		store,
		"session",
		{ provider: "faux", model: "old", workdir: root, apps: [], order: "stable" },
		root,
	);
	const before = fs.readFileSync(ws.dataPath);
	ws.data.config.model = "new";

	const write = fs.writeFileSync;
	const failure = new Error("short write");
	const mock = t.mock.method(
		fs,
		"writeFileSync",
		(path: Parameters<typeof write>[0], data: Parameters<typeof write>[1]) => {
			write(path, String(data).slice(0, 40));
			throw failure;
		},
	);
	syncBuiltinESMExports();
	try {
		assert.throws(
			() => ws.save(),
			(error) => error === failure,
		);
	} finally {
		mock.mock.restore();
		syncBuiltinESMExports();
	}

	assert.deepEqual(fs.readFileSync(ws.dataPath), before);
	assert.equal(Workspace.open(store, "session", root).data.config.model, "old");
	assert.deepEqual(fs.readdirSync(ws.root), ["workspace.json"]);

	ws.save();
	assert.equal(Workspace.open(store, "session", root).data.config.model, "new");
	assert.deepEqual(fs.readdirSync(ws.root), ["workspace.json"]);
});
