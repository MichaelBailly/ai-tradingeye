import type { OkxLiveOptions } from './okxLive.ts';
import { OKX_SERVICES } from '../okx/region.ts';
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
	okxRegion?: OkxRegion;
	krakenLiveHub?: KrakenLiveHub;
	alpacaConfig?: AlpacaConfig | null;
	alpacaLiveHub?: ProviderLiveHub;
	okxWebSocketFactory?: WebSocketFactory;
	okxWebSocketUrl?: string;
	alpacaWebSocketFactory?: WebSocketFactory;
	alpacaMaxSymbols?: number;
	okxWireSymbol?: (instrument: string, region: OkxRegion) => string | undefined;
	now?: () => number;
}

export function createDefaultProviderRegistry(
	options: DefaultProviderRegistryOptions = {}
): ProviderRegistry {
	return createRegionalRegistryFactory(options)(options.okxRegion, options.fetch);
}

// Keep Kraken and Alpaca sessions alive when only the OKX Region changes.
export function createRegionalRegistryFactory(options: DefaultProviderRegistryOptions) {
	const kraken = createKrakenProvider({ fetch: options.fetch, liveHub: options.krakenLiveHub });
	const alpaca = options.alpacaConfig
		? createAlpacaProvider({
				config: options.alpacaConfig,
				fetch: options.fetch,
				liveHub: options.alpacaLiveHub,
				webSocketFactory: options.alpacaWebSocketFactory,
				maxSymbols: options.alpacaMaxSymbols,
				now: options.now
			})
		: null;
	return (
		region: OkxRegion = 'global',
		request?: FetchFn,
		onSnapshot?: OkxLiveOptions['onSnapshot']
	) => {
		const okx = createOkxProvider(request, options.now, region, {
			onSnapshot,
			webSocketFactory: options.okxWebSocketFactory,
			url: options.okxWebSocketUrl ?? OKX_SERVICES[region].websocket,
			wireSymbol: (instrument) => options.okxWireSymbol?.(instrument, region)
		});
		return createProviderRegistry(alpaca ? [kraken, okx, alpaca] : [kraken, okx]);
	};
}
