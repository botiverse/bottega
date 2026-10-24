/** A list of rows: what each is, what is there, what can be done about it. */

import type { ReactNode } from "react";
import { Button } from "./Button.tsx";

export function Row({
	name,
	what,
	actions,
	open,
	note,
	bad,
	detail,
	dim,
}: {
	name: ReactNode;
	what?: ReactNode;
	actions?: ReactNode;
	open?: boolean;
	/** A sentence under the row: what went wrong, or where things stand. */
	note?: string;
	/** The note is a problem, and reads as one. Default: it is not. */
	bad?: boolean;
	/** What takes more than the row's one line, drawn under it at full width. */
	detail?: ReactNode;
	dim?: boolean;
}) {
	return (
		<div className={`item${open ? " open" : ""}`}>
			<span className="item-name">{name}</span>
			<span className={`item-what${dim ? " dim" : ""}`}>{what}</span>
			<span className="item-do">{actions}</span>
			{note ? <span className={`item-note${bad ? " error" : ""}`}>{note}</span> : null}
			{detail ? <div className="item-detail">{detail}</div> : null}
		</div>
	);
}

export function ListHeading({ children }: { children: ReactNode }) {
	return <div className="list-heading">{children}</div>;
}

/** The last row of a list: the way to add to it. */
export function AddRow({ label, onClick }: { label: string; onClick: () => void }) {
	return (
		<div className="item item-add">
			<Button kind="ghost" onClick={onClick}>
				+ {label}
			</Button>
		</div>
	);
}

/** What a pane says about itself, above its rows. */
export function PaneHead({ title, description }: { title: string; description?: string }) {
	return (
		<div className="pane-head">
			<div className="pane-title">{title}</div>
			{description ? <div className="pane-desc">{description}</div> : null}
		</div>
	);
}
