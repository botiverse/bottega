/** A ChatGPT plan, reached through the login Codex already holds.
 *
 * Someone who pays for ChatGPT Plus or Pro and has signed in to the Codex CLI
 * has a token on this machine that OpenAI's Codex backend accepts against the
 * plan's allowance, with no bill per call. pi ships the provider that speaks to
 * that backend (`openai-codex`: the Responses protocol at
 * `chatgpt.com/backend-api/codex`, the account id the token carries, the
 * refresh against the OAuth client Codex itself signs in with) and asks the
 * app for a credential store. This is that store, for the one provider, over
 * Codex's own file — so there is no second login and no copy of a secret, and
 * signing out of Codex signs bottega out too.
 *
 * The file is Codex's, so it is written only the way Codex writes it, and only
 * when a refresh makes that unavoidable. A refresh rotates the refresh token:
 * the old one is spent the moment OpenAI answers, so a new pair that is not
 * written back is Codex signed out. Hence the two rules below — refreshes are
 * serialized across every bottega on the machine, and a refresh is not even
 * started where the file cannot be written (a container given it read-only).
 */

import {
	accessSync,
	closeSync,
	constants,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { bottegaHome } from "@bottega/host/store.ts";
import {
	type Credential,
	type CredentialStore,
	InMemoryCredentialStore,
	type MutableModels,
	type OAuthCredential,
} from "@earendil-works/pi-ai";

/** pi's provider for the Codex backend: what a workspace names to run on the plan. */
export const CHATGPT_PROVIDER = "openai-codex";

/** What a new chat starts with on the plan: GPT Sol, the OpenAI model the benches measure. */
export const CHATGPT_MODEL = "gpt-6.1-sol";

/**
 * What the picker calls it. pi says "OpenAI Codex (legacy)", which is pi's
 * history — its newer sign-in reaches api.openai.com instead — and not what
 * anybody here pays for.
 */
const NAME = "ChatGPT";

/** The claim in Codex's access token that names the ChatGPT account it is for. */
const AUTH_CLAIM = "https://api.openai.com/auth";

/** pi bounds a refresh at 15 s; a lock older than twice that is a process that died holding it. */
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 30_000;

/** Codex's file: `$CODEX_HOME/auth.json`, `~/.codex` unless Codex was told otherwise. */
export function codexAuthFile(): string {
	return join(process.env.CODEX_HOME || join(homedir(), ".codex"), "auth.json");
}

/** `auth.json` as Codex writes it. Only `tokens` is read; everything else is carried through untouched. */
interface CodexAuth {
	auth_mode?: string;
	tokens?: {
		id_token?: string;
		access_token?: string;
		refresh_token?: string;
		account_id?: string;
	} | null;
	last_refresh?: string;
	[field: string]: unknown;
}

function readAuth(): CodexAuth | null {
	try {
		const parsed = JSON.parse(readFileSync(codexAuthFile(), "utf8")) as unknown;
		return parsed && typeof parsed === "object" ? (parsed as CodexAuth) : null;
	} catch {
		return null; // no file, or one mid-write: no login, this time
	}
}

/** A JWT's claims, unverified: the server checks the signature, this only reads the expiry and the account. */
function claims(token: string): Record<string, unknown> | null {
	try {
		return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
	} catch {
		return null;
	}
}

/**
 * The machine's ChatGPT login as pi's provider takes it, or nothing.
 *
 * Codex keeps two kinds of login in the one file: a ChatGPT sign-in, with
 * tokens, and a pasted API key, without — the key is `openai`'s business, not
 * this provider's. The expiry is the access token's own; Codex does not write
 * one down.
 */
export function chatgptLogin(): OAuthCredential | undefined {
	const tokens = readAuth()?.tokens;
	if (!tokens?.access_token || !tokens.refresh_token) return undefined;
	const said = claims(tokens.access_token);
	const auth = (said?.[AUTH_CLAIM] ?? {}) as { chatgpt_account_id?: unknown };
	const accountId = tokens.account_id ?? (typeof auth.chatgpt_account_id === "string" ? auth.chatgpt_account_id : null);
	if (!accountId) return undefined;
	return {
		type: "oauth",
		access: tokens.access_token,
		refresh: tokens.refresh_token,
		// Unknown reads as expired, so the first request refreshes rather than fails.
		expires: typeof said?.exp === "number" ? said.exp * 1000 : 0,
		accountId,
	};
}

/** Is there a ChatGPT login to run on? Never the token: only whether there is one. */
export function hasChatGPTLogin(): boolean {
	return chatgptLogin() !== undefined;
}

function writable(file: string): boolean {
	try {
		accessSync(file, constants.W_OK);
		accessSync(dirname(file), constants.W_OK);
		return true;
	} catch {
		return false;
	}
}

/** The new pair into Codex's file, every other field as it was, by rename so Codex never reads half of it. */
function writeBack(next: OAuthCredential): void {
	const file = codexAuthFile();
	const auth = readAuth() ?? {};
	auth.tokens = {
		...(auth.tokens ?? {}),
		access_token: next.access,
		refresh_token: next.refresh,
		...(typeof next.accountId === "string" ? { account_id: next.accountId } : {}),
	};
	// pi's refresh keeps no ID token, so the one Codex had stays: same account,
	// and Codex reads only its claims.
	auth.last_refresh = new Date().toISOString();
	const scratch = `${file}.bottega-${process.pid}.tmp`;
	writeFileSync(scratch, `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 });
	renameSync(scratch, file);
}

/** One refresh at a time across every bottega on the machine: a second would spend a refresh token already spent. */
async function locked<R>(body: () => Promise<R>): Promise<R> {
	const lock = join(bottegaHome(), "chatgpt.lock");
	mkdirSync(dirname(lock), { recursive: true });
	const deadline = Date.now() + LOCK_WAIT_MS;
	for (;;) {
		try {
			closeSync(openSync(lock, "wx"));
			break;
		} catch {
			try {
				if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { force: true });
			} catch {}
			if (Date.now() > deadline) throw new Error(`${lock} is held by another bottega`);
			await new Promise((done) => setTimeout(done, 50));
		}
	}
	try {
		return await body();
	} finally {
		rmSync(lock, { force: true });
	}
}

/**
 * pi's credential store with the ChatGPT login in it.
 *
 * Every other provider is answered as pi answers it by default — from memory,
 * which holds nothing here, so their keys come from the environment as they
 * always have. `openai-codex` is read from Codex's file on every request,
 * because Codex may refresh it at any time; `modify` is pi's refresh, which it
 * runs only when the token has minutes left, and which re-checks under the
 * lock whether somebody else has already done it.
 */
export function chatgptCredentials(base: CredentialStore = new InMemoryCredentialStore()): CredentialStore {
	return {
		async read(providerId, options) {
			if (providerId !== CHATGPT_PROVIDER) return base.read(providerId, options);
			return chatgptLogin();
		},
		async list(options) {
			const listed = await base.list(options);
			return hasChatGPTLogin()
				? [
						...listed.filter((entry) => entry.providerId !== CHATGPT_PROVIDER),
						{ providerId: CHATGPT_PROVIDER, type: "oauth" },
					]
				: listed;
		},
		async modify(providerId, fn, options) {
			if (providerId !== CHATGPT_PROVIDER) return base.modify(providerId, fn, options);
			return locked(async (): Promise<Credential | undefined> => {
				options?.signal?.throwIfAborted();
				const current = chatgptLogin();
				const file = codexAuthFile();
				if (!writable(file)) {
					// Refreshed by somebody who could write it — Codex, or a bottega on the
					// host while this one runs in a container: nothing to do.
					if (current && current.expires > Date.now() + 5 * 60 * 1000) return current;
					throw new Error(
						`the ChatGPT login in ${file} needs refreshing and cannot be written here — ` +
							"run `codex` once where the file can be written",
					);
				}
				const next = await fn(current);
				if (next === undefined) return current;
				if (next.type !== "oauth") throw new Error("a ChatGPT login is a sign-in, not an API key");
				writeBack(next);
				return next;
			});
		},
		async delete(providerId, options) {
			if (providerId !== CHATGPT_PROVIDER) return base.delete(providerId, options);
			// Signing out is Codex's: removing its file from here would sign out an
			// app that never asked to be.
			throw new Error("bottega does not sign out of ChatGPT — `codex logout` does");
		},
	};
}

/** Give pi's provider the name a person knows it by. Its methods are closures, so a copy is the provider. */
export function nameChatGPT(models: MutableModels): void {
	const provider = models.getProvider(CHATGPT_PROVIDER);
	if (provider) models.setProvider({ ...provider, name: NAME });
}
