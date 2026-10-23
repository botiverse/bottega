/** Reaching a model through the machine's proxy.
 *
 * Node's `fetch` ignores `HTTP_PROXY` and friends unless told at process start,
 * so a shell whose `curl` reaches a service through a proxy would watch bottega
 * connect directly and, from some networks, be refused: OpenRouter answers a
 * direct connection from some regions with "not available in your region"
 * while the same request through the proxy succeeds. This routes every fetch
 * the way the shell's tools already go.
 *
 * `undici` is pinned in package.json to exactly the version the desktop's
 * Electron bundles in its Node (`process.versions.undici`): the dispatcher set
 * here is what Node's own `fetch` then calls, so the two are the same code.
 * Moving Electron moves the pin.
 */

import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";

/** The proxy the environment names for https, if any: `http://127.0.0.1:7890`. */
export function envProxy(env: NodeJS.ProcessEnv = process.env): string | undefined {
	return env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || undefined;
}

/**
 * Honour `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` for every fetch in this
 * process. Returns the proxy in use, or nothing when the environment names
 * none — then nothing changes.
 */
export function routeThroughEnvProxy(env: NodeJS.ProcessEnv = process.env): string | undefined {
	const proxy = envProxy(env);
	if (!proxy) return undefined;
	setGlobalDispatcher(new EnvHttpProxyAgent());
	return proxy;
}
