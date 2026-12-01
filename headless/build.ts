/**
 * Builds the package into `dist/`:
 *
 * - `cli.js` (the `bottega` command) and `index.js` (`src/index.ts`), bundled
 *   by esbuild from the workspace's sources, each module once: what both use
 *   is a shared chunk, so a process that loads both has one core and one app
 *   registry;
 * - what the sources import from npm stays an import, and must be one of this
 *   package's dependencies, or the build fails;
 * - `bottega.cjs`, the command line again as one CommonJS file with npm's
 *   packages in it, for a host that carries bottega in its own executable;
 * - `index.d.ts`, compiled from `src/index.ts` alone: it must name nothing
 *   but Node's types, or the build fails.
 *
 * And the repository's LICENSE and NOTICE beside `package.json`, for npm.
 *
 *     node build.ts
 */

import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, type Plugin } from "esbuild";

const here = import.meta.dirname;
const root = join(here, "..");
const dist = join(here, "dist");
const manifest = JSON.parse(readFileSync(join(here, "package.json"), "utf8")) as {
	version: string;
	dependencies: Record<string, string>;
};

/** Only bottega's own sources are bundled; a package from npm stays an import, and is noted. */
const imported = new Set<string>();
const sources: Plugin = {
	name: "bottega-sources",
	setup(on) {
		on.onResolve({ filter: /^[^./]/ }, ({ path }) => {
			if (path.startsWith("@bottega/") || path.startsWith("bottega/")) return undefined;
			if (isBuiltin(path)) return { external: true };
			imported.add(
				path
					.split("/")
					.slice(0, path.startsWith("@") ? 2 : 1)
					.join("/"),
			);
			return { external: true };
		});
	},
};

rmSync(dist, { recursive: true, force: true });
await build({
	entryPoints: { cli: join(root, "bottega/src/cli.ts"), index: join(here, "src/index.ts") },
	outdir: dist,
	bundle: true,
	splitting: true,
	// Beside the entries, not under them: the sources find files from where their module is (`import.meta.url`).
	chunkNames: "[name]-[hash]",
	format: "esm",
	platform: "node",
	target: "node24",
	plugins: [sources],
	logLevel: "warning",
});
chmodSync(join(dist, "cli.js"), 0o755);

const undeclared = [...imported].filter((name) => !(name in manifest.dependencies));
if (undeclared.length > 0) throw new Error(`imported but not a dependency: ${undeclared.join(", ")}`);

// The command line again, alone: one CommonJS file with everything in it, npm's packages too, for a
// host that carries bottega inside a single executable and runs it with its own Node. It runs
// from anywhere; checked here from an empty directory.
const single = join(dist, "bottega.cjs");
await build({
	entryPoints: [join(root, "bottega/src/cli.ts")],
	outfile: single,
	bundle: true,
	format: "cjs",
	platform: "node",
	target: "node24",
	logLevel: "warning",
	logOverride: { "empty-import-meta": "silent" },
});
const away = mkdtempSync(join(tmpdir(), "bottega-single-"));
try {
	const said = execFileSync(process.execPath, [single, "--version"], { cwd: away, encoding: "utf8" }).trim();
	if (said !== manifest.version)
		throw new Error(`bottega.cjs --version said ${JSON.stringify(said)}, not ${manifest.version}`);
} finally {
	rmSync(away, { recursive: true, force: true });
}

// tsc writes a declaration for every file `src/index.ts` reaches; only its own is kept.
const out = mkdtempSync(join(tmpdir(), "bottega-types-"));
try {
	execFileSync(
		join(here, "node_modules/.bin/tsc"),
		[
			"-p",
			join(here, "tsconfig.json"),
			"--noEmit",
			"false",
			"--declaration",
			"--emitDeclarationOnly",
			"--rootDir",
			root,
			"--outDir",
			out,
		],
		{ stdio: "inherit" },
	);
	const types = readFileSync(join(out, "headless/src/index.d.ts"), "utf8");
	const foreign = [...types.matchAll(/from\s+["']([^"']+)["']/g)]
		.map((match) => match[1])
		.filter((from) => !from?.startsWith("node:"));
	if (foreign.length > 0) throw new Error(`index.d.ts names ${foreign.join(", ")}: write its signatures out`);
	writeFileSync(join(dist, "index.d.ts"), types);
} finally {
	rmSync(out, { recursive: true, force: true });
}

for (const file of ["LICENSE", "NOTICE"]) copyFileSync(join(root, file), join(here, file));
