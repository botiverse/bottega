/** install — apps as packages: fetched, kept on this machine, loaded, updated, removed.
 *
 * An operating system is mostly an agreement about what a program on disk
 * looks like and where it goes. This is that agreement for apps. A package is
 * a directory with `agent-app.json` (`manifest.ts`); it comes from a path, a git
 * repository or a URL (`source.ts`); it is kept under `~/.bottega/apps/<name>/`
 * with a note of exactly what was fetched; and every runtime on the machine —
 * bottega, the pi extension, whatever comes third — loads the same directory, so
 * an app is installed once for the person and not once per front end.
 *
 * Three rules hold the rest up:
 *
 * - **Code stays put and state goes elsewhere.** The package directory is
 *   replaced whole by `update`. What an app keeps is in the runtime's store
 *   (`ctx.dataDir`), its settings and secrets with every other app's.
 * - **An installed app never moves a cached prefix.** Whatever the package
 *   says, its verbs are reached through the text door and listed on the
 *   screen, so installing into a running session changes one window.
 * - **Nothing of a package runs until the person has seen what it is.**
 *   `add` fetches, reads the manifest, and asks — with what the app can reach
 *   — before anything is copied into place or imported.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type CliSpec, cliApp } from "@bottega/cli/index.ts";
import { type AppDef, registerApps, usageOf } from "@bottega/core/app.ts";
import { type McpSpec, mcpApp } from "@bottega/mcp/index.ts";
import {
	InstallError,
	KIND_LABEL,
	type Kind,
	kindOf,
	MANIFEST,
	type Manifest,
	type ModuleSpec,
	reachOf,
	readManifest,
	runsCode,
} from "./manifest.ts";
import { fetchSource, type Origin, parseSource, staging } from "./source.ts";

export {
	checkManifest,
	InstallError,
	KIND_LABEL,
	type Kind,
	kindOf,
	MANIFEST,
	type Manifest,
	reachOf,
	readManifest,
	runsCode,
} from "./manifest.ts";
export { type Origin, parseSource, type Source } from "./source.ts";

/** Where the machine's apps live, whichever runtime is asking: `$BOTTEGA_HOME`, or `~/.bottega`. */
export function bottegaHome(): string {
	return process.env.BOTTEGA_HOME || join(homedir(), ".bottega");
}

export function appsDir(home = bottegaHome()): string {
	return join(home, "apps");
}

/** Beside the manifest: what was fetched, and when. Written by `add`, never by a package. */
const RECEIPT = ".install.json";

export interface Receipt extends Origin {
	version: string;
	/** The name it was installed under, when not the package's own. */
	as?: string;
}

export interface Installed {
	name: string;
	dir: string;
	manifest: Manifest;
	receipt: Receipt;
}

/* ── what is installed ───────────────────────────────────────────────────── */

function receiptOf(dir: string): Receipt {
	try {
		return JSON.parse(readFileSync(join(dir, RECEIPT), "utf8")) as Receipt;
	} catch {
		return { source: dir, version: "" };
	}
}

/**
 * Every package directly under a directory, by name: a subdirectory with a
 * manifest, called what the manifest calls it. One that does not read is
 * reported and skipped; a subdirectory with no manifest is not a package and
 * is nobody's problem — the directory the shipped packages live in holds
 * other things too.
 */
export function packagesIn(root: string, problems?: string[]): Installed[] {
	if (!existsSync(root)) return [];
	const found: Installed[] = [];
	for (const entry of readdirSync(root).sort()) {
		const dir = join(root, entry);
		if (entry.startsWith(".") || !existsSync(join(dir, MANIFEST))) continue;
		try {
			const manifest = readManifest(dir);
			if (manifest.name !== entry) throw new InstallError(`${dir} holds an app named '${manifest.name}'`);
			found.push({ name: entry, dir, manifest, receipt: receiptOf(dir) });
		} catch (error) {
			problems?.push(error instanceof Error ? error.message : String(error));
		}
	}
	return found;
}

/** The packages installed on this machine. */
export function installed(home = bottegaHome(), problems?: string[]): Installed[] {
	return packagesIn(appsDir(home), problems);
}

/* ── loading ─────────────────────────────────────────────────────────────── */

let hooked = false;

/**
 * A module app is written like one that ships: it imports the contract as
 * `@bottega/core/app.ts`, and a library as `@bottega/tracker/index.ts`. Out in
 * `~/.bottega/apps` those names resolve to nothing, so they are resolved from
 * here — the host's own copy, which is also the only copy that may be used:
 * two cores would be two registries. It is what `vscode` is to an extension.
 */
function hostContract(): void {
	if (hooked) return;
	hooked = true;
	const host = import.meta.url;
	registerHooks({
		resolve: (specifier, context, next) =>
			next(specifier, specifier.startsWith("@bottega/") ? { ...context, parentURL: host } : context),
	});
}

function isAppDef(value: unknown): value is AppDef {
	const def = value as Partial<AppDef>;
	return (
		typeof def === "object" &&
		def !== null &&
		typeof def.name === "string" &&
		typeof def.summary === "string" &&
		Array.isArray(def.verbs) &&
		def.verbs.every((verb) => typeof verb?.name === "string" && typeof verb.run === "function")
	);
}

/** The app a CLI or MCP manifest is: the manifest itself, with no package around it, as bottega ships them. */
export function manifestApp(manifest: Manifest): AppDef {
	const kind = kindOf(manifest);
	if (kind === "module") throw new InstallError(`${manifest.name}: a module app is loaded from its package`);
	const def = (
		kind === "cli"
			? cliApp({ ...(manifest as CliSpec), standard: false })
			: mcpApp({ ...(manifest as McpSpec), standard: false })
	) as AppDef;
	return { ...def, label: def.label ?? manifest.label, about: def.about ?? manifest.about, installable: true };
}

/**
 * The app a package directory holds. A CLI or MCP manifest is
 * the app; a module is imported, and must be the app its manifest names.
 */
export async function loadPackage(dir: string, manifest: Manifest = readManifest(dir)): Promise<AppDef> {
	if (kindOf(manifest) !== "module") return manifestApp(manifest);
	hostContract();
	const main = join(dir, (manifest as ModuleSpec).module.main);
	if (!existsSync(main))
		throw new InstallError(
			`${manifest.name}: ${MANIFEST} names ${(manifest as ModuleSpec).module.main}, which is not in the package`,
		);
	const loaded = (await import(pathToFileURL(main).href)) as { default?: unknown };
	if (!isAppDef(loaded.default))
		throw new InstallError(
			`${manifest.name}: the default export of ${(manifest as ModuleSpec).module.main} is not an app (see AppDef in @bottega/core/app.ts)`,
		);
	if (loaded.default.name !== manifest.name)
		throw new InstallError(
			`${manifest.name}: the module calls itself '${loaded.default.name}'; ${MANIFEST} and the code must agree`,
		);
	const def = loaded.default;
	return { ...def, label: def.label ?? manifest.label, about: def.about ?? manifest.about, installable: true };
}

/** Register every package under a directory. One that fails to load is reported, and the rest still load. */
export async function registerPackages(root: string): Promise<{ name: string; error?: string }[]> {
	const problems: string[] = [];
	const report: { name: string; error?: string }[] = [];
	for (const entry of packagesIn(root, problems)) {
		try {
			registerApps(await loadPackage(entry.dir, entry.manifest));
			report.push({ name: entry.name });
		} catch (error) {
			report.push({ name: entry.name, error: error instanceof Error ? error.message : String(error) });
		}
	}
	for (const problem of problems) report.push({ name: "?", error: problem });
	return report;
}

/* ── add, update, remove ─────────────────────────────────────────────────── */

/** A package fetched and read, not yet in place: what `add` puts to the person, and what `info` shows. */
export interface Plan {
	manifest: Manifest;
	kind: Kind;
	origin: Origin;
	/** What the app will be able to reach, in lines a person reads. */
	reach: string[];
	/** Whether this means trusting code that runs here. */
	runsCode: boolean;
	/** The version already installed under this name, when there is one. */
	replaces?: string;
}

/** A plan with the fetched package behind it: `install` puts it in place, `discard` forgets it. */
export interface Staged extends Plan {
	install(): Promise<Installed>;
	discard(): void;
}

export interface AddOptions {
	home?: string;
	cwd?: string;
	/** Install under another name — a second account of the same service. A CLI or MCP app only. */
	as?: string;
	/** Asked once, after the fetch and before anything is put in place. Absent, yes. */
	confirm?(plan: Plan): boolean | Promise<boolean>;
}

function versionOf(manifest: Manifest, commit?: string): string {
	return manifest.version ?? (commit ? commit.slice(0, 7) : "0.0.0");
}

/** Fetch a source and read it. Nothing is in place, and nothing of the package has run. */
export async function stage(sourceText: string, options: AddOptions = {}): Promise<Staged> {
	const home = options.home ?? bottegaHome();
	const source = parseSource(sourceText, options.cwd);
	const scratch = staging();
	const staged = join(scratch, "package");
	const discard = () => rmSync(scratch, { recursive: true, force: true });
	try {
		const { commit } = await fetchSource(source, staged);
		let manifest = readManifest(staged);
		if (options.as && options.as !== manifest.name) {
			if (kindOf(manifest) === "module")
				throw new InstallError("a module names itself in its code; only a CLI or MCP app installs under another name");
			writeFileSync(join(staged, MANIFEST), `${JSON.stringify({ ...manifest, name: options.as }, null, "\t")}\n`);
			manifest = readManifest(staged);
		}
		const target = join(appsDir(home), manifest.name);
		const receipt: Receipt = {
			source: source.kind === "path" ? source.path : sourceText.trim(),
			...(commit ? { commit } : {}),
			version: versionOf(manifest, commit),
			...(options.as ? { as: options.as } : {}),
		};
		return {
			manifest,
			kind: kindOf(manifest),
			origin: receipt,
			reach: reachOf(manifest),
			runsCode: runsCode(manifest),
			...(existsSync(target) ? { replaces: receiptOf(target).version || "?" } : {}),
			discard,
			async install() {
				try {
					writeFileSync(join(staged, RECEIPT), `${JSON.stringify(receipt, null, "\t")}\n`);
					// It must load before it replaces one that does.
					await loadPackage(staged, manifest);
					mkdirSync(appsDir(home), { recursive: true });
					rmSync(target, { recursive: true, force: true });
					renameSync(staged, target);
					return { name: manifest.name, dir: target, manifest, receipt };
				} finally {
					discard();
				}
			},
		};
	} catch (error) {
		discard();
		throw error;
	}
}

/** Install a package from a source, replacing one of the same name. Refused by `confirm`, nothing happens and nothing is returned. */
export async function add(sourceText: string, options: AddOptions = {}): Promise<Installed | undefined> {
	const staged = await stage(sourceText, options);
	if (options.confirm && !(await options.confirm(staged))) {
		staged.discard();
		return undefined;
	}
	return staged.install();
}

export function remove(name: string, home = bottegaHome()): string {
	const entry = installed(home).find((candidate) => candidate.name === name);
	if (!entry) throw new InstallError(`no installed app named '${name}'`);
	rmSync(entry.dir, { recursive: true, force: true });
	return entry.dir;
}

export interface Updated {
	name: string;
	from: string;
	to: string;
	changed: boolean;
}

/**
 * Fetch each package's source again and keep what came when it is another
 * commit — or, for a source with no commits, another manifest. Never on its
 * own: what runs on this machine changes when the person says so.
 */
export async function update(name: string | undefined, options: AddOptions = {}): Promise<Updated[]> {
	const home = options.home ?? bottegaHome();
	const all = installed(home);
	const chosen = name ? all.filter((entry) => entry.name === name) : all;
	if (name && !chosen.length) throw new InstallError(`no installed app named '${name}'`);
	const results: Updated[] = [];
	for (const entry of chosen) {
		const before = entry.receipt;
		const staged = await stage(before.source, { ...options, home, ...(before.as ? { as: before.as } : {}) });
		const same = staged.origin.commit
			? staged.origin.commit === before.commit
			: JSON.stringify(staged.manifest) === JSON.stringify(entry.manifest) && staged.kind !== "module";
		const go = !same && (options.confirm ? await options.confirm(staged) : true);
		if (!go) staged.discard();
		const after = go ? (await staged.install()).receipt : before;
		results.push({ name: entry.name, from: before.version, to: after.version, changed: go });
	}
	return results;
}

/* ── for the one writing a package ───────────────────────────────────────── */

/**
 * What a publisher runs before pushing: the package read the way `add` reads
 * it, loaded, and described — the catalog an agent will see, what a person
 * will be told it can reach, and what is missing that a reader would want.
 */
export async function check(dir: string): Promise<{ lines: string[]; warnings: string[] }> {
	const root = resolve(dir);
	const manifest = readManifest(root);
	const def = await loadPackage(root, manifest);
	const warnings: string[] = [];
	if (!manifest.version) warnings.push("no version: `update` can only compare commits");
	if (!manifest.license) warnings.push("no license");
	if (!manifest.author) warnings.push("no author");
	if (!def.about) warnings.push("no about: the line a person reads when choosing apps");
	if (def.summary.length > 320)
		warnings.push(`the summary is ${def.summary.length} characters, and it is on the screen every step`);
	for (const verb of def.verbs) if (!verb.description) warnings.push(`verb '${verb.name}' has no description`);
	const lines = [
		`${manifest.name} ${versionOf(manifest)} — ${KIND_LABEL[kindOf(manifest)]}`,
		...reachOf(manifest).map((line) => `  ${line}`),
		`${manifest.name} — ${def.summary}`,
		...def.verbs.map((verb) => `  ${usageOf(verb)} — ${verb.description.split("\n")[0]}`),
	];
	return { lines, warnings };
}
