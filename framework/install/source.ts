/** Where a package comes from, and fetching it.
 *
 * Publishing is `git push`: a repository with `agent-app.json` at its root — or in
 * a directory of it, so one repository can hold many — is a package, a tag is
 * a release, and nothing is uploaded anywhere. What `add` takes:
 *
 *   ./my-app  ./git.json             a directory, or a lone manifest, on this machine
 *   owner/repo[/dir][@ref]           a GitHub repository; also `github:owner/repo…`
 *   https://host/repo.git[//dir][#ref]   any git remote; also `git@…`, `ssh://…`, `file://…`
 *   https://github.com/owner/repo/tree/ref/dir   the address of a folder, as a browser shows it
 *   https://host/path/agent-app.json       a lone manifest over HTTPS — a service can publish its own
 *
 * A fetch lands in a staging directory and says exactly what it got — the
 * commit, not the branch — so what is installed can be named again.
 */

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { childEnv } from "@bottega/core/exec.ts";
import { checkManifest, InstallError, MANIFEST } from "./manifest.ts";

export type Source =
	| { kind: "path"; path: string }
	| { kind: "git"; url: string; dir: string; ref: string }
	| { kind: "url"; url: string };

/** What was fetched, exactly: enough to fetch the same thing again, and to tell when there is something newer. */
export interface Origin {
	/** The source as the person gave it; a path made absolute. */
	source: string;
	/** For a git source, the commit that was installed. */
	commit?: string;
}

const GITHUB = /^(?:github:)?([\w.-]+)\/([\w.-]+?)((?:\/[\w.-]+)*)(?:@([\w./-]+))?$/;

export function parseSource(text: string, cwd = process.cwd()): Source {
	const given = text.trim();
	if (!given)
		throw new InstallError("give a source: a path, owner/repo, a git URL, a manifest URL, or a name in the index");
	if (!given.startsWith("github:") && existsSync(resolve(cwd, given)))
		return { kind: "path", path: resolve(cwd, given) };
	const page = githubPage(given);
	if (page) return page;
	if (/^https?:\/\/[^#]+\.json$/.test(given)) return { kind: "url", url: given };
	if (/^(https?|ssh|git|file):\/\//.test(given) || /^[\w.-]+@[\w.-]+:/.test(given)) {
		const [rest = "", ref = ""] = given.split("#");
		const at = rest.indexOf("//", rest.indexOf("://") + 3);
		return { kind: "git", url: at < 0 ? rest : rest.slice(0, at), dir: at < 0 ? "" : rest.slice(at + 2), ref };
	}
	const hub = GITHUB.exec(given);
	if (hub) {
		const [, owner, repo, dir = "", ref = ""] = hub;
		return { kind: "git", url: `https://github.com/${owner}/${repo}.git`, dir: dir.replace(/^\//, ""), ref };
	}
	throw new InstallError(`'${given}' is not a path that exists, owner/repo, or a URL`);
}

/**
 * What a person copies out of the address bar, looking at a package on GitHub:
 * `/owner/repo`, `/owner/repo/tree/<ref>/<dir>`, or the manifest inside it,
 * `/owner/repo/blob/<ref>/<dir>/agent-app.json`, which means the folder.
 */
function githubPage(text: string): Source | undefined {
	if (!URL.canParse(text) || text.endsWith(".git")) return undefined;
	const url = new URL(text);
	const [owner, repo, view, ref = "", ...path] = url.pathname.split("/").filter(Boolean);
	if (url.hostname !== "github.com" || !owner || !repo) return undefined;
	if (view !== undefined && view !== "tree" && view !== "blob") return undefined;
	if (path.at(-1) === MANIFEST) path.pop();
	return { kind: "git", url: `https://github.com/${owner}/${repo}.git`, dir: path.join("/"), ref };
}

function git(args: string[], cwd?: string): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...childEnv(), GIT_TERMINAL_PROMPT: "0" } });
	if (result.error) throw new InstallError(`git is needed to fetch a repository: ${result.error.message}`);
	if (result.status !== 0)
		throw new InstallError(result.stderr.trim().split("\n").slice(-3).join("\n") || "git failed");
	return result.stdout.trim();
}

/** A scratch directory the caller removes. */
export function staging(): string {
	return mkdtempSync(join(tmpdir(), "bottega-app-"));
}

/** Fetch a source into `into`, which becomes the package directory. */
export async function fetchSource(source: Source, into: string): Promise<Pick<Origin, "commit">> {
	if (source.kind === "path") {
		if (statSync(source.path).isDirectory()) {
			// The package, not what its author's tools left in it.
			cpSync(source.path, into, {
				recursive: true,
				filter: (from) => !/(^|[/\\])(\.git|node_modules)$/.test(from),
			});
		} else {
			mkdirSync(into, { recursive: true });
			cpSync(source.path, join(into, MANIFEST));
		}
		return {};
	}
	if (source.kind === "url") {
		const response = await fetch(source.url, { redirect: "follow" });
		if (!response.ok) throw new InstallError(`${source.url}: ${response.status} ${response.statusText}`);
		const parsed: unknown = await response.json().catch(() => {
			throw new InstallError(`${source.url} did not answer with JSON`);
		});
		if ("module" in checkManifest(parsed, source.url))
			throw new InstallError(
				`${source.url} names a module, and a lone manifest carries no code: publish the package as a repository`,
			);
		mkdirSync(into, { recursive: true });
		writeFileSync(join(into, MANIFEST), `${JSON.stringify(parsed, null, "\t")}\n`);
		return {};
	}
	const clone = staging();
	try {
		// A branch or a tag clones shallow; a commit needs the history it is in.
		const shallow = spawnSync(
			"git",
			["clone", "--quiet", "--depth", "1", ...(source.ref ? ["--branch", source.ref] : []), source.url, clone],
			{ encoding: "utf8", env: { ...childEnv(), GIT_TERMINAL_PROMPT: "0" } },
		);
		if (shallow.status !== 0) {
			rmSync(clone, { recursive: true, force: true });
			git(["clone", "--quiet", source.url, clone]);
			if (source.ref) git(["checkout", "--quiet", source.ref], clone);
		}
		const commit = git(["rev-parse", "HEAD"], clone);
		const root = join(clone, source.dir);
		if (!existsSync(join(root, MANIFEST)))
			throw new InstallError(`${source.url} has no ${MANIFEST}${source.dir ? ` in ${source.dir}` : " at its root"}`);
		cpSync(root, into, { recursive: true, filter: (from) => !/(^|[/\\])\.git$/.test(from) });
		return { commit };
	} finally {
		rmSync(clone, { recursive: true, force: true });
	}
}
