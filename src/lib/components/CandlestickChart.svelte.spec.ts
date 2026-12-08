import { page } from 'vitest/browser';
import { beforeEach, describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { ChartController, DEFAULT_RIGHT_OFFSET_SLOTS } from '#lib/chart/controller.ts';
import { PRICE_SCALE_STORAGE_KEY } from '#lib/chart/preferences.ts';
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

async function waitFrames(count = 12): Promise<void> {
	for (let i = 0; i < count; i++) {
		await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
	}
}

describe('CandlestickChart.svelte', () => {
	beforeEach(() => {
		window.localStorage.removeItem(PRICE_SCALE_STORAGE_KEY);
	});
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

	it('handles mouse wheel zoom, trackpad pinch (ctrlKey), and two-finger horizontal swipe', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const controller = new ChartController();
			await render(CandlestickChart, {
				target: host,
				props: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles(),
					controller
				}
			});

			await nextPaint();
			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();

			// 1. Mouse wheel vertical scroll up => cursor-anchored zoom in
			const anchorOffsetX = 300;
			const anchorIndexBefore = controller.xToIndex(anchorOffsetX);
			const stepBefore = controller.getRenderState().viewport.candleStep;

			canvas.dispatchEvent(
				new WheelEvent('wheel', {
					deltaY: -120,
					clientX: rect.left + anchorOffsetX,
					clientY: rect.top + 200,
					bubbles: true,
					cancelable: true
				})
			);
			await waitFrames(15);

			const stepAfterWheel = controller.getRenderState().viewport.candleStep;
			expect(stepAfterWheel).toBeGreaterThan(stepBefore);
			expect(controller.xToIndex(anchorOffsetX)).toBeCloseTo(anchorIndexBefore, 3);

			// 2. Trackpad pinch (ctrlKey + deltaY > 0 => zoom out anchored at cursor)
			const pinchOffsetX = 420;
			const pinchIndexBefore = controller.xToIndex(pinchOffsetX);
			canvas.dispatchEvent(
				new WheelEvent('wheel', {
					deltaY: 50,
					ctrlKey: true,
					clientX: rect.left + pinchOffsetX,
					clientY: rect.top + 200,
					bubbles: true,
					cancelable: true
				})
			);
			await waitFrames(15);

			const stepAfterPinch = controller.getRenderState().viewport.candleStep;
			expect(stepAfterPinch).toBeLessThan(stepAfterWheel);
			expect(controller.xToIndex(pinchOffsetX)).toBeCloseTo(pinchIndexBefore, 3);

			// 3. Trackpad two-finger horizontal swipe (deltaX) => 1:1 horizontal pan
			const xBeforeSwipe = controller.indexToX(39);
			canvas.dispatchEvent(
				new WheelEvent('wheel', {
					deltaX: 80,
					deltaY: 0,
					clientX: rect.left + 400,
					clientY: rect.top + 200,
					bubbles: true,
					cancelable: true
				})
			);
			await nextPaint();
			expect(controller.indexToX(39)).toBeCloseTo(xBeforeSwipe - 80, 3);
		} finally {
			host.remove();
		}
	});

	it('handles plot drag-pan, Price Scale drag & double-click reset, and Time Scale drag & reset', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const controller = new ChartController();
			await render(CandlestickChart, {
				target: host,
				props: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles(),
					controller
				}
			});

			await nextPaint();
			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();
			const layout = controller.getRenderState().layout;

			// 1. Click-and-drag pan on plot area (1:1 tracking, including into future space)
			const xBeforeDrag = controller.indexToX(39);
			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 1,
					button: 0,
					clientX: rect.left + 400,
					clientY: rect.top + 200,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 1,
					clientX: rect.left + 260,
					clientY: rect.top + 200,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 1,
					clientX: rect.left + 260,
					clientY: rect.top + 200,
					bubbles: true
				})
			);
			await nextPaint();
			expect(controller.indexToX(39)).toBeCloseTo(xBeforeDrag - 140, 3);

			// 2. Vertical drag on Price Scale switches to manual; double-click restores auto-fit
			const priceScaleX = rect.left + layout.plotWidth + 20;
			const spanBefore =
				controller.getRenderState().priceScale.max - controller.getRenderState().priceScale.min;
			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 2,
					button: 0,
					clientX: priceScaleX,
					clientY: rect.top + 150,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 2,
					clientX: priceScaleX,
					clientY: rect.top + 250,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 2,
					clientX: priceScaleX,
					clientY: rect.top + 250,
					bubbles: true
				})
			);
			await nextPaint();
			expect(controller.getRenderState().priceScale.autoFit).toBe(false);
			expect(
				controller.getRenderState().priceScale.max - controller.getRenderState().priceScale.min
			).toBeGreaterThan(spanBefore);

			canvas.dispatchEvent(
				new MouseEvent('dblclick', {
					clientX: priceScaleX,
					clientY: rect.top + 200,
					bubbles: true
				})
			);
			await nextPaint();
			expect(controller.getRenderState().priceScale.autoFit).toBe(true);

			// 3. Horizontal drag on Time Scale zooms time; double-click resets Viewport
			const timeScaleY = rect.top + layout.plotHeight + 12;
			const stepBeforeAxisDrag = controller.getRenderState().viewport.candleStep;
			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 3,
					button: 0,
					clientX: rect.left + 300,
					clientY: timeScaleY,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 3,
					clientX: rect.left + 420,
					clientY: timeScaleY,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 3,
					clientX: rect.left + 420,
					clientY: timeScaleY,
					bubbles: true
				})
			);
			await nextPaint();
			expect(controller.getRenderState().viewport.candleStep).toBeGreaterThan(stepBeforeAxisDrag);

			canvas.dispatchEvent(
				new MouseEvent('dblclick', {
					clientX: rect.left + 300,
					clientY: timeScaleY,
					bubbles: true
				})
			);
			await nextPaint();
			expect(controller.getRenderState().viewport.rightIndex).toBe(39 + DEFAULT_RIGHT_OFFSET_SLOTS);
		} finally {
			host.remove();
		}
	});

	it('handles keyboard shortcuts (arrows, +/-, R) and ignores events when an input is focused', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		const input = document.createElement('input');
		document.body.appendChild(input);

		try {
			const controller = new ChartController();
			await render(CandlestickChart, {
				target: host,
				props: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles(),
					controller
				}
			});

			await nextPaint();

			const initialRight = controller.getRenderState().viewport.rightIndex;
			const initialStep = controller.getRenderState().viewport.candleStep;

			// ArrowLeft pans earlier
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
			expect(controller.getRenderState().viewport.rightIndex).toBeLessThan(initialRight);

			// ArrowRight pans forward
			const afterLeft = controller.getRenderState().viewport.rightIndex;
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
			expect(controller.getRenderState().viewport.rightIndex).toBeCloseTo(afterLeft + 5, 5);

			// '+' zooms in smoothly
			window.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
			await waitFrames(15);
			const afterPlus = controller.getRenderState().viewport.candleStep;
			expect(afterPlus).toBeGreaterThan(initialStep);

			// '-' zooms out smoothly
			window.dispatchEvent(new KeyboardEvent('keydown', { key: '-', bubbles: true }));
			await waitFrames(15);
			expect(controller.getRenderState().viewport.candleStep).toBeLessThan(afterPlus);

			// 'R' resets Viewport
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
			expect(controller.getRenderState().viewport.rightIndex).toBe(initialRight);
			expect(controller.getRenderState().viewport.candleStep).toBe(initialStep);

			// Events originating from a focused input must be ignored
			input.focus();
			input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
			input.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
			await waitFrames(5);
			expect(controller.getRenderState().viewport.rightIndex).toBe(initialRight);
			expect(controller.getRenderState().viewport.candleStep).toBe(initialStep);
		} finally {
			input.remove();
			host.remove();
		}
	});

	it('supports basic touch single-finger pan and two-finger pinch zoom', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const controller = new ChartController();
			await render(CandlestickChart, {
				target: host,
				props: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles(),
					controller
				}
			});

			await nextPaint();
			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();

			// Single-finger touch pan
			const xBefore = controller.indexToX(39);
			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 10,
					pointerType: 'touch',
					clientX: rect.left + 300,
					clientY: rect.top + 200,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 10,
					pointerType: 'touch',
					clientX: rect.left + 390,
					clientY: rect.top + 200,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 10,
					pointerType: 'touch',
					clientX: rect.left + 390,
					clientY: rect.top + 200,
					bubbles: true
				})
			);
			expect(controller.indexToX(39)).toBeCloseTo(xBefore + 90, 3);

			// Two-finger pinch-out zooms in
			const stepBeforePinch = controller.getRenderState().viewport.candleStep;
			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 11,
					pointerType: 'touch',
					clientX: rect.left + 300,
					clientY: rect.top + 200,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 12,
					pointerType: 'touch',
					clientX: rect.left + 400,
					clientY: rect.top + 200,
					bubbles: true
				})
			);
			// Spread fingers apart from 100px to 180px
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 11,
					pointerType: 'touch',
					clientX: rect.left + 260,
					clientY: rect.top + 200,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 12,
					pointerType: 'touch',
					clientX: rect.left + 440,
					clientY: rect.top + 200,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 11,
					pointerType: 'touch',
					clientX: rect.left + 260,
					clientY: rect.top + 200,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 12,
					pointerType: 'touch',
					clientX: rect.left + 440,
					clientY: rect.top + 200,
					bubbles: true
				})
			);
			expect(controller.getRenderState().viewport.candleStep).toBeGreaterThan(stepBeforePinch);
		} finally {
			host.remove();
		}
	});

	it('toggles Auto and Log Price Scale buttons and persists them in localStorage across reloads', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const controller1 = new ChartController();
			const mounted1 = await render(CandlestickChart, {
				target: host,
				props: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles(),
					controller: controller1
				}
			});

			const autoBtn1 = page.getByTestId('toggle-auto');
			const logBtn1 = page.getByTestId('toggle-log');

			await expect.element(autoBtn1).toHaveAttribute('aria-pressed', 'true');
			await expect.element(logBtn1).toHaveAttribute('aria-pressed', 'false');

			await autoBtn1.click();
			await logBtn1.click();
			await nextPaint();

			await expect.element(autoBtn1).toHaveAttribute('aria-pressed', 'false');
			await expect.element(logBtn1).toHaveAttribute('aria-pressed', 'true');
			expect(controller1.getRenderState().priceScale.autoFit).toBe(false);
			expect(controller1.getRenderState().priceScale.mode).toBe('log');

			// Unmount and remount fresh instance (simulates page reload)
			await mounted1.unmount();

			const controller2 = new ChartController();
			await render(CandlestickChart, {
				target: host,
				props: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles(),
					controller: controller2
				}
			});
			await nextPaint();

			const autoBtn2 = page.getByTestId('toggle-auto');
			const logBtn2 = page.getByTestId('toggle-log');
			await expect.element(autoBtn2).toHaveAttribute('aria-pressed', 'false');
			await expect.element(logBtn2).toHaveAttribute('aria-pressed', 'true');
			expect(controller2.getRenderState().priceScale.autoFit).toBe(false);
			expect(controller2.getRenderState().priceScale.mode).toBe('log');
		} finally {
			host.remove();
		}
	});
});
