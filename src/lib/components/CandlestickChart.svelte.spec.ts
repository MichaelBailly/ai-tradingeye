import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { ChartController } from '#lib/chart/controller.ts';
import type { Candle } from '#lib/types/market.ts';
import CandlestickChart from './CandlestickChart.svelte';

function makeSampleCandles(): Candle[] {
	const baseTime = 1704067200;
	return Array.from({ length: 40 }, (_, i) => {
		const isBullish = i % 2 === 0;
		const open = 42000 + i * 120;
		const close = isBullish ? open + 450 : open - 400;
		const high = Math.max(open, close) + 250;
		const low = Math.min(open, close) - 250;
		return {
			openTime: baseTime + i * 86400,
			open,
			high,
			low,
			close,
			volume: 1500 + i * 25,
			isClosed: i < 39
		};
	});
}

async function nextPaint(): Promise<void> {
	await new Promise<void>((resolve) =>
		requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
	);
}

describe('CandlestickChart.svelte', () => {
	it('renders BTC/USD 1D bullish and bearish Candles onto the Canvas 2D surface', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			await render(CandlestickChart, {
				target: host,
				props: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles()
				}
			});

			const canvasLocator = page.getByTestId('candlestick-canvas');
			await expect.element(canvasLocator).toBeVisible();

			await nextPaint();

			const canvas = host.querySelector('canvas');
			expect(canvas).not.toBeNull();
			expect(canvas!.width).toBeGreaterThan(0);
			expect(canvas!.height).toBeGreaterThan(0);

			const ctx = canvas!.getContext('2d');
			expect(ctx).not.toBeNull();

			const { data } = ctx!.getImageData(0, 0, canvas!.width, canvas!.height);
			let bullishPixels = 0;
			let bearishPixels = 0;

			// Theme bullish #26a69a (38, 166, 154) and bearish #ef5350 (239, 83, 80)
			for (let i = 0; i < data.length; i += 4) {
				const r = data[i];
				const g = data[i + 1];
				const b = data[i + 2];
				if (g > 140 && b > 130 && r < 70) {
					bullishPixels++;
				}
				if (r > 200 && g < 110 && b < 110) {
					bearishPixels++;
				}
			}

			expect(bullishPixels).toBeGreaterThan(50);
			expect(bearishPixels).toBeGreaterThan(50);
		} finally {
			host.remove();
		}
	});

	it('updates canvas backing dimensions cleanly when its container resizes', async () => {
		const host = document.createElement('div');
		host.style.width = '600px';
		host.style.height = '400px';
		document.body.appendChild(host);

		try {
			await render(CandlestickChart, {
				target: host,
				props: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles()
				}
			});

			await nextPaint();
			const canvas = host.querySelector('canvas');
			expect(canvas).not.toBeNull();
			const dpr = Math.max(1, window.devicePixelRatio || 1);
			expect(canvas!.width).toBe(Math.round(600 * dpr));
			expect(canvas!.height).toBe(Math.round(400 * dpr));

			host.style.width = '960px';
			host.style.height = '540px';
			await nextPaint();

			expect(canvas!.width).toBe(Math.round(960 * dpr));
			expect(canvas!.height).toBe(Math.round(540 * dpr));
		} finally {
			host.remove();
		}
	});

	it('preserves historical Viewport center timestamp when timeframe and candles switch', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		const controller = new ChartController();
		const baseTime = 1704067200;
		const dailyCandles: Candle[] = Array.from({ length: 150 }, (_, i) => ({
			openTime: baseTime + i * 86400,
			open: 40000 + i * 50,
			high: 40300 + i * 50,
			low: 39800 + i * 50,
			close: 40150 + i * 50,
			volume: 1000,
			isClosed: i < 149
		}));

		try {
			const screen = await render(CandlestickChart, {
				target: host,
				props: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: dailyCandles,
					controller
				}
			});

			await nextPaint();

			// Scroll back into history around day 40
			const initialState = controller.getRenderState();
			const halfPlotSlots = initialState.layout.plotWidth / 2 / initialState.viewport.candleStep;
			const targetTimestamp = dailyCandles[40].openTime;
			controller.setViewport({ rightIndex: 40 + halfPlotSlots - 0.5 });

			// Switch to 4H candles covering the same period
			const fourHourCandles: Candle[] = Array.from({ length: 150 * 6 }, (_, i) => ({
				openTime: baseTime + i * 14400,
				open: 40000 + i * 10,
				high: 40200 + i * 10,
				low: 39900 + i * 10,
				close: 40100 + i * 10,
				volume: 200,
				isClosed: i < 150 * 6 - 1
			}));

			await screen.rerender({
				pair: 'BTC/USD',
				timeframe: '4H',
				candles: fourHourCandles,
				controller
			});
			await nextPaint();

			const afterState = controller.getRenderState();
			const centerIndex = Math.round(controller.xToIndex(afterState.layout.plotWidth / 2));
			expect(fourHourCandles[centerIndex]?.openTime).toBe(targetTimestamp);
		} finally {
			host.remove();
		}
	});
});
