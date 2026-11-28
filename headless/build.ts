/**
 * Builds the package into `dist/`:
 *
 * - `cli.js` (the `bottega` command) and `index.js` (`src/index.ts`), bundled
 *   by esbuild from the workspace's sources, each module once: what both use
 *   is a shared chunk, so a process that loads both has one core and one app
 *   registry;
 * - what the sources import from npm stays an import, and must be one of this
 *   package's dependencies, or the build fails;
 * - `apps/`, the app manifests bottega ships, which the standard set finds
 *   beside the bundle instead of in the source tree;
 * - `index.d.ts`, compiled from `src/index.ts` alone: it must name nothing
 *   but Node's types, or the build fails.
 *
 * And the repository's LICENSE and NOTICE beside `package.json`, for npm.
 *
 *     node build.ts
 */

import { execFileSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, type Plugin } from "esbuild";

const here = import.meta.dirname;
const root = join(here, "..");
const dist = join(here, "dist");
const manifest = JSON.parse(readFileSync(join(here, "package.json"), "utf8")) as {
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
		// In the source tree the manifests are the standard set's siblings; in the package, they are beside the bundle.
		on.onLoad({ filter: /[\\/]apps[\\/]standard[\\/]index\.ts$/ }, ({ path }) => {
			const source = readFileSync(path, "utf8");
			const sibling = 'new URL("../", import.meta.url)';
			if (!source.includes(sibling)) throw new Error(`${path} no longer finds the shipped manifests as ${sibling}`);
			return { contents: source.replace(sibling, 'new URL("./apps/", import.meta.url)'), loader: "ts" };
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

for (const name of readdirSync(join(root, "apps")).sort()) {
	const app = join(root, "apps", name, "agent-app.json");
	if (!existsSync(app)) continue;
	mkdirSync(join(dist, "apps", name), { recursive: true });
	copyFileSync(app, join(dist, "apps", name, "agent-app.json"));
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
