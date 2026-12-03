import { createHash } from 'node:crypto';
import { connectDb } from './_lib/db.js';
import { Change, EventDoc } from './_lib/models.js';
import { queryParam } from './_lib/http.js';
import { mergeIntoStored } from './_lib/merge.js';
import type { SyncState } from './_lib/merge.js';
import type { ApiRequest, ApiResponse } from './_lib/http.js';

/**
 * /api/changes
 *   GET  ?eventId=…&since=<ISO>  → changes for an event the device hasn't seen yet
 *   POST { change, core }        → append one change and refresh the projection cache
 *
 * The server owns the tamper-evidence chain: the client never sends a hash. The server
 * chains the change onto the event's current head and computes hash = H(parents + payload),
 * so the integrity of the log can't depend on trusting the client.
 *
 * Slice: the client also sends the resulting `core` (config/members/transactions) plus its
 * merge stamps, and the projection is that core merged into the stored one (`_lib/merge.ts`).
 * Server-side delta-folding and DAG fork/conflict handling come in a later pass.
 */

type InboundChange = {
	id?: string; // stable change id (client generateId) → idempotency key
	eventId?: string;
	author?: string;
	ts?: string; // when the action happened on the author's device
	delta?: unknown; // reversible jsondiffpatch delta of the event core
	summary?: { key: string; params?: unknown }[]; // translatable ChangeEntry[]
};

type PostBody = {
	change?: InboundChange;
	core?: Pick<SyncState, 'config' | 'members' | 'transactions'>;
	// Device-generated (ms) stamps and tombstones that drive the merge (see _lib/merge.ts).
	keyUpdatedAt?: SyncState['keyUpdatedAt'];
	recordUpdatedAt?: SyncState['recordUpdatedAt'];
	deletedAt?: SyncState['deletedAt'];
};

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
	await connectDb();

	if (req.method === 'GET') {
		const eventId = queryParam(req.query.eventId);
		if (!eventId) {
			res.status(400).json({ error: 'eventId is required' });
			return;
		}

		const since = queryParam(req.query.since);
		const query: Record<string, unknown> = { eventId };
		if (since) query.receivedAt = { $gt: new Date(since) };

		const changes = await Change.find(query).sort({ receivedAt: 1 }).lean();
		res.status(200).json({ changes });
		return;
	}

	if (req.method === 'POST') {
		const { change, core, keyUpdatedAt, recordUpdatedAt, deletedAt } = (req.body || {}) as PostBody;
		if (!change?.id || !change.eventId) {
			res.status(400).json({ error: 'change { id, eventId } is required' });
			return;
		}

		// Chain onto the event's current head; the server computes the hash.
		const projection = await EventDoc.findById(change.eventId).lean<(SyncState & { headHash?: string }) | null>();
		const parents = projection?.headHash ? [projection.headHash] : [];
		const ts = change.ts ? new Date(change.ts) : new Date();
		const payload = {
			parents,
			eventId: change.eventId,
			id: change.id,
			author: change.author || '',
			ts,
			delta: change.delta,
			summary: change.summary || [],
		};
		const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');

		// Append-only + idempotent for the LOG: a re-synced change id isn't inserted twice. But we
		// still refresh the projection below even on a duplicate — a client-side consolidation can
		// re-push the same change id carrying a fuller core, and skipping the update would silently
		// drop those edits (name/transactions folded into an already-synced version).
		let duplicate = false;
		try {
			await Change.create({ _id: change.id, ...payload, hash });
		} catch (error) {
			if ((error as { code?: number }).code === 11_000) duplicate = true;
			else throw error;
		}

		// Refresh the projection by merging the pushed copy into the stored one (members and
		// transactions by record id, see _lib/merge.ts) — a device that was offline, or never
		// loaded the event, adds to it instead of replacing it. balanceCache is never taken from
		// the client (recomputed later).
		if (core) {
			// Only advance the DAG head for a newly-inserted change. On a duplicate (a client-side
			// consolidation re-pushing the same id) the stored Change keeps its original hash, so
			// writing the recomputed hash here would point headHash at a value no Change has.
			const head = duplicate ? {} : { headHash: hash };
			// The write is conditional on `rev`, the projection's revision, not on headHash: a
			// duplicate push changes the projection without moving the head.
			const saved = await mergeIntoStored(
				() => EventDoc.findById(change.eventId).lean<(SyncState & { rev?: number }) | null>(),
				async (merged, readRev) => {
					try {
						// `rev: null` also matches a projection stored before revisions existed. When the
						// revision has moved on, nothing matches and the upsert collides on `_id`.
						await EventDoc.updateOne(
							{ _id: change.eventId, rev: readRev ?? null },
							{ $set: { ...merged, ...head, rev: (readRev || 0) + 1 } },
							{ upsert: true },
						);
						return true;
					} catch (error) {
						if ((error as { code?: number }).code === 11_000) return false; // another push got there first
						throw error;
					}
				},
				{ ...core, keyUpdatedAt, recordUpdatedAt, deletedAt },
			);
			if (!saved) {
				res.status(409).json({ error: 'event is being updated, retry' }); // the client keeps it queued
				return;
			}
		}

		// On a duplicate the log keeps the hash it stored first; the one computed above belongs to no row.
		res.status(200).json({ ok: true, hash: duplicate ? undefined : hash, duplicate });
		return;
	}

	res.status(405).json({ error: 'method not allowed' });
}
