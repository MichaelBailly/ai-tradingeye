import type { DatabaseSync } from 'node:sqlite';
import { transaction } from '../../database.ts';
import type { FetchFn } from '../providers/transport.ts';
import { createDefaultProviderRegistry } from '../providers/registry.ts';
import type { ProviderRegistry } from '../providers/types.ts';
import { rankInstruments } from '#lib/instruments/ranking.ts';
import {
	ALPACA_UNCONFIGURED_HINT,
	DATA_PROVIDERS,
	type DataProvider,
	type Instrument,
	type InstrumentsResponse,
	type ProviderCatalogMetadata
} from '#lib/types/market.ts';

export const INSTRUMENT_CATALOG_TTL_MS = 24 * 60 * 60 * 1000;

export interface InstrumentServiceDeps {
	db: DatabaseSync;
	refreshOkx?: boolean;
	okxRegion?: import('#lib/types/market.ts').OkxRegion;
	signalFor?: (provider: DataProvider) => AbortSignal;
	requests?: Map<DataProvider, symbol>;
	registry?: ProviderRegistry;
	fetch?: FetchFn;
	now?: () => number;
}

export interface InstrumentService {
	getInstruments(requested?: DataProvider): Promise<InstrumentsResponse>;
}

const PROVIDER_UNAVAILABLE_REASONS: Record<DataProvider, string> = {
	kraken: 'Kraken provider is not configured',
	okx: 'OKX provider is not configured',
	alpaca: ALPACA_UNCONFIGURED_HINT
};

export function createInstrumentService(deps: InstrumentServiceDeps): InstrumentService {
	const {
		db,
		registry = createDefaultProviderRegistry({ okxRegion: deps.okxRegion, fetch: deps.fetch }),
		now = Date.now
	} = deps;

	const requests = deps.requests ?? new Map<DataProvider, symbol>();
	let refreshOkx = deps.refreshOkx;
	function regionFor(provider: DataProvider) {
		return provider === 'okx' ? (deps.okxRegion ?? 'global') : 'global';
	}
	function readCachedByProvider(provider: DataProvider): {
		instruments: Instrument[];
		syncedAt: number | null;
	} {
		const rows = db
			.prepare(
				`SELECT id,provider,asset_class AS assetClass,exchange,symbol,
 display_name AS displayName,base,quote,wire_symbol AS wireSymbol,price_decimals AS priceDecimals,
 tick_size AS tickSize,volume_decimals AS volumeDecimals,updated_at AS updatedAt FROM instruments WHERE provider=? AND region=? AND active=1`
			)
			.all(provider, regionFor(provider)) as unknown as (Instrument & { updatedAt: number })[];
		let syncedAt: number | null = null;
		const instruments = rows.map(({ updatedAt, tickSize, ...instrument }) => {
			syncedAt = Math.max(syncedAt ?? 0, updatedAt);
			return tickSize ? { ...instrument, tickSize } : instrument;
		});
		return { instruments, syncedAt };
	}

	function replaceCachedForProvider(provider: DataProvider, fresh: Instrument[], syncedAt: number) {
		deps.signalFor?.(provider).throwIfAborted();
		transaction(db, () => {
			db.prepare(
				provider === 'okx'
					? 'UPDATE instruments SET active=0 WHERE provider=? AND region=?'
					: 'DELETE FROM instruments WHERE provider=? AND region=?'
			).run(provider, regionFor(provider));
			const insert = db.prepare(
				`INSERT OR REPLACE INTO instruments (id,provider,asset_class,exchange,symbol,display_name,base,quote,wire_symbol,price_decimals,volume_decimals,tick_size,updated_at,region) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
			);
			for (const i of fresh)
				insert.run(
					i.id,
					i.provider,
					i.assetClass,
					i.exchange,
					i.symbol,
					i.displayName,
					i.base,
					i.quote,
					i.wireSymbol,
					i.priceDecimals,
					i.volumeDecimals,
					i.tickSize ?? null,
					syncedAt,
					regionFor(provider)
				);
		});
	}

	return {
		async getInstruments(requested?: DataProvider): Promise<InstrumentsResponse> {
			const switching = refreshOkx && !requested;
			if (!requested || requested === 'okx') refreshOkx = false;
			const providers = registry
				.listProviders()
				.filter((p) => !requested || p.provider === requested);
			const allInstruments: Instrument[] = [];
			let anyStale = false;
			let latestSyncedAt: number | null = null;
			const errors: string[] = [];

			for (const provider of providers) {
				deps.signalFor?.(provider.provider).throwIfAborted();
				const cached = readCachedByProvider(provider.provider);
				const currentTime = now();

				if (
					switching
						? provider.provider !== 'okx'
						: !requested &&
							cached.instruments.length > 0 &&
							cached.syncedAt !== null &&
							currentTime - cached.syncedAt < INSTRUMENT_CATALOG_TTL_MS
				) {
					allInstruments.push(...cached.instruments);
					if (
						cached.syncedAt !== null &&
						(latestSyncedAt === null || cached.syncedAt > latestSyncedAt)
					) {
						latestSyncedAt = cached.syncedAt;
					}
					continue;
				}

				const request = Symbol();
				requests.set(provider.provider, request);
				try {
					const fresh = await provider.fetchCatalog();
					if (requests.get(provider.provider) !== request)
						throw Error('Superseded catalog request');
					const syncedAt = now();
					replaceCachedForProvider(provider.provider, fresh, syncedAt);
					allInstruments.push(...fresh);
					if (latestSyncedAt === null || syncedAt > latestSyncedAt) {
						latestSyncedAt = syncedAt;
					}
				} catch (err) {
					if (requests.get(provider.provider) !== request) throw err;
					deps.signalFor?.(provider.provider).throwIfAborted();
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
