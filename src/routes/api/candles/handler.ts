import { json } from '@sveltejs/kit';
import type { CandleService } from '#lib/server/candles/service.ts';
import {
	DEFAULT_INSTRUMENT,
	DEFAULT_TIMEFRAME,
	isTimeframe,
	parseInstrumentId
} from '#lib/types/market.ts';

export async function handleGetCandles(url: URL, service: CandleService): Promise<Response> {
	const rawInstrument = url.searchParams.get('instrument');
	const rawTf = url.searchParams.get('tf');

	const parsed = rawInstrument
		? parseInstrumentId(rawInstrument)
		: parseInstrumentId(DEFAULT_INSTRUMENT);
	if (!parsed) {
		return json(
			{ error: 'Invalid instrument. Expected EXCHANGE:SYMBOL (e.g. KRAKEN:BTC/USD).' },
			{ status: 400 }
		);
	}
	const instrument = parsed.id;
	const tf = rawTf ? rawTf.trim().toUpperCase() : DEFAULT_TIMEFRAME;

	if (!isTimeframe(tf)) {
		return json(
			{ error: `Unsupported timeframe "${tf}". Supported: 1H, 4H, 1D, 1W, 1M.` },
			{ status: 400 }
		);
	}

	try {
		const payload = await service.getCandles({ instrument, timeframe: tf });
		return json(payload, { status: 200 });
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Failed to load candles';
		return json({ error: message }, { status: 502 });
	}
}
