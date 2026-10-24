/** The context, as one bar: every window's share of this turn's prompt, in paint order. */

import { tokens } from "./format.ts";

export function Meter({
	windows,
	screen,
	onPick,
}: {
	windows: BottegaWindow[];
	screen: BottegaScreen;
	onPick: (id: string) => void;
}) {
	const free = Math.max(0, screen.budget - screen.used);
	// The bar is one scale from end to end: the budget, unless the windows spent
	// past it, and then the tick says where the budget ran out.
	const scale = Math.max(screen.budget, screen.used);
	return (
		<div className="meter">
			<div className="track">
				{windows
					.filter((win) => win.onScreen && win.view.cost > 0)
					.map((win) => (
						<button
							type="button"
							key={win.id}
							className="seg"
							style={{ flex: `${win.view.cost} 0 0`, background: `var(--${win.app}, var(--ink3))` }}
							title={`${win.id} ${win.app} ${win.title} · ~${tokens(win.view.cost)} tok`}
							onClick={() => onPick(win.id)}
						/>
					))}
				{free > 0 ? (
					<div className="free" style={{ flex: `${free} 0 0` }} title={`${tokens(free)} tokens unspent`} />
				) : null}
				<div className="tick" style={{ left: `${(screen.budget / scale) * 100}%` }} />
			</div>
			<span className="budget" title="The screen's budget">
				{tokens(screen.budget)} tok
			</span>
		</div>
	);
}
