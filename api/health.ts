import { connectDb } from './_lib/db.js';
import type { ApiResponse } from './_lib/http.js';

// GET /api/health — quick check that the function runtime + MONGO_URI + Atlas all work.
export default async function handler(_req: unknown, res: ApiResponse): Promise<void> {
	try {
		const mongoose = await connectDb();
		res.status(200).json({ ok: true, db: mongoose.connection.readyState === 1 ? 'connected' : 'connecting' });
	} catch (error) {
		res.status(500).json({ ok: false, error: String(error) });
	}
}
