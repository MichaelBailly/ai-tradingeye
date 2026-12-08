import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db/index.ts';
import { createCandleService } from '#lib/server/candles/service.ts';
import { createPairService } from '#lib/server/pairs/service.ts';
import {
	DEFAULT_PAIR,
	normalizePairParam,
	type Candle,
	type NativeKrakenTimeframe,
	type Pair
} from '#lib/types/market.ts';

const candleService = createCandleService({ db });
const pairService = createPairService({ db });

export const load: PageServerLoad = async ({ url }) => {
	const rawPair = url.searchParams.get('pair');
	const pair = rawPair ? normalizePairParam(rawPair) : DEFAULT_PAIR;
	const timeframe: NativeKrakenTimeframe = '1D';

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
