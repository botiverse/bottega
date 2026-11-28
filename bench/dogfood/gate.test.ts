import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { costReader, isPublic, route } from "./gate.ts";

test("the gate's proxy lets the public internet through", () => {
	for (const address of ["1.1.1.1", "104.18.2.115", "2606:4700:4700::1111"])
		assert.equal(isPublic(address), true, address);
});

test("the gate's proxy refuses this machine, its networks and its neighbours", () => {
	for (const address of [
		"127.0.0.1",
		"0.250.250.254", // the host machine, as OrbStack names it to a container
		"10.0.0.8",
		"172.17.0.1",
		"192.168.97.2",
		"198.19.249.1",
		"169.254.169.254",
		"100.100.100.100",
		"::1",
		"::ffff:127.0.0.1",
		"::ffff:192.168.1.10",
		"fd07:b51a:cc66::1",
		"fe80::1",
		"not an address",
	])
		assert.equal(isPublic(address), false, address);
});

test("the gate's routes reach only the model gateways they name", async () => {
	const server = createServer((req, res) => void route(req, res)).listen(0, "127.0.0.1");
	await new Promise((ready) => server.once("listening", ready));
	const { port } = server.address() as AddressInfo;
	try {
		for (const path of ["/", "/example.com/", "/localhost/api", "/openrouter.ai/api"]) {
			const answer = await fetch(`http://127.0.0.1:${port}${path}`);
			assert.equal(answer.status, 404, path);
		}
	} finally {
		server.close();
	}
});

test("the gate's route reads a call's cost from its answer, across chunks and streams", () => {
	const reader = costReader();
	reader.feed(Buffer.from('data: {"usage":{"cost":0,"x":1}}\n\ndata: {"usage":{"input_tokens":31,"co'));
	reader.feed(Buffer.from('st":0.000019245,"is_byok":false,"cost_details":{"upstream_inference_cost":0.5}}}\n'));
	assert.equal(reader.cost(), 0.000019245);
	assert.equal(costReader().cost(), undefined);
});
