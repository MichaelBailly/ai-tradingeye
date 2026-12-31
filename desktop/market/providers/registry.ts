import { createOkxProvider } from './okx.ts';
import { type AlpacaConfig } from '../alpaca/config.ts';
import type { KrakenLiveHub } from '../kraken/liveHub.ts';
import type { OkxRegion, DataProvider } from '#lib/types/market.ts';
import { createAlpacaProvider } from './alpaca.ts';
import { createKrakenProvider } from './kraken.ts';
import type { FetchFn, WebSocketFactory } from './transport.ts';
import type { MarketDataProvider, ProviderLiveHub, ProviderRegistry } from './types.ts';

export function createProviderRegistry(providers: readonly MarketDataProvider[]): ProviderRegistry {
	const byProvider = new Map<DataProvider, MarketDataProvider>();
	for (const entry of providers) {
		byProvider.set(entry.provider, entry);
	}

	return {
		listProviders() {
			return Array.from(byProvider.values());
		},
		getProvider(provider: DataProvider) {
			return byProvider.get(provider);
		},
		resolveInstrument(instrumentId: string) {
			for (const entry of byProvider.values()) {
				if (entry.ownsInstrument(instrumentId)) {
					return entry;
				}
			}
			return undefined;
		}
	};
}

export interface DefaultProviderRegistryOptions {
	fetch?: FetchFn;
	okxFetch?: FetchFn;
	okxRegion?: OkxRegion;
	krakenLiveHub?: KrakenLiveHub;
	alpacaConfig?: AlpacaConfig | null;
	alpacaLiveHub?: ProviderLiveHub;
	alpacaWebSocketFactory?: WebSocketFactory;
	alpacaMaxSymbols?: number;
	now?: () => number;
}

export function createDefaultProviderRegistry(
	options: DefaultProviderRegistryOptions = {}
): ProviderRegistry {
	const providers: MarketDataProvider[] = [
		createKrakenProvider({
			fetch: options.fetch,
			liveHub: options.krakenLiveHub
		}),
		createOkxProvider(options.okxFetch ?? options.fetch, options.now, options.okxRegion)
	];

	if (options.alpacaConfig) {
		providers.push(
			createAlpacaProvider({
				config: options.alpacaConfig,
				fetch: options.fetch,
				liveHub: options.alpacaLiveHub,
				webSocketFactory: options.alpacaWebSocketFactory,
				maxSymbols: options.alpacaMaxSymbols,
				now: options.now
			})
		);
	}

	return createProviderRegistry(providers);
}
