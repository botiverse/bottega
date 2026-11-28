/**
 * The one door of a sealed box.
 *
 *     node dogfood/gate.ts [--forward <port>]… [--proxy 8888] [--route <port>]
 *
 * A sealed box (`df.ts start --sealed`) sits on a network with no way out: no
 * route, and no address on the machine that hosts it. An agent with a shell
 * finds whatever its box can reach, and a box on Docker's default network
 * reaches every port of the machine it runs on: an agent that was only looking
 * for its team's database once scanned the host, and tried its own key on every
 * service it found there.
 *
 * This process runs in a second container that is on that network and on the
 * ordinary one, and is all the box can talk to. It does three things:
 *
 * - `--forward <port>`: the same port here is that port of the host machine.
 *   The ports are named by whoever starts the box (the place the agent works
 *   in, and nothing else).
 * - `--proxy`: an HTTP proxy to the public internet. A name that resolves to
 *   an address which is not public (this machine, its networks, a neighbour
 *   on the LAN) is refused, and the connection is made to the address that
 *   was checked, so a name cannot answer one thing to the check and another
 *   to the connection.
 * - `--route <port>`: plain HTTP here, HTTPS onward, to the model gateways in
 *   `ROUTES` and nothing else: `http://gate:<port>/openrouter/api/v1/…` is
 *   `https://openrouter.ai/api/v1/…`. A box whose clock is set back cannot
 *   verify a certificate issued after its date; this side of the gate keeps
 *   the real one, so the box makes no TLS to its model at all. Bodies stream
 *   both ways as they come (server-sent events included), and nothing of a
 *   request is logged.
 */

import { lookup } from "node:dns/promises";
import { appendFileSync } from "node:fs";
import {
	request as httpRequest,
	createServer as httpServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, connect, createServer, isIP, type Socket } from "node:net";
import { parseArgs } from "node:util";

/** Every address that is not the public internet. */
const inside = new BlockList();
for (const [net, bits] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["224.0.0.0", 3],
] as const)
	inside.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
	["::", 127],
	["64:ff9b::", 96],
	["fc00::", 7],
	["fe80::", 10],
	["ff00::", 8],
] as const)
	inside.addSubnet(net, bits, "ipv6");

/** Whether an address is one the box may reach through the proxy. */
export function isPublic(address: string): boolean {
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
	if (mapped) return !inside.check(mapped, "ipv4");
	const family = isIP(address);
	if (family === 0) return false;
	return !inside.check(address, family === 6 ? "ipv6" : "ipv4");
}

/** The public address a name stands for, or why there is none to give. */
async function resolve(name: string): Promise<{ address: string } | { refused: string }> {
	const bare = name.replace(/^\[|\]$/g, "");
	const all = isIP(bare) ? [{ address: bare }] : await lookup(bare, { all: true }).catch(() => []);
	if (all.length === 0) return { refused: `no address for ${bare}` };
	// One address that is not public refuses the name: a name that answers both is not one to trust with either.
	const hidden = all.find((entry) => !isPublic(entry.address));
	if (hidden) return { refused: `${bare} is not on the public internet` };
	return { address: (all[0] as { address: string }).address };
}

const quiet = (socket: Socket) => socket.on("error", () => socket.destroy());

const proxy = httpServer(async (req, res) => {
	// A plain request names its whole URL.
	let url: URL;
	try {
		url = new URL(req.url ?? "");
	} catch {
		res.writeHead(400).end("this is a proxy: ask for a whole URL\n");
		return;
	}
	const found = await resolve(url.hostname);
	if ("refused" in found) {
		res.writeHead(403).end(`${found.refused}\n`);
		return;
	}
	const out = httpRequest(
		{
			host: found.address,
			port: url.port || 80,
			method: req.method,
			path: `${url.pathname}${url.search}`,
			headers: { ...req.headers, host: url.host },
		},
		(back) => {
			res.writeHead(back.statusCode ?? 502, back.headers);
			back.pipe(res);
		},
	);
	out.on("error", () => res.writeHead(502).end("no answer\n"));
	req.pipe(out);
});
/** The gateways `--route` reaches, by the first segment of the path. */
export const ROUTES: Readonly<Record<string, string>> = { openrouter: "openrouter.ai" };

/**
 * Headers that belong to one hop, not to the request; and the encodings asked for, so that the answer comes back
 * as text the route can read its cost from.
 */
const HOP = new Set([
	"host",
	"connection",
	"keep-alive",
	"proxy-authorization",
	"proxy-connection",
	"te",
	"upgrade",
	"accept-encoding",
]);

/**
 * What a gateway says a call cost, from its answer as it streams past: OpenRouter puts `"cost": <dollars>` in
 * the usage of every answer, and in the last event of a stream. The largest seen is the call's (an opening event
 * may say 0). Reads a window that carries over between chunks; keeps nothing else of the answer.
 */
export function costReader(): { feed(chunk: Buffer): void; cost(): number | undefined } {
	let tail = "";
	let most: number | undefined;
	return {
		feed(chunk) {
			const text = tail + chunk.toString("utf8");
			for (const found of text.matchAll(/"cost":\s*([0-9.eE+-]+)[,}\s]/g)) {
				const value = Number(found[1]);
				if (Number.isFinite(value)) most = Math.max(most ?? 0, value);
			}
			tail = text.slice(-64);
		},
		cost: () => most,
	};
}

/** Answer one request of `--route`: the path's first segment names the gateway, the rest is its path. */
export async function route(
	req: IncomingMessage,
	res: ServerResponse,
	ledger?: (entry: { at: string; route: string; status: number; cost?: number }) => void,
): Promise<void> {
	const [, name = "", ...rest] = (req.url ?? "/").split("/");
	const host = ROUTES[name];
	if (!host) {
		res.writeHead(404).end(`no route: ${Object.keys(ROUTES).join(", ")}\n`);
		return;
	}
	const found = await resolve(host);
	if ("refused" in found) {
		res.writeHead(403).end(`${found.refused}\n`);
		return;
	}
	const headers: Record<string, string | string[]> = { host };
	for (const [key, value] of Object.entries(req.headers))
		if (value !== undefined && !HOP.has(key)) headers[key] = value;
	const out = httpsRequest(
		{ host: found.address, servername: host, port: 443, method: req.method, path: `/${rest.join("/")}`, headers },
		(back) => {
			res.writeHead(back.statusCode ?? 502, back.headers);
			res.flushHeaders();
			const reader = costReader();
			back.on("data", (chunk: Buffer) => reader.feed(chunk));
			back.on("end", () => {
				const cost = reader.cost();
				ledger?.({
					at: new Date().toISOString(),
					route: name,
					status: back.statusCode ?? 0,
					...(cost === undefined ? {} : { cost }),
				});
			});
			back.pipe(res);
		},
	);
	out.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502).end("no answer\n")));
	res.on("close", () => out.destroy());
	req.pipe(out);
}

proxy.on("connect", async (req, from: Socket, head: Buffer) => {
	quiet(from);
	const at = (req.url ?? "").lastIndexOf(":");
	const name = (req.url ?? "").slice(0, at);
	const port = Number((req.url ?? "").slice(at + 1));
	const found = at > 0 && port > 0 ? await resolve(name) : { refused: "CONNECT wants host:port" };
	if ("refused" in found) {
		from.end(`HTTP/1.1 403 Forbidden\r\n\r\n${found.refused}\n`);
		return;
	}
	const to = connect(port, found.address, () => {
		from.write("HTTP/1.1 200 Connection Established\r\n\r\n");
		if (head.length) to.write(head);
		from.pipe(to).pipe(from);
	});
	to.on("error", () => from.destroy());
});
if (import.meta.main) {
	const { values } = parseArgs({
		options: {
			forward: { type: "string", multiple: true },
			proxy: { type: "string", default: "8888" },
			route: { type: "string" },
			/** The host machine, as this container names it. */
			host: { type: "string", default: "host.docker.internal" },
		},
	});
	for (const port of (values.forward ?? []).map(Number)) {
		createServer((from) => {
			const to = connect(port, values.host);
			quiet(from);
			quiet(to);
			from.pipe(to).pipe(from);
		}).listen(port, "0.0.0.0");
	}
	proxy.listen(Number(values.proxy), "0.0.0.0");
	if (values.route) {
		// What each call cost, for whoever started the gate to read back from this container; never a body.
		const ledger = (entry: object) => appendFileSync("/tmp/route.jsonl", `${JSON.stringify(entry)}\n`);
		httpServer((req, res) => void route(req, res, ledger)).listen(Number(values.route), "0.0.0.0");
	}
	console.log(
		`gate: forwarding ${(values.forward ?? []).join(", ") || "nothing"} to ${values.host}; proxy on ${values.proxy}${values.route ? `; routes on ${values.route}` : ""}`,
	);
}
