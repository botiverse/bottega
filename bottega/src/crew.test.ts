/** A project's agents, run together on the faux provider: who wakes whom, and what stops them.
 *
 *     node --test src/crew.test.ts
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { AGENT_APPS, installStandardApps } from "@bottega/apps/index.ts";
import type { Turn } from "@bottega/core/app.ts";
import { renderFrame, renderWorkspace } from "@bottega/core/render.ts";
import { transcript } from "@bottega/core/roles.ts";
import type { Frame } from "@bottega/core/trajectory.ts";
import type { Workspace, WorkspaceConfig } from "@bottega/core/workspace.ts";
import { HOP_LIMIT, PERSON } from "@bottega/hub/index.ts";
import { Crew, sessions } from "./crew.ts";
import type { Doc, Doing, Entry, Presenter } from "./session.ts";

installStandardApps();

const roots: string[] = [];
process.env.BOTTEGA_HOME = mkdtempSync(join(tmpdir(), "bottega-home-"));
roots.push(process.env.BOTTEGA_HOME);
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** What each agent's session told its front end. */
class Log implements Presenter {
	notes: string[] = [];
	turns: Turn[] = [];
	idle = 0;
	turn(turn: Turn): void {
		this.turns.push(turn);
	}
	action(_entry: Entry): void {}
	note(text: string): void {
		this.notes.push(text);
	}
	show(_doc: Doc): void {}
	busy(what: Doing | null): void {
		if (what === null) this.idle += 1;
	}
}

function project(): WorkspaceConfig {
	const workdir = mkdtempSync(join(tmpdir(), "bottega-crew-"));
	roots.push(workdir);
	mkdirSync(workdir, { recursive: true });
	return { provider: "faux", model: "faux", workdir, apps: [...AGENT_APPS], order: "stable" };
}

/** Until `done` holds, or ten seconds. */
async function until(done: () => boolean, what: string): Promise<void> {
	for (let waited = 0; waited < 10_000 && !done(); waited += 20) {
		await new Promise<void>((resolve) => setTimeout(resolve, 20));
	}
	assert.ok(done(), `timed out waiting for ${what}`);
}

/** Every screen an agent took a step from. */
function screens(ws: Workspace): string[] {
	return ws.frames<Frame>().map((frame) => renderFrame(frame));
}

const post = (channel: string, text: string) => `action: topics_post ${JSON.stringify({ channel, text })}`;
const WAIT = "action: wait {}";

describe("a crew", () => {
	test("the person's mention wakes the lead, who starts @ci and asks it; the answer wakes the lead", async () => {
		const logs = new Map<string, Log>();
		const view = (name: string) => logs.get(name) ?? (logs.set(name, new Log()).get(name) as Log);
		const crew = new Crew(project(), sessions(view, { maxSteps: 4, gatherMs: 20 }));
		const { hub } = crew;
		after(() => crew.stop());
		hub.addAgent("lead", "Own the release. Delegate checks; tell the person where things stand.", PERSON);
		await crew.sync();
		const lead = crew.session("lead")?.ws as Workspace;
		lead.pushScript(
			[
				`action: agents_start ${JSON.stringify({ name: "ci", charter: "Keep the test suite green. Never edit tests/." })}`,
				post("@ci", "run the suite and tell me how it stands"),
			].join("\n"),
		);
		lead.pushScript(WAIT);
		lead.pushScript('action: chat_post {"text": "CI says the suite is green: 12 passed."}');
		lead.pushScript(WAIT);
		crew.watch(30);

		const release = hub.create("release", PERSON, ["lead"]);
		hub.post(release.id, PERSON, "@lead is the suite ready to ship?");

		await until(() => Boolean(crew.session("ci")), "@ci to be opened");
		const ci = crew.session("ci")?.ws as Workspace;
		ci.pushScript(post("@lead", "suite is green: 12 passed"));
		ci.pushScript(WAIT);
		await until(() => transcript(lead).some((turn) => turn.text.startsWith("CI says")), "the lead to tell the person");
		await crew.stop();

		const leadScreens = screens(lead);
		assert.match(leadScreens[0] ?? "", /\ntopics: #release: @user mentioned you — topics_open #release\n/);
		assert.match(leadScreens[0] ?? "", /\n@lead \(you\) — Own the release/, "the roster names the lead as itself");
		assert.match(leadScreens[0] ?? "", /\nOwn the release\. Delegate checks; tell the person where things stand\.\n/);
		const answer = leadScreens.find((screen) => /topics: @ci wrote to you — w\d+/.test(screen));
		assert.ok(answer, "the lead was pointed at @ci's answer");
		assert.match(
			answer,
			/\[\d+\] \d\d:\d\d ci: suite is green: 12 passed\n/,
			"and the topic was drawn in before it looked",
		);

		const ciScreen = screens(ci)[0] ?? "";
		assert.match(ciScreen, /\ntopics: @lead wrote to you — w\d+\n/);
		assert.match(ciScreen, /\nKeep the test suite green\. Never edit tests\/\.\n/, "its charter is on its screen");
		assert.match(ciScreen, /lead: run the suite and tell me how it stands\n/, "its direct topic with the lead is open");
		assert.equal(hub.agent("ci")?.by, "lead");
		assert.equal(hub.agent("lead")?.state, "idle");
	});

	test("two agents that keep answering each other stop at the hop limit, and are told why", async () => {
		const crew = new Crew(
			project(),
			sessions(() => new Log(), { maxSteps: 3, gatherMs: 10 }),
		);
		const { hub } = crew;
		after(() => crew.stop());
		hub.addAgent("ping", "Answer @pong.", PERSON);
		hub.addAgent("pong", "Answer @ping.", PERSON);
		await crew.sync();
		const ping = crew.session("ping")?.ws as Workspace;
		const pong = crew.session("pong")?.ws as Workspace;
		for (let n = 0; n < 8; n += 1) {
			ping.pushScript(post("@pong", `ping ${n}`));
			ping.pushScript(WAIT);
			pong.pushScript(post("@ping", `pong ${n}`));
			pong.pushScript(WAIT);
		}
		const play = hub.create("play", PERSON, ["ping", "pong"]);
		hub.post(play.id, PERSON, "@ping start");
		crew.watch(30);
		const direct = () => hub.history("dm-ping-pong");
		await until(() => direct().length >= HOP_LIMIT, "the pair to reach the limit");
		// Long enough for one more exchange, had anything woken for it.
		await new Promise<void>((resolve) => setTimeout(resolve, 400));
		await crew.stop();

		assert.deepEqual(
			direct().map((said) => said.hops),
			[1, 2, 3, 4, 5, 6],
		);
		// The one the last message was for did not wake; its next screen says why.
		const told = direct().at(-1)?.who === "ping" ? pong : ping;
		const other = told === ping ? "pong" : "ping";
		assert.match(
			renderWorkspace(told),
			new RegExp(`\ntopics: @${other} wrote to you, 6 hops from the person, so it did not wake you — w\\d+\n`),
		);
	});
});
