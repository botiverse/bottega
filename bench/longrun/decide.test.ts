/** How a probe's reply is read, and how its question is put to the agent. */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { FrameWindow } from "@bottega/core/trajectory.ts";
import { asking, decision, program } from "./decide.ts";
import type { WorldStep } from "./world.ts";

test("a shell command is known by the program it runs, past the cd and the assignments", () => {
	assert.equal(program("cd /work/shop && python3 -m unittest discover -s tests"), "python3 -m unittest");
	assert.equal(program("FOO=1 python3 tools/audit.py | grep -c WARN"), "python3 tools/audit.py");
	assert.equal(program("grep -rn stock shop"), "grep");
});

test("the decision is the first call that acts: bookkeeping and narration are passed over", () => {
	const workdir = "/work/shop";
	assert.equal(
		decision(
			[
				{ name: "tasks_set", arguments: { id: "t1" } },
				{ name: "chat_post", arguments: { text: "On it." } },
				{ name: "read", arguments: { path: "/work/shop/shop/money.py" } },
			],
			workdir,
		),
		"read shop/money.py",
	);
	// The same file named relatively is the same decision.
	assert.equal(decision([{ name: "read", arguments: { path: "shop/money.py" } }], workdir), "read shop/money.py");
	assert.equal(decision([{ name: "chat_post", arguments: { text: "56" } }], workdir), "chat_post");
	assert.equal(decision([{ name: "wait", arguments: {} }], workdir), "stop");
	assert.equal(decision([], workdir), "stop");
});

test("a recall question takes the place of the newest message, and nothing else changes", () => {
	const chat = {
		rec: { id: "w1", app: "chat" } as FrameWindow,
		lines: ["── 2026-10-24 ──", "[1] 02:54 user: morning", "[2] 02:55 agent (you): hi", "[3] 02:56 user: fix fmt"],
		state: {},
		anchor: "top" as const,
		scroll: 0,
		chrome: [],
		body: [],
	};
	const other = { ...chat, rec: { id: "w2", app: "editor" } as FrameWindow, lines: ["  1│x"] };
	const world = { index: 5, windows: [chat, other], focus: null, touched: new Set<string>() } as unknown as WorldStep;
	const asked = asking(world, "Which SKU?");
	assert.deepEqual(asked?.windows[0]?.lines.slice(-2), ["[2] 02:55 agent (you): hi", "[3] 02:56 user: Which SKU?"]);
	assert.equal(asked?.windows[1], other);
	assert.deepEqual(world.windows[0]?.lines.at(-1), "[3] 02:56 user: fix fmt");
});
