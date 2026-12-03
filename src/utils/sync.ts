import localforage from 'localforage';
import { coreOf } from './versioning';
import type { EventVersion, VersionedCore } from './versioning';
import { generateId } from './id';
import type { Group, RootKey } from '../types';
import { mergeState } from '../../api/_lib/merge';
import type { SyncState } from '../../api/_lib/merge';

/** The merge metadata that travels with a group: key stamps, record stamps and tombstones. */
type SyncStamps = Pick<Group, 'keyUpdatedAt' | 'recordUpdatedAt' | 'deletedAt'>;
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
 * **Conflicts:** devices edit offline independently, so the two copies are merged, never
 * replaced (`api/_lib/merge.ts`, the same function the server runs): members and transactions
 * are united record by record using device-generated stamps, removals travel as tombstones, and
 * config is last-writer-wins unless one side is blank. If the merge holds anything the server
 * lacks, we push our copy back up (self-heal).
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
} & SyncStamps;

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
// Versions a request has already carried towards the server (it may hold them even if no answer came back).
const attempted = new Set<string>();

/**
 * Whether a saved version is still only on this device: queued, and never sent. Only then may a
 * later edit be folded into it — the server's log is append-only, so once it may hold the
 * version, that entry is final and a fuller copy under the same id would never reach the log.
 */
export async function isUnsent(versionId: string): Promise<boolean> {
	return !attempted.has(versionId) && (await outbox.getItem(versionId)) !== null;
}

async function flush(): Promise<void> {
	if (flushing || !online() || (await outbox.length()) === 0) {
		await refreshStatus();
		return;
	}

	flushing = true;
	setStatus('syncing');
	let rewritten = false;
	try {
		const items: [string, Outbound][] = [];
		await outbox.iterate<Outbound, void>((value, key) => {
			items.push([key, value]);
		});
		items.sort((a, b) => a[1].queuedAt - b[1].queuedAt); // FIFO

		for (const [key, payload] of items) {
			let res: Response;
			attempted.add(key);
			try {
				res = await fetch('/api/changes', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						change: payload.change,
						core: payload.core,
						keyUpdatedAt: payload.keyUpdatedAt,
						recordUpdatedAt: payload.recordUpdatedAt,
						deletedAt: payload.deletedAt,
					}),
				});
			} catch {
				serverError = online(); // a throw while online is the backend, not the connection
				break; // stop, retry on the next trigger
			}
			serverError = !res.ok;
			if (serverError) break; // leave it queued and retry later
			// A save can replace the queued item while its request is on its way; what the server
			// acknowledged is then the older copy, and the newer one still has to go.
			if (JSON.stringify(await outbox.getItem(key)) === JSON.stringify(payload)) await outbox.removeItem(key);
			else rewritten = true;
		}
	} finally {
		flushing = false;
		await refreshStatus();
	}
	if (rewritten) void flush();
}

/** Append a saved version to the outbox and kick a flush (best-effort). */
export async function enqueue(
	eventId: string,
	version: EventVersion,
	core: VersionedCore,
	stamps: SyncStamps = {},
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
		keyUpdatedAt: stamps.keyUpdatedAt,
		recordUpdatedAt: stamps.recordUpdatedAt,
		deletedAt: stamps.deletedAt,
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

/**
 * Stamp what a local save changed, so a later merge knows which side is newer per record: each
 * changed root key and each added/edited member or transaction gets `now`, and every record that
 * disappeared gets a tombstone. This is the only place removals are recorded — every delete
 * (member, transaction, settle-up undo, restore) reaches storage through one save.
 *
 * The stamp is never older than anything this copy has already seen: another device's clock may
 * run ahead of ours, and a change stamped below the state it edits would lose to that state.
 */
export function stampSave(prev: Group | null | undefined, next: Group, clock: number): SyncStamps {
	const seen = [prev?.keyUpdatedAt, prev?.recordUpdatedAt, prev?.deletedAt].flatMap((stamps) =>
		Object.values(stamps || {}),
	);
	const now = Math.max(clock, ...seen.map((stamp) => stamp + 1));
	const keyUpdatedAt = { ...prev?.keyUpdatedAt };
	const recordUpdatedAt: Record<string, number> = {};
	const deletedAt = { ...prev?.deletedAt };
	for (const key of ROOT_KEYS) {
		if (JSON.stringify(prev?.[key] ?? null) !== JSON.stringify(next[key] ?? null)) keyUpdatedAt[key] = now;
		if (key === 'config') continue;

		const before = new Map((prev?.[key] || []).map((record) => [record.id, JSON.stringify(record)]));
		const records = next[key] || [];
		for (const record of records) {
			// An untouched record keeps its stamp; one saved before record stamps existed takes the
			// key's previous stamp once (`??`: 0 is a real stamp and must not fall through).
			const kept = prev?.recordUpdatedAt?.[record.id] ?? prev?.keyUpdatedAt?.[key] ?? 0;
			recordUpdatedAt[record.id] = before.get(record.id) === JSON.stringify(record) ? kept : now;
			before.delete(record.id);
		}
		for (const id of before.keys()) deletedAt[id] = now;
	}
	return { keyUpdatedAt, recordUpdatedAt, deletedAt };
}

/**
 * What a save stores: the user's changes applied onto the latest stored copy — not the page's
 * whole snapshot written over it. `base` is the copy the page was showing when the user edited
 * it; another tab or a pull may have moved the stored copy on since, and a record the page never
 * saw must not read as "removed by the user". So what was added, edited and removed is taken
 * against `base`, and the result is merged into `stored` like any other copy.
 */
export function applySave(stored: Group | null | undefined, base: Group, edited: Group, clock: number): Group {
	return mergeState(stored, { ...edited, ...stampSave(base, edited, clock) }) as Group;
}

/**
 * Merge the local group with the server projection (see `api/_lib/merge.ts` for the rules).
 * `serverBehind` is true when the result holds something the server's copy doesn't — a record,
 * a newer stamp or a tombstone — so the caller can push it back up (self-heal an edit or a
 * removal the server never got). Pure — the regression guard.
 */
export function mergeByKey(
	local: Group | null | undefined,
	cloud: SyncState,
): { merged: Group; serverBehind: boolean } {
	const merged = mergeState(cloud, local || {}) as Group;
	// Compared with the server's copy passed through the same merge, so a copy that only lacks
	// the stamps the merge fills in doesn't count as behind. Identical → never re-pushes → no loop.
	const serverBehind = JSON.stringify(merged) !== JSON.stringify(mergeState(cloud, {}));
	return { merged, serverBehind };
}

/**
 * Push the local copy up when the server is missing or behind it — a brand-new event the server
 * doesn't have yet (created offline / before sync worked), or a key we hold newer than the server
 * (self-heal after `mergeByKey` finds it behind). Enqueues the current state through the durable
 * outbox; the server merges it into its own copy.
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
	await enqueue(eventId, last, coreOf(group as Group), group!);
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
		let projection: SyncState | undefined;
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

		// Self-heal: if we hold something the server missed, push our state up so it catches up.
		if (mergeByKey(await groupStore.getItem<Group>(eventId), projection).serverBehind) await backfillToServer(eventId);
		// The round-trips above gave the user time to save. A save is queued before anything else,
		// so if one is waiting, what we fetched is already older than the local copy: leave local
		// data alone and let the backstop pull again once that save is pushed.
		if (await outboxHas(eventId)) {
			failedPull = eventId;
			return false;
		}
		const versions = remoteChangesToVersions(changes);
		const prevV = await historyStore.getItem<EventVersion[]>(eventId);
		// Read last: nothing is awaited between this read and the write below, so the merge is
		// never based on a local copy older than the one it replaces.
		const prev = await groupStore.getItem<Group>(eventId);
		const { merged } = mergeByKey(prev, projection);

		// Skip the write (and the re-render) when nothing changed.
		const sameCore = !!prev && JSON.stringify(coreOf(prev)) === JSON.stringify(coreOf(merged));
		const sameLog = (prevV?.length || 0) === versions.length && prevV?.at(-1)?.id === versions.at(-1)?.id;
		const stampsOf = (group: Group) => JSON.stringify([group.keyUpdatedAt, group.recordUpdatedAt, group.deletedAt]);
		if (sameCore && sameLog && stampsOf(prev!) === stampsOf(merged)) return false;

		await groupStore.setItem(eventId, merged);
		await historyStore.setItem(eventId, versions);
		// Only stamps or tombstones moved: they are kept for the next merge, with nothing to re-render.
		if (sameCore && sameLog) return false;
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
