/** Core finds the conversation and the memory by role, not by name. */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { toolsFor } from "@bottega/core/actions.ts";
import { systemPrompt } from "@bottega/core/prompt.ts";
import { renderWindow } from "@bottega/core/render.ts";
import { isSpeaking, personSays, transcript } from "@bottega/core/roles.ts";
import { fixture } from "./testing.ts";

const workspace = async (apps: string[]) => (await fixture({ apps })).ws;

function noteOn(apps: string[]): boolean {
	const close = toolsFor(apps).find((tool) => tool.name === "close");
	assert.ok(close, "there is always a close tool");
	const properties = (close.parameters as { properties?: Record<string, unknown> }).properties ?? {};
	return "note" in properties;
}

describe("roles", () => {
	test("a run starts with the windows its apps ask for, in the order the apps are listed", async () => {
		const ws = await workspace(["chat", "files", "editor", "terminal", "notes", "tasks", "journal"]);
		assert.deepEqual(
			ws.windows.map((win) => win.app),
			["chat", "files", "notes", "tasks", "journal", "turn"],
			"the turn, core's own, comes last",
		);
		const bare = await workspace(["editor", "terminal"]);
		assert.deepEqual(
			bare.windows.map((win) => win.app),
			["turn"],
		);
	});

	test("the person's words reach whichever app holds the conversation", async () => {
		const ws = await workspace(["chat", "files"]);
		personSays(ws, "hello there", 0);
		assert.deepEqual(
			transcript(ws).map((turn) => [turn.who, turn.text]),
			[["user", "hello there"]],
		);
		const chat = ws.windows.find((win) => win.app === "chat");
		assert.ok(chat && renderWindow(ws, chat).join("\n").includes("hello there"), "the chat window shows what was said");
		const apps = ws.data.config.apps;
		assert.equal(isSpeaking(apps, { name: "chat_post", arguments: { text: "on it" } }), true);
		assert.equal(isSpeaking(apps, { name: "chat_refresh", arguments: {} }), false);
		assert.equal(isSpeaking(apps, { name: "sh", arguments: { command: "echo post" } }), false);
	});

	test("a workspace whose apps hold no conversation says so instead of losing the words", async () => {
		const ws = await workspace(["files", "editor"]);
		assert.throws(() => personSays(ws, "anyone?", 0), /no conversation/);
		assert.deepEqual(transcript(ws), []);
		assert.equal(isSpeaking(ws.data.config.apps, { name: "chat_post", arguments: { text: "post" } }), false);
	});

	test("the prompt says how to speak and how to keep a finding only where an app answers for it", () => {
		const full = systemPrompt(["chat", "notes", "files"]);
		assert.match(full, /`chat_post` is how you speak/);
		assert.match(full, /Pass a `note` to `close`/);
		const bare = systemPrompt(["files", "editor"]);
		assert.doesNotMatch(bare, /chat_post/);
		assert.doesNotMatch(bare, /notes_add/);
	});

	test("close offers to keep a note only when some app can keep it", () => {
		assert.equal(noteOn(["chat", "files", "notes"]), true);
		assert.equal(noteOn(["chat", "files"]), false);
	});
});

describe("a session with a problem instead of a conversation", () => {
	test("the turn window says nobody is there, and the prompt does not offer a way to speak", async () => {
		const ws = await workspace(["files", "editor", "terminal", "notes", "tasks", "journal"]);
		const turn = ws.windows.find((win) => win.app === "turn");
		assert.ok(turn);
		const { renderWorkspace } = await import("@bottega/core/render.ts");
		const screen = renderWorkspace(ws);
		assert.match(screen, /user: not here/);
		assert.match(screen, /the run ends when the problem is solved/);
		assert.doesNotMatch(screen, /unanswered/);
		const prompt = systemPrompt(ws.data.config.apps);
		assert.match(prompt, /Nobody is reading/);
		assert.doesNotMatch(prompt, /chat_post/);
		assert.ok(!toolsFor(ws.data.config.apps).some((tool) => tool.name === "wait"), "no wait without a conversation");
		assert.ok(
			toolsFor(["chat"]).some((tool) => tool.name === "wait"),
			"wait is offered when there is someone to wait for",
		);
	});
});

describe("a picture on the screen", () => {
	test("an image file read into the editor rides beside the screen as an image block", async () => {
		const { writeFileSync } = await import("node:fs");
		const { join } = await import("node:path");
		const { applyAction } = await import("@bottega/core/actions.ts");
		const { fresh } = await import("@bottega/core/context.ts");
		const { imagesOf } = await import("@bottega/core/render.ts");
		const { ws } = await fixture({ apps: ["files", "editor", "terminal"] });
		// The smallest valid PNG: 1×1, from the spec.
		const png = Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
			"base64",
		);
		writeFileSync(join(ws.data.config.workdir, "figure.png"), png);
		const action = await applyAction(ws, {
			type: "toolCall",
			id: "t1",
			name: "read",
			arguments: { path: "figure.png" },
		});
		assert.match(action.note, /an image/);
		const images = imagesOf(ws);
		assert.equal(images.length, 1);
		assert.equal(images[0]?.mimeType, "image/png");
		const shown = fresh.begin(ws, 1);
		const content = shown.messages[0]?.content as { type: string }[];
		assert.ok(
			Array.isArray(content) && content.some((block) => block.type === "image"),
			"the message carries the picture",
		);
		assert.match(shown.sent, /shown to you as a picture/);
	});
});
