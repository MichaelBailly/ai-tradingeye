import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db/index.ts';
import { createCandleService } from '#lib/server/candles/service.ts';
import type { Candle } from '#lib/types/market.ts';
import { parseChartQuery } from '#lib/url/chartQuery.ts';

const candleService = createCandleService({ db });

export const load: PageServerLoad = async ({ url }) => {
	const { pair, timeframe } = parseChartQuery(url.searchParams);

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
