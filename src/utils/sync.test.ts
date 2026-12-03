import { describe, it, expect, vi } from 'vitest';

import { remoteChangesToVersions, mergeByKey, stampSave, applySave, pull, getSyncStatus } from './sync';
import { coreOf, recordVersion } from './versioning';
import { mergeState, mergeIntoStored } from '../../api/_lib/merge';
import type { SyncState } from '../../api/_lib/merge';
import type { Group, Member } from '../types';

// IndexedDB doesn't exist under node: back each localforage store with a Map, and keep every
// store that gets created so a test can look inside the ones a device (a module instance) owns.
const stores = vi.hoisted(() => [] as { name: string; items: Map<string, unknown> }[]);
vi.mock('localforage', () => ({
	default: {
		createInstance: ({ name }: { name: string }) => {
			const items = new Map<string, unknown>();
			stores.push({ name, items });
			return {
				getItem: async (key: string) => items.get(key) ?? null,
				setItem: async (key: string, value: unknown) => items.set(key, value),
				removeItem: async (key: string) => void items.delete(key),
				length: async () => items.size,
				iterate: async (fn: (value: unknown, key: string) => void) => items.forEach(fn),
			};
		},
	},
}));

const respondWith = (handler: (url: string) => Response) => {
	vi.stubGlobal('navigator', { onLine: true });
	vi.stubGlobal('fetch', async (url: string) => handler(url));
};
const healthy = (url: string) =>
	Response.json(url.startsWith('/api/event') ? { event: { config: { name: 'Trip' } } } : { changes: [] });

describe('sync status when the server fails', () => {
	it('shows an error after a failed pull and keeps it until a round-trip succeeds', async () => {
		respondWith(() => new Response('FUNCTION_INVOCATION_FAILED', { status: 500 }));
		await pull('e1');
		expect(getSyncStatus()).toBe('error');

		respondWith(healthy);
		await pull('e1');
		expect(getSyncStatus()).toBe('synced');
	});

	it('treats an event the server does not have yet (404) as healthy, not as an error', async () => {
		respondWith((url) => (url.startsWith('/api/event') ? new Response('', { status: 404 }) : healthy(url)));
		await pull('e2');
		expect(getSyncStatus()).toBe('synced');
	});
});

const EVENT = 'e-trip';

/** A device: its own copy of the sync module, with its own local stores. */
async function openDevice() {
	vi.resetModules();
	const firstStore = stores.length;
	const sync = await import('./sync');
	const groups = stores.slice(firstStore).find((store) => store.name === 'group')!.items;
	return {
		sync,
		groups,
		group: () => groups.get(EVENT) as Group,
		/** What `useApiGetGroup` does on a save: apply it to the stored copy, store locally, queue for sync. */
		async save(next: Group, at: number) {
			const stored = groups.get(EVENT) as Group | undefined;
			const saved = sync.applySave(stored, stored || { config: {} }, next, at);
			groups.set(EVENT, saved);
			const version = { v: 1, id: `change-${at}`, ts: new Date(at).toISOString(), changes: [], author: '', delta: {} };
			await sync.enqueue(EVENT, version, coreOf(saved), saved);
		},
	};
}

/** The backend as far as sync can tell: `/api/changes` merges each push like `api/changes.ts`. */
function startServer() {
	const server: { event?: SyncState; changes: Map<string, unknown>; duringNextPost?: () => Promise<unknown> } = {
		changes: new Map(),
	};
	vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
		if (init?.method === 'POST') {
			const { change, core, ...stamps } = JSON.parse(String(init.body));
			// Lets a test do something on the device while this request is on its way.
			const meanwhile = server.duringNextPost;
			server.duringNextPost = undefined;
			await meanwhile?.();
			server.changes.set(change.id, { _id: change.id, ts: change.ts });
			server.event = mergeState(server.event, { ...core, ...stamps });
			return Response.json({ ok: true });
		}
		if (!url.startsWith('/api/event')) return Response.json({ changes: [...server.changes.values()] });
		return server.event ? Response.json({ event: server.event }) : new Response('', { status: 404 });
	});
	return server;
}

const member = (name: string) => ({ id: name.toLowerCase(), name });
const names = (state: SyncState) => Object.fromEntries(state.members!.map((m) => [m.id, (m as Member).name]));
const taxi = {
	id: 't1',
	date: '2026-12-01',
	description: 'Taxi',
	total: 70,
	paidBy: { ana: 70 },
	paidFor: { ana: 70 },
};

describe('two devices editing the same event while the server is unreachable', () => {
	it('keeps every member and transaction from both once they sync, whoever pushes first', async () => {
		const server = startServer();
		vi.stubGlobal('navigator', { onLine: false });

		// A creates the event (the name gate adds A), then adds six members and one expense.
		const a = await openDevice();
		await a.save({ config: {}, members: [member('Ana')] }, 1000);
		const friends = ['Bia', 'Caio', 'Duda', 'Enzo', 'Fabi', 'Gui'].map((name) => member(name));
		const trip = { config: { name: 'Trip' }, members: [member('Ana'), ...friends] };
		await a.save(trip, 2000);
		await a.save({ ...trip, transactions: [taxi] }, 3000);

		// B opens the same link, can't load it, and the name gate makes B the only member.
		const b = await openDevice();
		await b.save({ config: {}, members: [member('Beto')] }, 4000);

		// The server is back: B syncs first, then A, then B looks again.
		vi.stubGlobal('navigator', { onLine: true });
		await b.sync.pull(EVENT);
		await a.sync.pull(EVENT);
		await b.sync.pull(EVENT);

		expect(server.event!.members!.map((m) => m.id)).toEqual([
			'beto',
			'ana',
			'bia',
			'caio',
			'duda',
			'enzo',
			'fabi',
			'gui',
		]);
		expect(server.event!.transactions).toEqual([taxi]);
		expect(server.event!.config).toEqual({ name: 'Trip' }); // B's blank config didn't replace A's
		for (const device of [a, b]) expect(coreOf(device.group())).toEqual(coreOf(server.event as Group));
	});

	it('keeps a removed member and transaction removed when a stale copy syncs later', () => {
		const before = { config: { name: 'Trip' }, members: [member('Ana'), member('Beto')], transactions: [taxi] };
		const stale = { ...before, ...stampSave(null, before, 1000) };
		const after = { ...stale, members: [member('Ana')], transactions: [] };
		const current = { ...after, ...stampSave(stale, after, 2000) };

		// Whichever side holds the stale copy — the server or the device pushing — the removal stands.
		for (const merged of [mergeState(current, stale), mergeState(stale, current)]) {
			expect(merged.members).toEqual([member('Ana')]);
			expect(merged.transactions).toEqual([]);
		}
	});
});

describe('merge under imperfect conditions', () => {
	it('keeps both pushes when they reach the server at the same moment', async () => {
		// A stored projection that, like the database, only accepts a write made on the revision it read.
		let stored: (SyncState & { rev?: number }) | null = null;
		const read = async () => stored;
		const write = async (merged: SyncState, readRev?: number) => {
			if (stored?.rev !== readRev) return false;
			stored = { ...merged, rev: (readRev || 0) + 1 };
			return true;
		};
		const push = (id: string) =>
			mergeIntoStored(read, write, { transactions: [{ id }], recordUpdatedAt: { [id]: 1000 } });

		await Promise.all([push('taxi'), push('dinner')]); // both read the empty projection before either writes

		expect(new Set(stored!.transactions!.map((tx) => tx.id))).toEqual(new Set(['taxi', 'dinner']));
	});

	it('lets a device with a slow clock remove a record stamped by a faster one', () => {
		const seen: Group = { config: {}, transactions: [taxi], recordUpdatedAt: { t1: 5000 } };
		const after = { ...seen, transactions: [] };
		const removed = { ...after, ...stampSave(seen, after, 2000) }; // this device's clock says 2000

		expect(mergeState(seen, removed).transactions).toEqual([]);
	});

	it('picks the same winner on both sides when two edits carry the same stamp', () => {
		const ana = { members: [{ id: 'm1', name: 'Ana' }], recordUpdatedAt: { m1: 1000 } };
		const anna = { members: [{ id: 'm1', name: 'Anna' }], recordUpdatedAt: { m1: 1000 } };

		expect(mergeState(ana, anna).members).toEqual(mergeState(anna, ana).members);
	});

	it('numbers a second member with the same name, the same way whoever syncs first', () => {
		// Two devices each added "Carlos" on their own: two ids, one person or two — we can't know.
		const first = { members: [{ id: 'a1', name: 'Carlos' }], recordUpdatedAt: { a1: 1000 } };
		const second = { members: [{ id: 'b2', name: ' carlos' }], recordUpdatedAt: { b2: 2000 } };
		const numbered = { a1: 'Carlos', b2: 'carlos (2)' }; // the older id keeps the plain name

		const merged = mergeState(first, second);
		expect(names(merged)).toEqual(numbered);
		expect(names(mergeState(second, first))).toEqual(numbered);
		// Meeting a copy that still carries the plain name must not renumber or stack suffixes.
		expect(names(mergeState(merged, second))).toEqual(numbered);
		expect(names(mergeState(second, merged))).toEqual(numbered);
		// A name the user picks afterwards stays.
		const renamed = { members: [{ id: 'b2', name: 'Carlão' }], recordUpdatedAt: { b2: 3000 } };
		expect(names(mergeState(merged, renamed))).toEqual({ a1: 'Carlos', b2: 'Carlão' });
	});

	it('exchanges tombstones on a pull even when the visible data already matches', async () => {
		const server = startServer();
		vi.stubGlobal('navigator', { onLine: true });
		const same = {
			config: { name: 'Trip' },
			members: [member('Ana')],
			transactions: [],
			recordUpdatedAt: { ana: 1000 },
		};
		server.event = { ...same, deletedAt: { caio: 3000 } }; // removed on another device
		const device = await openDevice();
		device.groups.set(EVENT, { ...same, deletedAt: { beto: 2000 } }); // removed here, never reached the server

		await device.sync.pull(EVENT);

		expect(server.event.deletedAt).toEqual({ caio: 3000, beto: 2000 });
		expect(device.group().deletedAt).toEqual({ caio: 3000, beto: 2000 });
	});
});

describe('a save landing while sync is talking to the server', () => {
	const dinner = { ...taxi, id: 't2', description: 'Dinner' };

	it('applies a save from a tab showing an older copy without removing what it never saw', () => {
		const lunch = { ...taxi, id: 't0', description: 'Lunch' };
		const shown: Group = { config: { name: 'Trip' }, transactions: [lunch] }; // what this tab loaded
		const withTaxi = { ...shown, transactions: [lunch, taxi] }; // another tab added Taxi since
		const stored = { ...withTaxi, ...stampSave(shown, withTaxi, 1000) };

		// In this tab the user removes Lunch and adds Dinner, on top of the copy it is showing.
		const saved = applySave(stored, shown, { ...shown, transactions: [dinner] }, 2000);

		expect(saved.transactions).toEqual([taxi, dinner]);
		expect(Object.keys(saved.deletedAt!)).toEqual(['t0']); // only what the user removed
	});

	it('still pushes a version that was rewritten while its own push was on its way', async () => {
		const server = startServer();
		vi.stubGlobal('navigator', { onLine: true });
		const device = await openDevice();
		const version = { v: 1, id: 'change-1', ts: new Date(1000).toISOString(), changes: [], author: '', delta: {} };
		const first: Group = { config: {}, transactions: [taxi] };
		const both: Group = { config: {}, transactions: [taxi, dinner] };

		// The second save is folded into the same version while the first copy is in flight.
		server.duringNextPost = () => device.sync.enqueue(EVENT, version, coreOf(both), stampSave(first, both, 2000));
		await device.sync.enqueue(EVENT, version, coreOf(first), stampSave(null, first, 1000));

		await vi.waitFor(() => expect(server.event?.transactions).toEqual([taxi, dinner]));
	});

	it('does not overwrite a save made while a pull is pushing local data up', async () => {
		const server = startServer();
		vi.stubGlobal('navigator', { onLine: true });
		const device = await openDevice();
		const trip = { config: { name: 'Trip' }, recordUpdatedAt: { ana: 1000, beto: 1000 } };
		server.event = { ...trip, members: [member('Ana')] };
		const mine: Group = { ...trip, members: [member('Ana'), member('Beto')] }; // Beto never reached the server
		device.groups.set(EVENT, mine);

		server.duringNextPost = () => device.save({ ...mine, members: [...mine.members!, member('Caio')] }, 5000);
		await device.sync.pull(EVENT);

		expect(device.group().members!.map((m) => m.name)).toEqual(['Ana', 'Beto', 'Caio']);
	});

	it('folds a quick second edit into a version still queued, but not into one the server may have', async () => {
		const server = startServer();
		vi.stubGlobal('navigator', { onLine: false });
		const device = await openDevice();
		const save = async (prev: Group | null, next: Group) => {
			const version = await recordVersion(EVENT, prev, next, { author: 'Ana', canFoldInto: device.sync.isUnsent });
			await device.sync.enqueue(EVENT, version!, coreOf(next), stampSave(prev, next, Date.now()));
			return version!.id;
		};
		const one: Group = { config: {}, transactions: [taxi] };
		const two: Group = { config: {}, transactions: [taxi, dinner] };
		const three: Group = { config: {}, transactions: [taxi, dinner, { ...taxi, id: 't3', description: 'Hotel' }] };

		const firstVersion = await save(null, one);
		expect(await save(one, two)).toBe(firstVersion); // offline, nothing sent yet → one version

		vi.stubGlobal('navigator', { onLine: true });
		await device.sync.syncNow(); // pushed: the server's log entry for it is final

		expect(await save(two, three)).not.toBe(firstVersion);
		await vi.waitFor(() => expect(server.changes.size).toBe(2));
	});
});

// Transactions/members are opaque to the merge, so the test uses minimal stand-ins.
const local = (over: Record<string, unknown>): Group =>
	({ config: {}, members: [], transactions: [], ...over }) as Group;

describe('mergeByKey (local copy against the server projection — the sync regression guard)', () => {
	it('takes every cloud key for a fresh visitor with no local data', () => {
		const cloud = {
			config: { name: 'Trip' },
			members: [{ id: 'm1', name: 'Ana' }],
			transactions: [{ id: 't1' }],
			keyUpdatedAt: { config: 5, members: 5, transactions: 5 },
		};
		const { merged, serverBehind } = mergeByKey(null, cloud);
		expect(merged.config).toEqual({ name: 'Trip' });
		expect(merged.members).toEqual([{ id: 'm1', name: 'Ana' }]);
		expect(serverBehind).toBe(false);
	});

	it('keeps a newer local key over a stale cloud read (the friend-name / replica-lag bug)', () => {
		const prev = local({ config: { name: 'My Trip' }, keyUpdatedAt: { config: 100 } });
		// Cloud is behind for config (older stamp, empty name) — must NOT clobber local.
		const { merged, serverBehind } = mergeByKey(prev, { config: {}, keyUpdatedAt: { config: 50 } });
		expect(merged.config).toEqual({ name: 'My Trip' });
		expect(serverBehind).toBe(true); // server is behind → caller re-pushes
	});

	it('takes the cloud key when the server stamp is strictly newer', () => {
		const prev = local({ config: { name: 'old' }, keyUpdatedAt: { config: 100 } });
		const { merged, serverBehind } = mergeByKey(prev, { config: { name: 'new' }, keyUpdatedAt: { config: 200 } });
		expect(merged.config).toEqual({ name: 'new' });
		expect(serverBehind).toBe(false);
	});

	it('pushes local data the server lacks even without a timestamp (legacy pre-stamp edits)', () => {
		// No keyUpdatedAt at all, but local has transactions the server is missing → must self-heal.
		const prev = local({ transactions: [{ id: 't1' }] });
		const { merged, serverBehind } = mergeByKey(prev, { transactions: [], keyUpdatedAt: {} });
		expect(merged.transactions).toEqual([{ id: 't1' }]);
		expect(serverBehind).toBe(true);
	});

	it('does not flag the server behind when both sides hold the same value and stamp (no ping-pong)', () => {
		const prev = local({ transactions: [{ id: 't1' }], keyUpdatedAt: { transactions: 100 } });
		const { merged, serverBehind } = mergeByKey(prev, {
			transactions: [{ id: 't1' }],
			keyUpdatedAt: { transactions: 100 },
		});
		expect(merged.transactions).toEqual([{ id: 't1' }]);
		expect(serverBehind).toBe(false);
	});

	it('merges keys independently — keep newer-local config, take newer-cloud transactions', () => {
		const prev = local({
			config: { name: 'mine' },
			transactions: [],
			keyUpdatedAt: { config: 300, transactions: 100 },
		});
		const cloud = {
			config: { name: 'stale' },
			transactions: [{ id: 't9' }],
			keyUpdatedAt: { config: 200, transactions: 400 },
		};
		const { merged, serverBehind } = mergeByKey(prev, cloud);
		expect(merged.config).toEqual({ name: 'mine' }); // local newer
		expect(merged.transactions).toEqual([{ id: 't9' }]); // cloud newer
		expect(serverBehind).toBe(true); // config is ahead locally
	});
});

describe('remoteChangesToVersions', () => {
	it('maps the server change log to ordered local versions (summary → changes)', () => {
		const versions = remoteChangesToVersions([
			{ _id: 'a', ts: '2026-06-01T00:00:00.000Z', author: 'Ana', summary: [{ key: 'EVENT_CREATED' }], delta: {} },
			{ _id: 'b', ts: '2026-06-02T00:00:00.000Z', author: 'Bo', summary: [{ key: 'TX_ADDED' }], delta: {} },
		]);

		expect(versions.map((v) => v.v)).toEqual([1, 2]);
		expect(versions.map((v) => v.id)).toEqual(['a', 'b']);
		expect(versions[1].author).toBe('Bo');
		expect(versions[1].changes).toEqual([{ key: 'TX_ADDED' }]);
	});

	it('defaults a missing summary/author to empty', () => {
		const [v] = remoteChangesToVersions([{ _id: 'x', ts: '2026-06-01T00:00:00.000Z' }]);
		expect(v.changes).toEqual([]);
		expect(v.author).toBe('');
	});
});
