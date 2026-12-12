import type { CandleService } from '#lib/server/candles/service.ts';
import type { DrawingService } from '#lib/server/drawings/service.ts';
import type { InstrumentService } from '#lib/server/instruments/service.ts';
import type { Drawing } from '#lib/types/drawings.ts';
import {
	DEFAULT_INSTRUMENT,
	type Candle,
	type Instrument,
	type ProviderCatalogMetadata,
	type Timeframe
} from '#lib/types/market.ts';
import { parseChartQuery } from '#lib/url/chartQuery.ts';

export interface ChartPageData {
	instrument: string;
	timeframe: Timeframe;
	candles: Candle[];
	drawings: Drawing[];
	stale: boolean;
	error: string | null;
	instruments: Instrument[];
	instrumentsStale: boolean;
	providers?: ProviderCatalogMetadata;
	priceDecimals: number | undefined;
	volumeDecimals: number | undefined;
}

export interface LoadChartPageDeps {
	candleService: CandleService;
	instrumentService: InstrumentService;
	drawingService?: Pick<DrawingService, 'listByInstrument'>;
}

export async function loadChartPage(url: URL, deps: LoadChartPageDeps): Promise<ChartPageData> {
	const { instrument: requestedInstrument, timeframe } = parseChartQuery(url.searchParams);

	let instruments: Instrument[];
	let instrumentsStale: boolean;
	let providers: ProviderCatalogMetadata | undefined;

	try {
		const catalog = await deps.instrumentService.getInstruments();
		instruments = catalog.instruments;
		instrumentsStale = catalog.stale;
		providers = catalog.providers;
	} catch {
		instruments = [];
		instrumentsStale = true;
		providers = undefined;
	}

	const requestedMeta = instruments.find((i) => i.id === requestedInstrument);
	const resolvedInstrument =
		instruments.length > 0 && !requestedMeta ? DEFAULT_INSTRUMENT : requestedInstrument;
	const activeMeta = instruments.find((i) => i.id === resolvedInstrument);
	const priceDecimals = activeMeta?.priceDecimals;
	const volumeDecimals = activeMeta?.volumeDecimals;

	let drawings: Drawing[];
	try {
		drawings = deps.drawingService ? deps.drawingService.listByInstrument(resolvedInstrument) : [];
	} catch {
		drawings = [];
	}

	try {
		const result = await deps.candleService.getCandles({
			instrument: resolvedInstrument,
			timeframe
		});
		return {
			instrument: result.instrument,
			timeframe: result.timeframe,
			candles: result.candles,
			drawings,
			stale: result.stale,
			error: result.error ?? null,
			instruments,
			instrumentsStale,
			providers,
			priceDecimals,
			volumeDecimals
		};
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Unable to load market data';
		return {
			instrument: resolvedInstrument,
			timeframe,
			candles: [] as Candle[],
			drawings,
			stale: true,
			error: message,
			instruments,
			instrumentsStale,
			providers,
			priceDecimals,
			volumeDecimals
		};
	}
}
