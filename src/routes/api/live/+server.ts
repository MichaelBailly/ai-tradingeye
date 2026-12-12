import type { RequestHandler } from './$types';
import { defaultProviderRegistry } from '#lib/server/providers/registry.ts';
import { handleGetLive } from './handler';

export const GET: RequestHandler = ({ url, request }) => {
	return handleGetLive(url, request.signal, defaultProviderRegistry);
};
