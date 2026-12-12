/** The frame: a rail of chats, a conversation, the agent's screen, and what sits over them.
 *
 * There is no local model of the session. Every state arrives whole from the
 * main process and this tree's whole job is to look like it. What is kept here
 * is what the person did to the page: which step they are looking at, which
 * dialog is up, how wide the columns are.
 */

import { Button } from "@bottega/ui/Button.tsx";
import type { Host } from "@bottega/ui/view.ts";
import { useSame } from "@bottega/ui/view.ts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ChatSheet, type Target } from "../sheets/ChatSheet.tsx";
import { useKeys } from "../sheets/keys.ts";
import { Settings, type SettingsRequest } from "../sheets/Settings.tsx";
import { refreshChats, useBottegaState, useChats, useShelf } from "../state.ts";
import { Doc, inspectRoles, inspectTitle } from "./Doc.tsx";
import { FrameStrip } from "./FrameStrip.tsx";
import { useFrames } from "./frames.ts";
import { useLayout } from "./layout.ts";
import { Meter } from "./Meter.tsx";
import { Rail } from "./Rail.tsx";
import { HandScreen, Screen } from "./Screen.tsx";
import { Status } from "./Status.tsx";
import { saying } from "./saying.ts";
import { useShortcuts } from "./shortcuts.ts";
import { Toolbar } from "./Toolbar.tsx";
import { resolve } from "./views.ts";

/** What the runtime lends the panels beyond the state: a way out to a browser, a way to stop. */
const openExternal = (url: string) => void window.bottega.openExternal(url);
const interrupt = () => void window.bottega.interrupt();
type Note = Host["notes"][number];
const sameNotes = (a: Note[], b: Note[]) =>
	a.length === b.length &&
	a.every((note, i) => note.id === b[i]?.id && note.text === b[i]?.text && note.after === b[i]?.after);
const sameBusy = (a: Host["busy"], b: Host["busy"]) => a?.verb === b?.verb && a?.detail === b?.detail;

export function App() {
	const state = useBottegaState();
	const shelf = useShelf();
	const chats = useChats();
	const { layout, toggleRail, drag } = useLayout();
	const keys = useKeys();
	const key = state?.key ?? null;
	const frames = useFrames(key);
	const { viewing, replay, loading, inspecting, selectFrame, openInspect, closeInspect } = frames;

	const [doc, setDoc] = useState<BottegaDoc | null>(null);
	const [error, setError] = useState("");
	const [sheet, setSheet] = useState<Target | null>(null);
	const [prefer, setPrefer] = useState<{ provider: string; model: string | null } | null>(null);
	const [settings, setSettings] = useState<SettingsRequest | null>(null);

	// A different chat is a different everything: a document from the last one goes.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the chat changes, and only then
	useEffect(() => setDoc(null), [key]);
	// A document the agent's commands produced (`/screen`, `/journal`).
	const stateDoc = state?.doc ?? null;
	useEffect(() => {
		if (stateDoc) setDoc(stateDoc);
	}, [stateDoc]);
	useEffect(() => {
		document.body.classList.toggle("empty", !state);
		document.body.classList.toggle("scrubbing", viewing != null);
	}, [state, viewing]);
	// The rail lists what is on disk, and its rows carry a step count and a busy
	// dot: it is asked again whenever a chat could have appeared or moved.
	const step = state?.session.step;
	const busy = state?.busy;
	// biome-ignore lint/correctness/useExhaustiveDependencies: `busy` and `key` are triggers, not inputs
	useEffect(() => {
		void refreshChats();
	}, [key, step, busy]);

	/** Show or start a chat; what went wrong, if it did, so the sheet that asked can say so. */
	const open = useCallback(async (what: BottegaOpenRequest) => {
		setError("");
		const result = await window.bottega.open(what);
		if (!result.ok) setError(result.error);
		return result.ok ? null : result.error;
	}, []);
	const send = useCallback(
		(text: string) => {
			frames.leave();
			void window.bottega.send(text);
		},
		[frames.leave],
	);

	useShortcuts({
		dialog: Boolean(settings || sheet),
		steps: state?.steps ?? replay?.steps ?? [],
		viewing,
		inspecting: inspecting !== null,
		doc: doc !== null,
		busy: Boolean(busy),
		selectFrame: (at) => void selectFrame(at),
		closeInspect,
		closeDoc: () => setDoc(null),
		toggleSettings: () => setSettings((was) => (was ? null : { section: "providers" })),
		toggleRail,
		openInspect: () => void openInspect(),
	});

	const frame = viewing != null && replay?.step === viewing ? replay : null;
	const frameNotice =
		viewing != null && !frame ? (loading ? `Loading step ${viewing}…` : `Step ${viewing} is unavailable.`) : null;
	const inspectedFrame = viewing != null ? frame : inspecting?.live ? inspecting : null;
	const windows = viewing != null ? frame?.windows : state?.windows;
	// Each window's view, looked up once. The agent's screen shows the step being
	// looked at; the person's screen is always now — a person acts on the world
	// as it is, and a frame is a record of what the model saw, not of them.
	const drawn = useMemo(() => resolve(windows ?? []), [windows]);
	const live = state?.windows;
	const liveDrawn = useMemo(() => resolve(live ?? []), [live]);
	const shown = (viewing != null ? frame?.screenView : state?.screen) ?? null;
	const steps = state?.steps ?? replay?.steps ?? [];
	// The chat's name is what was first said in it, as the rail knows it: the page
	// reads no window's data.
	const session = state?.session;
	const opening = chats?.projects
		.find((project) => project.workdir === session?.workdir)
		?.sessions.find((entry) => entry.id === session?.id)?.opening;

	// The app the person talks through, so a post there is said to be a reply.
	const conversation = shelf?.apps.find((app) => app.required)?.id;
	const feed = state?.feed;
	const notes = useSame(
		useMemo(
			() =>
				(feed ?? [])
					.filter((item): item is Extract<BottegaFeedItem, { kind: "note" }> => item.kind === "note")
					.map((item) => ({ id: item.id, text: item.note, after: item.after })),
			[feed],
		),
		sameNotes,
	);
	const doing = useSame(
		useMemo(() => (busy ? saying(busy, conversation) : null), [busy, conversation]),
		sameBusy,
	);
	/** What the runtime lends the panels: speaking, the busy line, its asides, the way out to a browser. */
	const host = useMemo<Host>(() => ({ say: send, busy: doing, notes, interrupt, openExternal }), [send, doing, notes]);

	/** Leave the sheet for the settings, and come back to it afterwards. */
	const sheetToSettings = (focus?: string) => {
		const was = sheet;
		setSheet(null);
		setSettings({
			section: "providers",
			focus,
			back: (saved) => {
				setPrefer(saved);
				setSheet(was);
			},
		});
	};

	return (
		<>
			<div className="frame">
				<Rail
					active={key}
					onOpen={(workdir, session) => void open({ workdir, session })}
					onNew={(workdir) => {
						setPrefer(null);
						setSheet({ workdir });
					}}
					onPickFolder={async () => {
						// A folder with a chat in it opens that chat; one without gets the
						// sheet, the same way ＋ does — the first chat in a project is not a
						// different kind of chat from the second.
						const picked = await window.bottega.pickFolder();
						if (!picked) return;
						if (picked.sessions[0]) await open({ workdir: picked.workdir, session: picked.sessions[0].id });
						else {
							setPrefer(null);
							setSheet({ workdir: picked.workdir });
						}
					}}
					onSettings={() => setSettings({ section: "providers" })}
				/>
				<div className="main">
					<Toolbar
						title={state ? (opening || "New chat").slice(0, 60) : "bottega"}
						subtitle={session?.id}
						noRail={layout.noRail}
						onToggleRail={toggleRail}
						onInspect={() => void openInspect()}
					/>
					<main className="stage">
						{state ? (
							<>
								{/* Two screens on one world, and one kind of card on both. The person's:
								    the windows of the apps that give them a hand in it, the conversation
								    among them. The agent's: what the model is looking at, drawn to read. */}
								<section className="human">
									<div className="screen-head">Your screen</div>
									<HandScreen drawn={liveDrawn} host={host} />
								</section>
								<section className="agent">
									<div className="screen-head">
										The agent's screen <span className="dim">{viewing != null ? `· step ${viewing}` : "· now"}</span>
									</div>
									<FrameStrip steps={steps} selected={viewing} onSelect={(at) => void selectFrame(at)} />
									{frameNotice ? (
										<p className="dim" role="status">
											{frameNotice}
										</p>
									) : (
										<>
											{shown ? (
												<Meter
													windows={windows ?? []}
													screen={shown}
													onPick={(id) =>
														document
															.getElementById(`win-${id}`)
															?.scrollIntoView({ behavior: "smooth", block: "center" })
													}
												/>
											) : null}
											<Screen drawn={drawn} step={viewing ?? state.session.step} />
										</>
									)}
								</section>
								<div
									className="grip"
									id="grip-chat"
									title="Drag to resize"
									onPointerDown={drag("conversation", 300, 1200)}
								/>
							</>
						) : (
							<div className="nothing">
								<div>
									<h1>bottega</h1>
									<p>An agent whose context is a screen of windows. This is that screen.</p>
									<p className="dim">Pick a chat on the left, or open a folder to start one.</p>
									{!chats || chats.keyed ? null : (
										<p className="no-keys">
											Nothing can answer yet.{" "}
											<Button kind="ghost" onClick={() => setSettings({ section: "providers" })}>
												Add an API key…
											</Button>
										</p>
									)}
									{error ? <p className="error">{error}</p> : null}
								</div>
							</div>
						)}
					</main>
				</div>
				{state ? (
					<Status
						session={state.session}
						shown={shown}
						viewing={viewing}
						spending={state.spending}
						onConfigure={() => {
							setPrefer(null);
							setSheet({ session: state.session });
						}}
					/>
				) : (
					<footer className="status" />
				)}
				<div className="grip rail-grip" id="grip-rail" title="Drag to resize" onPointerDown={drag("rail", 168, 420)} />
			</div>

			{inspecting ? (
				<Doc
					title={inspectedFrame ? inspectTitle(inspectedFrame) : "As the model saw it"}
					content={
						inspectedFrame
							? inspectRoles(inspectedFrame)
							: (frameNotice ?? (loading ? "Loading…" : "Screen is unavailable."))
					}
					steps={steps}
					selected={viewing}
					onSelect={(at) => void selectFrame(at)}
					onClose={closeInspect}
				/>
			) : doc ? (
				<Doc title={doc.title} content={doc.body} onClose={() => setDoc(null)} />
			) : null}

			<ChatSheet
				target={sheet}
				prefer={prefer}
				onClose={() => setSheet(null)}
				onStart={async (workdir, choice) => {
					const refused = await open({ workdir, choice });
					if (!refused) setSheet(null);
					return refused;
				}}
				onSettings={sheetToSettings}
			/>
			<Settings
				request={settings}
				keys={keys}
				onClose={() => {
					const back = settings?.back;
					setSettings(null);
					back?.(keys.takeSaved());
				}}
			/>
		</>
	);
}
