/** Which step is being looked at, and the frame that is. */

import { useCallback, useLayoutEffect, useRef, useState } from "react";

/**
 * Number requests so a slow answer to an old click is dropped. Reset before
 * paint on a chat switch so a frame from the last chat never shows in the new one.
 */
export function useFrames(key: string | null) {
	const [viewing, setViewing] = useState<number | null>(null);
	const [replay, setReplay] = useState<BottegaInspect | null>(null);
	const [loading, setLoading] = useState(false);
	const [inspecting, setInspecting] = useState<BottegaInspect | null>(null);
	const pick = useRef(0);

	/** Back to now: whatever was being looked at is let go of. */
	const leave = useCallback(() => {
		pick.current += 1;
		setViewing(null);
		setReplay(null);
		setLoading(false);
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the chat changes, and only then
	useLayoutEffect(() => {
		leave();
		setInspecting(null);
	}, [key]);

	const selectFrame = useCallback(async (step: number | null) => {
		const mine = ++pick.current;
		setViewing(step);
		setReplay(null);
		setLoading(true);
		const view = await window.bottega.inspect(step).catch(() => null);
		if (mine !== pick.current) return;
		setLoading(false);
		if (step == null) {
			setInspecting((was) => (was && view?.live && view.step == null ? view : was));
			return;
		}
		if (!view || view.live || view.step !== step) return;
		setReplay(view);
		setInspecting((was) => (was ? view : was));
	}, []);
	const openInspect = useCallback(async () => {
		const mine = pick.current;
		const view = await window.bottega.inspect(viewing).catch(() => null);
		if (mine !== pick.current || !view || view.step !== viewing || view.live !== (viewing == null)) return;
		setInspecting(view);
	}, [viewing]);
	const closeInspect = useCallback(() => setInspecting(null), []);

	return { viewing, replay, loading, inspecting, selectFrame, openInspect, closeInspect, leave };
}
