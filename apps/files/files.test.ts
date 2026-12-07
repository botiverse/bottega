/**
 * The files app and the places an operator closed (`BOTTEGA_CLOSED`): a listing does not open one, and a search
 * that starts above one does not go in.
 */

import assert from "node:assert/strict";
import fs, { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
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

type ListedEntry = { name: string; meta: string };

async function assertListing(ws: Workspace, path: string, expected: ListedEntry[]) {
	const note = await call(ws, "ls", { path });
	assert.equal(note, `${expected.length} entries in ${basename(path)}/`);
	const windows = ws.windows.filter((win) => win.app === "files");
	assert.equal(windows.length, 1);
	const win = windows[0];
	assert.ok(win);
	assert.deepEqual(win.state.entries, expected);
	assert.deepEqual(
		win.lines.map((line) => line.trim().replace(/\s+/g, " ")),
		expected.map((entry) => `${entry.name} ${entry.meta}`.trim()),
	);
	return { id: win.id, entries: win.state.entries, lines: [...win.lines] };
}

async function assertFreshAndRefreshedListing(ws: Workspace, path: string, expected: ListedEntry[]) {
	const fresh = await assertListing(ws, path, expected);
	const refreshed = await assertListing(ws, path, expected);
	assert.equal(refreshed.id, fresh.id);
	assert.deepEqual(refreshed.entries, fresh.entries);
	assert.deepEqual(refreshed.lines, fresh.lines);
}

function metadataError(code: string) {
	return Object.assign(new Error(`injected ${code}`), { code });
}

describe("directory listing metadata failures", () => {
	test("ls keeps a dangling link with unknown size on fresh and refreshed listings", async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "files-ls-dangling-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		mkdirSync(join(dir, "folder"));
		writeFileSync(join(dir, "notes.md"), "note\n");
		symlinkSync("missing-target", join(dir, "broken-link"));
		const ws = await fixture();
		await assertFreshAndRefreshedListing(ws, dir, [
			{ name: "folder/", meta: "" },
			{ name: "broken-link", meta: "?" },
			{ name: "notes.md", meta: "5 B" },
		]);
	});

	test("ls keeps an ELOOP link with unknown size on fresh and refreshed listings", async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "files-ls-eloop-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		writeFileSync(join(dir, "notes.md"), "note\n");
		symlinkSync("loop", join(dir, "loop"));
		const ws = await fixture();
		await assertFreshAndRefreshedListing(ws, dir, [
			{ name: "loop", meta: "?" },
			{ name: "notes.md", meta: "5 B" },
		]);
	});

	test("ls keeps a non-link entry when statSync fails and restores the fault boundary", async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "files-ls-stat-failure-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		mkdirSync(join(dir, "folder"));
		writeFileSync(join(dir, "alpha.md"), "a\n");
		const notes = join(dir, "notes.md");
		writeFileSync(notes, "note\n");
		const ws = await fixture();
		const originalStatSync = fs.statSync;
		const statFault = t.mock.method(fs, "statSync", ((path: fs.PathLike) => {
			if (String(path) === notes) throw metadataError("EACCES");
			return originalStatSync(path);
		}) as typeof fs.statSync);
		syncBuiltinESMExports();
		try {
			await assertFreshAndRefreshedListing(ws, dir, [
				{ name: "folder/", meta: "" },
				{ name: "alpha.md", meta: "2 B" },
				{ name: "notes.md", meta: "?" },
			]);
		} finally {
			statFault.mock.restore();
			syncBuiltinESMExports();
		}
	});

	test("ls keeps an entry when both metadata reads fail and restores both fault boundaries", async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "files-ls-both-fail-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		mkdirSync(join(dir, "folder"));
		writeFileSync(join(dir, "alpha.md"), "a\n");
		const notes = join(dir, "notes.md");
		writeFileSync(notes, "note\n");
		const ws = await fixture();
		const originalStatSync = fs.statSync;
		const originalLstatSync = fs.lstatSync;
		const statFault = t.mock.method(fs, "statSync", ((path: fs.PathLike) => {
			if (String(path) === notes) throw metadataError("EACCES");
			return originalStatSync(path);
		}) as typeof fs.statSync);
		const lstatFault = t.mock.method(fs, "lstatSync", ((path: fs.PathLike) => {
			if (String(path) === notes) throw metadataError("EACCES");
			return originalLstatSync(path);
		}) as typeof fs.lstatSync);
		syncBuiltinESMExports();
		try {
			await assertFreshAndRefreshedListing(ws, dir, [
				{ name: "folder/", meta: "" },
				{ name: "alpha.md", meta: "2 B" },
				{ name: "notes.md", meta: "?" },
			]);
		} finally {
			lstatFault.mock.restore();
			statFault.mock.restore();
			syncBuiltinESMExports();
		}
	});

	test("ls omits an entry that vanishes between readdirSync and metadata inspection", async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "files-ls-vanished-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		mkdirSync(join(dir, "folder"));
		writeFileSync(join(dir, "alpha.md"), "a\n");
		const gone = join(dir, "vanished.md");
		writeFileSync(gone, "bye\n");
		const ws = await fixture();
		const originalStatSync = fs.statSync;
		const originalLstatSync = fs.lstatSync;
		const statFault = t.mock.method(fs, "statSync", ((path: fs.PathLike) => {
			if (String(path) === gone) throw metadataError("ENOENT");
			return originalStatSync(path);
		}) as typeof fs.statSync);
		const lstatFault = t.mock.method(fs, "lstatSync", ((path: fs.PathLike) => {
			if (String(path) === gone) throw metadataError("ENOENT");
			return originalLstatSync(path);
		}) as typeof fs.lstatSync);
		syncBuiltinESMExports();
		try {
			await assertFreshAndRefreshedListing(ws, dir, [
				{ name: "folder/", meta: "" },
				{ name: "alpha.md", meta: "2 B" },
			]);
		} finally {
			lstatFault.mock.restore();
			statFault.mock.restore();
			syncBuiltinESMExports();
		}
	});

	test("ls preserves valid file and directory link presentation", async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "files-ls-valid-links-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		mkdirSync(join(dir, "folder"));
		writeFileSync(join(dir, "notes.md"), "note\n");
		symlinkSync("folder", join(dir, "directory-link"));
		symlinkSync("notes.md", join(dir, "file-link"));
		const ws = await fixture();
		await assertListing(ws, dir, [
			{ name: "directory-link/", meta: "" },
			{ name: "folder/", meta: "" },
			{ name: "file-link", meta: "5 B" },
			{ name: "notes.md", meta: "5 B" },
		]);
	});

	test("glob and grep do not follow valid or dangling links", async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "files-search-links-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		mkdirSync(join(dir, "real"));
		const needle = join(dir, "real", "needle.txt");
		writeFileSync(needle, "needle\n");
		symlinkSync("real", join(dir, "directory-link"));
		symlinkSync("real/needle.txt", join(dir, "file-link.txt"));
		symlinkSync("missing.txt", join(dir, "dangling-link.txt"));
		const ws = await fixture();
		const rel = relative(project, needle);

		assert.match(await call(ws, "glob", { pattern: "**/*.txt", path: dir }), /^1 file\(s\)/);
		assert.deepEqual(ws.windows.at(-1)?.state.entries, [{ name: rel, text: "" }]);
		assert.match(await call(ws, "grep", { pattern: "needle", path: dir }), /^1 match\(es\) in 1 of 1 file\(s\)/);
		assert.deepEqual(ws.windows.at(-1)?.state.entries, [{ name: rel, line: 1, text: "needle" }]);
		assert.doesNotMatch(shown(ws), /directory-link|file-link|dangling-link/);
	});
});
