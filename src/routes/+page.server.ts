import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db/index.ts';
import { createCandleService } from '#lib/server/candles/service.ts';
import { createPairService } from '#lib/server/pairs/service.ts';
import type { Candle, Pair } from '#lib/types/market.ts';
import { parseChartQuery } from '#lib/url/chartQuery.ts';

const candleService = createCandleService({ db });
const pairService = createPairService({ db });

export const load: PageServerLoad = async ({ url }) => {
	const { pair, timeframe } = parseChartQuery(url.searchParams);

	let pairs: Pair[];
	let pairsStale: boolean;

	try {
		const pairCatalog = await pairService.getPairs();
		pairs = pairCatalog.pairs;
		pairsStale = pairCatalog.stale;
	} catch {
		pairs = [];
		pairsStale = true;
	}

	const activePairMeta = pairs.find((p) => p.displayName === pair);
	const priceDecimals = activePairMeta?.priceDecimals;

	try {
		const result = await candleService.getCandles({ pair, timeframe });
		return {
			pair: result.pair,
			timeframe: result.timeframe,
			candles: result.candles,
			stale: result.stale,
			error: result.error ?? null,
			pairs,
			pairsStale,
			priceDecimals
		};
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Unable to load market data from Kraken';
		return {
			pair,
			timeframe,
			candles: [] as Candle[],
			stale: true,
			error: message,
			pairs,
			pairsStale,
			priceDecimals
		};
	}
};
