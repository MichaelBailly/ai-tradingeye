import { fetchKrakenOhlc } from '../kraken/client.ts';
import { krakenLiveHub, type KrakenLiveHub } from '../kraken/liveHub.ts';
import { fetchKrakenAssetPairs } from '../kraken/pairs.ts';
import type { FetchFn } from './transport.ts';
import {
	KRAKEN_INTERVAL_MINUTES,
	parseInstrumentId,
	type NativeKrakenTimeframe,
	type Timeframe
} from '#lib/types/market.ts';
import type { MarketDataProvider, ProviderLiveHub } from './types.ts';

export interface KrakenProviderOptions {
	fetch?: FetchFn;
	liveHub?: KrakenLiveHub;
}

function createKrakenProviderLiveHub(hub: KrakenLiveHub): ProviderLiveHub {
	return {
		dispose: () => hub.dispose?.(),
		subscribe(instrument, timeframe, subscriber) {
			const parsed = parseInstrumentId(instrument);
			if (!parsed || parsed.exchange !== 'KRAKEN') {
				subscriber.onStatusChange('stale');
				return () => {};
			}
			const intervalMinutes = KRAKEN_INTERVAL_MINUTES[getKrakenSubscriptionTimeframe(timeframe)];
			return hub.subscribe(parsed.symbol, intervalMinutes, {
				onStatusChange: (status) => subscriber.onStatusChange(status),
				onUpdate: (updates) => {
					subscriber.onUpdate(
						updates.map((u) => ({
							instrument: parsed.id,
							volumeMode: timeframe === '1M' || timeframe === '1W' ? 'daily' : 'total',
							timeframe,
							openTime: u.openTime,
							open: u.open,
							high: u.high,
							low: u.low,
							close: u.close,
							volume: u.volume
						}))
					);
				}
			});
		}
	};
}

export function createKrakenProvider(options: KrakenProviderOptions = {}): MarketDataProvider {
	const hub = options.liveHub ?? krakenLiveHub;

	return {
		provider: 'kraken',
		exchanges: ['KRAKEN'],
		synthesizesMonthlyFromDaily: true,

		ownsInstrument(instrumentId: string): boolean {
			const parsed = parseInstrumentId(instrumentId);
			return parsed?.exchange === 'KRAKEN';
		},

		async fetchCatalog() {
			return fetchKrakenAssetPairs({ fetch: options.fetch });
		},

		async fetchCandles({ symbol, timeframe, since }) {
			const nativeTimeframe = getKrakenSubscriptionTimeframe(timeframe);
			const result = await fetchKrakenOhlc({
				pair: symbol,
				timeframe: nativeTimeframe,
				since,
				fetch: options.fetch
			});
			return { candles: result.candles };
		},

		liveHub: createKrakenProviderLiveHub(hub)
	};
}

export function getKrakenSubscriptionTimeframe(timeframe: Timeframe): NativeKrakenTimeframe {
	return timeframe === '1M' || timeframe === '1W' ? '1D' : timeframe;
}
