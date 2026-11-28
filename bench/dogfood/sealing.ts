/**
 * A sealed network and its one door, for any box that must reach only what it is told to: the dogfood session's
 * box (`df.ts start --sealed`), and any other box a bench starts from the same image.
 *
 * The network has no way out and no address on this machine. The gate (`gate.ts`) is a second container on it
 * and on Docker's ordinary network: the named ports of this machine, and an HTTP proxy to the public internet.
 */

import { execFileSync, spawnSync } from "node:child_process";

export const IMAGE = "bottega-dogfood:1";

export const netOf = (box: string) => `${box}-net`;
export const gateOf = (box: string) => `${box}-gate`;

/** Take a box's gate and network away, when there are any. */
export function unseal(box: string): void {
	spawnSync("docker", ["rm", "-f", gateOf(box)], { stdio: "ignore" });
	spawnSync("docker", ["network", "rm", netOf(box)], { stdio: "ignore" });
}

/**
 * Make the network and start its gate, forwarding `reach` (ports of this machine), and with `route` its plain-HTTP
 * route to the model gateways on that port (`gate.ts`). `repo` and `node` are mounted read-only into the gate, which
 * runs `bench/dogfood/gate.ts` with that node.
 */
export function openGate(
	box: string,
	repo: string,
	node: string,
	reach: readonly (string | number)[],
	route?: number,
): void {
	unseal(box);
	const docker = (args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();
	docker(["network", "create", "--internal", "-o", "com.docker.network.bridge.inhibit_ipv4=true", netOf(box)]);
	docker([
		"run",
		"-d",
		"--restart",
		"on-failure:3",
		"--name",
		gateOf(box),
		"--label",
		"bottega.dogfood=1",
		"-v",
		`${repo}:/repo:ro`,
		"-v",
		`${node}:/opt/node:ro`,
		"-e",
		"PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin",
		"-w",
		"/repo/bench",
		IMAGE,
		"node",
		"dogfood/gate.ts",
		...reach.flatMap((port) => ["--forward", String(port)]),
		...(route ? ["--route", String(route)] : []),
	]);
	docker(["network", "connect", "--alias", "gate", netOf(box), gateOf(box)]);
}

/** `docker run` arguments that put a box on its sealed network, its way out the gate's proxy. */
export function onSealedNet(box: string): string[] {
	return [
		"--network",
		netOf(box),
		...["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"].flatMap((key) => ["-e", `${key}=http://gate:8888`]),
		...["NO_PROXY", "no_proxy"].flatMap((key) => ["-e", `${key}=gate,localhost,127.0.0.1`]),
		"-e",
		"NODE_USE_ENV_PROXY=1",
	];
}
