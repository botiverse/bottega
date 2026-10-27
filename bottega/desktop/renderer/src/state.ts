/** What the page knows, and how it learns it.
 *
 * There is no local model of the session. Every state arrives whole from the
 * main process over the bridge, and the page's whole job is to draw it. These
 * hooks are the subscriptions: the live state, which chats are working, the
 * list for the rail, and the catalog — asked for once and kept until a key
 * changes what is true.
 */

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

/* -- the live state -------------------------------------------------------- */

let current: BottegaState | null = null;
let workingKeys: string[] = [];
const listeners = new Set<() => void>();
function notify() {
	for (const fn of listeners) fn();
}
window.bottega.onState((state) => {
	current = state;
	notify();
});
window.bottega.onWorking((keys) => {
	workingKeys = keys;
	notify();
});
function subscribe(fn: () => void) {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

/** The chat being looked at, or null when nothing is open. */
export function useBottegaState(): BottegaState | null {
	return useSyncExternalStore(subscribe, () => current);
}

/** The keys of the chats working right now, as `workdir::session`. */
export function useWorking(): string[] {
	return useSyncExternalStore(subscribe, () => workingKeys);
}

/* -- the menu bar ---------------------------------------------------------- */

const commandListeners = new Set<(command: string) => void>();
window.bottega.onCommand((command) => {
	for (const fn of commandListeners) fn(command);
});
/** Run something when the menu bar asks for it. */
export function useCommand(handle: (command: string) => void): void {
	useEffect(() => {
		commandListeners.add(handle);
		return () => {
			commandListeners.delete(handle);
		};
	}, [handle]);
}

/* -- the rail -------------------------------------------------------------- */

let chats: BottegaChats | null = null;
const chatListeners = new Set<() => void>();
/** Ask again which chats exist. Called after anything that changes the list. */
export async function refreshChats(): Promise<BottegaChats> {
	chats = await window.bottega.chats();
	for (const fn of chatListeners) fn();
	return chats;
}
export function useChats(): BottegaChats | null {
	const value = useSyncExternalStore(
		(fn) => {
			chatListeners.add(fn);
			return () => chatListeners.delete(fn);
		},
		() => chats,
	);
	useEffect(() => {
		if (!chats) void refreshChats();
	}, []);
	return value;
}

/* -- the catalog ----------------------------------------------------------- */

let shelf: BottegaCatalog | null = null;
let loading: Promise<BottegaCatalog> | null = null;
const shelfListeners = new Set<() => void>();
export function loadShelf(): Promise<BottegaCatalog> {
	if (shelf) return Promise.resolve(shelf);
	loading ??= window.bottega.catalog().then((got) => {
		shelf = got;
		loading = null;
		for (const fn of shelfListeners) fn();
		return got;
	});
	return loading;
}
/**
 * Something changed what the catalog says — a key, a default — so ask again.
 * The one already held stays until the new one arrives: a page drawn from
 * the catalog keeps drawing, rather than emptying and filling again.
 */
export function refreshShelf(): Promise<BottegaCatalog> {
	loading ??= window.bottega.catalog().then((got) => {
		shelf = got;
		loading = null;
		for (const fn of shelfListeners) fn();
		return got;
	});
	return loading;
}
/** Change the held catalog now, before the main process confirms it: the page answers a click at once. */
export function patchShelf(change: (held: BottegaCatalog) => BottegaCatalog): void {
	if (!shelf) return;
	shelf = change(shelf);
	for (const fn of shelfListeners) fn();
}
/** The catalog, loading it if nobody has yet. Null until it first arrives; never null again. */
export function useShelf(): BottegaCatalog | null {
	const value = useSyncExternalStore(
		(fn) => {
			shelfListeners.add(fn);
			return () => shelfListeners.delete(fn);
		},
		() => shelf,
	);
	useEffect(() => {
		if (!shelf) void loadShelf();
	}, []);
	return value;
}

/* -- small shared things --------------------------------------------------- */

/** An app's name for a person, from the catalog, or the id with its first letter up. */
export function appLabel(shelf: BottegaCatalog | null, id: string): string {
	return shelf?.apps.find((app) => app.id === id)?.label ?? id.charAt(0).toUpperCase() + id.slice(1);
}

/** `64k`, `1M`: a token count as a person reads it. */
export const short = (n: number) =>
	n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M` : `${Math.round(n / 1000)}k`;

/** The window sizes an endpoint's model can be said to hold. */
export const SIZES = [16_000, 32_000, 64_000, 128_000, 200_000, 256_000, 512_000, 1_000_000];

/** A path with the home directory as `~`. */
export function tilde(path: string): string {
	return path.replace(/^\/Users\/[^/]+/, "~");
}

/** A path as the rail shows it: home as `~`, the middle elided. */
export function shortPath(path: string): string {
	const home = tilde(path);
	const parts = home.split("/").filter(Boolean);
	if (parts.length <= 3) return home;
	return `${home.startsWith("~") ? "~" : ""}/…/${parts.slice(-2).join("/")}`;
}

/** A value that survives a redraw and a reload: the person's widths, mostly. */
export function useStored<T>(key: string, initial: T): [T, (next: T) => void] {
	const [value, setValue] = useState<T>(() => {
		try {
			return { ...initial, ...JSON.parse(localStorage.getItem(key) ?? "{}") };
		} catch {
			return initial; // a file:// origin without storage is not a reason to fail to draw
		}
	});
	const set = useCallback(
		(next: T) => {
			setValue(next);
			try {
				localStorage.setItem(key, JSON.stringify(next));
			} catch {
				// nothing to remember into; the widths last for the session
			}
		},
		[key],
	);
	return [value, set];
}
