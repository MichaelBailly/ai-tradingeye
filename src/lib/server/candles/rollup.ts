import type { Candle } from '#lib/types/market.ts';

/**
 * Returns the UTC calendar-month bucket start (`YYYY-MM-01T00:00:00Z`) in Unix seconds.
 */
export function getUtcMonthStartSeconds(openTimeSeconds: number): number {
	const date = new Date(openTimeSeconds * 1000);
	return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000);
}

/**
 * Synthesizes `1M` Candles by grouping `1D` Candles into UTC calendar-month buckets
 * (`YYYY-MM-01T00:00:00Z`): first open, max high, min low, last close, sum volume.
 */
export function rollupDailyCandlesToMonthly(dailyCandles: readonly Candle[]): Candle[] {
	if (dailyCandles.length === 0) return [];

	const sorted = [...dailyCandles].sort((a, b) => a.openTime - b.openTime);
	const buckets = new Map<number, Candle>();

	for (const candle of sorted) {
		const monthOpenTime = getUtcMonthStartSeconds(candle.openTime);
		const existing = buckets.get(monthOpenTime);

		if (!existing) {
			buckets.set(monthOpenTime, {
				openTime: monthOpenTime,
				open: candle.open,
				high: candle.high,
				low: candle.low,
				close: candle.close,
				volume: candle.volume,
				isClosed: candle.isClosed
			});
		} else {
			existing.high = Math.max(existing.high, candle.high);
			existing.low = Math.min(existing.low, candle.low);
			existing.close = candle.close;
			existing.volume += candle.volume;
			existing.isClosed = existing.isClosed && candle.isClosed;
		}
	}

	return Array.from(buckets.values()).sort((a, b) => a.openTime - b.openTime);
}
