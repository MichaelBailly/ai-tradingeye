import * as privateEnv from '$app/env/private';
import { createAlpacaConfig, type AlpacaConfig } from '#lib/server/alpaca/config.ts';
import type { KrakenLiveHub } from '#lib/server/kraken/liveHub.ts';
import type { DataProvider } from '#lib/types/market.ts';
import { createAlpacaProvider } from './alpaca';
import { createKrakenProvider } from './kraken';
import type { FetchFn, WebSocketFactory } from './transport';
import type { MarketDataProvider, ProviderLiveHub, ProviderRegistry } from './types';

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
		})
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

/**
 * Builds Alpaca configuration from environment variables (including optional
 * `ALPACA_TRADING_BASE_URL` / `ALPACA_DATA_BASE_URL` internal/test overrides declared in `src/env.ts`).
 */
export function getAlpacaConfigFromEnv(
	env: NodeJS.ProcessEnv | typeof privateEnv = privateEnv
): AlpacaConfig | null {
	return createAlpacaConfig({
		apiKeyId: env.ALPACA_API_KEY_ID,
		apiSecretKey: env.ALPACA_API_SECRET_KEY,
		dataFeed: env.ALPACA_DATA_FEED,
		paper: env.ALPACA_PAPER,
		tradingBaseUrl: env.ALPACA_TRADING_BASE_URL,
		dataBaseUrl: env.ALPACA_DATA_BASE_URL
	});
}

export const defaultProviderRegistry = createDefaultProviderRegistry({
	alpacaConfig: getAlpacaConfigFromEnv()
});
