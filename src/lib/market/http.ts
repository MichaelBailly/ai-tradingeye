import { formatPairForUrl } from '#lib/types/market.ts';
import type { MarketDataHttp } from '#lib/market/session.ts';

/** Transport for the existing REST endpoints; the session owns request validity. */
export function createHttpMarketData(
	request: typeof fetch = (...args) => fetch(...args)
): MarketDataHttp {
	return {
		candles({ pair, timeframe }, signal) {
			const query = new URLSearchParams({ pair: formatPairForUrl(pair), tf: timeframe });
			return request(`/api/candles?${query}`, { signal });
		},
		pairs(signal) {
			return request('/api/pairs', { signal });
		}
	};
}
