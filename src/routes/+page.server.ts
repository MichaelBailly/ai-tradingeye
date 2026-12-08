import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db/index.ts';
import { createCandleService } from '#lib/server/candles/service.ts';
import { DEFAULT_PAIR, type Candle, type NativeKrakenTimeframe } from '#lib/types/market.ts';

const candleService = createCandleService({ db });

export const load: PageServerLoad = async () => {
	const pair = DEFAULT_PAIR;
	const timeframe: NativeKrakenTimeframe = '1D';

	try {
		const result = await candleService.getCandles({ pair, timeframe });
		return {
			pair: result.pair,
			timeframe: result.timeframe,
			candles: result.candles,
			stale: result.stale,
			error: result.error ?? null
		};
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Unable to load market data from Kraken';
		return {
			pair,
			timeframe,
			candles: [] as Candle[],
			stale: true,
			error: message
		};
	}
};
