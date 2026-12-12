import { json } from '@sveltejs/kit';
import { parseMarketQueryParams } from '#lib/server/api/marketQuery.ts';
import type { CandleService } from '#lib/server/candles/service.ts';

export async function handleGetCandles(url: URL, service: CandleService): Promise<Response> {
	const parsedQuery = parseMarketQueryParams(url);
	if (!parsedQuery.ok) {
		return parsedQuery.response;
	}

	try {
		const payload = await service.getCandles({
			instrument: parsedQuery.instrument.id,
			timeframe: parsedQuery.timeframe
		});
		return json(payload, { status: 200 });
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Failed to load candles';
		return json({ error: message }, { status: 502 });
	}
}
