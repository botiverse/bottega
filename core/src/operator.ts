/**
 * What the operator of a machine set for the agent on it: places closed to it, and the account its commands
 * run as.
 *
 * On a person's own machine neither is set: the agent works as that person, with what that person can reach.
 * In a box made for one agent the harness is root and its own state lies in the box, with its records and,
 * in its environment, the keys the model is answering on. There the operator names an account for the agent's
 * commands (`BOTTEGA_RUN_AS`) and closes the harness's places (`BOTTEGA_CLOSED`), and the agent is on a machine
 * that is its own and no more than that:
 *
 * - a program an app starts runs as that account, with that account's home and none of the harness's settings;
 * - the tools that run inside the harness (reading, editing, listing, searching files) have the harness's
 *   rights whatever account is named, so a closed place is one they do not open either.
 */

import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

/** The closed places, as written and as they really lie: `BOTTEGA_CLOSED`, absolute paths with `:` between them. */
function closedPlaces(): string[] {
	const named = process.env.BOTTEGA_CLOSED;
	if (!named) return [];
	return named
		.split(":")
		.filter((place) => isAbsolute(place))
		.flatMap((place) => [resolve(place), real(place)]);
}

/** Where a path really leads, as far as it exists: a link into a closed place is in it. */
function real(path: string): string {
	let at = resolve(path);
	const rest: string[] = [];
	for (;;) {
		try {
			return join(realpathSync(at), ...rest);
		} catch {
			const up = dirname(at);
			if (up === at) return resolve(path);
			rest.unshift(basename(at));
			at = up;
		}
	}
}

/** Whether a path lies in a place the operator closed, as written or by where it leads. */
export function isClosed(path: string): boolean {
	const places = closedPlaces();
	if (places.length === 0) return false;
	const within = (inner: string, place: string) => inner === place || inner.startsWith(`${place}/`);
	return [resolve(path), real(path)].some((form) => places.some((place) => within(form, place)));
}

/** An account of this machine, as its password file has it. */
export type Account = { name: string; uid: number; gid: number; home: string };

/** The account of that name; a name the machine does not have is the operator's mistake, and said. */
export function accountOf(name: string | undefined, passwd = "/etc/passwd"): Account | undefined {
	if (!name) return undefined;
	let lines: string[];
	try {
		lines = readFileSync(passwd, "utf8").split("\n");
	} catch {
		lines = [];
	}
	const fields = lines.map((line) => line.split(":")).find((entry) => entry[0] === name);
	const uid = Number(fields?.[2]);
	const gid = Number(fields?.[3]);
	if (!fields || !Number.isInteger(uid) || !Number.isInteger(gid) || !fields[5])
		throw new Error(`BOTTEGA_RUN_AS names ${name}, and this machine has no such account`);
	return { name, uid, gid, home: fields[5] };
}

/** The account the agent's commands run as, when the operator named one. */
export function runAs(): Account | undefined {
	return accountOf(process.env.BOTTEGA_RUN_AS);
}

/**
 * An environment as that account gets it: its own home and name, and none of the harness's settings
 * (`BOTTEGA_…`) or of what points into a closed place. They describe the harness, and the account can do
 * nothing with them. With no account, the environment as it is.
 */
export function asAccount(env: NodeJS.ProcessEnv, account: Account | undefined): NodeJS.ProcessEnv {
	if (!account) return env;
	const out: NodeJS.ProcessEnv = {};
	for (const [name, value] of Object.entries(env)) {
		if (name.startsWith("BOTTEGA_") || (value?.startsWith("/") && isClosed(value))) continue;
		out[name] = value;
	}
	return { ...out, HOME: account.home, USER: account.name, LOGNAME: account.name };
}

/** What `spawn` needs to start a program as that account; nothing with none. */
export function spawnAs(account: Account | undefined): { uid?: number; gid?: number } {
	return account ? { uid: account.uid, gid: account.gid } : {};
}
