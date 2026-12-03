/**
 * The one merge rule for two copies of an event, applied by both the server (`changes.ts`,
 * stored projection ← pushed copy) and the client (`src/utils/sync.ts`, cloud ← local copy),
 * so both sides always reach the same result. Offline devices edit independently, so a merge
 * must never drop what only one side knows about:
 *
 *  - **members / transactions** are merged record by record, by id: the union of both sides.
 *    When both hold the same id, the copy with the newer stamp wins.
 *  - **deletions** travel as tombstones (`deletedAt`: id → when it was removed). A record is
 *    dropped only when its tombstone is at least as new as its last edit, so a stale copy
 *    can't bring it back, while re-adding it later (a restore) can.
 *  - two **members with the same name** but different ids are both kept (they may be one person
 *    added twice, or two people — the merge can't know), and the later one is numbered so they
 *    can be told apart: "Ana", "Ana (2)".
 *  - **config** is one unit, newer stamp wins — except that an empty `{}` never replaces a
 *    filled one (a device that never loaded the event has nothing to say about it).
 *
 * Equal stamps with different content are settled by comparing the content itself, so every
 * device picks the same winner whichever side its copy sits on (no flip-flop between devices).
 *
 * No imports on purpose: this file is compiled by both the API and the app TypeScript projects.
 */
type Stamps = Record<string, number>;

export type SyncState = {
	config?: object;
	members?: { id: string }[];
	transactions?: { id: string }[];
	/** Last change of each root key. For members/transactions it also dates records that carry no stamp of their own. */
	keyUpdatedAt?: Partial<Record<'config' | 'members' | 'transactions', number>>;
	/** Last change of each member/transaction, by record id. */
	recordUpdatedAt?: Stamps;
	/** Tombstones: record id → when it was removed. */
	deletedAt?: Stamps;
};

const isBlank = (config?: object): boolean => Object.keys(config || {}).length === 0;

/** Newer stamp wins; on equal stamps the same copy must win on every device, so content decides. */
const beats = (at: number, value: unknown, otherAt: number, other: unknown): boolean =>
	at > otherAt || (at === otherAt && JSON.stringify(value) > JSON.stringify(other));

/**
 * Number members whose name is already used by another member: the lowest id (ids are
 * time-ordered, so the earliest-created) keeps the name, each later one takes the first free
 * "Name (2)", "Name (3)"… Names are compared trimmed and case-insensitively. The result depends
 * only on the set of members, so every device and the server reach the same names, and a list
 * that is already numbered comes back unchanged. The record's stamp is not touched: a copy that
 * still holds the plain name ties with the numbered one, and whichever wins is numbered again here.
 */
function numberDuplicateNames<T extends { id: string }>(members: T[]): T[] {
	const nameOf = (member: T) => String((member as { name?: unknown }).name || '').trim();
	const taken = new Set(members.map((member) => nameOf(member).toLowerCase()));
	const kept = new Set<string>();
	const numbered = new Map<string, string>();
	// eslint-disable-next-line unicorn/prefer-simple-sort-comparator -- ids are strings; code-unit order is the same on every device
	const oldestFirst = [...members].sort((a, b) => (a.id < b.id ? -1 : 1));
	for (const member of oldestFirst) {
		const name = nameOf(member);
		if (!name || !kept.has(name.toLowerCase())) {
			kept.add(name.toLowerCase());
			continue;
		}
		const plain = name.replace(/ \(\d+\)$/, ''); // "Ana (2)" colliding with another "Ana (2)" becomes "Ana (3)"
		let number = 2;
		while (taken.has(`${plain} (${number})`.toLowerCase())) number++;
		const next = `${plain} (${number})`;
		taken.add(next.toLowerCase());
		kept.add(next.toLowerCase());
		numbered.set(member.id, next);
	}
	return members.map((member) => (numbered.has(member.id) ? { ...member, name: numbered.get(member.id) } : member));
}

export function mergeState(base: SyncState | null | undefined, incoming: SyncState): Required<SyncState> {
	const stored = base || {};
	const keyUpdatedAt = { ...stored.keyUpdatedAt };
	const recordUpdatedAt: Stamps = {};
	const deletedAt = { ...stored.deletedAt };
	const incomingTombstones = Object.entries(incoming.deletedAt || {});
	for (const [id, at] of incomingTombstones) deletedAt[id] = Math.max(deletedAt[id] || 0, at);

	const mergeRecords = (key: 'members' | 'transactions') => {
		// `??`, not `||`: a stamp of 0 is a real answer ("older than everything") and must not fall through.
		const stampOf = (side: SyncState, id: string) => side.recordUpdatedAt?.[id] ?? side.keyUpdatedAt?.[key] ?? 0;
		// A Map keeps insertion order: the stored order first, then records only `incoming` has.
		const winners = new Map<string, { record: { id: string }; at: number }>();
		const storedRecords = stored[key] || [];
		const incomingRecords = incoming[key] || [];
		for (const record of storedRecords) winners.set(record.id, { record, at: stampOf(stored, record.id) });
		for (const record of incomingRecords) {
			const at = stampOf(incoming, record.id);
			const current = winners.get(record.id);
			if (!current || beats(at, record, current.at, current.record)) winners.set(record.id, { record, at });
		}

		const records: { id: string }[] = [];
		for (const [id, { record, at }] of winners) {
			if (id in deletedAt && deletedAt[id] >= at) continue;
			records.push(record);
			// Always written, so a record never falls back to a key stamp that later edits have moved.
			recordUpdatedAt[id] = at;
		}
		const newest = Math.max(stored.keyUpdatedAt?.[key] || 0, incoming.keyUpdatedAt?.[key] || 0);
		if (newest) keyUpdatedAt[key] = newest;
		return records;
	};

	const takeIncomingConfig =
		!isBlank(incoming.config) &&
		(isBlank(stored.config) ||
			beats(incoming.keyUpdatedAt?.config || 0, incoming.config, stored.keyUpdatedAt?.config || 0, stored.config));
	if (takeIncomingConfig && incoming.keyUpdatedAt?.config) keyUpdatedAt.config = incoming.keyUpdatedAt.config;

	return {
		config: (takeIncomingConfig ? incoming.config : stored.config) || {},
		members: numberDuplicateNames(mergeRecords('members')),
		transactions: mergeRecords('transactions'),
		keyUpdatedAt,
		recordUpdatedAt,
		deletedAt,
	};
}

/**
 * Merge `incoming` into a stored copy that other writers may be changing at the same moment:
 * read it, merge, and write only if it is still the revision that was read — otherwise read
 * again. Two pushes that both read the same copy would otherwise each write their own merge,
 * and the second would erase the first one's records. Returns false when it keeps losing the
 * race, so the caller can ask the client to retry.
 */
export async function mergeIntoStored(
	read: () => Promise<(SyncState & { rev?: number }) | null>,
	write: (merged: Required<SyncState>, readRev: number | undefined) => Promise<boolean>,
	incoming: SyncState,
	attempts = 5,
): Promise<boolean> {
	for (let attempt = 0; attempt < attempts; attempt++) {
		const stored = await read();
		if (await write(mergeState(stored, incoming), stored?.rev)) return true;
	}
	return false;
}
