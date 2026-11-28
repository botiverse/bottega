/**
 * Moves every package to one new version, for a `chore: release vX.Y.Z` pull
 * request: `node scripts/release.mts 0.3.0`.
 *
 * The packages version together, so each tracked package.json at the current
 * version (the root's) moves, as do the two places that state it in code, and
 * the changelog's "Unreleased" section becomes the release's. A package.json
 * at another version (a fixture's) is left alone. It changes files only;
 * committing, the pull request and the release itself are the maintainer's
 * (CONTRIBUTING.md, "Releasing").
 */

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const next = process.argv[2] ?? "";
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(next)) {
	console.error("usage: node scripts/release.mts X.Y.Z");
	process.exit(1);
}

const read = (file: string): string => readFileSync(file, "utf8");
const current = (JSON.parse(read("package.json")) as { version: string }).version;
if (current === next) {
	console.error(`already at ${next}`);
	process.exit(1);
}

const tracked = execFileSync("git", ["ls-files", "*package.json"], { encoding: "utf8" }).split("\n").filter(Boolean);
const changed: string[] = [];
for (const file of tracked) {
	const text = read(file);
	const field = `"version": "${current}"`;
	if (!text.includes(field)) continue;
	writeFileSync(file, text.replace(field, `"version": "${next}"`));
	changed.push(file);
}

/** Where code states the version: the desktop app's manifest and the MCP client's name. */
const stated: [file: string, before: string, after: string][] = [
	["bottega/desktop/build/make-app.sh", `"version": "${current}"`, `"version": "${next}"`],
	["framework/mcp/index.ts", `name: "bottega", version: "${current}"`, `name: "bottega", version: "${next}"`],
];
for (const [file, before, after] of stated) {
	const text = read(file);
	if (!text.includes(before)) {
		console.error(`${file} does not state ${current}`);
		process.exit(1);
	}
	writeFileSync(file, text.replace(before, after));
	changed.push(file);
}

const log = read("CHANGELOG.md");
const today = new Date().toISOString().slice(0, 10);
if (!log.includes("\n## Unreleased\n")) {
	console.error("CHANGELOG.md has no Unreleased section");
	process.exit(1);
}
writeFileSync("CHANGELOG.md", log.replace("\n## Unreleased\n", `\n## Unreleased\n\n## ${next} — ${today}\n`));
changed.push("CHANGELOG.md");

console.log(`${current} → ${next}: ${changed.length} files`);
