import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { applyAction, bootstrapWorkspace, personActs, recordStep } from "@bottega/core/actions.ts";
import { childEnv } from "@bottega/core/exec.ts";
import { envStore } from "@bottega/core/store.ts";
import type { WorkspaceConfig } from "@bottega/core/workspace.ts";
import {
	add,
	appsDir,
	check,
	installed,
	loadPackage,
	type Plan,
	parseSource,
	readManifest,
	registerPackages,
	remove,
	stage,
	update,
} from "./index.ts";

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function scratch(): string {
	const root = mkdtempSync(join(tmpdir(), "bottega-install-"));
	roots.push(root);
	return root;
}

function git(cwd: string, ...args: string[]): string {
	const result = spawnSync(
		"git",
		["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
		{
			cwd,
			encoding: "utf8",
			env: childEnv(),
		},
	);
	assert.equal(result.status, 0, result.stderr);
	return result.stdout.trim();
}

const TODO = {
	name: "todo",
	version: "1.0.0",
	summary: "a list in a file",
	cli: { command: "cat" },
	verbs: [{ name: "show", description: "The list.", argv: ["todo.txt"], window: "todo" }],
};

/** A repository holding two packages, the way one author would publish several. */
function repository(root: string): string {
	const repo = join(root, "repo");
	mkdirSync(join(repo, "apps/todo"), { recursive: true });
	writeFileSync(join(repo, "apps/todo/agent-app.json"), JSON.stringify(TODO));
	cpSync(new URL("../../examples/handoff", import.meta.url), join(repo, "apps/handoff"), { recursive: true });
	git(repo, "init", "--quiet", "-b", "main");
	git(repo, "add", ".");
	git(repo, "commit", "--quiet", "-m", "first");
	git(repo, "tag", "v1");
	return repo;
}

describe("a source", () => {
	test("is a path when it exists, and otherwise a repository or a URL", () => {
		const root = scratch();
		writeFileSync(join(root, "git.json"), "{}");
		assert.deepEqual(parseSource("git.json", root), { kind: "path", path: join(root, "git.json") });
		assert.deepEqual(parseSource("acme/apps/linear@v2", root), {
			kind: "git",
			url: "https://github.com/acme/apps.git",
			dir: "linear",
			ref: "v2",
		});
		assert.deepEqual(parseSource("github:acme/todo", root), {
			kind: "git",
			url: "https://github.com/acme/todo.git",
			dir: "",
			ref: "",
		});
		// Out of the address bar: the folder on GitHub, or the manifest in it.
		for (const pasted of [
			"https://github.com/acme/apps/tree/v2/tools/linear",
			"https://github.com/acme/apps/tree/v2/tools/linear/",
			"https://github.com/acme/apps/blob/v2/tools/linear/agent-app.json",
		])
			assert.deepEqual(parseSource(pasted, root), {
				kind: "git",
				url: "https://github.com/acme/apps.git",
				dir: "tools/linear",
				ref: "v2",
			});
		assert.deepEqual(parseSource("https://github.com/acme/todo", root), {
			kind: "git",
			url: "https://github.com/acme/todo.git",
			dir: "",
			ref: "",
		});
		assert.deepEqual(parseSource("https://git.acme.dev/x/apps.git//tools/todo#main", root), {
			kind: "git",
			url: "https://git.acme.dev/x/apps.git",
			dir: "tools/todo",
			ref: "main",
		});
		assert.deepEqual(parseSource("https://acme.dev/.well-known/bottega/agent-app.json", root), {
			kind: "url",
			url: "https://acme.dev/.well-known/bottega/agent-app.json",
		});
		assert.throws(() => parseSource("todo", root), /not a path that exists, owner\/repo, or a URL/);
	});
});

describe("installing", () => {
	test("a lone manifest becomes a package, and the person is asked with what it can reach", async () => {
		const root = scratch();
		const home = join(root, "home");
		writeFileSync(join(root, "todo.json"), JSON.stringify(TODO));
		let asked: Plan | undefined;
		const entry = await add(join(root, "todo.json"), {
			home,
			confirm: (plan) => {
				asked = plan;
				return true;
			},
		});
		assert.ok(entry);
		assert.equal(entry.dir, join(home, "apps", "todo"));
		assert.equal(asked?.runsCode, false);
		assert.match(asked?.reach[0] ?? "", /runs `cat` on this machine/);
		assert.deepEqual(
			installed(home).map((each) => [each.name, each.receipt.version]),
			[["todo", "1.0.0"]],
		);
		const app = await loadPackage(entry.dir);
		assert.equal(app.installable, true);
	});

	test("refused, nothing is put in place", async () => {
		const root = scratch();
		const home = join(root, "home");
		writeFileSync(join(root, "todo.json"), JSON.stringify(TODO));
		assert.equal(await add(join(root, "todo.json"), { home, confirm: () => false }), undefined);
		assert.deepEqual(installed(home), []);
		// Looking is the same fetch with nothing after it.
		const staged = await stage(join(root, "todo.json"), { home });
		assert.equal(staged.manifest.name, "todo");
		staged.discard();
		assert.deepEqual(installed(home), []);
	});

	test("a manifest that is two kinds, or names itself badly, is refused before anything is asked", async () => {
		const root = scratch();
		writeFileSync(join(root, "both.json"), JSON.stringify({ ...TODO, module: { main: "index.ts" } }));
		await assert.rejects(add(join(root, "both.json"), { home: join(root, "home") }), /exactly one of/);
		writeFileSync(join(root, "bad.json"), JSON.stringify({ ...TODO, name: "../evil" }));
		await assert.rejects(add(join(root, "bad.json"), { home: join(root, "home") }), /lower-case letters/);
	});

	test("the same package under two names is two apps: two accounts of one service", async () => {
		const root = scratch();
		const home = join(root, "home");
		writeFileSync(join(root, "todo.json"), JSON.stringify(TODO));
		await add(join(root, "todo.json"), { home });
		await add(join(root, "todo.json"), { home, as: "todo-work" });
		assert.deepEqual(
			installed(home).map((each) => each.name),
			["todo", "todo-work"],
		);
		assert.equal((await loadPackage(join(home, "apps", "todo-work"))).name, "todo-work");
	});

	test("from a directory of a repository, at a tag: the commit is what is remembered, and update follows it", async () => {
		const root = scratch();
		const home = join(root, "home");
		const repo = repository(root);
		const entry = await add(`file://${repo}//apps/todo#v1`, { home });
		assert.ok(entry);
		assert.equal(entry.receipt.commit, git(repo, "rev-parse", "HEAD"));
		assert.equal(existsSync(join(entry.dir, ".git")), false);

		// Nothing moved: nothing is replaced. The tag is pinned, so a new commit on main is not an update either.
		assert.deepEqual(await update("todo", { home }), [{ name: "todo", from: "1.0.0", to: "1.0.0", changed: false }]);

		const tracking = await add(`file://${repo}//apps/todo`, { home });
		writeFileSync(join(repo, "apps/todo/agent-app.json"), JSON.stringify({ ...TODO, version: "1.1.0" }));
		git(repo, "commit", "--quiet", "-am", "second");
		assert.deepEqual(await update(undefined, { home }), [{ name: "todo", from: "1.0.0", to: "1.1.0", changed: true }]);
		assert.notEqual(installed(home)[0]?.receipt.commit, tracking?.receipt.commit);

		assert.equal(remove("todo", home), join(home, "apps", "todo"));
		assert.deepEqual(installed(home), []);
	});
});

describe("fetching under a git hook", () => {
	test("a GIT_DIR in the environment is not the repository a fetch touches", async () => {
		const root = scratch();
		const decoy = join(root, "decoy");
		mkdirSync(decoy);
		git(decoy, "init", "--quiet");
		const repo = repository(root);
		// What a pre-push hook exports while it runs the tests.
		const before = process.env.GIT_DIR;
		process.env.GIT_DIR = join(decoy, ".git");
		try {
			assert.ok(await add(`file://${repo}//apps/todo#v1`, { home: join(root, "home") }));
		} finally {
			if (before === undefined) delete process.env.GIT_DIR;
			else process.env.GIT_DIR = before;
		}
		assert.equal(git(decoy, "config", "core.bare"), "false", "the hook's repository was re-initialised as bare");
	});
});

describe("a module from someone else", () => {
	test("is asked about as code, loads from outside the workspace, and two sessions share what it keeps", async () => {
		const root = scratch();
		const home = join(root, "home");
		const repo = repository(root);
		let asked: Plan | undefined;
		await add(`file://${repo}//apps/handoff`, {
			home,
			confirm: (plan) => {
				asked = plan;
				return true;
			},
		});
		assert.equal(asked?.runsCode, true);
		// The installed copy is nowhere near this repository's node_modules: `@bottega/core/app.ts` is the host's.
		assert.ok(!join(home, "apps").startsWith(process.cwd()));
		assert.deepEqual(await registerPackages(appsDir(home)), [{ name: "handoff" }]);

		const workdir = join(root, "project");
		mkdirSync(workdir);
		const config: WorkspaceConfig = { provider: "faux", model: "faux", workdir, apps: ["handoff"], order: "stable" };
		const store = { ...envStore(join(root, "store")), shared: join(root, "shared") };
		const one = await bootstrapWorkspace("one", config, { store, cwd: workdir });
		const two = await bootstrapWorkspace("two", config, { store, cwd: workdir });
		const windowOf = (ws: typeof one) => ws.windows.find((win) => win.app === "handoff");

		const applied = await applyAction(one, {
			type: "toolCall",
			id: "t1",
			name: "app",
			arguments: { app: "handoff", input: "leave the migration is half written: see db/0007.sql" },
		});
		assert.equal(applied.note, "h1 left");
		assert.match(windowOf(one)?.lines[0] ?? "", /^h1 {2}the migration is half written/);

		// The other session was told nothing. Its next step looks, and sees.
		assert.match(windowOf(two)?.lines[0] ?? "", /nothing left for you/);
		await recordStep(two, 1, "", [{ name: "wait", note: "" }]);
		assert.match(windowOf(two)?.lines[0] ?? "", /^h1 .* — agent@one$/);

		await applyAction(two, {
			type: "toolCall",
			id: "t2",
			name: "app",
			arguments: { app: "handoff", input: "take h1" },
		});
		await recordStep(one, 1, "", [{ name: "wait", note: "" }]);
		assert.match(windowOf(one)?.lines[0] ?? "", /nothing left for you/);
		// The person's door is the agent's: the same line, recorded as theirs, and the other session sees who.
		await personActs(one, {
			type: "toolCall",
			id: "u1",
			name: "app",
			arguments: { app: "handoff", input: "leave bump the changelog before you stop" },
		});
		await recordStep(two, 2, "", [{ name: "wait", note: "" }]);
		assert.match(windowOf(two)?.lines[0] ?? "", /^h2 {2}bump the changelog .* — the person$/);
		// Another runtime on this machine — its own sessions, its own store — naming the same shared place.
		const other = await bootstrapWorkspace("three", config, {
			store: { ...envStore(join(root, "other-runtime")), shared: store.shared },
			cwd: workdir,
		});
		assert.match(windowOf(other)?.lines[0] ?? "", /^h2 {2}bump the changelog/);
		// What it keeps is in the store, by project — not beside its code, which an update replaces.
		assert.ok(existsSync(join(store.shared, "projects")));
		assert.equal(existsSync(join(home, "apps", "handoff", "handoff.json")), false);
	});

	test("that is not the app its manifest names does not replace one that works", async () => {
		const root = scratch();
		const home = join(root, "home");
		const pkg = join(root, "pkg");
		cpSync(new URL("../../examples/handoff", import.meta.url), pkg, { recursive: true });
		await add(pkg, { home });
		writeFileSync(join(pkg, "index.ts"), "export default { name: 'other' };\n");
		await assert.rejects(add(pkg, { home }), /is not an app/);
		assert.equal(installed(home)[0]?.name, "handoff");
		assert.match(readFileSync(join(home, "apps/handoff/index.ts"), "utf8"), /const handoff/);
	});
});

describe("the packages that ship", () => {
	test("are each a valid manifest that names the schema, under the name its directory has", () => {
		const apps = new URL("../../apps/", import.meta.url);
		const shipped = readdirSync(apps).filter((dir) => existsSync(new URL(`${dir}/agent-app.json`, apps)));
		assert.deepEqual(shipped, ["calendar", "git", "github", "gmail", "jira", "linear", "notion"]);
		const schema = JSON.parse(readFileSync(new URL("../../spec/agent-app-1.schema.json", import.meta.url), "utf8"));
		for (const dir of shipped) {
			const manifest = readManifest(new URL(`${dir}/`, apps).pathname) as unknown as Record<string, unknown>;
			assert.equal(manifest.name, dir);
			// By path: the schema has no address of its own yet.
			assert.equal(manifest.$schema, "../../spec/agent-app-1.schema.json");
			// Nothing the schema does not know: a typo in a field is silence otherwise.
			assert.deepEqual(
				Object.keys(manifest).filter((key) => !(key in schema.properties)),
				[],
				dir,
			);
		}
	});
});

describe("for the one writing a package", () => {
	test("check reads it the way add will: what it reaches, the catalog an agent sees, what is missing", async () => {
		const { lines, warnings } = await check(new URL("../../examples/handoff", import.meta.url).pathname);
		assert.equal(lines[0], "handoff 0.1.0 — a module");
		assert.ok(lines.some((line) => line.startsWith("  leave <text> — ")));
		assert.deepEqual(warnings, []);
	});
});
