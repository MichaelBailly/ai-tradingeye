import type { PageServerLoad } from './$types';
import { db } from '#lib/server/db/index.ts';
import { createCandleService } from '#lib/server/candles/service.ts';
import { createDrawingService } from '#lib/server/drawings/service.ts';
import { createPairService } from '#lib/server/pairs/service.ts';
import { loadChartPage } from './pageLoad';

const candleService = createCandleService({ db });
const pairService = createPairService({ db });
const drawingService = createDrawingService({ db });

export const load: PageServerLoad = async ({ url }) => {
	return loadChartPage(url, { candleService, pairService, drawingService });
};
