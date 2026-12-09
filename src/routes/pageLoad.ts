import type { CandleService } from '#lib/server/candles/service.ts';
import type { DrawingService } from '#lib/server/drawings/service.ts';
import type { PairService } from '#lib/server/pairs/service.ts';
import type { Drawing } from '#lib/types/drawings.ts';
import { DEFAULT_PAIR, type Candle, type Pair, type Timeframe } from '#lib/types/market.ts';
import { parseChartQuery } from '#lib/url/chartQuery.ts';

export interface ChartPageData {
	pair: string;
	timeframe: Timeframe;
	candles: Candle[];
	drawings: Drawing[];
	stale: boolean;
	error: string | null;
	pairs: Pair[];
	pairsStale: boolean;
	priceDecimals: number | undefined;
}

export interface LoadChartPageDeps {
	candleService: CandleService;
	pairService: PairService;
	drawingService?: Pick<DrawingService, 'listByPair'>;
}

export async function loadChartPage(url: URL, deps: LoadChartPageDeps): Promise<ChartPageData> {
	const { pair: requestedPair, timeframe } = parseChartQuery(url.searchParams);

	let pairs: Pair[];
	let pairsStale: boolean;

	try {
		const pairCatalog = await deps.pairService.getPairs();
		pairs = pairCatalog.pairs;
		pairsStale = pairCatalog.stale;
	} catch {
		pairs = [];
		pairsStale = true;
	}

	const requestedPairMeta = pairs.find((p) => p.displayName === requestedPair);
	const resolvedPair = pairs.length > 0 && !requestedPairMeta ? DEFAULT_PAIR : requestedPair;
	const activePairMeta = pairs.find((p) => p.displayName === resolvedPair);
	const priceDecimals = activePairMeta?.priceDecimals;

	let drawings: Drawing[];
	try {
		drawings = deps.drawingService ? deps.drawingService.listByPair(resolvedPair) : [];
	} catch {
		drawings = [];
	}

	try {
		const result = await deps.candleService.getCandles({ pair: resolvedPair, timeframe });
		return {
			pair: result.pair,
			timeframe: result.timeframe,
			candles: result.candles,
			drawings,
			stale: result.stale,
			error: result.error ?? null,
			pairs,
			pairsStale,
			priceDecimals
		};
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Unable to load market data from Kraken';
		return {
			pair: resolvedPair,
			timeframe,
			candles: [] as Candle[],
			drawings,
			stale: true,
			error: message,
			pairs,
			pairsStale,
			priceDecimals
		};
	}
}
