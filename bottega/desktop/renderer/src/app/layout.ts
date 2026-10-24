/** How wide the columns are, and whether the rail is out: the person's, remembered. */

import { useCallback, useEffect, useRef, useState } from "react";
import { useStored } from "../state.ts";

/**
 * The chat list folds; the conversation and the screen do not. Those two are
 * the app — one is the half you are in and the other is the half you are
 * watching — and a pane you can lose the whole point of the app behind is a
 * setting nobody wants twice. The widths are yours.
 */
interface Layout {
	rail: number;
	/** `null` is "half of what is left", which follows the window as it resizes. */
	conversation: number | null;
	noRail: boolean;
}
// The key is versioned so a changed default reaches somebody who already has a
// width remembered — this is the only way a default is ever seen twice.
const LAYOUT = "bottega.layout.v2";
/** Neither screen is drawn narrower than this, whatever was dragged. */
const NARROWEST = 300;

export function useLayout() {
	const [layout, setLayout] = useStored<Layout>(LAYOUT, { rail: 244, conversation: null, noRail: false });
	const live = useRef(layout);
	live.current = layout;
	// A resize changes nothing remembered, only what it comes to: it re-renders.
	const [, tick] = useState(0);
	const conversationWidth = useCallback((at: Layout) => {
		const room = window.innerWidth - (at.noRail ? 0 : at.rail);
		// A remembered width is kept only as far as the window allows: the agent's
		// screen is the other half of the app, and keeps room to be read.
		return Math.max(NARROWEST, Math.min(at.conversation ?? Math.round(room / 2), room - NARROWEST));
	}, []);
	// Worked out on every render rather than in the effect, so that a resize,
	// which only re-renders, moves the column as a drag does.
	const conversation = conversationWidth(layout);
	useEffect(() => {
		const root = document.documentElement;
		root.style.setProperty("--rail", `${layout.rail}px`);
		root.style.setProperty("--conversation", `${conversation}px`);
		document.body.classList.toggle("no-rail", layout.noRail);
	}, [layout.rail, layout.noRail, conversation]);
	useEffect(() => {
		const onResize = () => tick((n) => n + 1);
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, []);
	/** A grip's drag: the width follows the pointer, and is remembered when it lets go. */
	const drag =
		(key: "rail" | "conversation", min: number, max: number) => (event: React.PointerEvent<HTMLDivElement>) => {
			event.preventDefault();
			const grip = event.currentTarget;
			const startX = event.clientX;
			const startWidth = key === "conversation" ? conversationWidth(live.current) : live.current.rail;
			grip.classList.add("dragging");
			const move = (moved: PointerEvent) => {
				const width = Math.max(min, Math.min(max, startWidth + moved.clientX - startX));
				live.current = { ...live.current, [key]: width };
				// What is remembered is where the grip stopped, not where the pointer went.
				if (key === "conversation") live.current.conversation = conversationWidth(live.current);
				const root = document.documentElement;
				root.style.setProperty("--rail", `${live.current.rail}px`);
				root.style.setProperty("--conversation", `${conversationWidth(live.current)}px`);
			};
			const up = () => {
				grip.classList.remove("dragging");
				window.removeEventListener("pointermove", move);
				window.removeEventListener("pointerup", up);
				setLayout(live.current);
			};
			window.addEventListener("pointermove", move);
			window.addEventListener("pointerup", up);
		};
	const toggleRail = useCallback(() => setLayout({ ...live.current, noRail: !live.current.noRail }), [setLayout]);
	return { layout, toggleRail, drag };
}
