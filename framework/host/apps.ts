/** The apps on this machine, assembled: what every host registers, once.
 *
 * The standard set; the apps over services that ship as code; the ones that
 * ship as a manifest; then the packages a person installed under
 * `~/.bottega/apps/`. A host calls `installApps()` and has them all, so two
 * hosts cannot disagree about which apps exist. What needs a person is here
 * too, since it is the same whichever front end asks: refusing a package that
 * would take a shipped app's name, and a remote server's sign-in, once, in
 * the browser.
 */

import { browser } from "@bottega/app-browser/index.ts";
import { discord } from "@bottega/app-discord/index.ts";
import { problem } from "@bottega/app-problem/index.ts";
import { raft } from "@bottega/app-raft/index.ts";
import { slack } from "@bottega/app-slack/index.ts";
import { installStandardApps, SHIPPED } from "@bottega/apps/index.ts";
import { type AppDef, getApp, hasApp, registerApps, resolveConfig } from "@bottega/core/app.ts";
import type { Store } from "@bottega/core/store.ts";
import { WorkspaceError } from "@bottega/core/workspace.ts";
import {
	type AddOptions,
	add,
	appsDir,
	checkManifest,
	type Installed,
	installed,
	loadPackage,
	type Manifest,
	manifestApp,
	registerPackages,
} from "@bottega/install/index.ts";
import { authorize, type McpSpec, signOut } from "@bottega/mcp/index.ts";

/** A manifest over a remote server a person signs in to — not one that is given a key in its headers. */
function isRemote(manifest: Manifest): manifest is McpSpec & { mcp: { url: string } } {
	if (!("mcp" in manifest) || !("url" in manifest.mcp)) return false;
	return !Object.keys(manifest.mcp.headers ?? {}).some((name) => name.toLowerCase() === "authorization");
}

/** The manifests that ship, checked as an installed one is. */
function shipped(): Manifest[] {
	return SHIPPED.map((parsed) => checkManifest(parsed, "a manifest bottega ships"));
}

/**
 * Register everything: the standard set, the bundled apps, the shipped
 * manifests, then the installed packages. A package that does not load is
 * said and skipped. Idempotent.
 */
export async function installApps(): Promise<void> {
	installStandardApps();
	// The ones over a service that are code; the rest of what ships is a manifest each, `SHIPPED`.
	registerApps(...([slack, discord, raft, browser, problem] as AppDef[]), ...shipped().map(manifestApp));
	for (const { name, error } of await registerPackages(appsDir())) {
		if (error) console.error(`skipping app ${name}: ${error}`);
	}
}

/** Install a package from a source, and register it now. A name bottega ships is not the person's to take. */
export async function addApp(source: string, options: AddOptions = {}): Promise<Installed | undefined> {
	const mine = new Set(installed(options.home).map((entry) => entry.name));
	const entry = await add(source, {
		...options,
		confirm: async (plan) => {
			const name = plan.manifest.name;
			if (hasApp(name) && !mine.has(name))
				throw new WorkspaceError(`'${name}' is one of bottega's own apps; install yours as another: --as <name>`);
			return options.confirm ? options.confirm(plan) : true;
		},
	});
	if (entry) registerApps(await loadPackage(entry.dir, entry.manifest));
	return entry;
}

/** Every manifest on this machine, a person's own before the one that ships under the same name. */
function manifests(): Manifest[] {
	return [...installed().map((entry) => entry.manifest), ...shipped()];
}

/** The manifest a remote app runs on. */
function remoteSpec(name: string): McpSpec & { mcp: { url: string } } {
	const spec = manifests().find((manifest) => manifest.name === name);
	if (!spec) throw new WorkspaceError(`no app named '${name}'`);
	if (!isRemote(spec)) throw new WorkspaceError(`${name} runs on this machine and has no sign-in`);
	return spec;
}

/**
 * Authorize a remote MCP app — installed or bundled — in the person's
 * browser, and keep its tokens in the store. One line on what was reached.
 */
export async function authApp(name: string, store: Store, openUrl: (url: string) => void): Promise<string> {
	return authorize(remoteSpec(name), store, resolveConfig(store, getApp(name)), openUrl);
}

/** Sign out of a remote app: its tokens are forgotten, and it asks again next time. */
export async function signOutApp(name: string, store: Store): Promise<string> {
	await signOut(remoteSpec(name), store);
	return `${name}: signed out`;
}

/** The apps over a remote MCP server — shipped or installed — which sign in rather than take a key. */
export function remoteApps(): string[] {
	return [
		...new Set(
			manifests()
				.filter(isRemote)
				.map((manifest) => manifest.name),
		),
	];
}

/** Whether a remote app has been signed in on this machine: the store holds its tokens. */
export function signedIn(name: string, store: Store): boolean {
	const raw = store.secret(`mcp-${name}-oauth`);
	if (!raw) return false;
	try {
		return Boolean((JSON.parse(Buffer.from(raw, "base64").toString()) as { tokens?: unknown }).tokens);
	} catch {
		return false;
	}
}
