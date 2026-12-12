import type { FetchFn } from '#lib/server/kraken/client.ts';
import type { KrakenLiveHub } from '#lib/server/kraken/liveHub.ts';
import type { DataProvider } from '#lib/types/market.ts';
import { createKrakenProvider } from './kraken';
import type { MarketDataProvider, ProviderRegistry } from './types';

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
}

export function createDefaultProviderRegistry(
	options: DefaultProviderRegistryOptions = {}
): ProviderRegistry {
	return createProviderRegistry([
		createKrakenProvider({
			fetch: options.fetch,
			liveHub: options.krakenLiveHub
		})
	]);
}

export const defaultProviderRegistry = createDefaultProviderRegistry();
