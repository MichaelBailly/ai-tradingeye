import type { RequestHandler } from './$types';
import { db } from '#lib/server/db/index.ts';
import { createInstrumentService } from '#lib/server/instruments/service.ts';
import { defaultProviderRegistry } from '#lib/server/providers/registry.ts';
import { handleGetInstruments } from './handler';

const instrumentService = createInstrumentService({ db, registry: defaultProviderRegistry });

export const GET: RequestHandler = async ({ url }) => {
	return handleGetInstruments(url, instrumentService);
};
