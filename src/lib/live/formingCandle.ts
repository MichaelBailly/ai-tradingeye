import { getUtcMonthStartSeconds, type Candle, type Timeframe } from '#lib/types/market.ts';

export interface LiveOhlcUpdate {
	instrument: string;
	timeframe: Timeframe;
	/** Selected-Timeframe total, or a daily contribution to a monthly Candle. */
	volumeMode: 'total' | 'daily';
	/** UTC bucket open time in Unix seconds */
	openTime: number;
	open: number;
	high: number;
	low: number;
	close: number;
	volume: number;
	/**
	 * When true, `volume` is only accumulated since the live stream joined mid-candle
	 * and must not clobber a larger accumulated volume already loaded from REST.
	 */
	partialVolume?: boolean;
}

interface MonthlyRollupTracker {
	monthOpenTime: number;
	dailyOpenTime: number;
	lastDailyVolume: number;
}

interface MergeLiveCandleResult {
	candles: Candle[];
	monthlyTracker: MonthlyRollupTracker | null;
}

/** One displayed Candle history. Recreate when historical Candles are replaced. */
export function createFormingCandleMerge(seed: {
	instrument: string;
	timeframe: Timeframe;
	candles: Candle[];
}) {
	let candles = seed.candles;
	let monthlyTracker: MonthlyRollupTracker | null = null;
	return {
		apply(updates: readonly LiveOhlcUpdate[]): Candle[] {
			for (const update of updates) {
				if (update.instrument !== seed.instrument || update.timeframe !== seed.timeframe) continue;
				const merged =
					seed.timeframe === '1M' && update.volumeMode === 'daily'
						? mergeMonthlyRollupUpdate(candles, update, monthlyTracker)
						: mergeTotalCandleUpdate(candles, update, seed.timeframe === '1M');
				candles = merged.candles;
				monthlyTracker = merged.monthlyTracker;
			}
			return candles;
		}
	};
}

function mergeTotalCandleUpdate(
	candles: Candle[],
	update: LiveOhlcUpdate,
	monthly = false
): MergeLiveCandleResult {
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
			monthlyTracker: null
		};
	}

	const lastIndex = candles.length - 1;
	const last = candles[lastIndex];
	// Monthly history can be New York-anchored while live totals are UTC-anchored.
	const updateTime = monthly ? getUtcMonthStartSeconds(update.openTime) : update.openTime;
	const lastTime = monthly ? getUtcMonthStartSeconds(last.openTime) : last.openTime;

	if (updateTime < lastTime) {
		return {
			candles,
			monthlyTracker: null
		};
	}

	if (updateTime === lastTime) {
		const updated: Candle = {
			openTime: last.openTime,
			open: last.open,
			high: Math.max(last.high, update.high),
			low: Math.min(last.low, update.low),
			close: update.close,
			volume: update.partialVolume ? Math.max(last.volume, update.volume) : update.volume,
			isClosed: false
		};
		const next = candles.slice();
		next[lastIndex] = updated;
		return {
			candles: next,
			monthlyTracker: null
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
		monthlyTracker: null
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
			}
		};
	}

	const lastIndex = candles.length - 1;
	const last = candles[lastIndex];
	const lastMonthOpenTime = getUtcMonthStartSeconds(last.openTime);

	if (monthOpenTime < lastMonthOpenTime) {
		return {
			candles,
			monthlyTracker: tracker
		};
	}

	if (monthOpenTime > lastMonthOpenTime) {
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
			}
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
			monthlyTracker: tracker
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
		monthlyTracker: nextTracker
	};
}
