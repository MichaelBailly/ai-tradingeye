import { describe, expect, it } from 'vitest';
import { createFormingCandleMerge } from '#lib/live/formingCandle.ts';
import { createAlpacaBarAggregator, getAlpacaWeekStartSeconds } from './aggregator.ts';
import type { AlpacaWsBar } from './wsProtocol.ts';

function bar(
	kind: AlpacaWsBar['kind'],
	iso: string,
	o: number,
	h: number,
	l: number,
	c: number,
	v: number,
	symbol = 'AAPL'
): AlpacaWsBar {
	return {
		kind,
		symbol,
		openTime: Math.floor(Date.parse(iso) / 1000),
		open: o,
		high: h,
		low: l,
		close: c,
		volume: v
	};
}

describe('Alpaca server-side bar aggregator', () => {
	it('feeds monthly totals through the browser merge with partial protection and downward corrections', () => {
		const agg = createAlpacaBarAggregator('ARCA:SPY', '1M');
		const merge = createFormingCandleMerge({
			instrument: 'ARCA:SPY',
			timeframe: '1M',
			candles: [
				{
					openTime: Date.UTC(2025, 0, 1, 5) / 1000,
					open: 100,
					high: 110,
					low: 90,
					close: 105,
					volume: 1000,
					isClosed: false
				}
			]
		});
		const partial = agg.apply(
			bar('dailyBar', '2025-01-31T05:00:00Z', 105, 109, 95, 106, 25, 'SPY')
		)!;
		expect(merge.apply([partial])[0].volume).toBe(1000);
		const next = agg.apply(
			bar('dailyBar', '2025-02-03T05:00:00Z', 106, 110, 100, 108, 120, 'SPY')
		)!;
		expect(next).toMatchObject({ volumeMode: 'total', volume: 120 });
		expect(merge.apply([next])[1].volume).toBe(120);
		const corrected = agg.apply(
			bar('dailyBar', '2025-02-03T05:00:00Z', 106, 109, 101, 107, 90, 'SPY')
		)!;
		expect(merge.apply([corrected])[1].volume).toBe(90);
	});
	it('computes Alpaca Monday 00:00 America/New_York week starts across EST and EDT', () => {
		// 2025-01-20 is Monday (EST -> 05:00:00Z)
		const janMon = Date.UTC(2025, 0, 20, 5, 0, 0) / 1000;
		expect(getAlpacaWeekStartSeconds(Date.UTC(2025, 0, 20, 5, 0, 0) / 1000)).toBe(janMon);
		expect(getAlpacaWeekStartSeconds(Date.UTC(2025, 0, 22, 5, 0, 0) / 1000)).toBe(janMon);
		expect(getAlpacaWeekStartSeconds(Date.UTC(2025, 0, 26, 23, 59, 0) / 1000)).toBe(janMon);
		expect(getAlpacaWeekStartSeconds(Date.UTC(2025, 0, 27, 4, 59, 0) / 1000)).toBe(janMon);
		// Next Monday 2025-01-27 (EST -> 05:00:00Z)
		const nextJanMon = Date.UTC(2025, 0, 27, 5, 0, 0) / 1000;
		expect(getAlpacaWeekStartSeconds(Date.UTC(2025, 0, 27, 5, 0, 0) / 1000)).toBe(nextJanMon);
		// Summer week: 2025-07-07 is Monday (EDT -> 04:00:00Z)
		const julMon = Date.UTC(2025, 6, 7, 4, 0, 0) / 1000;
		expect(getAlpacaWeekStartSeconds(Date.UTC(2025, 6, 7, 4, 0, 0) / 1000)).toBe(julMon);
		expect(getAlpacaWeekStartSeconds(Date.UTC(2025, 6, 9, 4, 0, 0) / 1000)).toBe(julMon);
		// Monday right after spring-forward DST (2025-03-10 -> EDT 04:00:00Z)
		const postDstMon = Date.UTC(2025, 2, 10, 4, 0, 0) / 1000;
		expect(getAlpacaWeekStartSeconds(Date.UTC(2025, 2, 11, 4, 0, 0) / 1000)).toBe(postDstMon);
	});

	it('aggregates 1-minute bars and updatedBars into 1H Forming Candles with rollover', () => {
		const agg = createAlpacaBarAggregator('NASDAQ:AAPL', '1H');

		// Ignores dailyBars on 1H
		expect(
			agg.apply(bar('dailyBar', '2025-01-21T05:00:00Z', 190, 195, 189, 194, 50000))
		).toBeNull();

		// 15:00Z minute bar (unseeded initial bucket -> partialVolume: true)
		expect(agg.apply(bar('bar', '2025-01-21T15:00:00Z', 190, 191, 189.5, 190.5, 1000))).toEqual({
			instrument: 'NASDAQ:AAPL',
			volumeMode: 'total',
			timeframe: '1H',
			openTime: Date.UTC(2025, 0, 21, 15, 0, 0) / 1000,
			open: 190,
			high: 191,
			low: 189.5,
			close: 190.5,
			volume: 1000,
			partialVolume: true
		});

		// 15:01Z minute bar
		expect(agg.apply(bar('bar', '2025-01-21T15:01:00Z', 190.5, 192, 190, 191.5, 1500))).toEqual({
			instrument: 'NASDAQ:AAPL',
			volumeMode: 'total',
			timeframe: '1H',
			openTime: Date.UTC(2025, 0, 21, 15, 0, 0) / 1000,
			open: 190,
			high: 192,
			low: 189.5,
			close: 191.5,
			volume: 2500,
			partialVolume: true
		});

		// updatedBar revises 15:00Z without double-counting volume and preserves 15:01Z close
		expect(
			agg.apply(bar('updatedBar', '2025-01-21T15:00:00Z', 189.8, 191.2, 189.0, 190.6, 1200))
		).toEqual({
			instrument: 'NASDAQ:AAPL',
			volumeMode: 'total',
			timeframe: '1H',
			openTime: Date.UTC(2025, 0, 21, 15, 0, 0) / 1000,
			open: 189.8,
			high: 192,
			low: 189.0,
			close: 191.5,
			volume: 2700,
			partialVolume: true
		});

		// Rollover into 16:00Z bucket -> full bucket observed from start, so partialVolume is omitted
		expect(agg.apply(bar('bar', '2025-01-21T16:00:00Z', 191.5, 193, 191.2, 192.5, 800))).toEqual({
			instrument: 'NASDAQ:AAPL',
			volumeMode: 'total',
			timeframe: '1H',
			openTime: Date.UTC(2025, 0, 21, 16, 0, 0) / 1000,
			open: 191.5,
			high: 193,
			low: 191.2,
			close: 192.5,
			volume: 800
		});

		// Stale bar from previous 15:00Z bucket is ignored
		expect(
			agg.apply(bar('updatedBar', '2025-01-21T15:59:00Z', 191, 192, 190, 191.5, 900))
		).toBeNull();
	});

	it('aggregates 1-minute bars into 4H UTC buckets and rolls over at 4H boundary', () => {
		const agg = createAlpacaBarAggregator('NASDAQ:AAPL', '4H');

		// 14:30Z -> 12:00Z bucket (unseeded initial bucket -> partialVolume: true)
		expect(agg.apply(bar('bar', '2025-01-21T14:30:00Z', 100, 102, 99, 101, 500))).toEqual({
			instrument: 'NASDAQ:AAPL',
			volumeMode: 'total',
			timeframe: '4H',
			openTime: Date.UTC(2025, 0, 21, 12, 0, 0) / 1000,
			open: 100,
			high: 102,
			low: 99,
			close: 101,
			volume: 500,
			partialVolume: true
		});

		// 15:45Z -> still 12:00Z bucket
		expect(agg.apply(bar('bar', '2025-01-21T15:45:00Z', 101, 104, 100.5, 103.5, 700))).toEqual({
			instrument: 'NASDAQ:AAPL',
			volumeMode: 'total',
			timeframe: '4H',
			openTime: Date.UTC(2025, 0, 21, 12, 0, 0) / 1000,
			open: 100,
			high: 104,
			low: 99,
			close: 103.5,
			volume: 1200,
			partialVolume: true
		});

		// 16:00Z -> rolls over to 16:00Z bucket
		expect(agg.apply(bar('bar', '2025-01-21T16:00:00Z', 103.5, 105, 103, 104.2, 300))).toEqual({
			instrument: 'NASDAQ:AAPL',
			volumeMode: 'total',
			timeframe: '4H',
			openTime: Date.UTC(2025, 0, 21, 16, 0, 0) / 1000,
			open: 103.5,
			high: 105,
			low: 103,
			close: 104.2,
			volume: 300
		});
	});

	it('maps dailyBars to 1D, 1W, and 1M Forming Candles without double-counting intraday daily updates', () => {
		const daily = createAlpacaBarAggregator('ARCA:SPY', '1D');
		const weekly = createAlpacaBarAggregator('ARCA:SPY', '1W');
		const monthly = createAlpacaBarAggregator('ARCA:SPY', '1M');

		// Ignores minute bars on 1D/1W/1M
		const minuteBar = bar('bar', '2025-01-21T15:00:00Z', 500, 501, 499, 500.5, 100, 'SPY');
		expect(daily.apply(minuteBar)).toBeNull();
		expect(weekly.apply(minuteBar)).toBeNull();
		expect(monthly.apply(minuteBar)).toBeNull();

		// Tuesday 2025-01-21 first dailyBar snapshot
		const tue1 = bar('dailyBar', '2025-01-21T05:00:00Z', 500, 505, 498, 502, 100_000, 'SPY');
		// Tuesday 2025-01-21 updated dailyBar snapshot (running total replaces earlier snapshot)
		const tue2 = bar('dailyBar', '2025-01-21T05:00:00Z', 500, 508, 498, 507, 250_000, 'SPY');
		// Wednesday 2025-01-22 dailyBar (same week & month)
		const wed = bar('dailyBar', '2025-01-22T05:00:00Z', 507, 512, 506, 510, 150_000, 'SPY');
		// Next Monday 2025-01-27 dailyBar (new week, same month)
		const nextMon = bar('dailyBar', '2025-01-27T05:00:00Z', 510, 515, 509, 514, 120_000, 'SPY');
		// Next Month 2025-02-03 dailyBar (new week & new month)
		const feb = bar('dailyBar', '2025-02-03T05:00:00Z', 514, 520, 513, 518, 90_000, 'SPY');

		// 1D
		expect(daily.apply(tue1)).toEqual({
			instrument: 'ARCA:SPY',
			volumeMode: 'total',
			timeframe: '1D',
			openTime: Date.UTC(2025, 0, 21, 5, 0, 0) / 1000,
			open: 500,
			high: 505,
			low: 498,
			close: 502,
			volume: 100_000
		});
		expect(daily.apply(tue2)).toEqual({
			instrument: 'ARCA:SPY',
			volumeMode: 'total',
			timeframe: '1D',
			openTime: Date.UTC(2025, 0, 21, 5, 0, 0) / 1000,
			open: 500,
			high: 508,
			low: 498,
			close: 507,
			volume: 250_000
		});
		expect(daily.apply(wed)).toEqual({
			instrument: 'ARCA:SPY',
			volumeMode: 'total',
			timeframe: '1D',
			openTime: Date.UTC(2025, 0, 22, 5, 0, 0) / 1000,
			open: 507,
			high: 512,
			low: 506,
			close: 510,
			volume: 150_000
		});

		// 1W (anchored at Monday 00:00 America/New_York -> 05:00:00Z in EST)
		const jan20Week = Date.UTC(2025, 0, 20, 5, 0, 0) / 1000;
		const jan27Week = Date.UTC(2025, 0, 27, 5, 0, 0) / 1000;
		expect(weekly.apply(tue1)?.volume).toBe(100_000);
		expect(weekly.apply(tue2)?.volume).toBe(250_000);
		expect(weekly.apply(wed)).toEqual({
			instrument: 'ARCA:SPY',
			volumeMode: 'total',
			timeframe: '1W',
			openTime: jan20Week,
			open: 500,
			high: 512,
			low: 498,
			close: 510,
			volume: 400_000,
			partialVolume: true
		});
		expect(weekly.apply(nextMon)).toEqual({
			instrument: 'ARCA:SPY',
			volumeMode: 'total',
			timeframe: '1W',
			openTime: jan27Week,
			open: 510,
			high: 515,
			low: 509,
			close: 514,
			volume: 120_000
		});

		// 1M
		const jan1Month = Date.UTC(2025, 0, 1, 0, 0, 0) / 1000;
		const feb1Month = Date.UTC(2025, 1, 1, 0, 0, 0) / 1000;
		expect(monthly.apply(tue1)?.volume).toBe(100_000);
		expect(monthly.apply(tue2)?.volume).toBe(250_000);
		expect(monthly.apply(wed)?.volume).toBe(400_000);
		expect(monthly.apply(nextMon)).toEqual({
			instrument: 'ARCA:SPY',
			volumeMode: 'total',
			timeframe: '1M',
			openTime: jan1Month,
			open: 500,
			high: 515,
			low: 498,
			close: 514,
			volume: 520_000,
			partialVolume: true
		});
		expect(monthly.apply(feb)).toEqual({
			instrument: 'ARCA:SPY',
			volumeMode: 'total',
			timeframe: '1M',
			openTime: feb1Month,
			open: 514,
			high: 520,
			low: 513,
			close: 518,
			volume: 90_000
		});
	});
});
