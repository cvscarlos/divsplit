import localforage from 'localforage';
import { coreOf } from './versioning';
import type { EventVersion, VersionedCore } from './versioning';
import { generateId } from './id';
import type { Group, RootKey } from '../types';

type KeyTimestamps = Partial<Record<RootKey, number>>;
const ROOT_KEYS: RootKey[] = ['config', 'members', 'transactions'];

/**
 * Offline-first background sync (Google-Docs style), bidirectional.
 *
 * **Push:** every saved version is appended to a durable **outbox** in IndexedDB and the app
 * keeps working offline. A flusher drains the outbox to the backend whenever possible — on
 * save, when the connection returns (`online`), on load, and on a periodic backstop.
 *
 * **Pull:** `pull(eventId)` mirrors the server's full state back down — the projection
 * (config/members/transactions) and the change log (history) — so a second browser sees the
 * same data and history. Pull is skipped while local edits are still queued, then runs once
 * they've flushed, so it never clobbers unsynced work.
 *
 * **Conflicts:** per-key last-writer-wins using device-generated stamps (`keyUpdatedAt`). Each
 * root key syncs independently; a newer local key is never overwritten by a stale server read,
 * and if the server is behind we push our copy back up (self-heal). Full DAG merge would go here
 * only if concurrent offline editing of the *same* key ever needs true reconciliation.
 *
 * **Server failures:** a push or pull that gets no healthy answer while the device is online
 * (5xx, unreadable response, fetch throwing) turns the status to `error`, and it stays there
 * until a later round-trip succeeds — "synced" must never be shown on the strength of an
 * empty outbox alone. A 404 for the event projection is healthy: the server just doesn't
 * have the event yet.
 */
export type SyncStatus = 'synced' | 'syncing' | 'pending' | 'offline' | 'error';

const outbox = localforage.createInstance({ name: 'outbox' });
// Same named stores as use-api.ts / versioning.ts — localforage shares them by name,
// so pull can rebuild local state without a circular import back into those modules.
const groupStore = localforage.createInstance({ name: 'group' });
const historyStore = localforage.createInstance({ name: 'history' });

type Outbound = {
	queuedAt: number;
	change: { id: string; eventId: string; author: string; ts: string; delta: unknown; summary: unknown };
	core: VersionedCore;
	keyUpdatedAt?: KeyTimestamps;
};

// --- status store (consumed by the UI via useSyncExternalStore) ---
let status: SyncStatus = 'synced';
const listeners = new Set<() => void>();

export function subscribeSync(cb: () => void): () => void {
	listeners.add(cb);
	return () => listeners.delete(cb);
}
export function getSyncStatus(): SyncStatus {
	return status;
}
function setStatus(next: SyncStatus): void {
	if (next === status) return;
	status = next;
	listeners.forEach((l) => l());
}

// --- data-revision store: bumped whenever a pull writes new local data, so any open view
// re-reads it. Shared (not per-hook) so a manual sync from the header refreshes the page too.
let dataRevision = 0;
const dataListeners = new Set<() => void>();
export function subscribeData(cb: () => void): () => void {
	dataListeners.add(cb);
	return () => dataListeners.delete(cb);
}
export function getDataRevision(): number {
	return dataRevision;
}
function bumpData(): void {
	dataRevision++;
	dataListeners.forEach((l) => l());
}

const online = (): boolean => typeof navigator === 'undefined' || navigator.onLine;

// The last round-trip failed on the server side; cleared by the next one that succeeds.
let serverError = false;
// The event whose pull failed, so the periodic backstop can retry it until the server answers.
let failedPull = '';

async function refreshStatus(): Promise<void> {
	const pending = await outbox.length();
	setStatus(online() ? (serverError ? 'error' : pending > 0 ? 'pending' : 'synced') : 'offline');
}

// --- flush ---
let flushing = false;

async function flush(): Promise<void> {
	if (flushing || !online() || (await outbox.length()) === 0) {
		await refreshStatus();
		return;
	}

	flushing = true;
	setStatus('syncing');
	try {
		const items: [string, Outbound][] = [];
		await outbox.iterate<Outbound, void>((value, key) => {
			items.push([key, value]);
		});
		items.sort((a, b) => a[1].queuedAt - b[1].queuedAt); // FIFO

		for (const [key, payload] of items) {
			let res: Response;
			try {
				res = await fetch('/api/changes', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ change: payload.change, core: payload.core, keyUpdatedAt: payload.keyUpdatedAt }),
				});
			} catch {
				serverError = online(); // a throw while online is the backend, not the connection
				break; // stop, retry on the next trigger
			}
			serverError = !res.ok;
			if (serverError) break; // leave it queued and retry later
			await outbox.removeItem(key);
		}
	} finally {
		flushing = false;
		await refreshStatus();
	}
}

/** Append a saved version to the outbox and kick a flush (best-effort). */
export async function enqueue(
	eventId: string,
	version: EventVersion,
	core: VersionedCore,
	keyUpdatedAt?: KeyTimestamps,
): Promise<void> {
	const item: Outbound = {
		queuedAt: Date.now(),
		change: {
			id: version.id,
			eventId,
			author: version.author,
			ts: version.ts,
			delta: version.delta,
			summary: version.changes,
		},
		core,
		keyUpdatedAt,
	};
	await outbox.setItem(version.id, item);
	setStatus(online() ? 'pending' : 'offline');
	void flush();
}

// --- pull (server → local) ---

type RemoteChange = { _id: string; ts: string; author?: string; delta?: unknown; summary?: EventVersion['changes'] };

async function outboxHas(eventId: string): Promise<boolean> {
	let found = false;
	await outbox.iterate<Outbound, void>((v) => {
		if (v.change.eventId === eventId) found = true;
	});
	return found;
}

/** Map the server change log to local version records (history is display + restore). */
export function remoteChangesToVersions(changes: RemoteChange[]): EventVersion[] {
	return changes.map((c, i) => ({
		v: i + 1,
		id: c._id,
		ts: new Date(c.ts).toISOString(),
		changes: c.summary || [],
		author: c.author || '',
		delta: c.delta as EventVersion['delta'],
	}));
}

const hasLocalData = (g?: Group | null): boolean => !!g && (!!g.members?.length || !!g.config?.name);

type CloudCore = { config?: unknown; members?: unknown[]; transactions?: unknown[]; keyUpdatedAt?: KeyTimestamps };

/**
 * Per-key last-writer-wins merge of the local group against the server projection. For each root
 * key, keep the local value unless the server's stamp is strictly newer (shields a fresh local
 * edit from a stale server read, e.g. replica lag). A brand-new local key (undefined) always takes
 * the cloud value. `serverBehind` is true when we hold a newer value the server is missing, so the
 * caller can push it back up (self-heal an edit the server dropped). Pure — the regression guard.
 */
export function mergeByKey(
	local: Group | null | undefined,
	cloud: CloudCore,
): { merged: Group; serverBehind: boolean } {
	const cloudTs = cloud.keyUpdatedAt || {};
	const localTs = local?.keyUpdatedAt || {};
	const cloudVal: Record<RootKey, unknown> = {
		config: cloud.config || {},
		members: cloud.members || [],
		transactions: cloud.transactions || [],
	};
	const merged: Group = { config: {}, members: [], transactions: [], keyUpdatedAt: {} };
	let serverBehind = false;
	for (const key of ROOT_KEYS) {
		const takeCloud = local?.[key] === undefined || (cloudTs[key] || 0) > (localTs[key] || 0);
		const chosen = (takeCloud ? cloudVal[key] : local![key]) ?? (key === 'config' ? {} : []);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		(merged as any)[key] = chosen;
		const ts = takeCloud ? cloudTs[key] : localTs[key];
		if (ts) merged.keyUpdatedAt![key] = ts;
		// Server is behind whenever we kept a local value that differs from the server's — not just
		// when the local stamp is newer. Catches pre-timestamp (legacy) local edits the server never
		// got, so the caller pushes them up (an equal/identical value never re-pushes → no loop).
		if (!takeCloud && JSON.stringify(chosen) !== JSON.stringify(cloudVal[key])) serverBehind = true;
	}
	return { merged, serverBehind };
}

/**
 * Push the local copy up when the server is missing or behind it — a brand-new event the server
 * doesn't have yet (created offline / before sync worked), or a key we hold newer than the server
 * (self-heal after `mergeByKey` finds it behind). Enqueues the current state through the durable
 * outbox; the server's per-key LWW keeps whichever side is newer.
 */
async function backfillToServer(eventId: string): Promise<void> {
	const group = await groupStore.getItem<Group>(eventId);
	if (!hasLocalData(group)) return;
	const versions = (await historyStore.getItem<EventVersion[]>(eventId)) || [];
	const last: EventVersion = versions.at(-1) || {
		v: 1,
		id: generateId(),
		ts: new Date().toISOString(),
		changes: [{ key: 'EVENT_CREATED' }],
		author: '',
		delta: {},
	};
	await enqueue(eventId, last, coreOf(group as Group), group!.keyUpdatedAt);
	await flush();
}

// Coalesce concurrent pulls for the same event (e.g. the on-open trigger and the empty-seed
// load path both fire on mount) into one network round-trip; callers share the result.
const pullInFlight = new Map<string, Promise<boolean>>();

/**
 * Pull the server's full state for one event into local storage. Returns true when local
 * data actually changed (so the caller can re-render). No-op when offline or while local
 * edits are still queued (avoids clobbering them). If the server doesn't know the event yet
 * but we hold it locally, push it up first (backfill) so it can sync from then on.
 */
export function pull(eventId: string): Promise<boolean> {
	const existing = pullInFlight.get(eventId);
	if (existing) return existing;
	// eslint-disable-next-line unicorn/prefer-await -- the in-flight promise itself is stored and shared by callers
	const run = runPull(eventId).finally(() => pullInFlight.delete(eventId));
	pullInFlight.set(eventId, run);
	return run;
}

async function runPull(eventId: string): Promise<boolean> {
	if (!eventId || !online()) return false;
	await flush(); // push pending local edits first
	if (await outboxHas(eventId)) return false; // still unsynced → retry on the next tick

	setStatus('syncing'); // any Mongo round-trip shows the spinning cloud
	try {
		let projection:
			{ config?: unknown; members?: unknown[]; transactions?: unknown[]; keyUpdatedAt?: KeyTimestamps } | undefined;
		let changes: RemoteChange[];
		try {
			const [pRes, cRes] = await Promise.all([
				fetch(`/api/event?id=${encodeURIComponent(eventId)}`),
				fetch(`/api/changes?eventId=${encodeURIComponent(eventId)}`),
			]);
			if (!cRes.ok || (!pRes.ok && pRes.status !== 404)) throw new Error('sync backend failed');
			changes = ((await cRes.json()) as { changes?: RemoteChange[] }).changes || [];
			// 404 = the event isn't on the server yet (not an error) → leave projection undefined.
			projection = pRes.status === 404 ? undefined : ((await pRes.json()) as { event?: typeof projection }).event;
			serverError = false;
			failedPull = '';
		} catch {
			serverError = online(); // a throw while online is the backend, not the connection
			failedPull = eventId;
			return false;
		}
		if (!projection) {
			await backfillToServer(eventId); // server doesn't have it but we do → upload our copy
			return false;
		}

		const prev = await groupStore.getItem<Group>(eventId);
		const { merged, serverBehind } = mergeByKey(prev, projection);
		// Self-heal: if we hold a newer value the server missed (e.g. an edit dropped by an earlier
		// consolidation), push our state up so the server catches up on the next tick.
		if (serverBehind) await backfillToServer(eventId);
		const versions = remoteChangesToVersions(changes);

		// Skip the write (and the re-render) when nothing changed.
		const prevV = await historyStore.getItem<EventVersion[]>(eventId);
		const sameCore = !!prev && JSON.stringify(coreOf(prev)) === JSON.stringify(coreOf(merged));
		const sameLog = (prevV?.length || 0) === versions.length && prevV?.at(-1)?.id === versions.at(-1)?.id;
		if (sameCore && sameLog) return false;

		await groupStore.setItem(eventId, merged);
		await historyStore.setItem(eventId, versions);
		bumpData(); // signal open views to re-read
		return true;
	} finally {
		await refreshStatus();
	}
}

/** Manual sync (header cloud): push the outbox, then pull the open event if there is one. */
export async function syncNow(eventId?: string): Promise<void> {
	await flush();
	if (eventId) await pull(eventId);
	else await refreshStatus();
}

// Background triggers (browser only).
if (typeof window !== 'undefined') {
	addEventListener('online', () => void flush());
	addEventListener('offline', () => void refreshStatus());
	void flush(); // drain anything left from a previous session
	// Backstop for transient server errors: retry the queued pushes, and the pull that failed
	// (it pushes first), so an open event recovers by itself once the server is back.
	setInterval(() => void (failedPull ? pull(failedPull) : flush()), 20_000);
}
