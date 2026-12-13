/** The settings page: everything about this machine, in three panes.
 *
 * Only what a person has to choose is here, because only they can: whose keys,
 * which model, how hard it thinks, and what the agent may reach. How the
 * harness works — the screen's size, how a turn's context is kept — is measured
 * and set, not asked. Providers — the keys, and the endpoints of your own. New
 * chats — the model and reasoning effort a chat starts with. Apps — which of
 * them a new chat gets, and what each one needs from you: a form drawn from the
 * app's own declaration, so an app that wants a token and an endpoint gets a
 * token field and an endpoint field without this page knowing what it is for.
 * The keys and the secrets go to one file and the preferences to two others;
 * the page does not say so, because to a person they are all settings.
 */

import { Button } from "@bottega/ui/Button.tsx";
import { Checkbox } from "@bottega/ui/Checkbox.tsx";
import { Modal } from "@bottega/ui/Dialog.tsx";
import { Field, Fields, TextInput } from "@bottega/ui/Field.tsx";
import { PaneHead, Row } from "@bottega/ui/List.tsx";
import { Nav, Pane } from "@bottega/ui/Nav.tsx";
import { Select } from "@bottega/ui/Select.tsx";
import { useEffect, useState } from "react";
import { patchShelf, refreshShelf, useShelf } from "../state.ts";
import { ModelPicker } from "../ui/ModelPicker.tsx";
import { thinkingOptions } from "../ui/thinking.ts";
import type { Keys, Saved } from "./keys.ts";
import { Providers } from "./Providers.tsx";

export type Section = "providers" | "defaults" | "apps";
const SECTIONS: { id: Section; label: string; description: string }[] = [
	{ id: "providers", label: "Providers", description: "The services bottega can talk to, and the keys it talks with." },
	{
		id: "defaults",
		label: "New chats",
		description: "The model and reasoning effort a new chat starts with. Each chat can still pick its own.",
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
		...(patch.provider && patch.model !== undefined
			? { suggested: { provider: patch.provider, model: patch.model } }
			: {}),
		defaults: {
			...held.defaults,
			...(patch.apps !== undefined ? { apps: patch.apps } : {}),
			...(patch.thinking !== undefined ? { thinking: patch.thinking } : {}),
		},
	}));
	await window.bottega.setDefaults(patch);
	await refreshShelf();
}

function NewChats({ shelf }: { shelf: BottegaCatalog | null }) {
	const picked = shelf?.suggested?.model ? { provider: shelf.suggested.provider, model: shelf.suggested.model } : null;
	const thinking = shelf?.defaults.thinking ?? "medium";
	return (
		<Fields>
			<Field
				label="Model"
				htmlFor="settings-model"
				hint="Which model does the work; it sets most of the quality and most of the price."
			>
				<ModelPicker
					id="settings-model"
					shelf={shelf}
					value={picked}
					onChoose={(next) => void saveDefaults(next)}
					onWant={() => {}}
				/>
			</Field>
			<Field
				label="Reasoning effort"
				htmlFor="settings-thinking"
				hint="How hard reasoning models think by default. Models without reasoning ignore it."
			>
				<Select
					id="settings-thinking"
					value={thinking}
					items={thinkingOptions(shelf?.thinkingLevels)}
					onChange={(next) => void saveDefaults({ thinking: next })}
				/>
			</Field>
		</Fields>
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
