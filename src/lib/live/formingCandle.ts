import { providerOwnsInstrument } from '#lib/types/market.ts';
import { advancesSnapshot } from '#lib/live/snapshot.ts';
import {
	getUtcMonthStartSeconds,
	getUtcWeekStartSeconds,
	type Candle,
	type Timeframe
} from '#lib/types/market.ts';

export interface LiveOhlcUpdate {
	instrument: string;
	timeframe: Timeframe;
	/** Selected-Timeframe total, or a daily contribution to a weekly or monthly Candle. */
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
	/** Native snapshots include the provider's completion flag. */
	isClosed?: boolean;
}

interface DailyRollupTracker {
	bucketOpenTime: number;
	dailyOpenTime: number;
	lastDailyVolume: number;
}

interface MergeLiveCandleResult {
	candles: Candle[];
	rollupTracker: DailyRollupTracker | null;
}

/** One displayed Candle history. Recreate when historical Candles are replaced. */
export function createFormingCandleMerge(seed: {
	instrument: string;
	timeframe: Timeframe;
	candles: Candle[];
}) {
	let candles = seed.candles;
	let rollupTracker: DailyRollupTracker | null = null;
	return {
		apply(updates: readonly LiveOhlcUpdate[]): Candle[] {
			for (const update of updates) {
				if (update.instrument !== seed.instrument || update.timeframe !== seed.timeframe) continue;
				const merged =
					(seed.timeframe === '1M' || seed.timeframe === '1W') && update.volumeMode === 'daily'
						? mergeDailyRollupUpdate(
								candles,
								update,
								rollupTracker,
								seed.timeframe === '1W' ? getUtcWeekStartSeconds : getUtcMonthStartSeconds
							)
						: mergeTotalCandleUpdate(candles, update, seed.timeframe === '1M');
				candles = merged.candles;
				rollupTracker = merged.rollupTracker;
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
					isClosed: update.isClosed ?? false
				}
			],
			rollupTracker: null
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
			rollupTracker: null
		};
	}

	if (updateTime === lastTime) {
		if (update.isClosed !== undefined && providerOwnsInstrument('okx', update.instrument)) {
			const { openTime, open, high, low, close, volume, isClosed } = update;
			const snapshot = { openTime, open, high, low, close, volume, isClosed };
			if (!advancesSnapshot(snapshot, last)) return { candles, rollupTracker: null };
			const next = candles.slice();
			next[lastIndex] = snapshot;
			return { candles: next, rollupTracker: null };
		}
		const updated: Candle = {
			openTime: last.openTime,
			open: last.open,
			high: Math.max(last.high, update.high),
			low: Math.min(last.low, update.low),
			close: update.close,
			volume: update.partialVolume ? Math.max(last.volume, update.volume) : update.volume,
			isClosed: update.isClosed ?? false
		};
		const next = candles.slice();
		next[lastIndex] = updated;
		return {
			candles: next,
			rollupTracker: null
		};
	}

	// Only infer completion for streams without explicit confirmation. A
	// reconnect may roll forward before REST repairs the interrupted Candle.
	const next = candles.slice();
	if (update.isClosed === undefined || !providerOwnsInstrument('okx', update.instrument))
		next[lastIndex] = { ...last, isClosed: true };
	next.push({
		openTime: update.openTime,
		open: update.open,
		high: update.high,
		low: update.low,
		close: update.close,
		volume: update.volume,
		isClosed: update.isClosed ?? false
	});

	return {
		candles: next,
		rollupTracker: null
	};
}

function mergeDailyRollupUpdate(
	candles: Candle[],
	update: LiveOhlcUpdate,
	tracker: DailyRollupTracker | null,
	getBucketStart: (time: number) => number
): MergeLiveCandleResult {
	const bucketOpenTime = getBucketStart(update.openTime);

	if (candles.length === 0) {
		return {
			candles: [
				{
					openTime: bucketOpenTime,
					open: update.open,
					high: update.high,
					low: update.low,
					close: update.close,
					volume: update.volume,
					isClosed: false
				}
			],
			rollupTracker: {
				bucketOpenTime,
				dailyOpenTime: update.openTime,
				lastDailyVolume: update.volume
			}
		};
	}

	const lastIndex = candles.length - 1;
	const last = candles[lastIndex];
	const lastBucketOpenTime = getBucketStart(last.openTime);

	if (bucketOpenTime < lastBucketOpenTime) {
		return {
			candles,
			rollupTracker: tracker
		};
	}

	if (bucketOpenTime > lastBucketOpenTime) {
		const next = candles.slice();
		next[lastIndex] = { ...last, isClosed: true };
		next.push({
			openTime: bucketOpenTime,
			open: update.open,
			high: update.high,
			low: update.low,
			close: update.close,
			volume: update.volume,
			isClosed: false
		});
		return {
			candles: next,
			rollupTracker: {
				bucketOpenTime,
				dailyOpenTime: update.openTime,
				lastDailyVolume: update.volume
			}
		};
	}

	// Same UTC bucket: compute idempotent volume delta from tracked 1D candle
	let nextVolume: number;
	let nextTracker: DailyRollupTracker;

	if (!tracker || tracker.bucketOpenTime !== bucketOpenTime) {
		// First WS 1D tick for this bucket establishes the baseline so we don't double-count
		// today's volume that was already rolled up into the initial REST rollup candle.
		nextVolume = Math.max(last.volume, update.volume);
		nextTracker = {
			bucketOpenTime,
			dailyOpenTime: update.openTime,
			lastDailyVolume: update.volume
		};
	} else if (update.openTime < tracker.dailyOpenTime) {
		// Out-of-order older daily tick within the same bucket
		return {
			candles,
			rollupTracker: tracker
		};
	} else if (update.openTime === tracker.dailyOpenTime) {
		const delta = Math.max(0, update.volume - tracker.lastDailyVolume);
		nextVolume = last.volume + delta;
		nextTracker = {
			bucketOpenTime,
			dailyOpenTime: update.openTime,
			lastDailyVolume: Math.max(tracker.lastDailyVolume, update.volume)
		};
	} else {
		// New UTC day within the same UTC bucket
		nextVolume = last.volume + update.volume;
		nextTracker = {
			bucketOpenTime,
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
		rollupTracker: nextTracker
	};
}
