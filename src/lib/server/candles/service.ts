import { and, asc, eq, sql } from 'drizzle-orm';
import type { AppDb } from '#lib/server/db/factory.ts';
import { candles as candlesTable } from '#lib/server/db/schema.ts';
import { fetchKrakenOhlc, type FetchFn } from '#lib/server/kraken/client.ts';
import type {
	Candle,
	CandlesResponse,
	NativeKrakenTimeframe,
	Timeframe
} from '#lib/types/market.ts';
import { rollupDailyCandlesToMonthly } from './rollup';

export interface CandleServiceDeps {
	db: AppDb;
	fetch?: FetchFn;
}

export interface GetCandlesParams {
	pair: string;
	timeframe: Timeframe;
}

export interface CandleService {
	getCandles(params: GetCandlesParams): Promise<CandlesResponse>;
}

const UPSERT_CHUNK_SIZE = 100;

export function createCandleService(deps: CandleServiceDeps): CandleService {
	const { db, fetch: fetchImpl } = deps;

	async function readCachedCandles(pair: string, timeframe: string): Promise<Candle[]> {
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
			.where(and(eq(candlesTable.pair, pair), eq(candlesTable.timeframe, timeframe)))
			.orderBy(asc(candlesTable.openTime));

		return rows;
	}

	async function persistClosedCandles(
		pair: string,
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
						pair,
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
					target: [candlesTable.pair, candlesTable.timeframe, candlesTable.openTime],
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
		pair: string,
		timeframe: NativeKrakenTimeframe
	): Promise<CandlesResponse> {
		const cached = await readCachedCandles(pair, timeframe);
		const latestCachedOpenTime =
			cached.length > 0 ? cached[cached.length - 1]?.openTime : undefined;

		try {
			const { candles: fetched } = await fetchKrakenOhlc({
				pair,
				timeframe,
				since: latestCachedOpenTime,
				fetch: fetchImpl
			});

			const closedFetched = fetched.filter((c) => c.isClosed);
			const formingCandles = fetched.filter((c) => !c.isClosed);

			await persistClosedCandles(pair, timeframe, closedFetched);

			const mergedByTime = new Map<number, Candle>();
			for (const c of cached) {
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
				pair,
				timeframe,
				candles: merged,
				stale: false
			};
		} catch (err) {
			if (cached.length > 0) {
				const message = err instanceof Error ? err.message : 'Unknown upstream error';
				return {
					pair,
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
		async getCandles({ pair, timeframe }: GetCandlesParams): Promise<CandlesResponse> {
			if (timeframe === '1M') {
				const daily = await getNativeCandles(pair, '1D');
				return {
					...daily,
					timeframe: '1M',
					candles: rollupDailyCandlesToMonthly(daily.candles)
				};
			}

			return getNativeCandles(pair, timeframe);
		}
	};
}
