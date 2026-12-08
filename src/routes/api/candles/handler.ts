import { json } from '@sveltejs/kit';
import type { CandleService } from '#lib/server/candles/service.ts';
import {
	DEFAULT_PAIR,
	DEFAULT_TIMEFRAME,
	isTimeframe,
	normalizePairParam
} from '#lib/types/market.ts';

export async function handleGetCandles(url: URL, service: CandleService): Promise<Response> {
	const rawPair = url.searchParams.get('pair');
	const rawTf = url.searchParams.get('tf');

	const pair = rawPair ? normalizePairParam(rawPair) : DEFAULT_PAIR;
	const tf = rawTf ? rawTf.trim().toUpperCase() : DEFAULT_TIMEFRAME;

	if (!isTimeframe(tf) || tf === '1M') {
		return json(
			{ error: `Unsupported timeframe "${tf}". Supported: 1H, 4H, 1D, 1W.` },
			{ status: 400 }
		);
	}

	try {
		const payload = await service.getCandles({ pair, timeframe: tf });
		return json(payload, { status: 200 });
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Failed to load candles';
		return json({ error: message }, { status: 502 });
	}
}
