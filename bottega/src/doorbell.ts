/** A session's doorbell on a local port: how a push from outside this machine's processes reaches its inbox.
 *
 * `bottega notify` rings a session for anything that can run a command here.
 * A push service cannot: it delivers to an address. This is that address, an
 * HTTP listener on 127.0.0.1 that turns a request into one event in the
 * session's inbox (`core/src/inbox.ts`) and nothing more. Like the inbox, it
 * carries no content: a ring says that something waits and where to look,
 * and the app reads it from its source. Whatever host has the session wakes
 * on the event as on any other.
 *
 * Three doors:
 *
 * - `POST /notify` is `bottega notify` over HTTP: `{line, app?, subject?,
 *   urgency?, refresh?, from?, id?}`.
 * - `POST /raft/wake` is the wake endpoint Raft's bridge calls for an
 *   external agent (`raft agent bridge --wake-adapter wake-channel
 *   --wake-channel-endpoint <url>/raft/wake`; body `raft-channel-wake.v1`).
 *   The bridge keeps the connection to Raft, retries, and sends a hint again
 *   until its message is consumed, so here a wake is one event with the
 *   message's id, which the inbox takes once. The answer names the session,
 *   as the bridge requires; a refusal uses the status the bridge maps to its
 *   own failure classes.
 * - `GET /activity/drain` is where the bridge collects what the runtime did,
 *   to show it on Raft. Nothing is reported yet: an empty drain.
 *
 * With a token, every request must carry it (`x-raft-bridge-token`, or
 * `authorization: Bearer`).
 */

import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { AppEvent, Urgency } from "@bottega/core/app.ts";
import { notify } from "@bottega/core/inbox.ts";

const URGENCIES: Urgency[] = ["ambient", "notice", "wake"];
/** The body Raft's bridge posts, and the drain it expects back. */
const RAFT_WAKE = "raft-channel-wake.v1";
const RAFT_DRAIN = "raft-activity-drain.v1";
/** What a wake says on the screen: where to look, the same every time. */
const RAFT_LINE = "something new waits in your Raft inbox — `raft inbox check` lists it";
/** A ring is a few short fields. */
const BODY_LIMIT = 64 * 1024;

export interface DoorbellOptions {
	/** The session's directory, where its inbox is. */
	root: string;
	/** The session's name, given back to whoever asks which session a ring reached. */
	session: string;
	/** The port to listen on; absent, any free one. */
	port?: number;
	/** A shared secret every request must carry. */
	token?: string;
	/**
	 * Done before a Raft wake rings, and waited for: the place to ask Raft what
	 * waits and keep its list where the session's raft app reads it, so the
	 * first screen after the wake shows it. A failure here does not stop the ring.
	 */
	beforeRaftWake?: () => Promise<unknown>;
}

export interface Doorbell {
	/** `http://127.0.0.1:<port>`. */
	url: string;
	port: number;
	close(): Promise<void>;
}

class Refusal extends Error {
	readonly status: number;
	readonly failureClass: string | undefined;

	constructor(status: number, message: string, failureClass?: string) {
		super(message);
		this.status = status;
		this.failureClass = failureClass;
	}
}

function same(given: string, token: string): boolean {
	const a = Buffer.from(given);
	const b = Buffer.from(token);
	return a.length === b.length && timingSafeEqual(a, b);
}

function allowed(request: IncomingMessage, token: string | undefined): boolean {
	if (!token) return true;
	const bridge = request.headers["x-raft-bridge-token"];
	const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1];
	return [bridge, bearer].some((given) => typeof given === "string" && same(given, token));
}

async function bodyOf(request: IncomingMessage): Promise<Record<string, unknown>> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request) {
		size += (chunk as Buffer).length;
		if (size > BODY_LIMIT) throw new Refusal(413, "a ring is a few short fields");
		chunks.push(chunk as Buffer);
	}
	try {
		const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
	} catch {
		// Said below.
	}
	throw new Refusal(400, "the body is not a JSON object");
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);

/** `bottega notify`, as a request says it. */
function eventOf(body: Record<string, unknown>): { app: string; event: AppEvent } {
	const line = text(body.line);
	if (!line) throw new Refusal(400, "say what happened: `line`");
	const urgency = (body.urgency ?? "notice") as Urgency;
	if (!URGENCIES.includes(urgency)) throw new Refusal(400, `urgency is one of ${URGENCIES.join(", ")}`);
	const app = text(body.app) ?? "notify";
	const refresh = Array.isArray(body.refresh) ? body.refresh.filter((id): id is string => typeof id === "string") : [];
	return {
		app,
		event: {
			subject: text(body.subject) ?? app,
			line,
			urgency,
			...(refresh.length ? { refresh } : {}),
			...(text(body.from) ? { from: text(body.from) } : {}),
			...(text(body.id) ? { id: text(body.id) } : {}),
		},
	};
}

/** Open a session's doorbell. Resolves once it listens. */
export function doorbell(options: DoorbellOptions): Promise<Doorbell> {
	const answer = (response: ServerResponse, status: number, body: unknown) => {
		response.writeHead(status, { "content-type": "application/json" });
		response.end(JSON.stringify(body));
	};
	const handle = async (request: IncomingMessage): Promise<{ status: number; body: unknown }> => {
		const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
		if (!["/notify", "/raft/wake", "/activity/drain"].includes(path))
			throw new Refusal(404, "no such door", "no_session");
		if (!allowed(request, options.token)) throw new Refusal(401, "the token is missing or wrong", "auth_revoked");
		if (path === "/activity/drain") {
			if (request.method !== "GET") throw new Refusal(405, "GET the drain");
			return { status: 200, body: { schema: RAFT_DRAIN, events: [] } };
		}
		if (request.method !== "POST") throw new Refusal(405, "POST a ring");
		const body = await bodyOf(request);
		if (path === "/notify") {
			const { app, event } = eventOf(body);
			notify(options.root, app, event);
			return { status: 200, body: { ok: true } };
		}
		if (body.schema !== RAFT_WAKE) throw new Refusal(426, `this door takes ${RAFT_WAKE}`, "protocol_mismatch");
		const message = text(body.messageId) ?? text(body.eventId);
		if (!message) throw new Refusal(400, "a wake names its message", "protocol_mismatch");
		await options.beforeRaftWake?.().catch(() => undefined);
		notify(options.root, "raft", { subject: "inbox", line: RAFT_LINE, urgency: "wake", id: `raft:${message}` });
		return { status: 200, body: { ok: true, runtimeSession: options.session } };
	};
	const server = createServer((request, response) => {
		handle(request).then(
			({ status, body }) => answer(response, status, body),
			(error: unknown) => {
				const refusal = error instanceof Refusal ? error : new Refusal(500, String(error), "injection_failed");
				answer(response, refusal.status, {
					ok: false,
					...(refusal.failureClass ? { failureClass: refusal.failureClass } : {}),
					reason: refusal.message,
				});
			},
		);
	});
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port ?? 0, "127.0.0.1", () => {
			const { port } = server.address() as AddressInfo;
			resolve({
				url: `http://127.0.0.1:${port}`,
				port,
				close: () => new Promise((closed) => server.close(() => closed())),
			});
		});
	});
}
