import { describe, expect, it } from 'vitest';
import type { Candle } from '#lib/types/market.ts';
import {
	mergeLiveCandleUpdate,
	type LiveOhlcUpdate,
	type MonthlyRollupTracker
} from './formingCandle';

describe('formingCandle (live Forming Candle merge & 1D -> 1M rollup)', () => {
	it('updates the active Forming Candle high, low, close, and volume in place for native Timeframes', () => {
		const initial: Candle[] = [
			{
				openTime: 1704067200, // 2024-01-01T00:00:00Z
				open: 42000,
				high: 42500,
				low: 41900,
				close: 42300,
				volume: 100,
				isClosed: true
			},
			{
				openTime: 1704070800, // 2024-01-01T01:00:00Z
				open: 42300,
				high: 42400,
				low: 42200,
				close: 42350,
				volume: 12.5,
				isClosed: false
			}
		];

		const update: LiveOhlcUpdate = {
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1H',
			openTime: 1704070800,
			open: 42300,
			high: 42750,
			low: 42100,
			close: 42680,
			volume: 28.75
		};

		const result = mergeLiveCandleUpdate(initial, '1H', update, null);

		expect(result.changed).toBe(true);
		expect(result.rolledOver).toBe(false);
		expect(result.candles).toHaveLength(2);
		expect(result.candles[1]).toEqual({
			openTime: 1704070800,
			open: 42300,
			high: 42750,
			low: 42100,
			close: 42680,
			volume: 28.75,
			isClosed: false
		});
		// Does not mutate input array
		expect(initial[1].close).toBe(42350);
	});

	it('marks previous Forming Candle closed and appends a new Forming Candle on UTC boundary rollover', () => {
		const initial: Candle[] = [
			{
				openTime: 1704067200, // 2024-01-01T00:00:00Z
				open: 42000,
				high: 42500,
				low: 41900,
				close: 42300,
				volume: 100,
				isClosed: false
			}
		];

		const nextHour: LiveOhlcUpdate = {
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1H',
			openTime: 1704070800, // 2024-01-01T01:00:00Z
			open: 42300,
			high: 42420,
			low: 42280,
			close: 42410,
			volume: 4.2
		};

		const result = mergeLiveCandleUpdate(initial, '1H', nextHour, null);

		expect(result.changed).toBe(true);
		expect(result.rolledOver).toBe(true);
		expect(result.candles).toHaveLength(2);
		expect(result.candles[0].isClosed).toBe(true);
		expect(result.candles[1]).toEqual({
			openTime: 1704070800,
			open: 42300,
			high: 42420,
			low: 42280,
			close: 42410,
			volume: 4.2,
			isClosed: false
		});
	});

	it('ignores out-of-order updates older than the latest Candle', () => {
		const initial: Candle[] = [
			{
				openTime: 1704070800,
				open: 42300,
				high: 42500,
				low: 42100,
				close: 42400,
				volume: 50,
				isClosed: false
			}
		];

		const staleTick: LiveOhlcUpdate = {
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1H',
			openTime: 1704067200,
			open: 42000,
			high: 42200,
			low: 41900,
			close: 42100,
			volume: 80
		};

		const result = mergeLiveCandleUpdate(initial, '1H', staleTick, null);
		expect(result.changed).toBe(false);
		expect(result.candles).toBe(initial);
	});

	it('rolls 1D updates into the current UTC month Forming Candle without double-counting volume and rolls over on UTC month boundary', () => {
		const jan1 = Date.UTC(2024, 0, 1) / 1000;
		const jan30 = Date.UTC(2024, 0, 30) / 1000;
		const jan31 = Date.UTC(2024, 0, 31) / 1000;
		const feb1 = Date.UTC(2024, 1, 1) / 1000;

		// Initial 1M candle from REST (already includes days 1..30, total volume 1000)
		let candles: Candle[] = [
			{
				openTime: jan1,
				open: 42000,
				high: 46000,
				low: 40500,
				close: 43200,
				volume: 1000,
				isClosed: false
			}
		];
		let tracker: MonthlyRollupTracker | null = null;

		// 1. First WS 1D tick for Jan 30 establishes baseline daily volume (120) without double-counting
		const step1 = mergeLiveCandleUpdate(
			candles,
			'1M',
			{
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1M',
				openTime: jan30,
				open: 43000,
				high: 43600,
				low: 42800,
				close: 43500,
				volume: 120
			},
			tracker
		);
		candles = step1.candles;
		tracker = step1.monthlyTracker;
		expect(step1.rolledOver).toBe(false);
		expect(candles[0].close).toBe(43500);
		expect(candles[0].high).toBe(46000);
		expect(candles[0].volume).toBe(1000);

		// 2. Second WS 1D tick for Jan 30 adds only the volume delta (+15) and updates monthly high
		const step2 = mergeLiveCandleUpdate(
			candles,
			'1M',
			{
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1M',
				openTime: jan30,
				open: 43000,
				high: 46800,
				low: 42800,
				close: 46700,
				volume: 135
			},
			tracker
		);
		candles = step2.candles;
		tracker = step2.monthlyTracker;
		expect(candles[0].high).toBe(46800);
		expect(candles[0].close).toBe(46700);
		expect(candles[0].volume).toBe(1015);

		// 3. New UTC day within January (Jan 31) adds Jan 31's full volume (+50)
		const step3 = mergeLiveCandleUpdate(
			candles,
			'1M',
			{
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1M',
				openTime: jan31,
				open: 46700,
				high: 46900,
				low: 40100,
				close: 45000,
				volume: 50
			},
			tracker
		);
		candles = step3.candles;
		tracker = step3.monthlyTracker;
		expect(step3.rolledOver).toBe(false);
		expect(candles[0].high).toBe(46900);
		expect(candles[0].low).toBe(40100);
		expect(candles[0].close).toBe(45000);
		expect(candles[0].volume).toBe(1065);

		// 4. UTC month rollover (Feb 1) closes January and appends February Forming Candle
		const step4 = mergeLiveCandleUpdate(
			candles,
			'1M',
			{
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1M',
				openTime: feb1,
				open: 45000,
				high: 45400,
				low: 44900,
				close: 45300,
				volume: 22
			},
			tracker
		);
		candles = step4.candles;
		expect(step4.rolledOver).toBe(true);
		expect(candles).toHaveLength(2);
		expect(candles[0].isClosed).toBe(true);
		expect(candles[1]).toEqual({
			openTime: feb1,
			open: 45000,
			high: 45400,
			low: 44900,
			close: 45300,
			volume: 22,
			isClosed: false
		});
	});

	it('preserves accumulated REST volume on unseeded partialVolume updates while allowing exact corrections on full-bucket updates', () => {
		const initial: Candle[] = [
			{
				openTime: Date.UTC(2025, 0, 21, 15, 0, 0) / 1000,
				open: 190,
				high: 192,
				low: 189,
				close: 191,
				volume: 500_000,
				isClosed: false
			}
		];

		// Mid-candle WS join emits partialVolume: true -> must not clobber REST volume
		const partial = mergeLiveCandleUpdate(
			initial,
			'1H',
			{
				instrument: 'NASDAQ:AAPL',
				timeframe: '1H',
				openTime: Date.UTC(2025, 0, 21, 15, 0, 0) / 1000,
				open: 191,
				high: 193,
				low: 190.5,
				close: 192.5,
				volume: 12_000,
				partialVolume: true
			},
			null
		);
		expect(partial.changed).toBe(true);
		expect(partial.candles[0].close).toBe(192.5);
		expect(partial.candles[0].high).toBe(193);
		expect(partial.candles[0].volume).toBe(500_000);

		// Rollover into 16:00Z starts a fresh bucket where full-bucket updatedBars corrections can adjust volume downward
		const rolled = mergeLiveCandleUpdate(
			partial.candles,
			'1H',
			{
				instrument: 'NASDAQ:AAPL',
				timeframe: '1H',
				openTime: Date.UTC(2025, 0, 21, 16, 0, 0) / 1000,
				open: 192.5,
				high: 193.2,
				low: 192.1,
				close: 193.0,
				volume: 1_500
			},
			null
		);
		expect(rolled.rolledOver).toBe(true);
		expect(rolled.candles[1].volume).toBe(1_500);

		const corrected = mergeLiveCandleUpdate(
			rolled.candles,
			'1H',
			{
				instrument: 'NASDAQ:AAPL',
				timeframe: '1H',
				openTime: Date.UTC(2025, 0, 21, 16, 0, 0) / 1000,
				open: 192.5,
				high: 193.2,
				low: 192.1,
				close: 192.9,
				volume: 1_400
			},
			null
		);
		expect(corrected.candles[1].volume).toBe(1_400);
	});

	it('merges Alpaca 1W and 1M live updates into REST bars anchored at 00:00 America/New_York without dropping or clobbering volume', () => {
		// Alpaca 1Week REST bar anchored at Monday 2025-01-20T05:00:00Z (00:00 EST)
		const weeklyInitial: Candle[] = [
			{
				openTime: Date.UTC(2025, 0, 20, 5, 0, 0) / 1000,
				open: 500,
				high: 506,
				low: 499,
				close: 505,
				volume: 10_000_000,
				isClosed: false
			}
		];

		const weeklyMerged = mergeLiveCandleUpdate(
			weeklyInitial,
			'1W',
			{
				instrument: 'ARCA:SPY',
				timeframe: '1W',
				openTime: Date.UTC(2025, 0, 20, 5, 0, 0) / 1000,
				open: 505,
				high: 510,
				low: 504,
				close: 509,
				volume: 400_000,
				partialVolume: true
			},
			null
		);
		expect(weeklyMerged.changed).toBe(true);
		expect(weeklyMerged.rolledOver).toBe(false);
		expect(weeklyMerged.candles[0].openTime).toBe(Date.UTC(2025, 0, 20, 5, 0, 0) / 1000);
		expect(weeklyMerged.candles[0].high).toBe(510);
		expect(weeklyMerged.candles[0].close).toBe(509);
		expect(weeklyMerged.candles[0].volume).toBe(10_000_000);

		// Alpaca 1Month REST bar anchored at 2025-01-01T05:00:00Z (00:00 EST)
		const monthlyInitial: Candle[] = [
			{
				openTime: Date.UTC(2025, 0, 1, 5, 0, 0) / 1000,
				open: 495,
				high: 506,
				low: 490,
				close: 505,
				volume: 50_000_000,
				isClosed: false
			}
		];

		const monthlyMerged = mergeLiveCandleUpdate(
			monthlyInitial,
			'1M',
			{
				instrument: 'ARCA:SPY',
				timeframe: '1M',
				openTime: Date.UTC(2025, 0, 1, 0, 0, 0) / 1000,
				open: 505,
				high: 512,
				low: 504,
				close: 511,
				volume: 300_000,
				partialVolume: true
			},
			null
		);
		expect(monthlyMerged.changed).toBe(true);
		expect(monthlyMerged.rolledOver).toBe(false);
		expect(monthlyMerged.candles[0].openTime).toBe(Date.UTC(2025, 0, 1, 5, 0, 0) / 1000);
		expect(monthlyMerged.candles[0].high).toBe(512);
		expect(monthlyMerged.candles[0].close).toBe(511);
		expect(monthlyMerged.candles[0].volume).toBe(50_000_000);
	});
});
