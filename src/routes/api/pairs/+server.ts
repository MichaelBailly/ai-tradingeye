import type { RequestHandler } from './$types';
import { db } from '#lib/server/db/index.ts';
import { createPairService } from '#lib/server/pairs/service.ts';
import { handleGetPairs } from './handler';

const pairService = createPairService({ db });

export const GET: RequestHandler = async ({ url }) => {
	return handleGetPairs(url, pairService);
};
