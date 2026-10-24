/** The standard apps, as a set.
 *
 * Core defines what an app is and ships none. A runtime that wants the usual
 * desktop — a conversation, a listing of the workdir, an editor, a terminal,
 * the agent's notes and plan, its journal — installs this set once, before it
 * opens a workspace. One that wants something else registers its own. Slack is
 * not here: it is a service with an account, and a runtime that offers it
 * registers `@bottega/app-slack` beside this set.
 */

import { fileURLToPath } from "node:url";
import { agents } from "@bottega/app-agents/index.ts";
import { board } from "@bottega/app-board/index.ts";
import { charter } from "@bottega/app-charter/index.ts";
import { chat } from "@bottega/app-chat/index.ts";
import { editor } from "@bottega/app-editor/index.ts";
import { files } from "@bottega/app-files/index.ts";
import { journal } from "@bottega/app-journal/index.ts";
import { notes_app as notes } from "@bottega/app-notes/index.ts";
import { tasks } from "@bottega/app-tasks/index.ts";
import { terminal } from "@bottega/app-terminal/index.ts";
import { topics } from "@bottega/app-topics/index.ts";
import { type AppDef, registerApps } from "@bottega/core/app.ts";

/** The apps a chat works with. */
const WORKING: AppDef[] = [chat, files, editor, terminal, notes, tasks, journal, board];

/** Every standard app, in catalog order: a chat's, then what an agent adds. */
export const STANDARD_APPS: AppDef[] = [...WORKING, topics, agents, charter];

/**
 * The apps a new workspace enables unless told otherwise: all a chat works
 * with. Every one is local — a file, a directory, a process, a list kept with
 * the project — so a run with nobody watching, a benchmark, can run them all,
 * and the board is a list the agent alone can keep as well as one it shares.
 */
export const DEFAULT_APPS: string[] = WORKING.map((app) => app.name);

/**
 * An agent's session (`docs/agents.md`): a chat's apps, the topics it shares
 * with the others, the roster, and its charter.
 */
export const AGENT_APPS: string[] = [...DEFAULT_APPS, topics.name, agents.name, charter.name];

/** Register the standard set with core. Idempotent. */
export function installStandardApps(): void {
	registerApps(...STANDARD_APPS);
}

/**
 * Where the apps that ship as nothing but a manifest live: `apps/<name>/agent-app.json`,
 * one file each — git, GitHub, Linear, Notion, Jira, Calendar, Gmail. They are
 * packages like any a person installs, and a host loads them the same way;
 * shipping one is putting its manifest here.
 */
export const SHIPPED = fileURLToPath(new URL("../", import.meta.url));
