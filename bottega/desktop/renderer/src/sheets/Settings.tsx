/** The settings page: everything about this machine, in three panes.
 *
 * Providers — the keys, and the endpoints of your own. New chats — what a chat
 * starts with when nobody chose otherwise. Apps — which of them a new chat
 * gets, and what each one needs from you: a form drawn from the app's own
 * declaration, so an app that wants a token and an endpoint gets a token
 * field and an endpoint field without this page knowing what it is for. The
 * keys and the secrets go to one file and the preferences to two others; the
 * page does not say so, because to a person they are all settings.
 */

import { Button } from "@bottega/ui/Button.tsx";
import { Checkbox } from "@bottega/ui/Checkbox.tsx";
import { Modal } from "@bottega/ui/Dialog.tsx";
import { Field, Fields, TextInput } from "@bottega/ui/Field.tsx";
import { PaneHead, Row } from "@bottega/ui/List.tsx";
import { Nav, Pane } from "@bottega/ui/Nav.tsx";
import { Select } from "@bottega/ui/Select.tsx";
import { useEffect, useState } from "react";
import { EFFORT, patchShelf, refreshShelf, SIZES, short, useShelf } from "../state.ts";
import { ModelPicker } from "../ui/ModelPicker.tsx";
import type { Keys, Saved } from "./keys.ts";
import { Providers } from "./Providers.tsx";

export type Section = "providers" | "defaults" | "apps";
const SECTIONS: { id: Section; label: string; description: string }[] = [
	{ id: "providers", label: "Providers", description: "The services bottega can talk to, and the keys it talks with." },
	{
		id: "defaults",
		label: "New chats",
		description: "What a new chat starts with. Each chat can still be set on its own.",
	},
	{
		id: "apps",
		label: "Apps",
		description: "Which apps a new chat has, and what each one needs. Each chat can still add or drop one.",
	},
];

/** How the page was opened: which pane, and whether a provider's row should be open for a key. */
export interface SettingsRequest {
	section: Section;
	focus?: string;
	/** Where to go afterwards — the chat sheet, with the provider a key was just added for. */
	back?: (saved: Saved | null) => void;
}

/**
 * Write a change to what new chats start with. The page shows it at once and
 * the catalog is asked again behind it, so what is drawn never empties.
 */
async function saveDefaults(patch: BottegaDefaultsPatch) {
	patchShelf((held) => ({
		...held,
		...(patch.context !== undefined ? { context: patch.context } : {}),
		...(patch.provider && patch.model !== undefined
			? { suggested: { provider: patch.provider, model: patch.model } }
			: {}),
		defaults: {
			...held.defaults,
			...(patch.thinking !== undefined ? { thinking: patch.thinking } : {}),
			...(patch.apps !== undefined ? { apps: patch.apps } : {}),
			...(patch.features !== undefined ? { features: patch.features } : {}),
		},
	}));
	await window.bottega.setDefaults(patch);
	await refreshShelf();
}

function NewChats({ shelf }: { shelf: BottegaCatalog | null }) {
	const picked = shelf?.suggested?.model ? { provider: shelf.suggested.provider, model: shelf.suggested.model } : null;
	const model = shelf?.providers
		.find((provider) => provider.id === picked?.provider)
		?.models.find((entry) => entry.id === picked?.model);
	const ceiling = model?.context || Infinity;
	const sizes = SIZES.filter((size) => size <= ceiling);
	if (shelf && !sizes.includes(shelf.context)) sizes.push(shelf.context);
	return (
		<Fields>
			<Field label="Model" htmlFor="settings-model">
				<ModelPicker
					id="settings-model"
					shelf={shelf}
					value={picked}
					onChoose={(next) => void saveDefaults(next)}
					onWant={() => {}}
				/>
			</Field>
			<Field label="Context" htmlFor="settings-context">
				<Select
					id="settings-context"
					value={shelf?.context ?? null}
					onChange={(context) => void saveDefaults({ context })}
					items={sizes.sort((a, b) => a - b).map((size) => ({ value: size, label: `${short(size)} tokens` }))}
				/>
			</Field>
			<Field
				label="Reasoning"
				htmlFor="settings-thinking"
				hint={model && !model.reasoning ? "This model has no reasoning setting." : undefined}
			>
				<Select
					id="settings-thinking"
					value={shelf?.defaults.thinking ?? null}
					onChange={(thinking) => void saveDefaults({ thinking })}
					items={(shelf?.thinking ?? []).map((level) => ({ value: level, label: EFFORT[level] ?? level }))}
				/>
			</Field>
			<Advanced shelf={shelf} />
		</Fields>
	);
}

/**
 * The features: switches the harness works without, each saying what it
 * measured. Behind a dialog of their own, like an app's settings: a person
 * who has not asked what they are should not be choosing among them on the
 * way past, and the row only says how many are on.
 */
function Advanced({ shelf }: { shelf: BottegaCatalog | null }) {
	const [open, setOpen] = useState(false);
	if (!shelf?.features.length) return null;
	const on = shelf.features.filter((feature) => shelf.defaults.features.includes(feature.id));
	return (
		<Field
			label="Advanced"
			htmlFor="settings-advanced"
			hint={on.length ? `On: ${on.map((feature) => feature.title).join(", ")}.` : "Nothing turned on."}
		>
			<div>
				<Button id="settings-advanced" data-configure="features" onClick={() => setOpen(true)}>
					Configure
				</Button>
			</div>
			{open ? <Features shelf={shelf} onClose={() => setOpen(false)} /> : null}
		</Field>
	);
}

/** The features as a form: one row each, with what it does and what it measured; Save keeps the set. */
function Features({ shelf, onClose }: { shelf: BottegaCatalog; onClose: () => void }) {
	const [draft, setDraft] = useState<string[]>(() => [...shelf.defaults.features]);
	const [busy, setBusy] = useState(false);
	const save = async () => {
		setBusy(true);
		await saveDefaults({ features: draft });
		setBusy(false);
		onClose();
	};
	return (
		<Modal
			open
			onClose={onClose}
			title="Advanced"
			size="sheet"
			className="configure"
			end={
				<>
					<Button kind="ghost" onClick={onClose}>
						Cancel
					</Button>
					<Button kind="primary" disabled={busy} onClick={() => void save()}>
						Save
					</Button>
				</>
			}
		>
			<Fields className="app-form">
				{shelf.features.map((feature) => (
					<Field key={feature.id} label={feature.title} hint={feature.description}>
						<Checkbox
							label={draft.includes(feature.id) ? "On" : "Off"}
							checked={draft.includes(feature.id)}
							onChange={(next) => setDraft(next ? [...draft, feature.id] : draft.filter((id) => id !== feature.id))}
						/>
					</Field>
				))}
			</Fields>
		</Modal>
	);
}

/* -- an app's own settings, drawn from its declaration ----------------------- */

/** What a form holds while it is being typed into: text for every field, on or off for a flag. */
type Draft = Record<string, string | boolean>;

/** A form's starting values: what is set, except a secret, which starts blank and stays stored. */
function draftOf(entry: BottegaAppSettings): Draft {
	const draft: Draft = {};
	for (const [name, field] of Object.entries(entry.schema.properties ?? {})) {
		const value = entry.values[name];
		if (field.secret) draft[name] = "";
		else if (field.type === "boolean") draft[name] = Boolean(value ?? field.default ?? false);
		else draft[name] = value === undefined || value === null ? "" : String(value);
	}
	return draft;
}

/** The draft as the main process takes it: a blank secret is not sent, a blank field is forgotten. */
function valuesOf(entry: BottegaAppSettings, draft: Draft): BottegaSettingValues {
	const values: BottegaSettingValues = {};
	for (const [name, field] of Object.entries(entry.schema.properties ?? {})) {
		const value = draft[name];
		if (field.secret) {
			if (typeof value === "string" && value.trim()) values[name] = value;
		} else if (typeof value === "boolean") values[name] = value;
		else values[name] = value === undefined || value === "" ? null : value;
	}
	return values;
}

/** Whether a secret is already kept: the one thing the page knows about it. */
const isSet = (value: unknown) => Boolean(value && typeof value === "object" && (value as { set?: boolean }).set);

/**
 * One control per declared property, chosen by its type: a list for an
 * enum, a box for a flag, a number for a number, and a password field for a
 * secret whose placeholder says whether one is kept. The title is the label
 * and the description the line under it, both the app's own words.
 */
function SettingControl({
	entry,
	name,
	field,
	draft,
	onChange,
}: {
	entry: BottegaAppSettings;
	name: string;
	field: BottegaSettingField;
	draft: Draft;
	onChange: (value: string | boolean) => void;
}) {
	const id = `app-${entry.app}-${name}`;
	const value = draft[name];
	if (field.enum) {
		const options = field.enum.map((option) => ({ value: String(option), label: String(option) }));
		return (
			<Select
				id={id}
				value={typeof value === "string" && value ? value : null}
				onChange={onChange}
				items={options}
				placeholder={field.default !== undefined ? String(field.default) : "Choose one"}
			/>
		);
	}
	if (field.type === "boolean") {
		return <Checkbox label={field.title ?? name} checked={value === true} onChange={onChange} />;
	}
	if (field.type === "number" || field.type === "integer") {
		return (
			<TextInput
				id={id}
				type="number"
				step={field.type === "integer" ? 1 : "any"}
				value={typeof value === "string" ? value : ""}
				placeholder={field.default !== undefined ? String(field.default) : undefined}
				onChange={(event) => onChange(event.target.value)}
			/>
		);
	}
	return (
		<TextInput
			id={id}
			mono
			type={field.secret ? "password" : "text"}
			value={typeof value === "string" ? value : ""}
			placeholder={field.secret ? (isSet(entry.values[name]) ? "Set" : "Not set") : String(field.default ?? "")}
			onChange={(event) => onChange(event.target.value)}
		/>
	);
}

/**
 * An app's settings, in a dialog of their own: the fields the app declared,
 * the advanced ones behind a toggle, Check when the app can try them, Save.
 * Opened from the app's row; closed by saving, or by giving up.
 */
function Configure({
	entry,
	onClose,
	onSaved,
}: {
	entry: BottegaAppSettings;
	onClose: () => void;
	onSaved: (apps: BottegaAppSettings[]) => void;
}) {
	const [draft, setDraft] = useState<Draft>(() => draftOf(entry));
	const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
	const [busy, setBusy] = useState(false);
	const [more, setMore] = useState(false);
	const required = new Set(entry.schema.required ?? []);
	const fields = Object.entries(entry.schema.properties ?? {});
	const advanced = fields.filter(([, field]) => field.advanced);
	const shown = more ? fields : fields.filter(([, field]) => !field.advanced);
	const save = async () => {
		setBusy(true);
		const result = await window.bottega.setAppSettings(entry.app, valuesOf(entry, draft));
		setBusy(false);
		if (!result.ok) return setNote({ text: result.error, bad: true });
		// A saved setting changes what a new chat can be given, so the catalog is asked again.
		void refreshShelf();
		onSaved(result.apps);
		onClose();
	};
	const check = async () => {
		setBusy(true);
		setNote({ text: "Checking…", bad: false });
		const result = await window.bottega.verifyAppSettings(entry.app, valuesOf(entry, draft));
		setBusy(false);
		setNote(result.ok ? { text: result.note, bad: false } : { text: result.error, bad: true });
	};
	return (
		<Modal
			open
			onClose={onClose}
			title={`${entry.label} settings`}
			size="sheet"
			className="configure"
			start={
				<>
					{entry.verifiable ? (
						<Button kind="ghost" disabled={busy} onClick={() => void check()}>
							Check
						</Button>
					) : null}
					{advanced.length ? (
						<Button kind="ghost" onClick={() => setMore((was) => !was)}>
							{more ? "Fewer" : "Advanced"}
						</Button>
					) : null}
				</>
			}
			note={note ? <span className={note.bad ? "error" : "dim"}>{note.text}</span> : null}
			end={
				<>
					<Button kind="ghost" onClick={onClose}>
						Cancel
					</Button>
					<Button kind="primary" disabled={busy} onClick={() => void save()}>
						Save
					</Button>
				</>
			}
		>
			<Fields className="app-form">
				{shown.map(([name, field]) => (
					<Field
						key={name}
						label={`${field.title ?? name}${required.has(name) ? "" : " (optional)"}`}
						htmlFor={field.type === "boolean" ? undefined : `app-${entry.app}-${name}`}
						hint={field.description}
					>
						<SettingControl
							entry={entry}
							name={name}
							field={field}
							draft={draft}
							onChange={(value) => setDraft({ ...draft, [name]: value })}
						/>
					</Field>
				))}
			</Fields>
		</Modal>
	);
}

/**
 * Every app this build knows. Each has two things a person decides: whether
 * a new chat gets it, and — for an app that declared settings — what those
 * are, behind Configure. The row says whether the app is ready, in the app's
 * own field names, which is also what the chat sheet says when it refuses to
 * add the app.
 */
function Apps({ shelf }: { shelf: BottegaCatalog | null }) {
	const [settings, setSettings] = useState<BottegaAppSettings[]>([]);
	const [configuring, setConfiguring] = useState<string | null>(null);
	/** What signing in said, per app, while it waits and after. */
	const [signing, setSigning] = useState<Record<string, { text: string; bad: boolean }>>({});
	const signIn = async (id: string) => {
		setSigning((was) => ({ ...was, [id]: { text: "Waiting for you in the browser…", bad: false } }));
		const result = await window.bottega.authApp(id);
		setSigning((was) => ({
			...was,
			[id]: result.ok ? { text: result.note, bad: false } : { text: result.error, bad: true },
		}));
		if (result.ok) void refreshShelf();
	};
	const signOut = async (id: string) => {
		const result = await window.bottega.signOutApp(id);
		setSigning((was) => ({
			...was,
			[id]: result.ok ? { text: result.note, bad: false } : { text: result.error, bad: true },
		}));
		if (result.ok) void refreshShelf();
	};
	useEffect(() => {
		void window.bottega.appSettings().then(setSettings);
	}, []);
	if (!shelf) return null;
	const on = new Set(shelf.defaults.apps);
	const open = settings.find((entry) => entry.app === configuring);
	return (
		<>
			{shelf.apps.map((app) => {
				const entry = settings.find((candidate) => candidate.app === app.id);
				const said = signing[app.id];
				// What went wrong reads as a problem; where things stand does not.
				const state = said
					? said
					: entry?.missing.length
						? { text: `Needs ${entry.missing.join(", ")}`, bad: true }
						: app.signIn
							? { text: app.signedIn ? "Signed in" : "Not signed in", bad: false }
							: undefined;
				return (
					<Row
						key={app.id}
						name={app.label}
						dim
						what={app.about}
						note={state?.text}
						bad={state?.bad}
						detail={
							app.usage?.length ? (
								// Reached from the chat: a line that starts with the app's name, the verb as the agent would write it.
								<pre className="plain usage" title="Type one of these into the chat">
									{app.usage.map((line) => `/${app.id} ${line}`).join("\n")}
								</pre>
							) : undefined
						}
						actions={
							<>
								{entry ? (
									<Button kind="ghost" small data-configure={app.id} onClick={() => setConfiguring(app.id)}>
										Configure
									</Button>
								) : null}
								{app.signIn ? (
									<Button
										kind="ghost"
										small
										data-signin={app.id}
										disabled={said?.text.startsWith("Waiting")}
										title={app.signedIn ? "Forget the tokens; it asks again next time" : "Open the browser to consent"}
										onClick={() => void (app.signedIn ? signOut(app.id) : signIn(app.id))}
									>
										{app.signedIn ? "Sign out" : "Sign in"}
									</Button>
								) : null}
								<Checkbox
									label=""
									checked={app.required || on.has(app.id)}
									disabled={app.required}
									title={app.required ? "Every chat has one" : "On for new chats"}
									onChange={(checked) => {
										if (checked) on.add(app.id);
										else on.delete(app.id);
										void saveDefaults({ apps: shelf.apps.map((entry) => entry.id).filter((id) => on.has(id)) });
									}}
								/>
							</>
						}
					/>
				);
			})}
			{open ? (
				<Configure key={open.app} entry={open} onClose={() => setConfiguring(null)} onSaved={setSettings} />
			) : null}
		</>
	);
}

export function Settings({
	request,
	keys,
	onClose,
}: {
	request: SettingsRequest | null;
	keys: Keys;
	onClose: () => void;
}) {
	const [section, setSection] = useState<Section>("providers");
	const [focus, setFocus] = useState<string | null>(null);
	const shelf = useShelf();
	// Each opening starts on the pane it was asked for, with fresh keys.
	useEffect(() => {
		if (!request) return;
		setSection(request.section);
		setFocus(request.focus ?? null);
		void keys.load();
	}, [request, keys.load]);
	const current = SECTIONS.find((entry) => entry.id === section) ?? { label: "Settings", description: "" };
	return (
		<Modal
			open={request !== null}
			onClose={onClose}
			title="Settings"
			size="page"
			className="settings"
			note={
				section === "providers" ? (
					<>
						Keys go to <code>~/.bottega/.env</code> — the <code>bottega</code> command reads them too.
					</>
				) : section === "apps" ? (
					<>
						Secrets go to <code>~/.bottega/.env</code>, the rest to <code>~/.bottega/apps.json</code>
					</>
				) : (
					<>
						Kept in <code>~/.bottega/settings.json</code>
					</>
				)
			}
			end={
				<Button kind="primary" onClick={onClose}>
					Done
				</Button>
			}
		>
			<Nav items={SECTIONS} value={section} onChange={setSection}>
				<div className="settings-pane">
					<PaneHead title={current.label} description={current.description} />
					<Pane value="providers">
						<div className="rows">
							<Providers keys={keys} focus={focus} onFocused={() => setFocus(null)} />
						</div>
					</Pane>
					<Pane value="defaults">
						<NewChats shelf={shelf} />
					</Pane>
					<Pane value="apps">
						<div className="rows">
							<Apps shelf={shelf} />
						</div>
					</Pane>
				</div>
			</Nav>
		</Modal>
	);
}
