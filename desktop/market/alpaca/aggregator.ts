import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';
import { getUtcMonthStartSeconds, type Timeframe } from '#lib/types/market.ts';
import type { AlpacaWsBar } from './wsProtocol.ts';

export type AlpacaSubscriptionFeed = 'intraday' | 'daily';

export function getAlpacaFeedForTimeframe(timeframe: Timeframe): AlpacaSubscriptionFeed {
	return timeframe === '1H' || timeframe === '4H' ? 'intraday' : 'daily';
}

const NY_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
	timeZone: 'America/New_York',
	year: 'numeric',
	month: '2-digit',
	day: '2-digit',
	weekday: 'short',
	hour: '2-digit',
	hourCycle: 'h23'
});

const DAYS_SINCE_MONDAY: Record<string, number> = {
	Mon: 0,
	Tue: 1,
	Wed: 2,
	Thu: 3,
	Fri: 4,
	Sat: 5,
	Sun: 6
};

function getNyParts(timestampMs: number): {
	year: number;
	month: number;
	day: number;
	weekday: string;
	hour: number;
} {
	const parts = NY_DATE_FORMATTER.formatToParts(new Date(timestampMs));
	let year = 0;
	let month = 1;
	let day = 1;
	let weekday = 'Mon';
	let hour = 0;
	for (const part of parts) {
		if (part.type === 'year') year = Number(part.value);
		else if (part.type === 'month') month = Number(part.value);
		else if (part.type === 'day') day = Number(part.value);
		else if (part.type === 'weekday') weekday = part.value;
		else if (part.type === 'hour') hour = Number(part.value) % 24;
	}
	return { year, month, day, weekday, hour };
}

/**
 * Returns Alpaca's `1Week` bar open boundary: Monday `00:00:00 America/New_York`
 * (`05:00:00Z` during EST, `04:00:00Z` during EDT) in Unix seconds.
 */
export function getAlpacaWeekStartSeconds(openTimeSeconds: number): number {
	const { year, month, day, weekday } = getNyParts(openTimeSeconds * 1000);
	const daysSinceMonday = DAYS_SINCE_MONDAY[weekday] ?? 0;
	const mondayNoonUtcMs = Date.UTC(year, month - 1, day - daysSinceMonday, 12, 0, 0);
	const nyHourAtNoonUtc = getNyParts(mondayNoonUtcMs).hour;
	const utcOffsetHours = 12 - nyHourAtNoonUtc;
	const mondayMidnightUtcMs = Date.UTC(
		year,
		month - 1,
		day - daysSinceMonday,
		utcOffsetHours,
		0,
		0
	);
	return Math.floor(mondayMidnightUtcMs / 1000);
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
			return getAlpacaWeekStartSeconds(openTimeSeconds);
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
	let seededFromRollover = false;
	const entriesByTime = new Map<number, AlpacaWsBar>();

	return {
		apply(bar: AlpacaWsBar): LiveOhlcUpdate | null {
			const barFeed: AlpacaSubscriptionFeed = bar.kind === 'dailyBar' ? 'daily' : 'intraday';
			if (barFeed !== expectedFeed) return null;

			const bucket = getBucketOpenTime(bar.openTime, timeframe);
			if (currentBucket !== null && bucket < currentBucket) {
				return null;
			}
			if (currentBucket === null) {
				currentBucket = bucket;
				seededFromRollover = false;
				entriesByTime.clear();
			} else if (bucket > currentBucket) {
				currentBucket = bucket;
				seededFromRollover = true;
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

			const update: LiveOhlcUpdate = {
				instrument,
				timeframe,
				volumeMode: 'total',
				openTime: bucket,
				open: first.open,
				high,
				low,
				close: last.close,
				volume
			};
			if (timeframe !== '1D' && !seededFromRollover) {
				update.partialVolume = true;
			}
			return update;
		},
		reset() {
			currentBucket = null;
			seededFromRollover = false;
			entriesByTime.clear();
		}
	};
}
