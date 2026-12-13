/** The chat sheet: what a chat is about — for one about to exist, or one that already does.
 *
 * Three things, because only a person can choose them: which model does the
 * work, how hard it thinks, and which apps the agent may reach. How much screen
 * it gets is bottega's to set, measured and not asked. On a running chat any of
 * them can change without anything being rebuilt: the screen is drawn from the
 * apps every turn, so an app that leaves takes its windows, one that arrives
 * opens its first, and the agent sees the difference on its next screen.
 */

import { Button } from "@bottega/ui/Button.tsx";
import { Chip } from "@bottega/ui/Checkbox.tsx";
import { Modal } from "@bottega/ui/Dialog.tsx";
import { Field, Fields } from "@bottega/ui/Field.tsx";
import { Select } from "@bottega/ui/Select.tsx";
import { useEffect, useRef, useState } from "react";
import { tilde, useShelf } from "../state.ts";
import { ModelPicker, type Picked } from "../ui/ModelPicker.tsx";
import { modelSupportsReasoning, thinkingOptions } from "../ui/thinking.ts";
import type { Saved } from "./keys.ts";

/** `{ workdir }` to start a chat there, `{ session }` to change the one on screen. */
export type Target = { workdir: string } | { session: BottegaSession };

/** What an app that cannot be added yet is waiting for: `Slack needs token — Settings › Apps`. */
const needs = (app: BottegaAppChoice) => `${app.label} needs ${app.missing.join(", ")} — Settings › Apps`;

export function ChatSheet({
	target,
	prefer,
	onClose,
	onStart,
	onSettings,
}: {
	target: Target | null;
	/** What a key just added answers with: the picker comes back pointed at that provider. */
	prefer: Saved | null;
	onClose: () => void;
	/** Start a chat; answers with what went wrong when it could not, so the sheet stays up and says so. */
	onStart: (workdir: string, choice: BottegaConfigPatch) => Promise<string | null>;
	/** Open the settings on a provider's key, and come back here afterwards. */
	onSettings: (focus?: string) => void;
}) {
	const shelf = useShelf();
	const [picked, setPicked] = useState<Picked | null>(null);
	const [thinking, setThinking] = useState<BottegaThinking>("medium");
	const [apps, setApps] = useState<Set<string>>(new Set());
	const [error, setError] = useState("");
	const editing = target && "session" in target ? target.session : null;

	// Each opening starts from the chat being edited, or from the defaults —
	// and only each opening: the catalog is asked again whenever a key or a
	// default changes, and a form somebody is filling in must not start over
	// for that. The catalog is read through a ref so its arrival, not its
	// every refresh, is what the effect waits on.
	const held = useRef(shelf);
	held.current = shelf;
	const ready = shelf !== null;
	useEffect(() => {
		const shelf = held.current;
		if (!target || !ready || !shelf) return;
		const first = shelf.providers[0];
		const base = editing
			? { provider: editing.provider, model: editing.model, thinking: editing.thinking, apps: editing.apps }
			: {
					provider: shelf.suggested?.provider ?? first?.id,
					model: shelf.suggested?.model ?? first?.models[0]?.id,
					thinking: shelf.defaults.thinking,
					apps: shelf.defaults.apps,
				};
		const provider = prefer?.provider ?? base.provider;
		const model = prefer
			? (prefer.model ?? shelf.providers.find((entry) => entry.id === provider)?.models[0]?.id)
			: base.model;
		setPicked(provider && model ? { provider, model } : null);
		setThinking(base.thinking);
		setApps(new Set(base.apps));
		setError("");
	}, [target, ready, prefer, editing]);

	const unready = shelf?.apps.filter((app) => app.missing.length) ?? [];
	const supportsReasoning = modelSupportsReasoning(shelf, picked?.provider, picked?.model);

	const submit = async () => {
		if (!target) return;
		const choice: BottegaConfigPatch = {
			provider: picked?.provider,
			model: picked?.model,
			thinking,
			apps: [...apps],
		};
		if ("workdir" in target) {
			const refused = await onStart(target.workdir, choice);
			if (refused) setError(refused);
			return;
		}
		const result = await window.bottega.configure(choice);
		if (!result.ok) {
			setError(result.error ?? "That could not be applied.");
			return;
		}
		onClose();
	};

	return (
		<Modal
			open={target !== null}
			onClose={onClose}
			title={target && "workdir" in target ? `New chat in ${tilde(target.workdir)}` : "This chat"}
			size="sheet"
			start={
				<Button kind="ghost" onClick={() => onSettings()}>
					Settings…
				</Button>
			}
			note={error ? <span className="error">{error}</span> : null}
			end={
				<>
					<Button kind="ghost" onClick={onClose}>
						Cancel
					</Button>
					<Button kind="primary" onClick={() => void submit()}>
						{editing ? "Apply" : "Start"}
					</Button>
				</>
			}
		>
			<Fields>
				<Field label="Model" htmlFor="setup-model">
					<ModelPicker
						id="setup-model"
						shelf={shelf}
						value={picked}
						onChoose={(next) => setPicked(next)}
						onWant={(want) => onSettings(want.id)}
					/>
				</Field>
				<Field
					label="Reasoning effort"
					htmlFor="setup-thinking"
					hint={!supportsReasoning ? "This model does not use reasoning effort." : undefined}
				>
					<Select
						id="setup-thinking"
						value={thinking}
						items={thinkingOptions(shelf?.thinkingLevels)}
						disabled={!supportsReasoning}
						onChange={setThinking}
					/>
				</Field>
				{/* An app still missing a setting it needs is offered but cannot be
                    ticked, and the line under the chips says what it needs and where
                    to give it — a capability the agent would otherwise find out it
                    does not have by using it. */}
				<Field label="Apps" hint={unready.length ? unready.map(needs).join(" · ") : undefined}>
					<div className="chips">
						{shelf?.apps.map((app) => (
							<Chip
								key={app.id}
								label={app.label}
								title={app.missing.length ? needs(app) : app.about}
								checked={app.required || apps.has(app.id)}
								disabled={app.required || app.missing.length > 0}
								onChange={(on) => {
									const next = new Set(apps);
									if (on) next.add(app.id);
									else next.delete(app.id);
									setApps(next);
								}}
							/>
						))}
					</div>
				</Field>
			</Fields>
		</Modal>
	);
}
