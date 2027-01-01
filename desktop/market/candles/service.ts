import type { createOkxSnapshots } from '../okx/snapshots.ts';
import type { DatabaseSync } from 'node:sqlite';
import { transaction } from '../../database.ts';
import type { FetchFn } from '../providers/transport.ts';
import { createDefaultProviderRegistry } from '../providers/registry.ts';
import type { MarketDataProvider, ProviderRegistry } from '../providers/types.ts';
import {
	getUtcMonthStartSeconds,
	getUtcWeekStartSeconds,
	parseInstrumentId,
	TIMEFRAME_SECONDS,
	type Candle,
	type CandlesResponse,
	type Timeframe
} from '#lib/types/market.ts';
import { aggregateDaily } from './rollup.ts';

export interface CandleServiceDeps {
	snapshots?: ReturnType<typeof createOkxSnapshots>;
	db: DatabaseSync;
	okxRegion?: import('#lib/types/market.ts').OkxRegion;
	signal?: AbortSignal;
	registry?: ProviderRegistry;
	fetch?: FetchFn;
	now?: () => number;
	cacheTtlMs?: number;
}

export interface GetCandlesParams {
	cachedOnly?: boolean;
	signal?: AbortSignal;
	instrument: string;
	timeframe: Timeframe;
}

export interface CandleService {
	older(params: GetCandlesParams, signal: AbortSignal): Promise<CandlesResponse>;
	getCandles(params: GetCandlesParams): Promise<CandlesResponse>;
}

interface SyncMetadata {
	syncedAtMs: number;
	formingCandles: Candle[];
}

const DEFAULT_CACHE_TTL_MS = 30_000;

export function createCandleService(deps: CandleServiceDeps): CandleService {
	const {
		db,
		registry = createDefaultProviderRegistry({
			okxRegion: deps.okxRegion,
			fetch: deps.fetch,
			now: deps.now
		}),
		now = () => Date.now(),
		cacheTtlMs = DEFAULT_CACHE_TTL_MS
	} = deps;
	const syncByKey = new Map<string, SyncMetadata>();

	function isSplitMismatch(cachedClose: number, fetchedClose: number): boolean {
		const tolerance = Math.max(1e-6, Math.abs(cachedClose) * 1e-6);
		return Math.abs(fetchedClose - cachedClose) > tolerance;
	}

	function regionFor(instrument: string) {
		return instrument.startsWith('OKX:') ? (deps.okxRegion ?? 'global') : 'global';
	}
	function readCachedCandles(instrument: string, timeframe: string): Candle[] {
		const rows = db
			.prepare(
				`SELECT open_time AS openTime,open,high,low,close,volume FROM candles WHERE instrument=? AND timeframe=? AND region=? AND is_closed=1 ORDER BY open_time`
			)
			.all(instrument, timeframe, regionFor(instrument));
		return rows.map((row) => ({ ...row, isClosed: true }) as Candle);
	}
	function persistClosedCandles(
		instrument: string,
		timeframe: string,
		candles: Candle[],
		replace: boolean,
		progress?: { oldest: number; exhausted: boolean }
	) {
		deps.signal?.throwIfAborted();
		transaction(db, () => {
			if (progress)
				db.prepare(
					'INSERT OR REPLACE INTO okx_history(region,instrument,timeframe,oldest,exhausted) VALUES(?,?,?,?,?)'
				).run(
					regionFor(instrument),
					instrument,
					timeframe,
					progress.oldest,
					Number(progress.exhausted)
				);
			if (replace)
				db.prepare('DELETE FROM candles WHERE instrument=? AND timeframe=? AND region=?').run(
					instrument,
					timeframe,
					regionFor(instrument)
				);
			const insert = db.prepare(
				`INSERT OR REPLACE INTO candles(instrument,timeframe,open_time,open,high,low,close,volume,is_closed,region) VALUES(?,?,?,?,?,?,?,?,1,?)`
			);
			for (const c of candles)
				insert.run(
					instrument,
					timeframe,
					c.openTime,
					c.open,
					c.high,
					c.low,
					c.close,
					c.volume,
					regionFor(instrument)
				);
		});
	}
	async function getNativeCandles(
		provider: MarketDataProvider,
		instrument: string,
		symbol: string,
		timeframe: Timeframe,
		jobSignal?: AbortSignal
	): Promise<CandlesResponse> {
		const signal =
			jobSignal && deps.signal
				? AbortSignal.any([deps.signal, jobSignal])
				: (jobSignal ?? deps.signal);
		const cached = readCachedCandles(instrument, timeframe);
		const latestCached = cached.length > 0 ? cached[cached.length - 1] : undefined;
		const latestCachedOpenTime = latestCached?.openTime;

		const nowMs = now();
		const nowSeconds = Math.floor(nowMs / 1000);
		const currentBucketStart =
			timeframe === '1W' && provider.provider === 'okx'
				? getUtcWeekStartSeconds(nowSeconds)
				: timeframe === '1M'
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

		// A reconnect may need overlapping snapshots even within the cache TTL.
		if (provider.provider !== 'okx' && hasUpToDateClosedHistory && isWithinTtl) {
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
				signal,
				since: latestCachedOpenTime
			});

			let replace = false;
			let activeFetched = fetched;

			// Bridge long outages before advancing the latest persisted bucket. Older
			// history downloads have a separate cursor and cannot repair this gap.
			if (provider.provider === 'okx' && provider.fetchOlder && latestCached) {
				const pages: Candle[][] = [fetched];
				let before = fetched[0].openTime;
				const pageSignal = signal ?? new AbortController().signal;
				while (before > latestCached.openTime) {
					const page = await provider.fetchOlder(instrument, timeframe, before, pageSignal);
					pageSignal.throwIfAborted();
					if (!page.length) break;
					before = page[0].openTime;
					pages.push(page.filter((c) => c.openTime > latestCached.openTime));
				}
				activeFetched = pages.reverse().flat();
			}

			if (provider.detectsSplitInvalidation && latestCached) {
				const overlapped = fetched.find((c) => c.openTime === latestCached.openTime);
				if (overlapped && isSplitMismatch(latestCached.close, overlapped.close)) {
					const fullResult = await provider.fetchCandles({
						instrument,
						symbol,
						timeframe
					});
					replace = true;
					syncByKey.delete(cacheKey);

					activeFetched = fullResult.candles;
				}
			}

			const closedFetched = activeFetched.filter((c) => c.isClosed);
			const formingCandles = activeFetched.filter((c) => !c.isClosed);

			signal?.throwIfAborted();
			persistClosedCandles(instrument, timeframe, closedFetched, replace);
			if (replace) provider.liveHub.invalidate?.(instrument, timeframe);
			syncByKey.set(cacheKey, {
				syncedAtMs: now(),
				formingCandles
			});

			const mergedByTime = new Map<number, Candle>();
			for (const c of replace ? [] : cached) {
				mergedByTime.set(c.openTime, c);
			}
			for (const c of closedFetched) {
				mergedByTime.set(c.openTime, c);
			}
			for (const c of formingCandles) {
				mergedByTime.set(c.openTime, c);
			}

			const merged = Array.from(mergedByTime.values()).sort((a, b) => a.openTime - b.openTime);

			if (provider.provider === 'okx') deps.snapshots?.restore(instrument, timeframe, merged);
			return {
				instrument,
				timeframe,
				candles: merged,
				stale: false
			};
		} catch (err) {
			signal?.throwIfAborted();
			if (provider.provider === 'okx') deps.snapshots?.restore(instrument, timeframe, cached);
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
		async older({ instrument, timeframe }, jobSignal) {
			const signal = deps.signal ? AbortSignal.any([deps.signal, jobSignal]) : jobSignal;
			const provider = registry.resolveInstrument(instrument);
			const parsed = parseInstrumentId(instrument);
			if (!parsed || !provider?.fetchOlder) throw Error('Invalid history selection');
			const progress = db
				.prepare(
					'SELECT oldest,exhausted FROM okx_history WHERE instrument=? AND timeframe=? AND region=?'
				)
				.get(instrument, timeframe, regionFor(instrument));
			const response = { instrument, timeframe, stale: false };
			if (progress?.exhausted) return { ...response, candles: [] };
			const before = Number(
				db
					.prepare(
						'SELECT MIN(open_time) AS oldest FROM candles WHERE instrument=? AND timeframe=? AND region=?'
					)
					.get(instrument, timeframe, regionFor(instrument))?.oldest ??
					progress?.oldest ??
					syncByKey.get(instrument + ':' + timeframe)?.formingCandles[0]?.openTime
			);
			if (!Number.isSafeInteger(before)) throw Error('Missing recent OKX candles');
			const candles = await provider.fetchOlder(instrument, timeframe, before, signal);
			signal.throwIfAborted();
			persistClosedCandles(instrument, timeframe, candles, false, {
				oldest: candles[0]?.openTime ?? before,
				exhausted: !candles.length
			});
			return { ...response, candles };
		},
		async getCandles({
			instrument: rawInstrument,
			cachedOnly,
			signal,
			timeframe
		}: GetCandlesParams): Promise<CandlesResponse> {
			const parsed = parseInstrumentId(rawInstrument);
			if (!parsed) {
				throw new Error(`Invalid instrument "${rawInstrument}".`);
			}
			const metadata =
				parsed.exchange === 'OKX'
					? db
							.prepare(
								'SELECT price_decimals,volume_decimals FROM instruments WHERE id=? AND region=?'
							)
							.get(parsed.id, regionFor(parsed.id))
					: undefined;
			const precision = metadata
				? {
						priceDecimals: Number(metadata.price_decimals),
						volumeDecimals: Number(metadata.volume_decimals)
					}
				: {};
			if (cachedOnly) {
				const candles = readCachedCandles(parsed.id, timeframe);
				if (parsed.exchange === 'OKX') deps.snapshots?.restore(parsed.id, timeframe, candles);
				return {
					...precision,
					instrument: parsed.id,
					timeframe,
					candles,
					stale: true,
					error: candles.length
						? 'Showing saved Candles.'
						: 'No saved Candles for this Pair and Timeframe.'
				};
			}
			const provider = registry.resolveInstrument(parsed.id);
			if (!provider) {
				throw new Error(`No data provider registered for instrument "${parsed.id}".`);
			}

			if ((timeframe === '1W' || timeframe === '1M') && provider.synthesizesMonthlyFromDaily) {
				const daily = await getNativeCandles(provider, parsed.id, parsed.symbol, '1D');
				return {
					...daily,
					timeframe,
					candles: aggregateDaily(
						daily.candles,
						timeframe,
						now() / 1000,
						db
							.prepare('SELECT start,end FROM archive_coverage WHERE instrument=?')
							.all(parsed.id) as { start: number; end: number }[]
					)
				};
			}

			const response = await getNativeCandles(
				provider,
				parsed.id,
				parsed.symbol,
				timeframe,
				signal
			);
			return { ...response, ...precision };
		}
	};
}
