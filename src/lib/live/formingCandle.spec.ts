import { describe, expect, it } from 'vitest';
import type { Candle } from '#lib/types/market.ts';
import {
	getKrakenWsInterval,
	mergeLiveCandleUpdate,
	type LiveOhlcUpdate,
	type MonthlyRollupTracker
} from './formingCandle';

describe('formingCandle (live Forming Candle merge & 1D -> 1M rollup)', () => {
	it('maps Timeframes to Kraken WS v2 OHLC intervals (1M subscribes to 1D / 1440)', () => {
		expect(getKrakenWsInterval('1H')).toBe(60);
		expect(getKrakenWsInterval('4H')).toBe(240);
		expect(getKrakenWsInterval('1D')).toBe(1440);
		expect(getKrakenWsInterval('1W')).toBe(10080);
		expect(getKrakenWsInterval('1M')).toBe(1440);
	});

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
			pair: 'BTC/USD',
			intervalMinutes: 60,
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
			pair: 'BTC/USD',
			intervalMinutes: 60,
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
			pair: 'BTC/USD',
			intervalMinutes: 60,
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
				pair: 'BTC/USD',
				intervalMinutes: 1440,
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
				pair: 'BTC/USD',
				intervalMinutes: 1440,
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
				pair: 'BTC/USD',
				intervalMinutes: 1440,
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
				pair: 'BTC/USD',
				intervalMinutes: 1440,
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
});
