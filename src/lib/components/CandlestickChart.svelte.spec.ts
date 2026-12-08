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

	it('displays the latest Forming Candle in the OHLCV legend, updates on crosshair hover, and falls back on pointerleave', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		const candles = makeSampleCandles();
		const latest = candles[candles.length - 1];
		const hoveredIndex = 20;
		const controller = new ChartController();

		try {
			await render(CandlestickChart, {
				target: host,
				props: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles,
					controller
				}
			});

			await nextPaint();

			// Default fallback: latest Forming Candle
			await expect.element(page.getByTestId('legend-pair')).toHaveTextContent('BTC/USD');
			await expect.element(page.getByTestId('legend-timeframe')).toHaveTextContent('1D');
			await expect.element(page.getByTestId('legend-open')).toHaveTextContent(
				latest.open.toLocaleString('en-US', {
					minimumFractionDigits: 1,
					maximumFractionDigits: 1
				})
			);
			await expect.element(page.getByTestId('legend-close')).toHaveTextContent(
				latest.close.toLocaleString('en-US', {
					minimumFractionDigits: 1,
					maximumFractionDigits: 1
				})
			);

			// Hover over candle #20
			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();
			const targetX = controller.indexToX(hoveredIndex);
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					clientX: rect.left + targetX,
					clientY: rect.top + 200,
					bubbles: true
				})
			);
			await nextPaint();

			await expect.element(page.getByTestId('legend-open')).toHaveTextContent('44,400.0');
			await expect.element(page.getByTestId('legend-high')).toHaveTextContent('45,100.0');
			await expect.element(page.getByTestId('legend-low')).toHaveTextContent('44,150.0');
			await expect.element(page.getByTestId('legend-close')).toHaveTextContent('44,850.0');
			await expect.element(page.getByTestId('legend-change')).toHaveTextContent('+1.01%');
			await expect.element(page.getByTestId('legend-volume')).toHaveTextContent('2.00K');

			// Crosshair pill rendered on canvas and controller has active crosshair
			expect(controller.getRenderState().crosshair?.candleIndex).toBe(hoveredIndex);

			// Pointer leaves canvas -> falls back to latest Forming Candle and clears crosshair
			canvas.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }));
			await nextPaint();

			expect(controller.getRenderState().crosshair).toBeNull();
			await expect.element(page.getByTestId('legend-open')).toHaveTextContent(
				latest.open.toLocaleString('en-US', {
					minimumFractionDigits: 1,
					maximumFractionDigits: 1
				})
			);
		} finally {
			host.remove();
		}
	});

	it('renders semi-transparent volume histogram bars in the bottom ~18% of the plot area', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		// Create candles whose price action stays near the top of the plot (one early low outlier forces
		// later candles high, while all candles have strong volume so bottom ~18% has volume bars)
		const baseTime = 1704067200;
		const candles: Candle[] = Array.from({ length: 30 }, (_, i) => ({
			openTime: baseTime + i * 86400,
			open: i === 0 ? 10000 : 50000,
			high: i === 0 ? 10200 : 50500,
			low: i === 0 ? 9900 : 49800,
			close: i === 0 ? 10100 : i % 2 === 0 ? 50400 : 49900,
			volume: 2000,
			isClosed: i < 29
		}));

		try {
			await render(CandlestickChart, {
				target: host,
				props: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles
				}
			});

			await nextPaint();

			const canvas = host.querySelector('canvas')!;
			const ctx = canvas.getContext('2d')!;
			const dpr = Math.max(1, window.devicePixelRatio || 1);
			const plotWidthPx = Math.round((900 - 76) * dpr);
			const plotHeightPx = Math.round((500 - 28) * dpr);
			const bandTopPx = Math.round(plotHeightPx * 0.85);
			const bandHeightPx = plotHeightPx - bandTopPx - 2;

			// Sample bottom ~15% band of the plot area: background is #131722 (19, 23, 34).
			// Semi-transparent bullish/bearish volume bars blend with background to create
			// distinctly tinted pixels (greenish or reddish vs neutral #131722).
			const { data } = ctx.getImageData(0, bandTopPx, plotWidthPx, bandHeightPx);
			let tintedBullishVolumePixels = 0;
			let tintedBearishVolumePixels = 0;

			for (let i = 0; i < data.length; i += 4) {
				const r = data[i];
				const g = data[i + 1];
				const b = data[i + 2];
				// Blended rgba(38, 166, 154, 0.32) over #131722 (19, 23, 34) -> ~(25, 69, 72)
				if (g > 55 && b > 55 && g > r + 25) {
					tintedBullishVolumePixels++;
				}
				// Blended rgba(239, 83, 80, 0.32) over #131722 (19, 23, 34) -> ~(89, 42, 49)
				if (r > 70 && r > g + 25 && g < 60) {
					tintedBearishVolumePixels++;
				}
			}

			expect(tintedBullishVolumePixels).toBeGreaterThan(50);
			expect(tintedBearishVolumePixels).toBeGreaterThan(50);
		} finally {
			host.remove();
		}
	});
});
