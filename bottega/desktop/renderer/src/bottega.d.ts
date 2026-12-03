/** What the page can see that is not the DOM.
 *
 * `contextIsolation` is on, so the renderer has exactly one door to the rest of
 * the app: the `window.bottega` object `main/preload.cjs` puts there. Everything on
 * it either resolves to JSON the main process built, or is a subscription to
 * JSON it will send. These are those shapes, transcribed from the code that
 * builds them — `snapshot.js` for the state, `agent.js` for `inspect`, `src/keys.ts`
 * for the key panel, `appsettings.js` for the apps' own, `workspaces.js` for
 * the rail — so
 * that a field the page reads has to exist on the other side of the wire.
 *
 * Nothing here is imported. This is a script declaration and every name in it is
 * global, which is what `checkJs` needs to see them from `app.js` and `apps.js`.
 */

/* -- one window, as `windowState()` sends it --------------------------------- */

/** The slice of a window's buffer that reached the model this turn. */
/** The slice of a window's lines that reached the model, and what it cost. */
interface BottegaView {
	/** 1-based inclusive line numbers into the window's flat buffer. */
	from: number;
	to: number;
	total: number;
	/** What the slice cost, in tokens. */
	cost: number;
}

/** A window's snapshot: the app's own shape, which its view knows; `{ lines }` when it has none. */
type BottegaWindowData = unknown;

interface BottegaWindow {
	id: string;
	app: string;
	title: string;
	status: string;
	locked: boolean;
	focused: boolean;
	collapsed: boolean;
	/** Whether the window made it into this turn's prompt at all. */
	onScreen: boolean;
	/** Its position in paint order, or -1 when it was not painted. */
	paint: number;
	budget: number;
	weight: number;
	fixed: number | null;
	changedAt: number;
	view: BottegaView;
	data: BottegaWindowData;
}

/* -- the whole state, as `snapshot()` plus `Agent.state()` send it ----------- */

type BottegaThinking = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

interface BottegaSession {
	id: string;
	provider: string;
	model: string;
	workdir: string;
	step: number;
	apps: string[];
	instructions: string;
	thinking: BottegaThinking;
}
interface BottegaScreen {
	budget: number;
	used: number;
}

/** The live ticker: an action the agent took, or the harness's own aside. */
type BottegaFeedItem =
	| { kind: "action"; id: string; tool: string; args: string; note: string }
	| { kind: "note"; id: string; note: string; after: number };

/** What the model is doing right now. No `action` means: thinking. */
interface BottegaDoing {
	text: string;
	action?: string;
	arguments?: Record<string, unknown>;
}

interface BottegaDoc {
	kind: "screen" | "journal";
	title: string;
	body: string;
}

interface BottegaState {
	session: BottegaSession;
	screen: BottegaScreen;
	/** Paint order first, then whatever is in the workspace but not in the prompt. */
	windows: BottegaWindow[];
	spending: { cost: number; cached: number } | null;
	busy: BottegaDoing | null;
	feed: BottegaFeedItem[];
	doc: BottegaDoc | null;
	/** The steps there is a recorded frame for. */
	steps: number[];
	/** `${workdir}::${session}` — what the rail is holding on to. */
	key: string;
	/** The keys of every chat that is working right now. */
	working: string[];
}

/* -- one step as the API saw it: `Agent.inspect()` --------------------------- */

interface BottegaInspectOutput {
	step: number;
	thinking: string;
	text: string;
	calls: { name: string; arguments: Record<string, unknown> }[];
}

interface BottegaInspect {
	system: string;
	steps: number[];
	/** Null when this is the live workspace rather than a recorded frame. */
	step: number | null;
	live: boolean;
	/** Whether the agent is mid-step, so the last frame is still being written. */
	pending: boolean;
	screen: string;
	output: BottegaInspectOutput | null;
	windows: BottegaWindow[] | null;
	screenView: BottegaScreen | null;
}

/* -- the rail and the picker: `workspaces.js` -------------------------------- */

interface BottegaChatSummary {
	id: string;
	/** When it last did something, in milliseconds since the epoch. */
	at: number;
	/** The first thing the person said, or "" for a chat nobody has spoken in. */
	opening: string;
	model: string;
}

interface BottegaProject {
	workdir: string;
	sessions: BottegaChatSummary[];
}

interface BottegaChats {
	projects: BottegaProject[];
	working: string[];
	active: string | null;
	/** Whether any provider has a key at all. */
	keyed: boolean;
}

interface BottegaModel {
	id: string;
	/** The context window, or 0 when the provider did not say. */
	context: number;
	reasoning: boolean;
}

interface BottegaProvider {
	id: string;
	name: string;
	models: BottegaModel[];
}

interface BottegaCatalog {
	/** Only the providers there is a key for, plus `faux`. */
	providers: BottegaProvider[];
	/** The offered providers with no key yet — named, so they can be asked for. */
	wants: { id: string; name: string }[];
	suggested: { provider: string; model: string | null } | null;
	/** The rest of what a new chat starts with, from the settings. */
	defaults: { apps: string[]; thinking: BottegaThinking };
	/** Reasoning effort levels, from off to maximum. */
	thinkingLevels: BottegaThinking[];
	/** Every app this build knows, as a chat can be offered them. */
	apps: BottegaAppChoice[];
}

interface BottegaAppChoice {
	id: string;
	/** The app's name for a person: `Editor`, `Slack`. */
	label: string;
	/** What it is, said to a person. */
	about: string;
	/** Cannot be turned off: the conversation lives in it. */
	required: boolean;
	/** The settings it declared required and does not have; empty when it can be added. */
	missing: string[];
	/** Over a remote server: signed in to in the browser rather than given a key. */
	signIn?: boolean;
	/** …and whether it has been, on this machine. */
	signedIn?: boolean;
	/** Its verbs as the lines that call them, for an app reached through the text door: typed into the chat as `/<app> <line>`. */
	usage?: string[];
}

/* -- credentials: `src/keys.ts` ---------------------------------------------- */

interface BottegaKeyService {
	id: string;
	where: string;
	host: string | null;
	configured: boolean;
}

/** One row of the key panel. Never the key itself; `hint` is enough to tell two apart. */
interface BottegaKey {
	id: string;
	name: string;
	env: string;
	console: string | null;
	model: string | null;
	custom: boolean;
	/** The pi provider this key configures — what a workspace's `provider` names. */
	service: string;
	where: string | null;
	host: string | null;
	services: BottegaKeyService[];
	ambiguous: boolean;
	/** The protocol's label, for an endpoint of your own. */
	api: string | undefined;
	baseUrl: string | undefined;
	/** "file": written here and editable here. "env": exported in the shell. null: no key. */
	source: "file" | "env" | null;
	hint: string;
}

/** Every write to the key store answers with the whole status. */
type BottegaKeysResult = { ok: true; keys: BottegaKey[] } | { ok: false; error: string; keys: BottegaKey[] };

interface BottegaApi {
	id: string;
	label: string;
	hint: string;
}

/** What describing an endpoint of your own has to say. */
interface BottegaEndpointSpec {
	name: string;
	api: string;
	baseUrl: string;
	key: string;
	models: string[];
	context: number;
	reasoning: boolean;
}

/* -- an app's own settings: `appsettings.js` --------------------------------- */

/** One property of an app's `config` schema, as far as a form cares. */
interface BottegaSettingField {
	type?: string;
	title?: string;
	description?: string;
	default?: unknown;
	enum?: unknown[];
	/** Kept in the key file and never shown again; the page only learns whether it is set. */
	secret?: boolean;
	/** Shown only when a person asks to see more: a proxy, a stand-in endpoint. */
	advanced?: boolean;
}

interface BottegaSettingSchema {
	properties?: Record<string, BottegaSettingField>;
	required?: string[];
}

/** An app that declares settings: what it asks for, what it has, what it lacks. */
interface BottegaAppSettings {
	app: string;
	label: string;
	about: string;
	schema: BottegaSettingSchema;
	/** A plain field as resolved; a secret as `{ set }` only. */
	values: Record<string, unknown>;
	missing: string[];
	/** Whether the app can be asked to check a candidate before it is kept. */
	verifiable: boolean;
}

/** What the form sends: a blank secret keeps the stored one, `null` forgets a value. */
type BottegaSettingValues = Record<string, string | number | boolean | null>;

type BottegaAppSettingsResult = { ok: true; apps: BottegaAppSettings[] } | { ok: false; error: string };

/* -- what the page can ask for ----------------------------------------------- */
/** What a chat is talking to, and how much screen it gets. */
interface BottegaConfigPatch {
	provider?: string;
	model?: string;
	thinking?: BottegaThinking;
	apps?: string[];
	instructions?: string;
}

interface BottegaDefaultsPatch {
	provider?: string;
	model?: string;
	thinking?: BottegaThinking;
	apps?: string[];
}

interface BottegaOpenRequest {
	workdir: string;
	/** Absent: start a new chat in `workdir`. */
	session?: string;
	choice?: BottegaConfigPatch;
}
/** The bridge `preload.cjs` exposes. Every method is a round trip to the main process. */
interface BottegaBridge {
	/** The whole visible state of the chat being looked at, whenever it changes. */
	onState(fn: (state: BottegaState | null) => void): void;
	/** Which chats are working, for the rail. */
	onWorking(fn: (keys: string[]) => void): void;
	/** What the menu bar asked for: `settings`, `toggle-rail`, `inspect`. */
	onCommand(fn: (command: string) => void): void;

	/** Every chat on disk, plus which are working and which is on screen. */
	chats(): Promise<BottegaChats>;
	/** Providers with a key, their models, and what the defaults are. */
	catalog(): Promise<BottegaCatalog>;

	/** Which providers are configured and from where. Never the keys themselves. */
	keys(): Promise<BottegaKey[]>;
	/** Save a key to `~/.bottega/.env`. Answers with the whole status. */
	setKey(provider: string, key: string, service?: string | null): Promise<BottegaKeysResult>;
	removeKey(provider: string): Promise<BottegaKeysResult>;
	/** Every app that declares settings, with what is set and what is missing. Never a secret. */
	appSettings(): Promise<BottegaAppSettings[]>;
	/** Keep an app's settings. Answers with the whole listing. */
	setAppSettings(app: string, values: BottegaSettingValues): Promise<BottegaAppSettingsResult>;
	/** Ask the app whether these settings would work, before keeping them. */
	verifyAppSettings(
		app: string,
		values: BottegaSettingValues,
	): Promise<{ ok: true; note: string } | { ok: false; error: string }>;
	/** Sign in to a remote app; the browser opens, and this answers when the person is back. */
	authApp(app: string): Promise<{ ok: true; note: string } | { ok: false; error: string }>;
	/** Forget a remote app's tokens; it asks again next time. */
	signOutApp(app: string): Promise<{ ok: true; note: string } | { ok: false; error: string }>;
	/** Add a compatible endpoint. */
	addProvider(spec: BottegaEndpointSpec): Promise<BottegaKeysResult>;
	removeProvider(provider: string): Promise<BottegaKeysResult>;
	/** Say which of a brand's endpoints its key is for (Moonshot .ai vs .cn). */
	setService(provider: string, service: string): Promise<BottegaKeysResult>;
	/** The protocols an endpoint can speak. */
	apis(): Promise<BottegaApi[]>;
	/** Ask an endpoint what models it serves, before committing to it. */
	probeModels(
		spec: Pick<BottegaEndpointSpec, "api" | "baseUrl" | "key">,
	): Promise<{ ok: true; models: string[] } | { ok: false; error: string }>;
	/** Change the open chat's model or its apps. */
	configure(patch: BottegaConfigPatch): Promise<{ ok: boolean; error?: string }>;
	setDefaults(patch: BottegaDefaultsPatch): Promise<BottegaDefaultsPatch>;
	pickFolder(): Promise<{ workdir: string; sessions: BottegaChatSummary[] } | null>;
	/** Show a chat, or start a new one in a folder. */
	open(what: BottegaOpenRequest): Promise<{ ok: true; key: string } | { ok: false; error: string }>;
	/** The right-click menu on a chat. Resolves once it has closed. */
	chatMenu(what: { workdir: string; session: string; title: string }): Promise<{ deleted: boolean }>;

	send(text: string): Promise<{ ok: boolean }>;
	openExternal(url: string): Promise<void>;
	interrupt(): Promise<{ ok: boolean }>;
	/** The person acts on an app: the same actions the agent has, done by them. */
	act(name: string, args?: Record<string, unknown>): Promise<{ ok: boolean }>;

	/** One step as the API saw it. `step` omitted or null is the live workspace. */
	inspect(step?: number | null): Promise<BottegaInspect | null>;
}

interface Window {
	bottega: BottegaBridge;
}
