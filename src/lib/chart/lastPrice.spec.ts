import { describe, expect, it } from 'vitest';
import type { Candle } from '#lib/types/market.ts';
import { formatCandleCountdown, getCandleCloseTimeSeconds, resolveLastPrice } from './lastPrice';

describe('lastPrice & candle close countdown', () => {
	it('computes exact UTC close timestamps across 1H, 4H, 1D, 1W, and 1M (including leap Feb & Dec rollover)', () => {
		const jan1 = Date.UTC(2024, 0, 1, 0, 0, 0) / 1000;
		expect(getCandleCloseTimeSeconds('1H', jan1)).toBe(jan1 + 3600);
		expect(getCandleCloseTimeSeconds('4H', jan1)).toBe(jan1 + 14400);
		expect(getCandleCloseTimeSeconds('1D', jan1)).toBe(jan1 + 86400);
		expect(getCandleCloseTimeSeconds('1W', jan1)).toBe(jan1 + 604800);
		expect(getCandleCloseTimeSeconds('1M', jan1)).toBe(Date.UTC(2024, 1, 1, 0, 0, 0) / 1000);

		// Leap-year February 2024 (29 days)
		const feb2024 = Date.UTC(2024, 1, 1, 0, 0, 0) / 1000;
		expect(getCandleCloseTimeSeconds('1M', feb2024)).toBe(Date.UTC(2024, 2, 1, 0, 0, 0) / 1000);

		// December -> January next year
		const dec2024 = Date.UTC(2024, 11, 1, 0, 0, 0) / 1000;
		expect(getCandleCloseTimeSeconds('1M', dec2024)).toBe(Date.UTC(2025, 0, 1, 0, 0, 0) / 1000);
	});

	it('formats remaining countdown cleanly for <1h (MM:SS), <24h (HH:MM:SS), >=24h (Xd HH:MM), and clamps past close to 00:00', () => {
		const open1H = Date.UTC(2024, 0, 1, 12, 0, 0) / 1000;
		// 17m 05s remaining on 1H
		expect(formatCandleCountdown('1H', Date.UTC(2024, 0, 1, 12, 42, 55), open1H)).toBe('17:05');

		const open4H = Date.UTC(2024, 0, 1, 12, 0, 0) / 1000;
		// 2h 05m 09s remaining on 4H
		expect(formatCandleCountdown('4H', Date.UTC(2024, 0, 1, 13, 54, 51), open4H)).toBe('02:05:09');

		const open1D = Date.UTC(2024, 0, 1, 0, 0, 0) / 1000;
		// 10h 00m 00s remaining on 1D
		expect(formatCandleCountdown('1D', Date.UTC(2024, 0, 1, 14, 0, 0), open1D)).toBe('10:00:00');

		const open1W = Date.UTC(2024, 0, 1, 0, 0, 0) / 1000;
		// Monday UTC week: 4h 15m remaining on Sunday
		expect(formatCandleCountdown('1W', Date.UTC(2024, 0, 7, 19, 45, 0), open1W)).toBe('04:15:00');

		const open1M = Date.UTC(2024, 1, 1, 0, 0, 0) / 1000;
		// Leap Feb: 28d 12h 30m remaining
		expect(formatCandleCountdown('1M', Date.UTC(2024, 1, 1, 11, 30, 0), open1M)).toBe('28d 12:30');

		// Past close clamps to 00:00
		expect(formatCandleCountdown('1H', Date.UTC(2024, 0, 1, 13, 5, 0), open1H)).toBe('00:00');
	});

	it('resolves last-price badge state with direction, formatted price, y coordinate, and countdown', () => {
		const openTime = Date.UTC(2024, 0, 1, 0, 0, 0) / 1000;
		const bullishCandles: Candle[] = [
			{
				openTime,
				open: 42000,
				high: 43000,
				low: 41000,
				close: 42500,
				volume: 100,
				isClosed: false
			}
		];

		const state = resolveLastPrice({
			candles: bullishCandles,
			timeframe: '1D',
			priceScale: { mode: 'linear', autoFit: true, min: 40000, max: 45000 },
			layout: {
				width: 800,
				height: 500,
				plotWidth: 724,
				plotHeight: 472,
				priceScaleWidth: 76,
				timeScaleHeight: 28
			},
			nowMs: Date.UTC(2024, 0, 1, 20, 30, 0),
			priceDecimals: 1
		});

		expect(state).not.toBeNull();
		expect(state?.isBullish).toBe(true);
		expect(state?.price).toBe(42500);
		expect(state?.priceLabel).toBe('42,500.0');
		expect(state?.countdownLabel).toBe('03:30:00');
		expect(state?.y).toBeCloseTo(236, 1);
		expect(state?.isVisible).toBe(true);

		// Bearish candle
		const bearishState = resolveLastPrice({
			candles: [{ ...bullishCandles[0], close: 41500 }],
			timeframe: '1D',
			priceScale: { mode: 'linear', autoFit: true, min: 40000, max: 45000 },
			layout: {
				width: 800,
				height: 500,
				plotWidth: 724,
				plotHeight: 472,
				priceScaleWidth: 76,
				timeScaleHeight: 28
			},
			nowMs: Date.UTC(2024, 0, 1, 20, 30, 0),
			priceDecimals: 1
		});
		expect(bearishState?.isBullish).toBe(false);
		expect(bearishState?.priceLabel).toBe('41,500.0');

		// Suppressed countdown (e.g., when US market is closed)
		const closedState = resolveLastPrice({
			candles: bullishCandles,
			timeframe: '1D',
			priceScale: { mode: 'linear', autoFit: true, min: 40000, max: 45000 },
			layout: {
				width: 800,
				height: 500,
				plotWidth: 724,
				plotHeight: 472,
				priceScaleWidth: 76,
				timeScaleHeight: 28
			},
			nowMs: Date.UTC(2024, 0, 1, 20, 30, 0),
			priceDecimals: 1,
			showCountdown: false
		});
		expect(closedState?.priceLabel).toBe('42,500.0');
		expect(closedState?.countdownLabel).toBeNull();
	});

	it('skips trailing undefined-calculation gap candles and returns null when all candles are gaps', () => {
		const layout = {
			width: 800,
			height: 500,
			plotWidth: 724,
			plotHeight: 472,
			priceScaleWidth: 76,
			timeScaleHeight: 28
		};
		const gap: Candle = {
			openTime: Date.UTC(2024, 0, 2) / 1000,
			open: Number.NaN,
			high: Number.NaN,
			low: Number.NaN,
			close: Number.NaN,
			volume: 0,
			isClosed: false,
			gapReason: 'Denominator range includes zero'
		};
		const defined: Candle = {
			openTime: Date.UTC(2024, 0, 1) / 1000,
			open: 20,
			high: 22,
			low: 19,
			close: 21,
			volume: 0,
			isClosed: true
		};

		const state = resolveLastPrice({
			candles: [defined, gap],
			timeframe: '1D',
			priceScale: { mode: 'linear', autoFit: true, min: 15, max: 25 },
			layout,
			nowMs: Date.UTC(2024, 0, 2, 12, 0, 0),
			adaptivePrecision: true
		});
		expect(state).not.toBeNull();
		expect(state?.price).toBe(21);
		expect(state?.priceLabel).toBe('21');
		expect(state?.countdownLabel).toBeNull();

		const allGaps = resolveLastPrice({
			candles: [gap],
			timeframe: '1D',
			priceScale: { mode: 'linear', autoFit: true, min: 15, max: 25 },
			layout,
			nowMs: Date.UTC(2024, 0, 2, 12, 0, 0),
			adaptivePrecision: true
		});
		expect(allGaps).toBeNull();
	});
});
