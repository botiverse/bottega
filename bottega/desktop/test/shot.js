/** Open a session in the real app and photograph it.
 *
 * This is the whole test rig, and it is deliberately not a mock: it imports the
 * app's own main process, so the window, the IPC, the agent and the page are the
 * ones that ship. It clicks what a person would click.
 *
 *     node_modules/.bin/electron test/shot.js <workdir> <session> [--say "..."] [--out shot.png]
 */

import { writeFileSync } from "node:fs";
import { app, BrowserWindow, nativeTheme } from "electron";
import "../main/main.js";

if (process.argv.includes("--dark")) nativeTheme.themeSource = "dark";
if (process.argv.includes("--light")) nativeTheme.themeSource = "light";

/** Flags that take a value, so the value is never mistaken for a positional. */
const VALUED = new Set(["--out", "--say", "--click", "--scroll", "--wait"]);
const positionals = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
	const arg = argv[i] ?? "";
	if (VALUED.has(arg) && argv[i + 1] && !argv[i + 1]?.startsWith("-")) i += 1;
	else if (!arg.startsWith("-") && !arg.endsWith("shot.js")) positionals.push(arg);
}
const [workdir, session] = positionals;
const outFlag = argv.indexOf("--out");
const out = (outFlag >= 0 ? argv[outFlag + 1] : undefined) ?? "shot.png";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Anything thrown in here would otherwise be an unhandled rejection in a process
// with an open window, which does not exit — a test that hangs instead of failing.
process.on("unhandledRejection", (error) => {
	console.error(error);
	app.exit(1);
});

app.whenReady().then(async () => {
	const win = BrowserWindow.getAllWindows()[0];
	if (!win) throw new Error("the app opened no window");
	// `once` after the event has already fired waits forever, and whether it has
	// is a race with how long the main process took to get here.
	if (win.webContents.isLoading()) {
		await new Promise((resolve) => win.webContents.once("did-finish-load", () => resolve(undefined)));
	}
	// Panes remember whether they were folded, which would make one screenshot
	// depend on the last one. A photograph starts from the defaults. Every
	// version of the key goes: the page bumps its suffix when a default changes,
	// and a rig that names one version stops working at the next.
	await win.webContents.executeJavaScript(`
		(() => {
			try {
				for (const key of Object.keys(localStorage)) if (key.startsWith("bottega.layout")) localStorage.removeItem(key);
			} catch {}
		})()
	`);
	win.webContents.reload();
	await new Promise((resolve) => win.webContents.once("did-finish-load", () => resolve(undefined)));
	await wait(500);

	// `--click <selector>` and `--scroll <selector>`, as many times as they are
	// given: what a person would press before the photo. More than one because some of this app is two
	// presses deep — the key panel is reached from the model picker — and a rig
	// that can only click once can only photograph the front of it.
	const clicks = async () => {
		for (let i = 0; i < argv.length; i += 1) {
			if (argv[i] === "--click") {
				await win.webContents.executeJavaScript(`document.querySelector(${JSON.stringify(argv[i + 1])}).click()`);
				await wait(500);
			}
			// `--scroll <selector>`: bring a card into the photograph, for a screen
			// taller than the window.
			if (argv[i] === "--scroll") {
				await win.webContents.executeJavaScript(
					`document.querySelector(${JSON.stringify(argv[i + 1])}).scrollIntoView({ block: "start" })`,
				);
				await wait(300);
			}
		}
	};

	// No directory: photograph the way in.
	if (!workdir) {
		await wait(600);
		await clicks();
		writeFileSync(out, (await win.webContents.capturePage()).toPNG());
		console.log(`wrote ${out}`);
		app.exit(0);
		return;
	}

	// What a person would click: the chat's row in the rail.
	const key = JSON.stringify(`${workdir}::${session ?? ""}`);
	await win.webContents.executeJavaScript(`
		(() => {
			const row = document.querySelector('.chat-row[data-key=' + JSON.stringify(${key}) + ']');
			if (!row) throw new Error("no chat row for " + ${key});
			row.click();
		})()
	`);
	await wait(1400);

	// `--say <text>`: type it and let the session run, which is the only way to
	// find out whether the live half works.
	const sayAt = process.argv.indexOf("--say");
	if (sayAt > 0) {
		await win.webContents.executeJavaScript(`
			(() => {
				const input = document.getElementById("input");
				input.value = ${JSON.stringify(process.argv[sayAt + 1] ?? "hello")};
				document.getElementById("composer").requestSubmit();
			})()
		`);
		// How long to give the model: a real provider answers in seconds, some in
		// tens of them; `--wait <ms>` says which.
		const waitAt = argv.indexOf("--wait");
		await wait(waitAt >= 0 ? Number(argv[waitAt + 1]) || 3500 : 3500);
	}

	await clicks();

	const image = await win.webContents.capturePage();
	writeFileSync(out, image.toPNG());
	console.log(`wrote ${out}`);
	app.exit(0);
});
