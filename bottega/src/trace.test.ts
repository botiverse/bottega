import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";

import type { Frame } from "@bottega/core/trajectory.ts";
import { renderTraceHtml } from "./trace.ts";

function viewer() {
	const frames = Array.from(
		{ length: 4 },
		(_, step): Frame => ({
			step,
			at: step,
			viewport: { budget: 4096 },
			windows: [],
			promptTokens: 0,
			systemTokens: 0,
			thinking: "",
			text: "",
			actions: [],
			damaged: [],
			reusablePrefixTokens: 0,
			reusablePrefixShare: 0,
		}),
	);
	const html = renderTraceHtml(
		{ name: "fixture", config: { provider: "faux", model: null, workdir: ".", apps: [], order: "stable" } },
		frames,
	);
	const body = {};
	const element = () => ({
		children: [] as unknown[],
		style: {},
		dataset: {},
		classList: { toggle() {} },
		value: "",
		textContent: "",
		clientHeight: 100,
		clientWidth: 200,
		appendChild(child: unknown) {
			this.children.push(child);
		},
	});
	const nodes = new Map<string, ReturnType<typeof element>>();
	const getElementById = (id: string) => {
		if (!nodes.has(id)) nodes.set(id, element());
		return nodes.get(id);
	};
	let keydown: ((event: { key: string; target: object; preventDefault: () => void }) => void) | undefined;
	let playing = false;
	const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]).join("\n");
	runInNewContext(script, {
		document: { body, getElementById, createElement: element },
		addEventListener(name: string, callback: NonNullable<typeof keydown>) {
			if (name === "keydown") keydown = callback;
		},
		setInterval() {
			playing = true;
			return 1;
		},
		clearInterval() {
			playing = false;
		},
	});

	return {
		html,
		node: getElementById,
		playing: () => playing,
		press(key: string, target = body) {
			let prevented = false;
			assert.ok(keydown);
			keydown({
				key,
				target,
				preventDefault() {
					prevented = true;
				},
			});
			return prevented;
		},
	};
}

test("trace shortcuts leave focused transport controls to the browser", () => {
	const trace = viewer();
	const slider = trace.node("slider");
	trace.press("ArrowRight", slider);
	assert.equal(slider?.value, "0", "the page must not step before the slider's input event");
	assert.equal(trace.press(" ", trace.node("last")), false, "space must activate the focused button");
	assert.equal(trace.playing(), false, "space on a transport button must not start playback");
});

test("trace shortcuts still step and play from the page", () => {
	const trace = viewer();
	assert.equal(trace.press("ArrowRight"), true);
	assert.equal(trace.node("slider")?.value, "1");
	assert.equal(trace.press(" "), true);
	assert.equal(trace.playing(), true);
	assert.equal(trace.press("ArrowLeft"), true);
	assert.equal(trace.playing(), false);
	assert.equal(trace.node("slider")?.value, "0");
});

test("trace transport controls have descriptive labels", () => {
	const { html } = viewer();
	for (const [id, label] of [
		["first", "First step"],
		["prev", "Previous step"],
		["next", "Next step"],
		["last", "Last step"],
		["slider", "Trace step"],
	]) {
		assert.match(html, new RegExp(`id="${id}"[^>]*aria-label="${label}"`));
	}
});
