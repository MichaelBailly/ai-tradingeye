import { json } from '@sveltejs/kit';
import { filterAndRankInstruments } from '#lib/instruments/ranking.ts';
import type { InstrumentService } from '#lib/server/instruments/service.ts';

export async function handleGetInstruments(
	url: URL,
	service: InstrumentService
): Promise<Response> {
	const rawQuery = url.searchParams.get('q') ?? '';

	try {
		const payload = await service.getInstruments();
		const instruments = rawQuery.trim()
			? filterAndRankInstruments(payload.instruments, rawQuery)
			: payload.instruments;
		return json({ ...payload, instruments }, { status: 200 });
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Failed to load instruments';
		return json({ error: message }, { status: 502 });
	}
}
