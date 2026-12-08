import { KRAKEN_INTERVAL_MINUTES, type Candle, type Timeframe } from '#lib/types/market.ts';

export interface LiveOhlcUpdate {
	pair: string;
	intervalMinutes: number;
	/** UTC bucket open time in Unix seconds */
	openTime: number;
	open: number;
	high: number;
	low: number;
	close: number;
	volume: number;
}

export interface MonthlyRollupTracker {
	monthOpenTime: number;
	dailyOpenTime: number;
	lastDailyVolume: number;
}

export interface MergeLiveCandleResult {
	candles: Candle[];
	monthlyTracker: MonthlyRollupTracker | null;
	changed: boolean;
	rolledOver: boolean;
}

export function getKrakenWsInterval(timeframe: Timeframe): number {
	if (timeframe === '1M') {
		return KRAKEN_INTERVAL_MINUTES['1D'];
	}
	return KRAKEN_INTERVAL_MINUTES[timeframe];
}

function getUtcMonthStartSeconds(openTimeSeconds: number): number {
	const date = new Date(openTimeSeconds * 1000);
	return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000);
}

export function mergeLiveCandleUpdate(
	candles: Candle[],
	timeframe: Timeframe,
	update: LiveOhlcUpdate,
	monthlyTracker: MonthlyRollupTracker | null
): MergeLiveCandleResult {
	if (timeframe === '1M') {
		return mergeMonthlyRollupUpdate(candles, update, monthlyTracker);
	}
	return mergeNativeCandleUpdate(candles, update);
}

function mergeNativeCandleUpdate(candles: Candle[], update: LiveOhlcUpdate): MergeLiveCandleResult {
	if (candles.length === 0) {
		return {
			candles: [
				{
					openTime: update.openTime,
					open: update.open,
					high: update.high,
					low: update.low,
					close: update.close,
					volume: update.volume,
					isClosed: false
				}
			],
			monthlyTracker: null,
			changed: true,
			rolledOver: true
		};
	}

	const lastIndex = candles.length - 1;
	const last = candles[lastIndex];

	if (update.openTime < last.openTime) {
		return {
			candles,
			monthlyTracker: null,
			changed: false,
			rolledOver: false
		};
	}

	if (update.openTime === last.openTime) {
		const updated: Candle = {
			openTime: last.openTime,
			open: last.open,
			high: Math.max(last.high, update.high),
			low: Math.min(last.low, update.low),
			close: update.close,
			volume: update.volume,
			isClosed: false
		};
		const next = candles.slice();
		next[lastIndex] = updated;
		return {
			candles: next,
			monthlyTracker: null,
			changed: true,
			rolledOver: false
		};
	}

	// UTC Timeframe boundary rolled over
	const next = candles.slice();
	next[lastIndex] = { ...last, isClosed: true };
	next.push({
		openTime: update.openTime,
		open: update.open,
		high: update.high,
		low: update.low,
		close: update.close,
		volume: update.volume,
		isClosed: false
	});

	return {
		candles: next,
		monthlyTracker: null,
		changed: true,
		rolledOver: true
	};
}

function mergeMonthlyRollupUpdate(
	candles: Candle[],
	update: LiveOhlcUpdate,
	tracker: MonthlyRollupTracker | null
): MergeLiveCandleResult {
	const monthOpenTime = getUtcMonthStartSeconds(update.openTime);

	if (candles.length === 0) {
		return {
			candles: [
				{
					openTime: monthOpenTime,
					open: update.open,
					high: update.high,
					low: update.low,
					close: update.close,
					volume: update.volume,
					isClosed: false
				}
			],
			monthlyTracker: {
				monthOpenTime,
				dailyOpenTime: update.openTime,
				lastDailyVolume: update.volume
			},
			changed: true,
			rolledOver: true
		};
	}

	const lastIndex = candles.length - 1;
	const last = candles[lastIndex];

	if (monthOpenTime < last.openTime) {
		return {
			candles,
			monthlyTracker: tracker,
			changed: false,
			rolledOver: false
		};
	}

	if (monthOpenTime > last.openTime) {
		const next = candles.slice();
		next[lastIndex] = { ...last, isClosed: true };
		next.push({
			openTime: monthOpenTime,
			open: update.open,
			high: update.high,
			low: update.low,
			close: update.close,
			volume: update.volume,
			isClosed: false
		});
		return {
			candles: next,
			monthlyTracker: {
				monthOpenTime,
				dailyOpenTime: update.openTime,
				lastDailyVolume: update.volume
			},
			changed: true,
			rolledOver: true
		};
	}

	// Same UTC calendar month: compute idempotent volume delta from tracked 1D candle
	let nextVolume: number;
	let nextTracker: MonthlyRollupTracker;

	if (!tracker || tracker.monthOpenTime !== monthOpenTime) {
		// First WS 1D tick for this month establishes the baseline so we don't double-count
		// today's volume that was already rolled up into the initial REST 1M candle.
		nextVolume = Math.max(last.volume, update.volume);
		nextTracker = {
			monthOpenTime,
			dailyOpenTime: update.openTime,
			lastDailyVolume: update.volume
		};
	} else if (update.openTime < tracker.dailyOpenTime) {
		// Out-of-order older daily tick within the same month
		return {
			candles,
			monthlyTracker: tracker,
			changed: false,
			rolledOver: false
		};
	} else if (update.openTime === tracker.dailyOpenTime) {
		const delta = Math.max(0, update.volume - tracker.lastDailyVolume);
		nextVolume = last.volume + delta;
		nextTracker = {
			monthOpenTime,
			dailyOpenTime: update.openTime,
			lastDailyVolume: Math.max(tracker.lastDailyVolume, update.volume)
		};
	} else {
		// New UTC day within the same UTC calendar month
		nextVolume = last.volume + update.volume;
		nextTracker = {
			monthOpenTime,
			dailyOpenTime: update.openTime,
			lastDailyVolume: update.volume
		};
	}

	const next = candles.slice();
	next[lastIndex] = {
		openTime: last.openTime,
		open: last.open,
		high: Math.max(last.high, update.high),
		low: Math.min(last.low, update.low),
		close: update.close,
		volume: nextVolume,
		isClosed: false
	};

	return {
		candles: next,
		monthlyTracker: nextTracker,
		changed: true,
		rolledOver: false
	};
}
