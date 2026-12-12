import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';
import { getUtcMonthStartSeconds, type Timeframe } from '#lib/types/market.ts';
import type { AlpacaWsBar } from './wsProtocol';

export type AlpacaSubscriptionFeed = 'intraday' | 'daily';

export function getAlpacaFeedForTimeframe(timeframe: Timeframe): AlpacaSubscriptionFeed {
	return timeframe === '1H' || timeframe === '4H' ? 'intraday' : 'daily';
}

/**
 * Returns the UTC ISO-week Monday start (`YYYY-MM-DDT00:00:00Z`) in Unix seconds.
 */
export function getUtcWeekStartSeconds(openTimeSeconds: number): number {
	const date = new Date(openTimeSeconds * 1000);
	const daysSinceMonday = (date.getUTCDay() + 6) % 7;
	return Math.floor(
		Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - daysSinceMonday) / 1000
	);
}

function getBucketOpenTime(openTimeSeconds: number, timeframe: Timeframe): number {
	switch (timeframe) {
		case '1H':
			return Math.floor(openTimeSeconds / 3600) * 3600;
		case '4H':
			return Math.floor(openTimeSeconds / 14400) * 14400;
		case '1D':
			return openTimeSeconds;
		case '1W':
			return getUtcWeekStartSeconds(openTimeSeconds);
		case '1M':
			return getUtcMonthStartSeconds(openTimeSeconds);
	}
}

export interface AlpacaBarAggregator {
	apply(bar: AlpacaWsBar): LiveOhlcUpdate | null;
	reset(): void;
}

export function createAlpacaBarAggregator(
	instrument: string,
	timeframe: Timeframe
): AlpacaBarAggregator {
	const expectedFeed = getAlpacaFeedForTimeframe(timeframe);
	let currentBucket: number | null = null;
	const entriesByTime = new Map<number, AlpacaWsBar>();

	return {
		apply(bar: AlpacaWsBar): LiveOhlcUpdate | null {
			const barFeed: AlpacaSubscriptionFeed = bar.kind === 'dailyBar' ? 'daily' : 'intraday';
			if (barFeed !== expectedFeed) return null;

			const bucket = getBucketOpenTime(bar.openTime, timeframe);
			if (currentBucket !== null && bucket < currentBucket) {
				return null;
			}
			if (currentBucket === null || bucket > currentBucket) {
				currentBucket = bucket;
				entriesByTime.clear();
			}

			entriesByTime.set(bar.openTime, bar);

			const sortedTimes = [...entriesByTime.keys()].sort((a, b) => a - b);
			const first = entriesByTime.get(sortedTimes[0])!;
			const last = entriesByTime.get(sortedTimes[sortedTimes.length - 1])!;
			let high = first.high;
			let low = first.low;
			let volume = 0;

			for (const time of sortedTimes) {
				const entry = entriesByTime.get(time)!;
				if (entry.high > high) high = entry.high;
				if (entry.low < low) low = entry.low;
				volume += entry.volume;
			}

			return {
				instrument,
				timeframe,
				openTime: bucket,
				open: first.open,
				high,
				low,
				close: last.close,
				volume
			};
		},
		reset() {
			currentBucket = null;
			entriesByTime.clear();
		}
	};
}
