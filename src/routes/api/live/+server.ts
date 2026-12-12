import type { RequestHandler } from './$types';
import { krakenLiveHub } from '#lib/server/kraken/liveHub.ts';
import { handleGetLive } from './handler';

export const GET: RequestHandler = ({ url, request }) => {
	return handleGetLive(url, request.signal, krakenLiveHub);
};
