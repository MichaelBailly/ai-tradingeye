import { json } from '@sveltejs/kit';
import { filterAndRankPairs } from '#lib/pairs/ranking.ts';
import type { PairService } from '#lib/server/pairs/service.ts';

export async function handleGetPairs(url: URL, service: PairService): Promise<Response> {
	const rawQuery = url.searchParams.get('q') ?? '';

	try {
		const payload = await service.getPairs();
		const pairs = rawQuery.trim() ? filterAndRankPairs(payload.pairs, rawQuery) : payload.pairs;
		return json({ ...payload, pairs }, { status: 200 });
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Failed to load pairs';
		return json({ error: message }, { status: 502 });
	}
}
