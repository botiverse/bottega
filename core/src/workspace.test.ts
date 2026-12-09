import assert from "node:assert/strict";
import fs, {
	mkdirSync,
	mkdtempSync,
	type PathLike,
	type PathOrFileDescriptor,
	readdirSync,
	readFileSync,
	rmSync,
	type WriteFileOptions,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { envStore } from "./store.ts";
import { Workspace, type WorkspaceData } from "./workspace.ts";

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function workspace(name: string): Workspace {
	const root = mkdtempSync(join(tmpdir(), "bottega-workspace-save-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	return Workspace.create(
		envStore(join(root, "store")),
		name,
		{ provider: "faux", model: "faux", workdir, apps: ["journal"], order: "stable" },
		workdir,
	);
}

function replaceState(ws: Workspace, marker: "A" | "B"): WorkspaceData {
	const step = marker === "A" ? 10 : 20;
	const data: WorkspaceData = {
		config: {
			provider: "faux",
			model: "faux",
			workdir: ws.data.config.workdir,
			apps: ["journal"],
			order: "stable",
			contextBudget: 64_000,
			instructions: `${marker} instructions`,
			runtime: { marker, nested: { retries: step, enabled: marker === "A" } },
		},
		lastAct: step - 1,
		inbox: { settled: step + 5, seen: step + 2, ids: [`${marker}-one`, `${marker}-two`] },
		windows: [
			{
				id: "w1",
				app: "journal",
				title: `${marker} title`,
				budget: 600,
				weight: 2,
				fixed: null,
				anchor: "top",
				scroll: 3,
				collapsed: false,
				locked: true,
				lines: [`${marker} first line`, `${marker} second line`],
				state: { marker, nested: { entries: [{ text: `${marker} nested`, done: false }] }, count: step },
				blockHash: `${marker}-hash`,
				changedAt: step,
				primary: true,
				result: `${marker}-result`,
			},
		],
		viewport: { budget: 32_000, room: 48_000, cache: { read: 0.1, write: 0.2, output: 0.3 }, bound: 60_000 },
		focus: "w1",
		step,
		cacheEntries: [{ at: step, hash: `${marker}-cache` }],
		nextWindow: 2,
		interactive: true,
		recent: [{ step, tool: "journal_write", args: JSON.stringify({ marker }), note: `${marker} note` }],
		lastChangeStep: step,
		spoke: true,
		record: {
			entries: [
				{
					id: step,
					kind: "person",
					message: { role: "user", content: `${marker} message`, timestamp: step },
					tokens: 4,
				},
			],
			cut: false,
			heard: step,
			shown: ["w1"],
			apps: "journal",
			sent: [step],
			serial: step,
			blocks: { w1: [`${marker} first line`, `${marker} second line`] },
			at: step + 1000,
		},
	};
	ws.data = data;
	return data;
}

function reopen(ws: Workspace): Workspace {
	return Workspace.open(ws.store, ws.name, ws.data.config.workdir);
}

function assertSavedState(ws: Workspace, expected: WorkspaceData): void {
	const raw = readFileSync(ws.dataPath, "utf8");
	assert.deepEqual(JSON.parse(raw), expected, "the target must match the expected workspace state");
	assert.equal(
		raw,
		`${JSON.stringify(expected, null, 2)}\n`,
		"the target must contain one complete ordinary JSON document",
	);
	assert.deepEqual(reopen(ws).data, expected);
}

function assertNoTemporaryFile(ws: Workspace): void {
	assert.deepEqual(readdirSync(ws.root), ["workspace.json"]);
}

function saveError(ws: Workspace): unknown {
	try {
		ws.save();
		return undefined;
	} catch (error) {
		return error;
	}
}

function injectFs(writeFileSync?: typeof fs.writeFileSync, renameSync?: typeof fs.renameSync): () => void {
	const originalWrite = fs.writeFileSync;
	const originalRename = fs.renameSync;
	if (writeFileSync) fs.writeFileSync = writeFileSync;
	if (renameSync) fs.renameSync = renameSync;
	syncBuiltinESMExports();
	return () => {
		fs.writeFileSync = originalWrite;
		fs.renameSync = originalRename;
		syncBuiltinESMExports();
	};
}

const eio = (message: string) => Object.assign(new Error(message), { code: "EIO" });

describe("workspace persistence", () => {
	test("a partial replacement write leaves complete state A readable", () => {
		const ws = workspace("partial-write");
		const a = structuredClone(replaceState(ws, "A"));
		ws.save();
		replaceState(ws, "B");
		const write = fs.writeFileSync;
		const restore = injectFs(((
			path: PathOrFileDescriptor,
			data: string | NodeJS.ArrayBufferView,
			options?: WriteFileOptions,
		) => {
			if (typeof path !== "number" && dirname(String(path)) === ws.root) {
				write(path, String(data).slice(0, Math.floor(String(data).length / 2)), options);
				throw eio("injected partial replacement write");
			}
			write(path, data, options);
		}) as typeof fs.writeFileSync);
		let failure: unknown;
		try {
			failure = saveError(ws);
		} finally {
			restore();
		}
		assertSavedState(ws, a);
		assert.equal((failure as NodeJS.ErrnoException | undefined)?.code, "EIO");
		assertNoTemporaryFile(ws);
	});

	test("a temporary-file write failure leaves complete state A readable", () => {
		const ws = workspace("temporary-write-failure");
		const a = structuredClone(replaceState(ws, "A"));
		ws.save();
		replaceState(ws, "B");
		const write = fs.writeFileSync;
		const restore = injectFs(((
			path: PathOrFileDescriptor,
			data: string | NodeJS.ArrayBufferView,
			options?: WriteFileOptions,
		) => {
			if (typeof path !== "number" && dirname(String(path)) === ws.root && String(path) !== ws.dataPath) {
				throw eio("injected temporary-file write failure");
			}
			write(path, data, options);
		}) as typeof fs.writeFileSync);
		let failure: unknown;
		try {
			failure = saveError(ws);
		} finally {
			restore();
		}
		assertSavedState(ws, a);
		assert.equal((failure as NodeJS.ErrnoException | undefined)?.code, "EIO");
		assertNoTemporaryFile(ws);
	});

	test("a rename failure exposes neither state B nor mixed JSON", () => {
		const ws = workspace("rename-failure");
		const a = structuredClone(replaceState(ws, "A"));
		ws.save();
		replaceState(ws, "B");
		const rename = fs.renameSync;
		const restore = injectFs(undefined, ((oldPath: PathLike, newPath: PathLike) => {
			if (String(newPath) === ws.dataPath) throw eio("injected workspace rename failure");
			rename(oldPath, newPath);
		}) as typeof fs.renameSync);
		let failure: unknown;
		try {
			failure = saveError(ws);
		} finally {
			restore();
		}
		assertSavedState(ws, a);
		assert.equal((failure as NodeJS.ErrnoException | undefined)?.code, "EIO");
		assertNoTemporaryFile(ws);
	});

	test("a successful save replaces state A with complete state B and no temporary file", () => {
		const ws = workspace("successful-replacement");
		replaceState(ws, "A");
		ws.save();
		const b = structuredClone(replaceState(ws, "B"));
		ws.save();
		assertSavedState(ws, b);
		assertNoTemporaryFile(ws);
	});

	test("a serialization failure happens before a target write or rename", () => {
		const ws = workspace("serialization-failure");
		const a = structuredClone(replaceState(ws, "A"));
		ws.save();
		replaceState(ws, "B");
		const cyclic: Record<string, unknown> = {};
		cyclic.self = cyclic;
		const window = ws.data.windows[0];
		assert.ok(window);
		window.state.cyclic = cyclic;
		let writes = 0;
		let renames = 0;
		const write = fs.writeFileSync;
		const rename = fs.renameSync;
		const restore = injectFs(
			((path: PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, options?: WriteFileOptions) => {
				if (typeof path !== "number" && dirname(String(path)) === ws.root) writes += 1;
				write(path, data, options);
			}) as typeof fs.writeFileSync,
			((oldPath: PathLike, newPath: PathLike) => {
				if (String(newPath) === ws.dataPath) renames += 1;
				rename(oldPath, newPath);
			}) as typeof fs.renameSync,
		);
		let failure: unknown;
		try {
			failure = saveError(ws);
		} finally {
			restore();
		}
		assert.ok(failure instanceof TypeError);
		assert.equal(writes, 0);
		assert.equal(renames, 0);
		assertSavedState(ws, a);
	});

	test("save and open preserve deep window, app, context, and inbox state", () => {
		const ws = workspace("deep-round-trip");
		const expected = structuredClone(replaceState(ws, "A"));
		ws.save();
		assertSavedState(ws, expected);
	});
});
