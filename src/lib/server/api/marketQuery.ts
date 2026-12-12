import { json } from '@sveltejs/kit';
import {
	DEFAULT_INSTRUMENT,
	DEFAULT_TIMEFRAME,
	isTimeframe,
	parseInstrumentId,
	type ParsedInstrumentId,
	type Timeframe
} from '#lib/types/market.ts';

export type MarketQueryParseResult =
	| { ok: true; instrument: ParsedInstrumentId; timeframe: Timeframe }
	| { ok: false; response: Response };

export function parseMarketQueryParams(url: URL): MarketQueryParseResult {
	const rawInstrument = url.searchParams.get('instrument');
	const rawTf = url.searchParams.get('tf');

	const parsed = rawInstrument
		? parseInstrumentId(rawInstrument)
		: parseInstrumentId(DEFAULT_INSTRUMENT);
	if (!parsed) {
		return {
			ok: false,
			response: json(
				{ error: 'Invalid instrument. Expected EXCHANGE:SYMBOL (e.g. KRAKEN:BTC/USD).' },
				{ status: 400 }
			)
		};
	}

	const tf = rawTf ? rawTf.trim().toUpperCase() : DEFAULT_TIMEFRAME;
	if (!isTimeframe(tf)) {
		return {
			ok: false,
			response: json(
				{ error: `Unsupported timeframe "${tf}". Supported: 1H, 4H, 1D, 1W, 1M.` },
				{ status: 400 }
			)
		};
	}

	return { ok: true, instrument: parsed, timeframe: tf };
}
