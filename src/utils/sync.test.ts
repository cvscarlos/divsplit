import { describe, it, expect, vi } from 'vitest';

import { remoteChangesToVersions, mergeByKey, pull, getSyncStatus } from './sync';
import type { Group } from '../types';

// IndexedDB doesn't exist under node: back each localforage store with a Map.
vi.mock('localforage', () => ({
	default: {
		createInstance: () => {
			const items = new Map<string, unknown>();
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

// Transactions/members are opaque to the merge, so the test uses minimal stand-ins.
const local = (over: Record<string, unknown>): Group =>
	({ config: {}, members: [], transactions: [], ...over }) as Group;

describe('mergeByKey (per-key last-writer-wins — the sync regression guard)', () => {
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

	it('keeps local on equal stamps and does not flag the server behind (no ping-pong)', () => {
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
