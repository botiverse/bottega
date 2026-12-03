/** Everything that is true of the chat rather than said in it: where it is, what is answering, what it costs. */

import { Chevron } from "@bottega/ui/glyphs.tsx";
import { Select } from "@bottega/ui/Select.tsx";
import { tilde, useShelf } from "../state.ts";
import { modelSupportsReasoning, thinkingOptions } from "../ui/thinking.ts";
import { tokens } from "./format.ts";

export function Status({
	session,
	shown,
	viewing,
	spending,
	onConfigure,
}: {
	session: BottegaSession;
	shown: BottegaScreen;
	viewing: number | null;
	spending: { cost: number; cached: number } | null;
	onConfigure: () => void;
}) {
	const shelf = useShelf();
	const supportsReasoning = modelSupportsReasoning(shelf, session.provider, session.model);
	const cost = [
		`${tokens(shown.used)} / ${tokens(shown.budget)} tok`,
		viewing != null ? `viewing step ${viewing}` : `step ${session.step}`,
		spending ? `cache ${Math.round(spending.cached * 100)}%` : null,
		spending ? `$${spending.cost.toFixed(3)}` : null,
	]
		.filter(Boolean)
		.join(" · ");
	return (
		<footer className="status">
			<span className="path" title={session.workdir}>
				{tilde(session.workdir)}
			</span>
			<button type="button" className="chip" title="This chat's settings" onClick={onConfigure}>
				{session.model}
				<Chevron />
			</button>
			{supportsReasoning ? (
				<Select
					bare
					side="top"
					className="chip"
					title="Reasoning effort"
					value={session.thinking}
					items={thinkingOptions(shelf?.thinkingLevels)}
					onChange={(thinking) => void window.bottega.configure({ thinking })}
				/>
			) : null}
			<span className="spent">{cost}</span>
		</footer>
	);
}
