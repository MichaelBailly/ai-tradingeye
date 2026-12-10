import { describe, expect, it } from 'vitest';
import type { Candle } from '#lib/types/market.ts';
import { computeVolumeBars, VOLUME_HEIGHT_RATIO } from './volume';
import type { ChartLayout, Viewport } from './types';

function makeLayout(plotWidth = 800, plotHeight = 500): ChartLayout {
	return {
		width: plotWidth + 76,
		height: plotHeight + 28,
		plotWidth,
		plotHeight,
		priceScaleWidth: 76,
		timeScaleHeight: 28
	};
}

function makeCandles(): Candle[] {
	return [
		// Off-screen outlier with massive volume
		{
			openTime: 1704067200,
			open: 40000,
			high: 40500,
			low: 39500,
			close: 40200,
			volume: 999999,
			isClosed: true
		},
		// Visible bullish candle (half max visible volume)
		{
			openTime: 1704153600,
			open: 40200,
			high: 41000,
			low: 40000,
			close: 40800,
			volume: 500,
			isClosed: true
		},
		// Visible bearish candle (max visible volume)
		{
			openTime: 1704240000,
			open: 40800,
			high: 40900,
			low: 40100,
			close: 40300,
			volume: 1000,
			isClosed: false
		}
	];
}

describe('volume histogram scaling', () => {
	it('scales visible Candles to the bottom ~18% of the plot area and ignores off-screen volume outliers', () => {
		const candles = makeCandles();
		const layout = makeLayout(800, 500);
		const viewport: Viewport = { rightIndex: 10, candleStep: 10 };
		const viewportRange = { startIndex: 1, endIndex: 2 };

		const bars = computeVolumeBars(candles, viewportRange, viewport, layout);

		expect(VOLUME_HEIGHT_RATIO).toBeCloseTo(0.18, 4);
		expect(bars).toHaveLength(2);

		const maxExpectedHeight = Math.round(layout.plotHeight * VOLUME_HEIGHT_RATIO);
		expect(bars[0].isBullish).toBe(true);
		expect(bars[1].isBullish).toBe(false);

		// Tallest visible bar reaches ~18% of plotHeight (90px for 500px plotHeight)
		expect(bars[1].height).toBe(maxExpectedHeight);
		expect(bars[1].y + bars[1].height).toBe(layout.plotHeight);

		// Half-volume bar is half as tall and anchored to bottom of plot area
		expect(bars[0].height).toBe(Math.round(maxExpectedHeight / 2));
		expect(bars[0].y + bars[0].height).toBe(layout.plotHeight);
	});

	it('returns an empty list when all visible Candles have zero volume', () => {
		const candles: Candle[] = [
			{
				openTime: 1704067200,
				open: 100,
				high: 110,
				low: 90,
				close: 105,
				volume: 0,
				isClosed: true
			}
		];
		const bars = computeVolumeBars(
			candles,
			{ startIndex: 0, endIndex: 0 },
			{ rightIndex: 8, candleStep: 10 },
			makeLayout()
		);
		expect(bars).toEqual([]);
	});
});
