import { describe, expect, it } from 'vitest';
import type { Candle } from '#lib/types/market.ts';
import { createFormingCandleMerge, type LiveOhlcUpdate } from '#lib/live/formingCandle.ts';

const jan1 = Date.UTC(2025, 0, 1) / 1000;
const jan30 = Date.UTC(2025, 0, 30) / 1000;
const jan31 = Date.UTC(2025, 0, 31) / 1000;
const feb1 = Date.UTC(2025, 1, 1) / 1000;
function candle(overrides: Partial<Candle> = {}): Candle {
	return {
		openTime: jan1,
		open: 100,
		high: 110,
		low: 90,
		close: 105,
		volume: 1000,
		isClosed: false,
		...overrides
	};
}
function update(overrides: Partial<LiveOhlcUpdate> = {}): LiveOhlcUpdate {
	return {
		instrument: 'ARCA:SPY',
		timeframe: '1M',
		volumeMode: 'total',
		openTime: jan1,
		open: 105,
		high: 109,
		low: 95,
		close: 106,
		volume: 90,
		...overrides
	};
}

describe('Forming Candle merge', () => {
	it('accepts a downward correction to a complete Alpaca monthly total', () => {
		const initial = [candle({ openTime: feb1 + 5 * 3600, volume: 120 })];
		const merge = createFormingCandleMerge({
			instrument: 'ARCA:SPY',
			timeframe: '1M',
			candles: initial
		});
		const result = merge.apply([update({ openTime: feb1, volume: 90 })]);
		expect(result[0]).toEqual(candle({ openTime: feb1 + 5 * 3600, volume: 90, close: 106 }));
		expect(initial[0].volume).toBe(120);
	});

	it.each([5, 4])(
		'protects partial monthly totals and preserves a history timestamp offset by %i hours',
		(offset) => {
			const start = offset === 5 ? jan1 : Date.UTC(2025, 6, 1) / 1000;
			const historyTime = start + offset * 3600;
			const merge = createFormingCandleMerge({
				instrument: 'ARCA:SPY',
				timeframe: '1M',
				candles: [candle({ openTime: historyTime })]
			});
			expect(
				merge.apply([update({ openTime: start, volume: 90, partialVolume: true })])[0].volume
			).toBe(1000);
			expect(
				merge.apply([update({ openTime: start, volume: 1200, partialVolume: true })])[0].volume
			).toBe(1200);
			const corrected = merge.apply([update({ openTime: start, volume: 900 })]);
			expect(corrected).toHaveLength(1);
			expect(corrected[0]).toMatchObject({
				openTime: historyTime,
				volume: 900,
				open: 100,
				high: 110,
				low: 90,
				close: 106
			});
		}
	);

	it('merges prices and exact total volume for a native Timeframe without mutating history', () => {
		const initial = [candle({ isClosed: true })];
		const merge = createFormingCandleMerge({
			instrument: 'ARCA:SPY',
			timeframe: '1H',
			candles: initial
		});
		const result = merge.apply([
			update({ timeframe: '1H', open: 999, high: 120, low: 80, close: 115, volume: 50 })
		]);
		expect(result).toEqual([candle({ high: 120, low: 80, close: 115, volume: 50 })]);
		expect(initial).toEqual([candle({ isClosed: true })]);
	});

	it.each(['1H', '1W'] as const)(
		'protects partial %s volume and permits full corrections after rollover',
		(timeframe) => {
			const merge = createFormingCandleMerge({
				instrument: 'ARCA:SPY',
				timeframe,
				candles: [candle()]
			});
			expect(merge.apply([update({ timeframe, partialVolume: true, volume: 20 })])[0].volume).toBe(
				1000
			);
			const next = update({ timeframe, openTime: feb1, volume: 120 });
			const rolled = merge.apply([next]);
			expect(rolled).toHaveLength(2);
			expect(rolled[0].isClosed).toBe(true);
			expect(rolled[1].volume).toBe(120);
			expect(merge.apply([{ ...next, volume: 90 }])[1].volume).toBe(90);
		}
	);

	it('accepts full monthly totals after rollover and ignores an older month', () => {
		const initial = [candle({ openTime: jan1 + 5 * 3600 })];
		const merge = createFormingCandleMerge({
			instrument: 'ARCA:SPY',
			timeframe: '1M',
			candles: initial
		});
		const next = update({ openTime: feb1, volume: 120 });
		const rolled = merge.apply([next]);
		expect(rolled[0]).toEqual({ ...initial[0], isClosed: true });
		expect(rolled[1]).toEqual(
			candle({ openTime: feb1, open: 105, high: 109, low: 95, close: 106, volume: 120 })
		);
		const corrected = merge.apply([{ ...next, volume: 90 }]);
		expect(corrected[1].volume).toBe(90);
		expect(merge.apply([update({ volume: 999 })])).toBe(corrected);
	});

	it.each(['1H', '1M'] as const)('starts empty %s history from the first update', (timeframe) => {
		const merge = createFormingCandleMerge({ instrument: 'ARCA:SPY', timeframe, candles: [] });
		expect(merge.apply([update({ timeframe })])).toEqual([
			candle({ open: 105, high: 109, low: 95, close: 106, volume: 90 })
		]);
	});

	it('ignores mismatched Instruments, Timeframes and older native updates', () => {
		const initial = [candle({ openTime: jan30 })];
		const merge = createFormingCandleMerge({
			instrument: 'ARCA:SPY',
			timeframe: '1H',
			candles: initial
		});
		expect(
			merge.apply([
				update({ timeframe: '1H', instrument: 'NASDAQ:AAPL', openTime: jan30 }),
				update({ openTime: jan30 }),
				update({ timeframe: '1H' })
			])
		).toBe(initial);
	});

	it('rolls daily contributions into a month without counting repeated or older days twice', () => {
		const merge = createFormingCandleMerge({
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1M',
			candles: [candle()]
		});
		const daily = update({
			instrument: 'KRAKEN:BTC/USD',
			volumeMode: 'daily',
			openTime: jan30,
			volume: 120
		});
		expect(merge.apply([daily])[0].volume).toBe(1000);
		const increased = merge.apply([{ ...daily, high: 120, volume: 135 }]);
		expect(increased[0]).toMatchObject({ openTime: jan1, high: 120, volume: 1015 });
		expect(
			merge.apply([
				{ ...daily, volume: 135 },
				{ ...daily, volume: 100 }
			])[0].volume
		).toBe(1015);
		const nextDay = merge.apply([{ ...daily, openTime: jan31, low: 80, volume: 50 }]);
		expect(nextDay[0]).toMatchObject({ open: 100, high: 120, low: 80, close: 106, volume: 1065 });
		expect(merge.apply([{ ...daily, volume: 9999 }])).toBe(nextDay);
		const rolled = merge.apply([{ ...daily, openTime: feb1, volume: 22 }]);
		expect(rolled).toHaveLength(2);
		expect(rolled[0].isClosed).toBe(true);
		expect(rolled[1]).toMatchObject({ openTime: feb1, volume: 22 });
		expect(merge.apply([{ ...daily, openTime: feb1, volume: 25 }])[1].volume).toBe(25);
		const current = merge.apply([]);
		expect(merge.apply([daily])).toBe(current);
	});

	it('starts an empty monthly history from a daily contribution', () => {
		const merge = createFormingCandleMerge({
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1M',
			candles: []
		});
		const daily = update({
			instrument: 'KRAKEN:BTC/USD',
			volumeMode: 'daily',
			openTime: jan30,
			volume: 50
		});
		expect(merge.apply([daily])[0]).toMatchObject({ openTime: jan1, volume: 50 });
		expect(merge.apply([{ ...daily, volume: 60 }])[0].volume).toBe(60);
	});
});
