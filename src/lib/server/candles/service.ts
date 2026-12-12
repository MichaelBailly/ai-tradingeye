import { and, asc, eq, sql } from 'drizzle-orm';
import type { AppDb } from '#lib/server/db/factory.ts';
import { candles as candlesTable } from '#lib/server/db/schema.ts';
import type { FetchFn } from '#lib/server/providers/transport.ts';
import { createDefaultProviderRegistry } from '#lib/server/providers/registry.ts';
import type { MarketDataProvider, ProviderRegistry } from '#lib/server/providers/types.ts';
import {
	getUtcMonthStartSeconds,
	parseInstrumentId,
	TIMEFRAME_SECONDS,
	type Candle,
	type CandlesResponse,
	type Timeframe
} from '#lib/types/market.ts';
import { rollupDailyCandlesToMonthly } from './rollup';

export interface CandleServiceDeps {
	db: AppDb;
	registry?: ProviderRegistry;
	fetch?: FetchFn;
	now?: () => number;
	cacheTtlMs?: number;
}

export interface GetCandlesParams {
	instrument: string;
	timeframe: Timeframe;
}

export interface CandleService {
	getCandles(params: GetCandlesParams): Promise<CandlesResponse>;
}

interface SyncMetadata {
	syncedAtMs: number;
	formingCandles: Candle[];
}

const UPSERT_CHUNK_SIZE = 100;
const DEFAULT_CACHE_TTL_MS = 30_000;

export function createCandleService(deps: CandleServiceDeps): CandleService {
	const {
		db,
		registry = createDefaultProviderRegistry({ fetch: deps.fetch, now: deps.now }),
		now = () => Date.now(),
		cacheTtlMs = DEFAULT_CACHE_TTL_MS
	} = deps;
	const syncByKey = new Map<string, SyncMetadata>();

	function isSplitMismatch(cachedClose: number, fetchedClose: number): boolean {
		const tolerance = Math.max(1e-6, Math.abs(cachedClose) * 1e-6);
		return Math.abs(fetchedClose - cachedClose) > tolerance;
	}

	async function purgeCachedCandles(instrument: string, timeframe: string): Promise<void> {
		await db
			.delete(candlesTable)
			.where(and(eq(candlesTable.instrument, instrument), eq(candlesTable.timeframe, timeframe)));
	}

	async function readCachedCandles(instrument: string, timeframe: string): Promise<Candle[]> {
		const rows = await db
			.select({
				openTime: candlesTable.openTime,
				open: candlesTable.open,
				high: candlesTable.high,
				low: candlesTable.low,
				close: candlesTable.close,
				volume: candlesTable.volume,
				isClosed: candlesTable.isClosed
			})
			.from(candlesTable)
			.where(and(eq(candlesTable.instrument, instrument), eq(candlesTable.timeframe, timeframe)))
			.orderBy(asc(candlesTable.openTime));

		return rows;
	}

	async function persistClosedCandles(
		instrument: string,
		timeframe: string,
		closedCandles: Candle[]
	): Promise<void> {
		if (closedCandles.length === 0) return;

		for (let i = 0; i < closedCandles.length; i += UPSERT_CHUNK_SIZE) {
			const batch = closedCandles.slice(i, i + UPSERT_CHUNK_SIZE);
			await db
				.insert(candlesTable)
				.values(
					batch.map((c) => ({
						instrument,
						timeframe,
						openTime: c.openTime,
						open: c.open,
						high: c.high,
						low: c.low,
						close: c.close,
						volume: c.volume,
						isClosed: true
					}))
				)
				.onConflictDoUpdate({
					target: [candlesTable.instrument, candlesTable.timeframe, candlesTable.openTime],
					set: {
						open: sql`excluded.open`,
						high: sql`excluded.high`,
						low: sql`excluded.low`,
						close: sql`excluded.close`,
						volume: sql`excluded.volume`,
						isClosed: sql`excluded.is_closed`
					}
				});
		}
	}

	async function getNativeCandles(
		provider: MarketDataProvider,
		instrument: string,
		symbol: string,
		timeframe: Timeframe
	): Promise<CandlesResponse> {
		const cached = await readCachedCandles(instrument, timeframe);
		const latestCached = cached.length > 0 ? cached[cached.length - 1] : undefined;
		const latestCachedOpenTime = latestCached?.openTime;

		const nowMs = now();
		const nowSeconds = Math.floor(nowMs / 1000);
		const currentBucketStart =
			timeframe === '1M'
				? getUtcMonthStartSeconds(nowSeconds)
				: Math.floor(nowSeconds / TIMEFRAME_SECONDS[timeframe]) * TIMEFRAME_SECONDS[timeframe];
		const stepSeconds =
			timeframe === '1M' ? TIMEFRAME_SECONDS['1D'] * 31 : TIMEFRAME_SECONDS[timeframe];
		const cacheKey = `${instrument}:${timeframe}`;
		const lastSync = syncByKey.get(cacheKey);
		const hasUpToDateClosedHistory =
			latestCachedOpenTime !== undefined &&
			latestCachedOpenTime + stepSeconds >= currentBucketStart;
		const isWithinTtl = lastSync !== undefined && nowMs - lastSync.syncedAtMs < cacheTtlMs;

		if (hasUpToDateClosedHistory && isWithinTtl) {
			const mergedByTime = new Map<number, Candle>();
			for (const c of cached) {
				mergedByTime.set(c.openTime, c);
			}
			for (const c of lastSync.formingCandles) {
				if (c.openTime >= currentBucketStart) {
					mergedByTime.set(c.openTime, c);
				}
			}
			const merged = Array.from(mergedByTime.values()).sort((a, b) => a.openTime - b.openTime);
			return {
				instrument,
				timeframe,
				candles: merged,
				stale: false
			};
		}

		try {
			const { candles: fetched } = await provider.fetchCandles({
				instrument,
				symbol,
				timeframe,
				since: latestCachedOpenTime
			});

			let baseCached = cached;
			let activeFetched = fetched;

			if (provider.detectsSplitInvalidation && latestCached) {
				const overlapped = fetched.find((c) => c.openTime === latestCached.openTime);
				if (overlapped && isSplitMismatch(latestCached.close, overlapped.close)) {
					const fullResult = await provider.fetchCandles({
						instrument,
						symbol,
						timeframe
					});
					await purgeCachedCandles(instrument, timeframe);
					syncByKey.delete(cacheKey);
					baseCached = [];
					activeFetched = fullResult.candles;
				}
			}

			const closedFetched = activeFetched.filter((c) => c.isClosed);
			const formingCandles = activeFetched.filter((c) => !c.isClosed);

			await persistClosedCandles(instrument, timeframe, closedFetched);
			syncByKey.set(cacheKey, {
				syncedAtMs: now(),
				formingCandles
			});

			const mergedByTime = new Map<number, Candle>();
			for (const c of baseCached) {
				mergedByTime.set(c.openTime, c);
			}
			for (const c of closedFetched) {
				mergedByTime.set(c.openTime, c);
			}
			for (const c of formingCandles) {
				mergedByTime.set(c.openTime, c);
			}

			const merged = Array.from(mergedByTime.values()).sort((a, b) => a.openTime - b.openTime);

			return {
				instrument,
				timeframe,
				candles: merged,
				stale: false
			};
		} catch (err) {
			if (cached.length > 0) {
				const message = err instanceof Error ? err.message : 'Unknown upstream error';
				return {
					instrument,
					timeframe,
					candles: cached,
					stale: true,
					error: message
				};
			}
			throw err;
		}
	}

	return {
		async getCandles({
			instrument: rawInstrument,
			timeframe
		}: GetCandlesParams): Promise<CandlesResponse> {
			const parsed = parseInstrumentId(rawInstrument);
			if (!parsed) {
				throw new Error(`Invalid instrument "${rawInstrument}".`);
			}
			const provider = registry.resolveInstrument(parsed.id);
			if (!provider) {
				throw new Error(`No data provider registered for instrument "${parsed.id}".`);
			}

			if (timeframe === '1M' && provider.synthesizesMonthlyFromDaily) {
				const daily = await getNativeCandles(provider, parsed.id, parsed.symbol, '1D');
				return {
					...daily,
					timeframe: '1M',
					candles: rollupDailyCandlesToMonthly(daily.candles)
				};
			}

			return getNativeCandles(provider, parsed.id, parsed.symbol, timeframe);
		}
	};
}
