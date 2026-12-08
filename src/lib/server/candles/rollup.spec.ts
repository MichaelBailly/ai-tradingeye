import { describe, expect, it } from 'vitest';
import type { Candle } from '#lib/types/market.ts';
import { rollupDailyCandlesToMonthly } from './rollup';

function utcSeconds(iso: string): number {
	return Math.floor(Date.parse(iso) / 1000);
}

describe('rollupDailyCandlesToMonthly', () => {
	it('returns an empty array when given no daily Candles', () => {
		expect(rollupDailyCandlesToMonthly([])).toEqual([]);
	});

	it('aggregates 1D Candles into UTC calendar-month buckets with exact OHLCV and isClosed state', () => {
		const daily: Candle[] = [
			// January 2024 (closed)
			{
				openTime: utcSeconds('2024-01-01T00:00:00Z'),
				open: 42000,
				high: 43500,
				low: 41800,
				close: 43200,
				volume: 100.5,
				isClosed: true
			},
			{
				openTime: utcSeconds('2024-01-15T00:00:00Z'),
				open: 43200,
				high: 48900,
				low: 41200,
				close: 45100,
				volume: 250.25,
				isClosed: true
			},
			{
				openTime: utcSeconds('2024-01-31T00:00:00Z'),
				open: 45100,
				high: 46000,
				low: 42500,
				close: 42600,
				volume: 149.25,
				isClosed: true
			},
			// February 2024 (leap year, closed)
			{
				openTime: utcSeconds('2024-02-01T00:00:00Z'),
				open: 42600,
				high: 44000,
				low: 42000,
				close: 43100,
				volume: 80,
				isClosed: true
			},
			{
				openTime: utcSeconds('2024-02-29T00:00:00Z'),
				open: 60000,
				high: 64000,
				low: 59500,
				close: 61200,
				volume: 320,
				isClosed: true
			},
			// March 2024 (contains Forming Candle)
			{
				openTime: utcSeconds('2024-03-01T00:00:00Z'),
				open: 61200,
				high: 63000,
				low: 60800,
				close: 62400,
				volume: 110,
				isClosed: true
			},
			{
				openTime: utcSeconds('2024-03-02T00:00:00Z'),
				open: 62400,
				high: 65500,
				low: 61900,
				close: 65100,
				volume: 90,
				isClosed: false
			}
		];

		const monthly = rollupDailyCandlesToMonthly(daily);

		expect(monthly).toEqual([
			{
				openTime: utcSeconds('2024-01-01T00:00:00Z'),
				open: 42000,
				high: 48900,
				low: 41200,
				close: 42600,
				volume: 500,
				isClosed: true
			},
			{
				openTime: utcSeconds('2024-02-01T00:00:00Z'),
				open: 42600,
				high: 64000,
				low: 42000,
				close: 61200,
				volume: 400,
				isClosed: true
			},
			{
				openTime: utcSeconds('2024-03-01T00:00:00Z'),
				open: 61200,
				high: 65500,
				low: 60800,
				close: 65100,
				volume: 200,
				isClosed: false
			}
		]);
	});

	it('handles unsorted daily Candles and year boundaries deterministically', () => {
		const unsorted: Candle[] = [
			{
				openTime: utcSeconds('2024-01-02T00:00:00Z'),
				open: 44000,
				high: 45500,
				low: 43800,
				close: 45000,
				volume: 60,
				isClosed: false
			},
			{
				openTime: utcSeconds('2023-12-31T00:00:00Z'),
				open: 42100,
				high: 42900,
				low: 41900,
				close: 42300,
				volume: 50,
				isClosed: true
			},
			{
				openTime: utcSeconds('2023-12-10T00:00:00Z'),
				open: 43800,
				high: 44100,
				low: 40500,
				close: 41200,
				volume: 75,
				isClosed: true
			},
			{
				openTime: utcSeconds('2024-01-01T00:00:00Z'),
				open: 42300,
				high: 44200,
				low: 42200,
				close: 44000,
				volume: 40,
				isClosed: true
			}
		];

		const monthly = rollupDailyCandlesToMonthly(unsorted);

		expect(monthly).toEqual([
			{
				openTime: utcSeconds('2023-12-01T00:00:00Z'),
				open: 43800,
				high: 44100,
				low: 40500,
				close: 42300,
				volume: 125,
				isClosed: true
			},
			{
				openTime: utcSeconds('2024-01-01T00:00:00Z'),
				open: 42300,
				high: 45500,
				low: 42200,
				close: 45000,
				volume: 100,
				isClosed: false
			}
		]);
	});
});
