import { formatInstrumentForUrl } from '#lib/types/market.ts';
import type { MarketDataHttp } from '#lib/market/session.ts';

/** Transport for the existing REST endpoints; the session owns request validity. */
export function createHttpMarketData(
	request: typeof fetch = (...args) => fetch(...args)
): MarketDataHttp {
	return {
		candles({ instrument, timeframe }, signal) {
			const query = new URLSearchParams({
				instrument: formatInstrumentForUrl(instrument),
				tf: timeframe
			});
			return request(`/api/candles?${query}`, { signal });
		},
		instruments(signal) {
			return request('/api/instruments', { signal });
		}
	};
}
