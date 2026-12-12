import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db/index.ts';
import { createCandleService } from '#lib/server/candles/service.ts';
import { createDrawingService } from '#lib/server/drawings/service.ts';
import { createInstrumentService } from '#lib/server/instruments/service.ts';
import { defaultProviderRegistry } from '#lib/server/providers/registry.ts';
import { loadChartPage } from './pageLoad';

const candleService = createCandleService({ db, registry: defaultProviderRegistry });
const instrumentService = createInstrumentService({ db, registry: defaultProviderRegistry });
const drawingService = createDrawingService({ db });

export const load: PageServerLoad = async ({ url }) => {
	return loadChartPage(url, { candleService, instrumentService, drawingService });
};
