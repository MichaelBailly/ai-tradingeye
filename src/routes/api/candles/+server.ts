import type { RequestHandler } from './$types';
import { db } from '#lib/server/db/index.ts';
import { createCandleService } from '#lib/server/candles/service.ts';
import { handleGetCandles } from './handler';

const candleService = createCandleService({ db });

export const GET: RequestHandler = async ({ url }) => {
	return handleGetCandles(url, candleService);
};
