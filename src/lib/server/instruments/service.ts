import { eq } from 'drizzle-orm';
import type { AppDb } from '#lib/server/db/factory.ts';
import { instruments as instrumentsTable } from '#lib/server/db/schema.ts';
import type { FetchFn } from '#lib/server/kraken/client.ts';
import { createDefaultProviderRegistry } from '#lib/server/providers/registry.ts';
import type { ProviderRegistry } from '#lib/server/providers/types.ts';
import { rankInstruments } from '#lib/instruments/ranking.ts';
import {
	DATA_PROVIDERS,
	type AssetClass,
	type DataProvider,
	type Instrument,
	type InstrumentsResponse,
	type ProviderCatalogMetadata
} from '#lib/types/market.ts';

export const INSTRUMENT_CATALOG_TTL_MS = 24 * 60 * 60 * 1000;

export interface InstrumentServiceDeps {
	db: AppDb;
	registry?: ProviderRegistry;
	fetch?: FetchFn;
	now?: () => number;
}

export interface InstrumentService {
	getInstruments(): Promise<InstrumentsResponse>;
}

const INSERT_CHUNK_SIZE = 100;

const PROVIDER_UNAVAILABLE_REASONS: Record<DataProvider, string> = {
	kraken: 'Kraken provider is not configured',
	alpaca: 'Set ALPACA_API_KEY_ID and ALPACA_API_SECRET_KEY to enable US Stocks'
};

export function createInstrumentService(deps: InstrumentServiceDeps): InstrumentService {
	const {
		db,
		registry = createDefaultProviderRegistry({ fetch: deps.fetch }),
		now = Date.now
	} = deps;

	async function readCachedByProvider(
		provider: DataProvider
	): Promise<{ instruments: Instrument[]; syncedAt: number | null }> {
		const rows = await db
			.select()
			.from(instrumentsTable)
			.where(eq(instrumentsTable.provider, provider));

		if (rows.length === 0) {
			return { instruments: [], syncedAt: null };
		}

		let maxUpdatedAt = 0;
		const cached: Instrument[] = [];

		for (const row of rows) {
			if (row.updatedAt > maxUpdatedAt) {
				maxUpdatedAt = row.updatedAt;
			}
			cached.push({
				id: row.id,
				provider: row.provider as DataProvider,
				assetClass: row.assetClass as AssetClass,
				exchange: row.exchange,
				symbol: row.symbol,
				displayName: row.displayName,
				base: row.base,
				quote: row.quote,
				wireSymbol: row.wireSymbol,
				priceDecimals: row.priceDecimals,
				volumeDecimals: row.volumeDecimals
			});
		}

		return { instruments: cached, syncedAt: maxUpdatedAt };
	}

	function replaceCachedForProvider(
		provider: DataProvider,
		freshInstruments: Instrument[],
		syncedAt: number
	): void {
		db.transaction((tx) => {
			tx.delete(instrumentsTable).where(eq(instrumentsTable.provider, provider)).run();
			for (let i = 0; i < freshInstruments.length; i += INSERT_CHUNK_SIZE) {
				const batch = freshInstruments.slice(i, i + INSERT_CHUNK_SIZE);
				tx.insert(instrumentsTable)
					.values(
						batch.map((item) => ({
							id: item.id,
							provider: item.provider,
							assetClass: item.assetClass,
							exchange: item.exchange,
							symbol: item.symbol,
							displayName: item.displayName,
							base: item.base,
							quote: item.quote,
							wireSymbol: item.wireSymbol,
							priceDecimals: item.priceDecimals,
							volumeDecimals: item.volumeDecimals,
							updatedAt: syncedAt
						}))
					)
					.run();
			}
		});
	}

	return {
		async getInstruments(): Promise<InstrumentsResponse> {
			const providers = registry.listProviders();
			const allInstruments: Instrument[] = [];
			let anyStale = false;
			let latestSyncedAt: number | null = null;
			const errors: string[] = [];

			for (const provider of providers) {
				const cached = await readCachedByProvider(provider.provider);
				const currentTime = now();

				if (
					cached.instruments.length > 0 &&
					cached.syncedAt !== null &&
					currentTime - cached.syncedAt < INSTRUMENT_CATALOG_TTL_MS
				) {
					allInstruments.push(...cached.instruments);
					if (latestSyncedAt === null || cached.syncedAt > latestSyncedAt) {
						latestSyncedAt = cached.syncedAt;
					}
					continue;
				}

				try {
					const fresh = await provider.fetchCatalog();
					const syncedAt = now();
					replaceCachedForProvider(provider.provider, fresh, syncedAt);
					allInstruments.push(...fresh);
					if (latestSyncedAt === null || syncedAt > latestSyncedAt) {
						latestSyncedAt = syncedAt;
					}
				} catch (err) {
					if (cached.instruments.length > 0) {
						anyStale = true;
						const message = err instanceof Error ? err.message : 'Unknown upstream error';
						errors.push(message);
						allInstruments.push(...cached.instruments);
						if (
							cached.syncedAt !== null &&
							(latestSyncedAt === null || cached.syncedAt > latestSyncedAt)
						) {
							latestSyncedAt = cached.syncedAt;
						}
					} else if (providers.length === 1) {
						throw err;
					} else {
						anyStale = true;
						const message = err instanceof Error ? err.message : 'Unknown upstream error';
						errors.push(message);
					}
				}
			}

			if (allInstruments.length === 0 && errors.length > 0) {
				throw new Error(errors.join('; '));
			}

			const providerMeta: ProviderCatalogMetadata = {};
			for (const name of DATA_PROVIDERS) {
				providerMeta[name] = registry.getProvider(name)
					? { available: true }
					: { available: false, reason: PROVIDER_UNAVAILABLE_REASONS[name] };
			}

			return {
				instruments: rankInstruments(allInstruments),
				stale: anyStale,
				syncedAt: latestSyncedAt,
				providers: providerMeta,
				...(errors.length > 0 ? { error: errors.join('; ') } : {})
			};
		}
	};
}
