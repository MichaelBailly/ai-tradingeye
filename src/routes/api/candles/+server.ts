import type { RequestHandler } from './$types';
import { db } from '#lib/server/db/index.ts';
import { createCandleService } from '#lib/server/candles/service.ts';
import { defaultProviderRegistry } from '#lib/server/providers/registry.ts';
import { handleGetCandles } from './handler';

const candleService = createCandleService({ db, registry: defaultProviderRegistry });

export const GET: RequestHandler = async ({ url }) => {
	return handleGetCandles(url, candleService);
};
