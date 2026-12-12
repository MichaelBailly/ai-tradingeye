import { fetchAlpacaAssets } from '#lib/server/alpaca/assets.ts';
import { AlpacaApiError } from '#lib/server/alpaca/client.ts';
import type { AlpacaConfig } from '#lib/server/alpaca/config.ts';
import type { FetchFn } from '#lib/server/kraken/client.ts';
import { parseInstrumentId } from '#lib/types/market.ts';
import type { MarketDataProvider, ProviderLiveHub } from './types';

export const ALPACA_US_EQUITY_EXCHANGES = [
	'NASDAQ',
	'NYSE',
	'ARCA',
	'BATS',
	'AMEX',
	'NYSEARCA',
	'IEX',
	'OTC'
] as const;

const ALPACA_EXCHANGE_SET = new Set<string>(ALPACA_US_EQUITY_EXCHANGES);

export interface AlpacaProviderOptions {
	config: AlpacaConfig;
	fetch?: FetchFn;
	liveHub?: ProviderLiveHub;
}

const noopLiveHub: ProviderLiveHub = {
	subscribe(_instrument, _timeframe, subscriber) {
		subscriber.onStatusChange('stale');
		return () => {};
	}
};

export function createAlpacaProvider(options: AlpacaProviderOptions): MarketDataProvider {
	return {
		provider: 'alpaca',
		exchanges: ALPACA_US_EQUITY_EXCHANGES,
		synthesizesMonthlyFromDaily: false,

		ownsInstrument(instrumentId: string): boolean {
			const parsed = parseInstrumentId(instrumentId);
			if (!parsed || parsed.symbol.includes('/')) return false;
			return ALPACA_EXCHANGE_SET.has(parsed.exchange);
		},

		async fetchCatalog() {
			return fetchAlpacaAssets({ config: options.config, fetch: options.fetch });
		},

		fetchCandles() {
			return Promise.reject(
				new AlpacaApiError('Historical US stock candles via Alpaca are not implemented yet')
			);
		},

		liveHub: options.liveHub ?? noopLiveHub
	};
}
