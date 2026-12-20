import { describe, expect, it } from 'vitest';
import { deriveChartTheme } from '#lib/chart/appearance.ts';
import { createChartRenderer } from '#lib/chart/renderer.ts';
import { NIGHT_DRIVE_CHART } from '#lib/skin/appearance.ts';

function renderPair(step: number, bullish = false, scale = 1, neon = true) {
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = 100 * scale;
	const ctx = canvas.getContext('2d')!;
	ctx.scale(scale, scale);
	const renderer = createChartRenderer();
	// A tall body meets a short one at y=50. The gap is centered on x=50 at every zoom.
	const prices = bullish ? [20, 50, 56] : [80, 50, 44];
	renderer.render(
		ctx,
		{
			candles: [0, 1].map((i) => ({
				openTime: i * 86400,
				open: prices[i],
				close: prices[i + 1],
				high: Math.max(prices[i], prices[i + 1]) + 5,
				low: Math.min(prices[i], prices[i + 1]) - 5,
				volume: 0,
				isClosed: true
			})),
			viewport: { candleStep: step, rightIndex: 50 / step },
			viewportRange: { startIndex: 0, endIndex: 1 },
			layout: {
				width: 100,
				height: 100,
				plotWidth: 100,
				plotHeight: 100,
				priceScaleWidth: 0,
				timeScaleHeight: 0
			},
			priceScale: { min: 0, max: 100, mode: 'linear', autoFit: true },
			drawings: [],
			activeTool: 'pointer',
			draftDrawing: null,
			selectedDrawingId: null,
			priceTicks: [],
			timeTicks: [],
			timeframe: '1D',
			timezone: 'utc',
			lastPrice: null,
			crosshair: null
		},
		deriveChartTheme(NIGHT_DRIVE_CHART),
		neon
	);
	renderer.dispose();
	return (x: number, y: number) => ctx.getImageData(x * scale, y * scale, 1, 1).data;
}

describe('Night Drive Candle glow', () => {
	it.each([1, 2])(
		'spreads pink between falling Candles while keeping dark cores at %ix',
		(scale) => {
			const pixel = renderPair(18, false, scale);
			const [red, green, blue] = pixel(50, 50);
			expect(red).toBeGreaterThan(75);
			expect(red).toBeGreaterThan(blue);
			expect(blue).toBeGreaterThan(green);
			expect(pixel(41, 35)[0]).toBeLessThan(red);
			expect(pixel(35, 35)[0]).toBeGreaterThan(red);
		}
	);

	it('lights the gap in cyan for rising Candles at default zoom', () => {
		const [red, green, blue] = renderPair(10, true)(50, 50);
		expect(green).toBeGreaterThan(60);
		expect(blue).toBeGreaterThan(red);
	});

	it('tapers the glow at dense zoom and leaves the gap clear with Night Drive off', () => {
		const dense = renderPair(5);
		const wide = renderPair(18);
		const off = renderPair(18, false, 1, false);
		expect(dense(50, 50)[0]).toBeLessThan(wide(50, 50)[0]);
		expect(off(50, 50)).toEqual(off(10, 50));
	});
});
