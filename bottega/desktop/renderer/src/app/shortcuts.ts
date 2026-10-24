/** The keyboard and the menu bar: what a key or an item does to the page. */

import { useEffect, useRef } from "react";
import { useCommand } from "../state.ts";

export interface Shortcuts {
	/** A dialog is up: it takes the keyboard, and closes itself. */
	dialog: boolean;
	steps: number[];
	viewing: number | null;
	inspecting: boolean;
	doc: boolean;
	busy: boolean;
	selectFrame(step: number | null): void;
	closeInspect(): void;
	closeDoc(): void;
	toggleSettings(): void;
	toggleRail(): void;
	openInspect(): void;
}

/** Whether a key press belongs to something a person is typing into. */
function typing(target: EventTarget | null): boolean {
	return (
		target instanceof HTMLInputElement ||
		target instanceof HTMLTextAreaElement ||
		(target instanceof HTMLElement && target.isContentEditable)
	);
}

/**
 * Esc closes what is up — or stops the agent, when nothing is up. ← and →
 * walk the steps. Neither the stop nor the steps happen while something that
 * takes typing has the focus.
 * The listener is subscribed once and reads the page through a ref, so a tick
 * of the state does not tear it down and put it back.
 */
export function useShortcuts(at: Shortcuts): void {
	const live = useRef(at);
	live.current = at;
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			const page = live.current;
			if (page.dialog) return;
			if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !typing(event.target)) {
				const list = page.steps;
				if (!list.length) return;
				event.preventDefault();
				// `null` is "now", one past the last step.
				const here = page.viewing == null ? list.length : list.indexOf(page.viewing);
				const next = event.key === "ArrowLeft" ? Math.max(0, here - 1) : Math.min(list.length, here + 1);
				const step = next >= list.length ? null : (list[next] ?? null);
				if (step !== page.viewing) page.selectFrame(step);
				return;
			}
			if (event.key !== "Escape") return;
			if (page.inspecting) return page.closeInspect();
			if (page.doc) return page.closeDoc();
			// In a field, Esc is the typing's — it is how an input method puts its
			// candidates away — and a stopped turn cannot be taken back.
			if (page.busy && !typing(event.target)) void window.bottega.interrupt();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);
	// The menu bar: its items are the page's, and it only says which was chosen.
	const onCommand = useRef((command: string) => {
		const page = live.current;
		if (command === "settings") page.toggleSettings();
		else if (command === "toggle-rail") page.toggleRail();
		else if (command === "inspect") page.openInspect();
	});
	useCommand(onCommand.current);
}
