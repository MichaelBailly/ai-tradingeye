import {
	formatInstrumentForUrl,
	type CandlesResponse,
	type InstrumentsResponse
} from '#lib/types/market.ts';
import type { MarketDataTransport } from '#lib/market/session.ts';

/** Transport for the existing REST endpoints; the session owns request validity. */
export function createHttpMarketData(
	request: typeof fetch = (...args) => fetch(...args)
): MarketDataTransport {
	return {
		async loadCandles({ instrument, timeframe }, signal) {
			const query = new URLSearchParams({
				instrument: formatInstrumentForUrl(instrument),
				tf: timeframe
			});
			const response = await request(`/api/candles?${query}`, { signal });
			if (signal.aborted) {
				throw new DOMException('Aborted', 'AbortError');
			}
			const payload = (await response.json()) as Partial<CandlesResponse>;
			if (!response.ok || !Array.isArray(payload.candles)) {
				throw new Error(payload.error ?? `Unable to load ${instrument} (${timeframe})`);
			}
			return {
				instrument: payload.instrument ?? instrument,
				timeframe: payload.timeframe ?? timeframe,
				candles: payload.candles,
				stale: Boolean(payload.stale),
				...(payload.error ? { error: payload.error } : {})
			};
		},
		async listInstruments(signal, query) {
			const url = query?.trim()
				? `/api/instruments?${new URLSearchParams({ q: query.trim() })}`
				: '/api/instruments';
			const response = await request(url, { signal });
			if (signal.aborted) {
				throw new DOMException('Aborted', 'AbortError');
			}
			if (!response.ok) {
				throw new Error('Unable to load Instruments');
			}
			const payload = (await response.json()) as Partial<InstrumentsResponse>;
			if (!Array.isArray(payload.instruments)) {
				throw new Error('Unable to load Instruments');
			}
			return {
				instruments: payload.instruments,
				stale: Boolean(payload.stale),
				syncedAt: payload.syncedAt ?? null,
				...(payload.providers ? { providers: payload.providers } : {}),
				...(payload.error ? { error: payload.error } : {})
			};
		}
	};
}
