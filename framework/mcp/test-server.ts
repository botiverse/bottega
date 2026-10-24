/** A small MCP server on stdio, for the tests: a counter with a look, an act, a resource that changes. */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SubscribeRequestSchema, UnsubscribeRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const server = new McpServer(
	{ name: "counter", version: "1.0.0" },
	{ instructions: "Count things. Read before you write." },
);
/** `PREFIX=ctr-` names every tool `ctr-get_count`, the way a hosted server does. */
const P = process.env.PREFIX ?? "";
let count = 0;
const notes = new Map<string, string>([["n1", "first note"]]);

server.registerTool(
	`${P}get_count`,
	{ description: "The count.", inputSchema: {}, annotations: { readOnlyHint: true } },
	async () => ({ content: [{ type: "text", text: `count is ${count}` }] }),
);
server.registerTool(
	`${P}get_note`,
	{ description: "One note.", inputSchema: { id: z.string() }, annotations: { readOnlyHint: true } },
	async ({ id }) => {
		const text = notes.get(id);
		return text
			? { content: [{ type: "text", text }] }
			: { content: [{ type: "text", text: `no note ${id}` }], isError: true };
	},
);
server.registerTool(
	`${P}add`,
	{ description: "Add to the count.", inputSchema: { by: z.number() } },
	async ({ by }) => {
		count += by;
		await server.server.sendResourceUpdated({ uri: "counter://count" });
		return { content: [{ type: "text", text: `added ${by}` }] };
	},
);
server.registerTool(
	`${P}set_note`,
	{ description: "Write a note.", inputSchema: { id: z.string(), text: z.string() } },
	async ({ id, text }) => {
		notes.set(id, text);
		return { content: [{ type: "text", text: `${id} written` }] };
	},
);
server.registerTool(
	`${P}where`,
	{
		description: "Where this server is, and where it was told to work.",
		inputSchema: {},
		annotations: { readOnlyHint: true },
	},
	async () => {
		const roots = await server.server.listRoots().catch(() => ({ roots: [] }));
		return {
			content: [{ type: "text", text: `cwd ${process.cwd()}\nroots ${roots.roots.map((root) => root.uri).join(" ")}` }],
		};
	},
);
server.registerTool(`${P}crash`, { description: "Die, as a server sometimes does.", inputSchema: {} }, async () => {
	setTimeout(() => process.exit(1), 10);
	return { content: [{ type: "text", text: "going down" }] };
});
server.registerTool(
	`${P}chart`,
	{ description: "The count, drawn.", inputSchema: {}, annotations: { readOnlyHint: true } },
	async () => ({
		content: [
			{ type: "text", text: `a chart of ${count}` },
			// One transparent pixel: enough to be a picture.
			{
				type: "image",
				mimeType: "image/png",
				data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
			},
		],
	}),
);
server.registerResource("count", "counter://count", { description: "The count, as a resource." }, async (uri) => ({
	contents: [{ uri: uri.href, text: `resource says ${count}` }],
}));

// Subscriptions are taken and every change is said to whoever is connected:
// a client that did not ask ignores it.
server.server.registerCapabilities({ resources: { subscribe: true } });
server.server.setRequestHandler(SubscribeRequestSchema, async () => ({}));
server.server.setRequestHandler(UnsubscribeRequestSchema, async () => ({}));

await server.connect(new StdioServerTransport());
