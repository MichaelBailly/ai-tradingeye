import { slotX, slotAtX, scaleY, priceAtY } from '#lib/chart/chart.test-support.ts';
import '../../routes/layout.css';
import {
	testDrawingEditing,
	testIndicatorSettings
} from '#lib/components/chartFixtures.test-support.ts';
import { get } from 'svelte/store';
import { page } from 'vitest/browser';
import { beforeEach, describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { ChartController, DEFAULT_RIGHT_OFFSET_SLOTS } from '#lib/chart/controller.ts';
import { indexToTimestamp } from '#lib/chart/drawings.ts';
import { PRICE_SCALE_STORAGE_KEY, RECTANGLE_STYLE_STORAGE_KEY } from '#lib/chart/preferences.ts';
import { DEFAULT_APPLIED_INDICATOR_SETTINGS } from '#lib/indicators/appliedSettings.ts';
import type {
	Drawing,
	DrawingDraft,
	DrawingTool,
	RectangleDraft,
	RectangleDrawing
} from '#lib/types/drawings.ts';
import type { Candle } from '#lib/types/market.ts';
import CandlestickChart from './CandlestickChart.svelte';

function panByPixels(controller: ChartController, dx: number, dy = 0) {
	controller.interact({
		type: 'pointerdown',
		pointerId: 91,
		pointerType: 'mouse',
		button: 0,
		x: 20,
		y: 20
	});
	controller.interact({
		type: 'pointermove',
		pointerId: 91,
		pointerType: 'mouse',
		x: 20 + dx,
		y: 20 + dy
	});
	controller.interact({ type: 'pointerup', pointerId: 91, x: 20 + dx, y: 20 + dy });
}
function panBySlots(controller: ChartController, deltaSlots: number) {
	const step = controller.getRenderState().viewport.candleStep;
	panByPixels(controller, -deltaSlots * step);
}
function resetViewport(controller: ChartController) {
	controller.interact({ type: 'keydown', key: 'R' });
}
function resetPriceScale(controller: ChartController) {
	const { layout } = controller.getRenderState();
	controller.interact({ type: 'dblclick', x: layout.plotWidth + 20, y: 100 });
}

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
		window.localStorage.removeItem(RECTANGLE_STYLE_STORAGE_KEY);
	});
	it('copies and pastes a selected Drawing with a 20-pixel screen offset', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const candles = makeSampleCandles();
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			const source: RectangleDrawing = {
				locked: false,
				id: 'rectangle-copy-source',
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: candles[22].openTime, price: candles[30].high },
					{ time: candles[32].openTime, price: candles[30].low }
				],
				style: {
					borderColor: '#2962ff',
					borderOpacity: 0.8,
					borderWidth: 3,
					fillColor: '#26a69a',
					fillOpacity: 0.4
				},
				createdAt: 1,
				updatedAt: 1
			};
			const created: DrawingDraft[] = [];

			const editing = testDrawingEditing({
				instrument: source.instrument,
				drawings: [source],
				onCreate: (input) => created.push(input)
			});
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: source.instrument,
					timeframe: '1D',
					candles,
					magnetMode: { enabled: true, strength: 'strong' },
					controller,
					editing,
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();
			editing.select(source.id);

			const expectedPoints = source.points.map((point) => ({
				time: indexToTimestamp(
					slotAtX(
						controller,
						slotX(
							controller,
							Math.round(
								(point.time - candles[0].openTime) / (candles[1].openTime - candles[0].openTime)
							)
						) + 20
					),
					candles,
					'1D'
				),
				price: priceAtY(controller, scaleY(controller, point.price) + 20)
			}));

			window.dispatchEvent(
				new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true })
			);
			window.dispatchEvent(
				new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true })
			);
			await nextPaint();

			expect(created).toEqual([
				{
					instrument: source.instrument,
					locked: false,
					type: 'rectangle',
					points: expectedPoints,
					style: source.style
				}
			]);
			expect(controller.getRenderState().selectedDrawingId).not.toBe(source.id);
		} finally {
			host.remove();
		}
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
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles(),
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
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
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles(),
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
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
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles(),
					controller,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
				}
			});

			await nextPaint();
			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();

			// 1. Mouse wheel vertical scroll up => cursor-anchored zoom in
			const anchorOffsetX = 300;
			const anchorIndexBefore = slotAtX(controller, anchorOffsetX);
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
			expect(slotAtX(controller, anchorOffsetX)).toBeCloseTo(anchorIndexBefore, 3);

			// 2. Trackpad pinch (ctrlKey + deltaY > 0 => zoom out anchored at cursor)
			const pinchOffsetX = 420;
			const pinchIndexBefore = slotAtX(controller, pinchOffsetX);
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
			expect(slotAtX(controller, pinchOffsetX)).toBeCloseTo(pinchIndexBefore, 3);

			// 3. Trackpad two-finger horizontal swipe (deltaX) => 1:1 horizontal pan
			const xBeforeSwipe = slotX(controller, 39);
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
			expect(slotX(controller, 39)).toBeCloseTo(xBeforeSwipe - 80, 3);
		} finally {
			host.remove();
		}
	});

	it('preserves historical Viewport center timestamp when timeframe and candles switch', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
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
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: dailyCandles,
					controller,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
				}
			});

			await nextPaint();

			// Scroll back into history around day 40
			const initialState = controller.getRenderState();
			const halfPlotSlots = initialState.layout.plotWidth / 2 / initialState.viewport.candleStep;
			const targetTimestamp = dailyCandles[40].openTime;
			panBySlots(controller, 40 + halfPlotSlots - 0.5 - initialState.viewport.rightIndex);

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
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '4H',
				candles: fourHourCandles,
				controller
			});
			await nextPaint();

			const afterState = controller.getRenderState();
			const centerIndex = Math.round(slotAtX(controller, afterState.layout.plotWidth / 2));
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
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));

		try {
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					controller,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
				}
			});

			await nextPaint();

			// Default fallback: latest Forming Candle
			await expect
				.element(page.getByTestId('legend-instrument'))
				.toHaveTextContent('KRAKEN:BTC/USD');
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
			const targetX = slotX(controller, hoveredIndex);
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
			await expect.element(page.getByTestId('legend-change')).toHaveTextContent('+450.00 (+1.01%)');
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

	it('falls back to the Forming Candle OHLCV and Indicator readouts when hovering a projected future slot', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const candles = makeSampleCandles();
			const latest = candles[candles.length - 1];
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			const indicatorSettings = testIndicatorSettings({
				bollinger: {
					...DEFAULT_APPLIED_INDICATOR_SETTINGS.bollinger,
					enabled: true
				},
				rsi: {
					...DEFAULT_APPLIED_INDICATOR_SETTINGS.rsi,
					enabled: true
				}
			});

			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					controller,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings
				}
			});
			await nextPaint();

			const latestBollingerText = host.querySelector(
				'[data-testid="bollinger-readout"]'
			)!.textContent;
			const latestRsiText = host.querySelector('[data-testid="rsi-readout"]')!.textContent;
			const latestOpenText = latest.open.toLocaleString('en-US', {
				minimumFractionDigits: 1,
				maximumFractionDigits: 1
			});

			// First hover an earlier candle so the readouts move away from the Forming Candle
			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();
			const earlierIndex = 30;
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					clientX: rect.left + slotX(controller, earlierIndex),
					clientY: rect.top + 150,
					bubbles: true
				})
			);
			await nextPaint();
			expect(controller.getRenderState().crosshair?.candleIndex).toBe(earlierIndex);
			expect(host.querySelector('[data-testid="bollinger-readout"]')!.textContent).not.toBe(
				latestBollingerText
			);
			expect(host.querySelector('[data-testid="rsi-readout"]')!.textContent).not.toBe(
				latestRsiText
			);

			// Move pointer into a projected future slot past the Forming Candle
			const futureSlot = candles.length + 3;
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					clientX: rect.left + slotX(controller, futureSlot),
					clientY: rect.top + 150,
					bubbles: true
				})
			);
			await nextPaint();

			const futureCrosshair = controller.getRenderState().crosshair;
			expect(futureCrosshair).not.toBeNull();
			expect(futureCrosshair!.slotIndex).toBe(futureSlot);
			expect(futureCrosshair!.candleIndex).toBeNull();
			expect(futureCrosshair!.candle).toBeNull();
			await expect.element(page.getByTestId('legend-open')).toHaveTextContent(latestOpenText);
			expect(host.querySelector('[data-testid="bollinger-readout"]')!.textContent).toBe(
				latestBollingerText
			);
			expect(host.querySelector('[data-testid="rsi-readout"]')!.textContent).toBe(latestRsiText);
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
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles(),
					controller,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
				}
			});

			await nextPaint();
			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();
			const layout = controller.getRenderState().layout;

			// 1. Click-and-drag pan on plot area (1:1 tracking, including into future space)
			const xBeforeDrag = slotX(controller, 39);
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
			expect(slotX(controller, 39)).toBeCloseTo(xBeforeDrag - 140, 3);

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
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles(),
					controller,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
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
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles(),
					controller,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
				}
			});

			await nextPaint();
			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();

			// Single-finger touch pan
			const xBefore = slotX(controller, 39);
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
			expect(slotX(controller, 39)).toBeCloseTo(xBefore + 90, 3);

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
			const controller1 = new ChartController(testDrawingEditing({ instrument: '' }));
			const mounted1 = await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles(),
					controller: controller1,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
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

			const controller2 = new ChartController(testDrawingEditing({ instrument: '' }));
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles(),
					controller: controller2,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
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
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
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

	it('refreshes hovered OHLCV legend immediately on a live Forming Candle update without moving the pointer', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		const candles = makeSampleCandles();
		const formingIndex = candles.length - 1;
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));

		try {
			const screen = await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					priceDecimals: 1,
					controller,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
				}
			});

			await nextPaint();

			// Hover directly over the Forming Candle
			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();
			const formingX = slotX(controller, formingIndex);
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					clientX: rect.left + formingX,
					clientY: rect.top + 200,
					bubbles: true
				})
			);
			await nextPaint();

			expect(controller.getRenderState().crosshair?.candleIndex).toBe(formingIndex);

			// Push a live Forming Candle update without moving the pointer
			const updatedCandles = candles.slice();
			updatedCandles[formingIndex] = {
				...candles[formingIndex],
				high: 49999.5,
				close: 49500.5,
				volume: 9876
			};

			await screen.rerender({
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				candles: updatedCandles,
				priceDecimals: 1,
				controller
			});
			await nextPaint();

			await expect.element(page.getByTestId('legend-high')).toHaveTextContent('49,999.5');
			await expect.element(page.getByTestId('legend-close')).toHaveTextContent('49,500.5');
		} finally {
			host.remove();
		}
	});

	it('zooms the Price Scale vertically on trackpad two-finger vertical scroll over the Price Scale without affecting the Time Scale', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: makeSampleCandles(),
					controller,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
				}
			});

			await nextPaint();
			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();
			const layout = controller.getRenderState().layout;
			const priceScaleX = rect.left + layout.plotWidth + 20;
			const priceScaleY = rect.top + 200;

			const initialState = controller.getRenderState();
			const initialSpan = initialState.priceScale.max - initialState.priceScale.min;
			const initialStep = initialState.viewport.candleStep;
			const initialRightIndex = initialState.viewport.rightIndex;
			expect(initialState.priceScale.autoFit).toBe(true);

			// 1. Two-finger vertical scroll up (deltaY < 0) over Price Scale => zoom IN vertically (narrower price span)
			canvas.dispatchEvent(
				new WheelEvent('wheel', {
					deltaX: 8,
					deltaY: -120,
					clientX: priceScaleX,
					clientY: priceScaleY,
					bubbles: true,
					cancelable: true
				})
			);
			await waitFrames(5);

			const afterZoomIn = controller.getRenderState();
			const spanAfterZoomIn = afterZoomIn.priceScale.max - afterZoomIn.priceScale.min;
			expect(afterZoomIn.priceScale.autoFit).toBe(false);
			expect(spanAfterZoomIn).toBeLessThan(initialSpan);
			expect(afterZoomIn.viewport.candleStep).toBeCloseTo(initialStep, 5);
			expect(afterZoomIn.viewport.rightIndex).toBeCloseTo(initialRightIndex, 5);

			// 2. Two-finger vertical scroll down (deltaY > 0) over Price Scale => zoom OUT vertically (wider price span)
			canvas.dispatchEvent(
				new WheelEvent('wheel', {
					deltaX: -12,
					deltaY: 240,
					clientX: priceScaleX,
					clientY: priceScaleY,
					bubbles: true,
					cancelable: true
				})
			);
			await waitFrames(5);

			const afterZoomOut = controller.getRenderState();
			const spanAfterZoomOut = afterZoomOut.priceScale.max - afterZoomOut.priceScale.min;
			expect(spanAfterZoomOut).toBeGreaterThan(initialSpan);
			expect(afterZoomOut.viewport.candleStep).toBeCloseTo(initialStep, 5);
			expect(afterZoomOut.viewport.rightIndex).toBeCloseTo(initialRightIndex, 5);

			// 3. Works in log Price Scale mode too (keeps min > 0 and narrows span on scroll up)
			controller.setPriceScaleMode('log');
			resetPriceScale(controller);
			const logBefore = controller.getRenderState().priceScale;
			const logRatioBefore = logBefore.max / logBefore.min;

			canvas.dispatchEvent(
				new WheelEvent('wheel', {
					deltaY: -100,
					clientX: priceScaleX,
					clientY: priceScaleY,
					bubbles: true,
					cancelable: true
				})
			);
			await waitFrames(5);

			const logAfter = controller.getRenderState().priceScale;
			expect(logAfter.autoFit).toBe(false);
			expect(logAfter.min).toBeGreaterThan(0);
			expect(logAfter.max / logAfter.min).toBeLessThan(logRatioBefore);
		} finally {
			host.remove();
		}
	});

	it('pans both horizontally and vertically when clicking and dragging the plot area', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			const candles = makeSampleCandles();
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					controller,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
				}
			});

			await nextPaint();
			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();
			const refPrice = candles[39].close;

			const xBefore = slotX(controller, 39);
			const yBefore = scaleY(controller, refPrice);
			await expect.element(page.getByTestId('toggle-auto')).toHaveAttribute('aria-pressed', 'true');

			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 40,
					button: 0,
					clientX: rect.left + 400,
					clientY: rect.top + 200,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 40,
					clientX: rect.left + 320,
					clientY: rect.top + 290,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 40,
					clientX: rect.left + 320,
					clientY: rect.top + 290,
					bubbles: true
				})
			);
			await nextPaint();

			expect(slotX(controller, 39)).toBeCloseTo(xBefore - 80, 3);
			expect(scaleY(controller, refPrice)).toBeCloseTo(yBefore + 90, 3);
			expect(controller.getRenderState().priceScale.autoFit).toBe(false);
			await expect
				.element(page.getByTestId('toggle-auto'))
				.toHaveAttribute('aria-pressed', 'false');
		} finally {
			host.remove();
		}
	});

	it('renders Rectangles behind Candles in linear & log modes, supports future slots & higher-TF min width, and does not affect Auto Price Scale', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const candles = makeSampleCandles();
			const baseController = new ChartController(testDrawingEditing({ instrument: '' }));
			const baseRes = await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					controller: baseController,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();
			const baselineScale = { ...baseController.getRenderState().priceScale };
			await baseRes.unmount();

			// 1) Rectangle overlapping bullish candle #30 (to test z-order behind Candles) + extending into future slot +4
			const candle30 = candles[30];
			const lastCandle = candles[candles.length - 1];
			const futureTimestamp = lastCandle.openTime + 4 * 86400;
			// 2) Same-day 1H Rectangle on 1D chart (both timestamps inside candle #20 -> must clamp to >= 6px visible width)
			const candle20 = candles[20];
			// 3) Extreme off-range Rectangle that must NOT alter Auto Price Scale
			const drawings: RectangleDrawing[] = [
				{
					locked: false,
					id: 'rect-main',
					instrument: 'KRAKEN:BTC/USD',
					type: 'rectangle',
					points: [
						{ time: candles[28].openTime, price: candle30.open - 300 },
						{ time: futureTimestamp, price: candle30.close + 300 }
					],
					style: {
						borderColor: '#ff00ff',
						borderOpacity: 1,
						borderWidth: 2,
						fillColor: '#ff00ff',
						fillOpacity: 0.6
					},
					createdAt: 1,
					updatedAt: 1
				},
				{
					locked: false,
					id: 'rect-narrow',
					instrument: 'KRAKEN:BTC/USD',
					type: 'rectangle',
					points: [
						{ time: candle20.openTime + 3600, price: candle20.low - 100 },
						{ time: candle20.openTime + 7200, price: candle20.high + 100 }
					],
					style: {
						borderColor: '#ffaa00',
						borderOpacity: 1,
						borderWidth: 2,
						fillColor: '#ffaa00',
						fillOpacity: 0.8
					},
					createdAt: 2,
					updatedAt: 2
				},
				{
					locked: false,
					id: 'rect-extreme',
					instrument: 'KRAKEN:BTC/USD',
					type: 'rectangle',
					points: [
						{ time: candles[25].openTime, price: 1 },
						{ time: candles[35].openTime, price: 999999 }
					],
					style: {
						borderColor: '#00ff00',
						borderOpacity: 0.5,
						borderWidth: 1,
						fillColor: '#00ff00',
						fillOpacity: 0.1
					},
					createdAt: 3,
					updatedAt: 3
				}
			];

			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					controller,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: drawings }),
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();

			// Auto Price Scale must match baseline strictly (unaffected by rect-extreme)
			const stateLinear = controller.getRenderState();
			expect(stateLinear.priceScale.autoFit).toBe(true);
			expect(stateLinear.priceScale.min).toBeCloseTo(baselineScale.min, 5);
			expect(stateLinear.priceScale.max).toBeCloseTo(baselineScale.max, 5);

			const canvas = host.querySelector('canvas')!;
			const ctx = canvas.getContext('2d')!;
			const dpr = Math.max(1, window.devicePixelRatio || 1);

			const samplePixel = (cssX: number, cssY: number) => {
				const px = Math.round(cssX * dpr);
				const py = Math.round(cssY * dpr);
				const data = ctx.getImageData(px, py, 1, 1).data;
				return { r: data[0], g: data[1], b: data[2] };
			};

			// Z-order check: at the center of bullish candle #30 body, pixel must be crisp bullish (#26a69a = 38,166,154), NOT tinted magenta
			const c30X = slotX(controller, 30);
			const c30MidY = scaleY(controller, (candle30.open + candle30.close) / 2);
			const candlePixel = samplePixel(c30X, c30MidY);
			expect(candlePixel.g).toBeGreaterThan(140);
			expect(candlePixel.r).toBeLessThan(70);

			// Future-slot check: at slot (lastIndex + 2), inside rect-main's price band, pixel must show magenta fill (r > 120, b > 120, g < 60)
			const futureX = slotX(controller, candles.length - 1 + 2);
			const futurePixel = samplePixel(futureX, c30MidY);
			expect(futurePixel.r).toBeGreaterThan(120);
			expect(futurePixel.b).toBeGreaterThan(120);
			expect(futurePixel.g).toBeLessThan(60);

			// Higher-TF minimum width check: scan across candle #20's X above candle20.high (where rect-narrow extends)
			const c20X = slotX(controller, 20);
			const aboveC20Y = scaleY(controller, candle20.high + 60);
			let orangePixels = 0;
			for (let dx = -5; dx <= 5; dx++) {
				const p = samplePixel(c20X + dx, aboveC20Y);
				if (p.r > 150 && p.g > 100 && p.b < 60) orangePixels++;
			}
			expect(orangePixels).toBeGreaterThanOrEqual(6);

			// Log Price Scale mode check: renders without error and still shows magenta fill in future slot
			controller.setPriceScaleMode('log');
			await nextPaint();
			const logFutureY = scaleY(controller, (candle30.open + candle30.close) / 2);
			const logFuturePixel = samplePixel(futureX, logFutureY);
			expect(logFuturePixel.r).toBeGreaterThan(120);
			expect(logFuturePixel.b).toBeGreaterThan(120);
		} finally {
			host.remove();
		}
	});

	it('creates a Rectangle with pointer-drag preview, future-slot snapping, exact price, auto-return to Pointer, and Escape cancel', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const candles = makeSampleCandles();
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			const created: Array<{
				type: 'rectangle';
				points: [{ time: number; price: number }, { time: number; price: number }];
			}> = [];
			const toolChanges: DrawingTool[] = [];

			const editing = testDrawingEditing({
				instrument: 'KRAKEN:BTC/USD',
				onCreate: (input) => {
					if (input.type === 'rectangle') created.push(input);
				}
			});
			editing.setActiveTool('rectangle');
			let previousActiveTool = get(editing).activeTool;
			editing.subscribe((state) => {
				if (state.activeTool !== previousActiveTool) {
					previousActiveTool = state.activeTool;
					toolChanges.push(state.activeTool);
				}
			});
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					controller,
					editing,
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();

			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();

			// Corner 1 near slot 32
			const x1 = slotX(controller, 32) + 2;
			const y1 = 140;
			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 1,
					button: 0,
					clientX: rect.left + x1,
					clientY: rect.top + y1,
					bubbles: true
				})
			);

			await nextPaint();
			expect(controller.getRenderState().draftDrawing).not.toBeNull();

			// Move pointer -> live preview updates
			const xMid = slotX(controller, 36);
			const yMid = 260;
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 1,
					clientX: rect.left + xMid,
					clientY: rect.top + yMid,
					bubbles: true
				})
			);
			await nextPaint();
			expect(controller.getRenderState().draftDrawing?.points[1]?.time).toBe(candles[36].openTime);

			// Escape cancels mid-placement
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
			await nextPaint();
			expect(controller.getRenderState().draftDrawing).toBeNull();
			expect(created).toHaveLength(0);
			canvas.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 1,
					clientX: rect.left + xMid,
					clientY: rect.top + yMid,
					bubbles: true
				})
			);

			// Now place a real Rectangle extending into future slot (lastIndex + 3)
			const futureSlot = candles.length - 1 + 3;
			const x2 = slotX(controller, futureSlot) - 1;
			const y2 = 280;
			const expectedPrice1 = priceAtY(controller, y1);
			const expectedPrice2 = priceAtY(controller, y2);

			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 2,
					button: 0,
					clientX: rect.left + x1,
					clientY: rect.top + y1,
					bubbles: true
				})
			);

			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 2,
					clientX: rect.left + x2,
					clientY: rect.top + y2,
					bubbles: true
				})
			);

			canvas.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 2,
					button: 0,
					clientX: rect.left + x2,
					clientY: rect.top + y2,
					bubbles: true
				})
			);
			await nextPaint();

			expect(controller.getRenderState().draftDrawing).toBeNull();
			expect(controller.getRenderState().activeTool).toBe('pointer');
			expect(toolChanges).toContain('pointer');
			expect(created).toHaveLength(1);
			expect(created[0].points[0].time).toBe(candles[32].openTime);
			expect(created[0].points[1].time).toBe(candles[candles.length - 1].openTime + 3 * 86400);
			expect(created[0].points[0].price).toBeCloseTo(expectedPrice1, 4);
			expect(created[0].points[1].price).toBeCloseTo(expectedPrice2, 4);
		} finally {
			host.remove();
		}
	});

	it.each([false, true])(
		'hit-tests, layers, moves and deletes Drawings with Night Drive=%s',
		async (nightDrive) => {
			const host = document.createElement('div');
			host.style.width = '900px';
			host.style.height = '500px';
			document.body.appendChild(host);

			try {
				const candles = makeSampleCandles();
				const controller = new ChartController(testDrawingEditing({ instrument: '' }));
				const candle30 = candles[30];
				const candleMidPrice = (candle30.open + candle30.close) / 2;

				// Place rect-a so its north edge passes right across bullish candle #30's body
				// so handle 'n' sits directly on top of candle #30 (verifying handles render on top of Candles)
				const rectA: RectangleDrawing = {
					locked: false,
					id: 'rect-a',
					instrument: 'KRAKEN:BTC/USD',
					type: 'rectangle',
					points: [
						{ time: candles[24].openTime, price: candleMidPrice },
						{ time: candles[36].openTime, price: candleMidPrice - 1200 }
					],
					style: {
						borderColor: '#2962ff',
						borderOpacity: 1,
						borderWidth: 2,
						fillColor: '#2962ff',
						fillOpacity: 0.25
					},
					createdAt: 1,
					updatedAt: 1
				};

				// Overlapping topmost rect-b whose left border sits inside rect-a's interior
				const rectB: RectangleDrawing = {
					locked: false,
					id: 'rect-b',
					instrument: 'KRAKEN:BTC/USD',
					type: 'rectangle',
					points: [
						{ time: candles[32].openTime, price: candleMidPrice + 500 },
						{ time: candles[37].openTime, price: candleMidPrice - 500 }
					],
					style: {
						borderColor: '#ff9800',
						borderOpacity: 1,
						borderWidth: 2,
						fillColor: '#ff9800',
						fillOpacity: 0.2
					},
					createdAt: 2,
					updatedAt: 2
				};

				const updates: Array<{
					id: string;
					points: [{ time: number; price: number }, { time: number; price: number }];
				}> = [];
				const deletes: string[] = [];

				const editing = testDrawingEditing({
					instrument: 'KRAKEN:BTC/USD',
					drawings: [rectA, rectB],
					onUpdate: (id, patch) => {
						if (patch.points && patch.points.length === 2)
							updates.push({ id, points: patch.points });
					},
					onDelete: (id) => deletes.push(id)
				});
				await render(CandlestickChart, {
					target: host,
					props: {
						nightDrive,
						instrument: 'KRAKEN:BTC/USD',
						timeframe: '1D',
						candles,
						controller,
						editing,
						indicatorSettings: testIndicatorSettings()
					}
				});
				await nextPaint();

				const canvas = host.querySelector('canvas')!;
				const rect = canvas.getBoundingClientRect();
				const ctx = canvas.getContext('2d')!;
				const dpr = Math.max(1, window.devicePixelRatio || 1);

				const samplePixel = (cssX: number, cssY: number) => {
					const data = ctx.getImageData(Math.round(cssX * dpr), Math.round(cssY * dpr), 1, 1).data;
					return { r: data[0], g: data[1], b: data[2] };
				};

				const geomA = controller.getDrawingGeometry('rect-a')!;
				expect(geomA).not.toBeNull();

				// 1. Dragging inside UNSELECTED rect-a interior pans Viewport normally and does NOT select or move rect-a
				const interiorX = (geomA.left + geomA.right) / 2 - 20;
				const interiorY = (geomA.top + geomA.bottom) / 2;
				const rightIndexBeforePan = controller.getRenderState().viewport.rightIndex;

				canvas.dispatchEvent(
					new PointerEvent('pointerdown', {
						pointerId: 10,
						button: 0,
						clientX: rect.left + interiorX,
						clientY: rect.top + interiorY,
						bubbles: true
					})
				);
				canvas.dispatchEvent(
					new PointerEvent('pointermove', {
						pointerId: 10,
						clientX: rect.left + interiorX - 40,
						clientY: rect.top + interiorY,
						bubbles: true
					})
				);
				canvas.dispatchEvent(
					new PointerEvent('pointerup', {
						pointerId: 10,
						clientX: rect.left + interiorX - 40,
						clientY: rect.top + interiorY,
						bubbles: true
					})
				);
				await nextPaint();

				expect(controller.getRenderState().selectedDrawingId).toBeNull();
				expect(controller.getRenderState().viewport.rightIndex).toBeGreaterThan(
					rightIndexBeforePan
				);
				expect(updates).toHaveLength(0);

				// Reset viewport for predictable coordinates
				resetViewport(controller);
				await nextPaint();
				const geomAFresh = controller.getDrawingGeometry('rect-a')!;

				// 2. Clicking rect-a's left border selects rect-a (without firing a PATCH update)
				canvas.dispatchEvent(
					new PointerEvent('pointerdown', {
						pointerId: 11,
						button: 0,
						clientX: rect.left + geomAFresh.left,
						clientY: rect.top + (geomAFresh.top + geomAFresh.bottom) / 2,
						bubbles: true
					})
				);
				canvas.dispatchEvent(
					new PointerEvent('pointerup', {
						pointerId: 11,
						clientX: rect.left + geomAFresh.left,
						clientY: rect.top + (geomAFresh.top + geomAFresh.bottom) / 2,
						bubbles: true
					})
				);
				await nextPaint();

				expect(controller.getRenderState().selectedDrawingId).toBe('rect-a');
				expect(updates).toHaveLength(0);

				// 3. Handle 'n' (midpoint of top edge of rect-a, at candle #30 center X and candleMidPrice Y)
				// must render crisp white handle fill ON TOP of bullish candle #30
				const northHandleX = (geomAFresh.left + geomAFresh.right) / 2;
				const northHandleY = geomAFresh.top;
				const handlePixel = samplePixel(northHandleX, northHandleY);
				expect(handlePixel.r).toBeGreaterThan(220);
				expect(handlePixel.g).toBeGreaterThan(220);
				expect(handlePixel.b).toBeGreaterThan(220);

				// 4. Reverse z-order: clicking rect-b's left border (which lies inside selected rect-a's interior) selects rect-b
				const geomB = controller.getDrawingGeometry('rect-b')!;
				const overlapY = (geomAFresh.top + geomB.bottom) / 2;
				canvas.dispatchEvent(
					new PointerEvent('pointerdown', {
						pointerId: 12,
						button: 0,
						clientX: rect.left + geomB.left,
						clientY: rect.top + overlapY,
						bubbles: true
					})
				);
				canvas.dispatchEvent(
					new PointerEvent('pointerup', {
						pointerId: 12,
						clientX: rect.left + geomB.left,
						clientY: rect.top + overlapY,
						bubbles: true
					})
				);
				await nextPaint();
				expect(controller.getRenderState().selectedDrawingId).toBe('rect-b');

				// 5. Dragging inside ALREADY-SELECTED rect-b's interior moves rect-b and persists on pointerup
				const geomBBeforeMove = controller.getDrawingGeometry('rect-b')!;
				const moveStartX = (geomBBeforeMove.left + geomBBeforeMove.right) / 2;
				const moveStartY =
					geomBBeforeMove.top + (geomBBeforeMove.bottom - geomBBeforeMove.top) * 0.25;
				const stepPx = controller.getRenderState().viewport.candleStep;

				canvas.dispatchEvent(
					new PointerEvent('pointerdown', {
						pointerId: 13,
						button: 0,
						clientX: rect.left + moveStartX,
						clientY: rect.top + moveStartY,
						bubbles: true
					})
				);
				canvas.dispatchEvent(
					new PointerEvent('pointermove', {
						pointerId: 13,
						clientX: rect.left + moveStartX + stepPx * 2,
						clientY: rect.top + moveStartY - 30,
						bubbles: true
					})
				);
				canvas.dispatchEvent(
					new PointerEvent('pointerup', {
						pointerId: 13,
						clientX: rect.left + moveStartX + stepPx * 2,
						clientY: rect.top + moveStartY - 30,
						bubbles: true
					})
				);
				await nextPaint();

				expect(updates).toHaveLength(1);
				expect(updates[0].id).toBe('rect-b');
				expect(updates[0].points[0].time).toBe(candles[34].openTime);
				expect(updates[0].points[1].time).toBe(candles[39].openTime);
				expect(updates[0].points[0].price).toBeGreaterThan(rectB.points[0].price);

				// 6. Escape deselects active Rectangle
				window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
				await nextPaint();
				expect(controller.getRenderState().selectedDrawingId).toBeNull();

				// 7. Re-select rect-a, click empty chart space -> deselects
				canvas.dispatchEvent(
					new PointerEvent('pointerdown', {
						pointerId: 14,
						button: 0,
						clientX: rect.left + geomAFresh.left,
						clientY: rect.top + (geomAFresh.top + geomAFresh.bottom) / 2,
						bubbles: true
					})
				);
				canvas.dispatchEvent(
					new PointerEvent('pointerup', {
						pointerId: 14,
						clientX: rect.left + geomAFresh.left,
						clientY: rect.top + (geomAFresh.top + geomAFresh.bottom) / 2,
						bubbles: true
					})
				);
				expect(controller.getRenderState().selectedDrawingId).toBe('rect-a');

				canvas.dispatchEvent(
					new PointerEvent('pointerdown', {
						pointerId: 15,
						button: 0,
						clientX: rect.left + 20,
						clientY: rect.top + 20,
						bubbles: true
					})
				);
				canvas.dispatchEvent(
					new PointerEvent('pointerup', {
						pointerId: 15,
						clientX: rect.left + 20,
						clientY: rect.top + 20,
						bubbles: true
					})
				);
				expect(controller.getRenderState().selectedDrawingId).toBeNull();

				// 8. Select rect-a again; Backspace inside editable input is suppressed; Delete on window deletes it
				editing.select('rect-a');
				const input = document.createElement('input');
				host.appendChild(input);
				input.focus();
				input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
				expect(deletes).toHaveLength(0);
				expect(controller.getRenderState().selectedDrawingId).toBe('rect-a');

				window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
				expect(deletes).toEqual(['rect-a']);
				expect(controller.getRenderState().selectedDrawingId).toBeNull();
			} finally {
				host.remove();
			}
		}
	);

	it('resizes via 8 handles including flipping past opposite edge, future-slot snapping, and log-scale clamping', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const candles = makeSampleCandles();
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			const c30 = candles[30];
			const rectDrawing: RectangleDrawing = {
				locked: false,
				id: 'rect-resize',
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: candles[25].openTime, price: c30.high + 200 },
					{ time: candles[35].openTime, price: c30.low - 200 }
				],
				style: {
					borderColor: '#2962ff',
					borderOpacity: 1,
					borderWidth: 1,
					fillColor: '#2962ff',
					fillOpacity: 0.2
				},
				createdAt: 1,
				updatedAt: 1
			};

			const updates: Array<{
				id: string;
				points: [{ time: number; price: number }, { time: number; price: number }];
			}> = [];

			const editing = testDrawingEditing({
				instrument: 'KRAKEN:BTC/USD',
				drawings: [rectDrawing],
				onUpdate: (id, patch) => {
					if (patch.points && patch.points.length === 2) updates.push({ id, points: patch.points });
				}
			});
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					controller,
					editing,
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();

			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();

			// Select rect-resize
			editing.select('rect-resize');
			await nextPaint();

			// 1. Drag 'e' (right edge) handle into future slot (lastIndex + 3)
			const geom1 = controller.getDrawingGeometry('rect-resize')!;
			const futureSlot = candles.length - 1 + 3;
			const futureX = slotX(controller, futureSlot);
			const midY = (geom1.top + geom1.bottom) / 2;

			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 20,
					button: 0,
					clientX: rect.left + geom1.right,
					clientY: rect.top + midY,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 20,
					clientX: rect.left + futureX,
					clientY: rect.top + midY,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 20,
					clientX: rect.left + futureX,
					clientY: rect.top + midY,
					bubbles: true
				})
			);
			await nextPaint();

			expect(updates).toHaveLength(1);
			const times1 = updates[0].points.map((p) => p.time).sort((a, b) => a - b);
			expect(times1[0]).toBe(candles[25].openTime);
			expect(times1[1]).toBe(candles[candles.length - 1].openTime + 3 * 86400);

			// 2. Drag 'se' corner past 'nw' corner (flip both horizontally and vertically)
			const geom2 = controller.getDrawingGeometry('rect-resize')!;
			const flippedSlotX = slotX(controller, 18);
			const flippedY = geom2.top - 40;
			const expectedFlippedPrice = priceAtY(controller, flippedY);

			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 21,
					button: 0,
					clientX: rect.left + geom2.right,
					clientY: rect.top + geom2.bottom,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 21,
					clientX: rect.left + flippedSlotX,
					clientY: rect.top + flippedY,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 21,
					clientX: rect.left + flippedSlotX,
					clientY: rect.top + flippedY,
					bubbles: true
				})
			);
			await nextPaint();

			expect(updates).toHaveLength(2);
			const times2 = updates[1].points.map((p) => p.time).sort((a, b) => a - b);
			const prices2 = updates[1].points.map((p) => p.price).sort((a, b) => a - b);
			expect(times2[0]).toBe(candles[18].openTime);
			expect(times2[1]).toBe(candles[25].openTime);
			expect(prices2[1]).toBeCloseTo(expectedFlippedPrice, 3);

			// 3. Log Price Scale mode: drag 's' handle far below plot bottom -> price stays strictly positive
			controller.setPriceScaleMode('log');
			await nextPaint();
			const geom3 = controller.getDrawingGeometry('rect-resize')!;
			const southHandleX = (geom3.left + geom3.right) / 2;

			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 22,
					button: 0,
					clientX: rect.left + southHandleX,
					clientY: rect.top + geom3.bottom,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 22,
					clientX: rect.left + southHandleX,
					clientY: rect.top + 1200,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 22,
					clientX: rect.left + southHandleX,
					clientY: rect.top + 1200,
					bubbles: true
				})
			);
			await nextPaint();

			expect(updates).toHaveLength(3);
			expect(updates[2].points[0].price).toBeGreaterThan(0);
			expect(updates[2].points[1].price).toBeGreaterThan(0);
		} finally {
			host.remove();
		}
	});

	it('renders a floating toolbar near the selected Rectangle, updates on pan, and clamps inside chart bounds', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const candles = makeSampleCandles();
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			const c30 = candles[30];
			const rectDrawing: RectangleDrawing = {
				locked: false,
				id: 'rect-toolbar-pos',
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: candles[25].openTime, price: c30.high + 200 },
					{ time: candles[35].openTime, price: c30.low - 200 }
				],
				style: {
					borderColor: '#2962ff',
					borderOpacity: 1,
					borderWidth: 2,
					fillColor: '#2962ff',
					fillOpacity: 0.2
				},
				createdAt: 1,
				updatedAt: 1
			};

			const editing = testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [rectDrawing] });
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					controller,
					editing,
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();

			// Hidden when nothing is selected
			expect(host.querySelector('[data-testid="rectangle-floating-toolbar"]')).toBeNull();

			// Select Rectangle -> floating toolbar renders near it inside chart container
			editing.select('rect-toolbar-pos');
			await nextPaint();

			const toolbar = host.querySelector<HTMLElement>('[data-testid="rectangle-floating-toolbar"]');
			expect(toolbar).not.toBeNull();

			const containerRect = host.querySelector('.chart-container')!.getBoundingClientRect();
			const toolbarRect1 = toolbar!.getBoundingClientRect();
			expect(toolbarRect1.left).toBeGreaterThanOrEqual(containerRect.left);
			expect(toolbarRect1.top).toBeGreaterThanOrEqual(containerRect.top);
			expect(toolbarRect1.right).toBeLessThanOrEqual(containerRect.right - 76);
			expect(toolbarRect1.bottom).toBeLessThanOrEqual(containerRect.bottom - 28);

			// Pan viewport right so Rectangle shifts left toward chart center -> toolbar follows left
			panByPixels(controller, -260);
			await nextPaint();

			const toolbarRect2 = toolbar!.getBoundingClientRect();
			expect(toolbarRect2.left).toBeLessThan(toolbarRect1.left);
			expect(toolbarRect2.left).toBeGreaterThanOrEqual(containerRect.left);
			expect(toolbarRect2.right).toBeLessThanOrEqual(containerRect.right - 76);

			// Pan far right so Rectangle goes past left edge -> toolbar clamps to left edge
			panByPixels(controller, -1000);
			await nextPaint();

			const toolbarRect3 = toolbar!.getBoundingClientRect();
			expect(toolbarRect3.left).toBeGreaterThanOrEqual(containerRect.left);
			expect(toolbarRect3.top).toBeGreaterThanOrEqual(containerRect.top);

			// Escape deselects -> toolbar disappears
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
			await nextPaint();
			expect(host.querySelector('[data-testid="rectangle-floating-toolbar"]')).toBeNull();
		} finally {
			host.remove();
		}
	});

	it('updates canvas live on border/fill color and opacity edits, suppresses chart shortcuts/deselection, and wires settings & delete buttons', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const candles = makeSampleCandles();
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			const c30 = candles[30];
			const rectDrawing: RectangleDrawing = {
				locked: false,
				id: 'rect-style-1',
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: candles[22].openTime, price: c30.high + 400 },
					{ time: candles[32].openTime, price: c30.low - 400 }
				],
				style: {
					borderColor: '#2962ff',
					borderOpacity: 1,
					borderWidth: 2,
					fillColor: '#2962ff',
					fillOpacity: 0.2
				},
				createdAt: 1,
				updatedAt: 1
			};

			const styleCommits: Array<{ id: string; style: RectangleDrawing['style'] }> = [];
			const settingsClicks: string[] = [];
			const deletes: string[] = [];

			const editing = testDrawingEditing({
				instrument: 'KRAKEN:BTC/USD',
				drawings: [rectDrawing],
				onUpdate: (id, patch) => {
					if (patch.style && 'borderColor' in patch.style)
						styleCommits.push({ id, style: patch.style });
				},
				onDelete: (id) => deletes.push(id)
			});
			let previousSettingsDrawingId = get(editing).settingsDrawingId;
			editing.subscribe((state) => {
				if (state.settingsDrawingId !== previousSettingsDrawingId) {
					previousSettingsDrawingId = state.settingsDrawingId;
					if (state.settingsDrawingId !== null) settingsClicks.push(state.settingsDrawingId);
				}
			});
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					controller,
					editing,
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();

			editing.select('rect-style-1');
			await nextPaint();

			const canvas = host.querySelector('canvas')!;
			const ctx = canvas.getContext('2d')!;
			const dpr = Math.max(1, window.devicePixelRatio || 1);
			const samplePixel = (cssX: number, cssY: number) => {
				const data = ctx.getImageData(Math.round(cssX * dpr), Math.round(cssY * dpr), 1, 1).data;
				return { r: data[0], g: data[1], b: data[2] };
			};

			const toolbar = host.querySelector(
				'[data-testid="rectangle-floating-toolbar"]'
			) as HTMLElement;
			const borderColorInput = host.querySelector(
				'[data-testid="toolbar-border-color"]'
			) as HTMLInputElement;
			const borderOpacityInput = host.querySelector(
				'[data-testid="toolbar-border-opacity"]'
			) as HTMLInputElement;
			const fillColorInput = host.querySelector(
				'[data-testid="toolbar-fill-color"]'
			) as HTMLInputElement;
			const fillOpacityInput = host.querySelector(
				'[data-testid="toolbar-fill-opacity"]'
			) as HTMLInputElement;
			const settingsBtn = host.querySelector(
				'[data-testid="toolbar-settings-btn"]'
			) as HTMLButtonElement;
			const deleteBtn = host.querySelector(
				'[data-testid="toolbar-delete-btn"]'
			) as HTMLButtonElement;

			// 1. Interacting inside toolbar (pointerdown, wheel, keydown R/Backspace) does NOT deselect or pan/zoom/delete
			const rightIndexBefore = controller.getRenderState().viewport.rightIndex;
			const candleStepBefore = controller.getRenderState().viewport.candleStep;

			toolbar.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true }));
			toolbar.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
			borderOpacityInput.focus();
			borderOpacityInput.dispatchEvent(
				new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })
			);
			toolbar.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
			await nextPaint();

			expect(controller.getRenderState().selectedDrawingId).toBe('rect-style-1');
			expect(controller.getRenderState().viewport.rightIndex).toBe(rightIndexBefore);
			expect(controller.getRenderState().viewport.candleStep).toBe(candleStepBefore);
			expect(deletes).toHaveLength(0);

			// 2. Live preview on input (before change): fill color -> bright red (#ff0000), fill opacity -> 80%
			fillColorInput.value = '#ff0000';
			fillColorInput.dispatchEvent(new Event('input', { bubbles: true }));
			fillOpacityInput.value = String(Math.sqrt(80 * 100));
			fillOpacityInput.dispatchEvent(new Event('input', { bubbles: true }));
			await nextPaint();

			// Canvas immediately reflects bright red fill even before commit
			const geom = controller.getDrawingGeometry('rect-style-1')!;
			const fillSample = samplePixel(geom.left + 8, geom.top + 8);
			expect(fillSample.r).toBeGreaterThan(150);
			expect(fillSample.r).toBeGreaterThan(fillSample.b + 80);

			// Rapid input events do not spam onUpdateDrawingStyle synchronously; change commits immediately
			expect(styleCommits).toHaveLength(0);

			borderColorInput.value = '#00ff00';
			borderColorInput.dispatchEvent(new Event('input', { bubbles: true }));
			borderColorInput.dispatchEvent(new Event('change', { bubbles: true }));

			borderOpacityInput.value = String(Math.sqrt(50 * 100));
			borderOpacityInput.dispatchEvent(new Event('input', { bubbles: true }));
			borderOpacityInput.dispatchEvent(new Event('change', { bubbles: true }));
			await nextPaint();

			expect(styleCommits.length).toBeGreaterThanOrEqual(1);
			const latestCommit = styleCommits[styleCommits.length - 1];
			expect(latestCommit.id).toBe('rect-style-1');
			expect(latestCommit.style).toEqual({
				borderColor: '#00ff00',
				borderOpacity: 0.5,
				borderWidth: 2,
				fillColor: '#ff0000',
				fillOpacity: 0.8
			});
			expect(controller.getRenderState().selectedDrawingId).toBe('rect-style-1');

			// 3. Settings button invokes onOpenSettings without deselecting
			settingsBtn.click();
			expect(settingsClicks).toEqual(['rect-style-1']);
			expect(controller.getRenderState().selectedDrawingId).toBe('rect-style-1');

			// 4. Delete button invokes onDeleteDrawing and clears selection
			deleteBtn.click();
			await nextPaint();
			expect(deletes).toEqual(['rect-style-1']);
			expect(controller.getRenderState().selectedDrawingId).toBeNull();
			expect(host.querySelector('[data-testid="rectangle-floating-toolbar"]')).toBeNull();
		} finally {
			host.remove();
		}
	});

	it('persists sticky default Rectangle style in localStorage and applies it to newly drawn Rectangles and live draft preview across remounts', async () => {
		const host1 = document.createElement('div');
		host1.style.width = '900px';
		host1.style.height = '500px';
		document.body.appendChild(host1);

		const host2 = document.createElement('div');
		host2.style.width = '900px';
		host2.style.height = '500px';

		try {
			const candles = makeSampleCandles();
			const controller1 = new ChartController(testDrawingEditing({ instrument: '' }));
			const c30 = candles[30];
			const rectDrawing: RectangleDrawing = {
				locked: false,
				id: 'rect-sticky-src',
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: candles[22].openTime, price: c30.high + 300 },
					{ time: candles[32].openTime, price: c30.low - 300 }
				],
				style: {
					borderColor: '#2962ff',
					borderOpacity: 1,
					borderWidth: 2,
					fillColor: '#2962ff',
					fillOpacity: 0.2
				},
				createdAt: 1,
				updatedAt: 1
			};

			const editing1 = testDrawingEditing({
				instrument: 'KRAKEN:BTC/USD',
				drawings: [rectDrawing]
			});
			const mounted1 = await render(CandlestickChart, {
				target: host1,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					controller: controller1,
					editing: editing1,
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();

			editing1.select('rect-sticky-src');
			await nextPaint();

			const borderColorInput = host1.querySelector(
				'[data-testid="toolbar-border-color"]'
			) as HTMLInputElement;
			const borderOpacityInput = host1.querySelector(
				'[data-testid="toolbar-border-opacity"]'
			) as HTMLInputElement;
			const fillColorInput = host1.querySelector(
				'[data-testid="toolbar-fill-color"]'
			) as HTMLInputElement;
			const fillOpacityInput = host1.querySelector(
				'[data-testid="toolbar-fill-opacity"]'
			) as HTMLInputElement;

			borderColorInput.value = '#ff9800';
			borderColorInput.dispatchEvent(new Event('input', { bubbles: true }));
			borderColorInput.dispatchEvent(new Event('change', { bubbles: true }));

			borderOpacityInput.value = String(Math.sqrt(75 * 100));
			borderOpacityInput.dispatchEvent(new Event('input', { bubbles: true }));
			borderOpacityInput.dispatchEvent(new Event('change', { bubbles: true }));

			fillColorInput.value = '#26a69a';
			fillColorInput.dispatchEvent(new Event('input', { bubbles: true }));
			fillColorInput.dispatchEvent(new Event('change', { bubbles: true }));

			fillOpacityInput.value = String(Math.sqrt(45 * 100));
			fillOpacityInput.dispatchEvent(new Event('input', { bubbles: true }));
			fillOpacityInput.dispatchEvent(new Event('change', { bubbles: true }));

			await mounted1.unmount();
			host1.remove();

			// Remount fresh CandlestickChart with fresh ChartController in Rectangle tool mode
			document.body.appendChild(host2);
			const controller2 = new ChartController(testDrawingEditing({ instrument: '' }));
			const created: RectangleDraft[] = [];

			const editing = testDrawingEditing({
				instrument: 'KRAKEN:BTC/USD',
				onCreate: (input) => {
					if (input.type === 'rectangle') created.push(input);
				}
			});
			editing.setActiveTool('rectangle');
			await render(CandlestickChart, {
				target: host2,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					controller: controller2,
					editing,
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();

			const canvas = host2.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();

			// Pointer down starts draft -> live draft preview inherits saved sticky style
			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 30,
					button: 0,
					clientX: rect.left + 200,
					clientY: rect.top + 150,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 30,
					clientX: rect.left + 320,
					clientY: rect.top + 260,
					bubbles: true
				})
			);
			await nextPaint();

			const expectedStyle = {
				borderColor: '#ff9800',
				borderOpacity: 0.75,
				borderWidth: 2,
				fillColor: '#26a69a',
				fillOpacity: 0.45
			};
			expect(controller2.getRenderState().draftDrawing?.style).toEqual(expectedStyle);

			// Pointer release commits Rectangle with inherited sticky style
			canvas.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 30,
					button: 0,
					clientX: rect.left + 320,
					clientY: rect.top + 260,
					bubbles: true
				})
			);
			await nextPaint();

			expect(created).toHaveLength(1);
			expect(created[0].style).toEqual(expectedStyle);
		} finally {
			host1.remove();
			host2.remove();
			window.localStorage.removeItem('tradingeye:rectangle-style');
		}
	});

	it('opens Settings modal via toolbar gear button and double-click, suppresses chart shortcuts, and dismisses cleanly on Escape/close without deselecting', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const candles = makeSampleCandles();
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			const c30 = candles[30];
			const rectDrawing: RectangleDrawing = {
				locked: false,
				id: 'rect-settings-trigger',
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: candles[22].openTime, price: c30.high + 300 },
					{ time: candles[32].openTime, price: c30.low - 300 }
				],
				style: {
					borderColor: '#2962ff',
					borderOpacity: 1,
					borderWidth: 2,
					fillColor: '#2962ff',
					fillOpacity: 0.2
				},
				createdAt: 1,
				updatedAt: 1
			};

			const deletes: string[] = [];

			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					controller,
					editing: testDrawingEditing({
						instrument: 'KRAKEN:BTC/USD',
						drawings: [rectDrawing],
						onDelete: (id) => deletes.push(id)
					}),
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();

			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();

			// Pan slightly so we can verify double-click on a Rectangle does NOT reset the viewport
			panBySlots(controller, -4);
			await nextPaint();
			const rightIndexBeforeDblClick = controller.getRenderState().viewport.rightIndex;
			const geom = controller.getDrawingGeometry('rect-settings-trigger')!;

			// 1. Double-clicking unselected Rectangle border selects it and opens Settings modal without resetting viewport
			canvas.dispatchEvent(
				new MouseEvent('dblclick', {
					clientX: rect.left + geom.left,
					clientY: rect.top + (geom.top + geom.bottom) / 2,
					bubbles: true
				})
			);
			await nextPaint();

			expect(controller.getRenderState().selectedDrawingId).toBe('rect-settings-trigger');
			expect(controller.getRenderState().viewport.rightIndex).toBe(rightIndexBeforeDblClick);

			const modal = host.querySelector<HTMLElement>('[data-testid="rectangle-settings-modal"]');
			expect(modal).not.toBeNull();
			expect(modal?.getAttribute('data-suppress-chart-shortcuts')).toBe('true');

			// 2. Chart keyboard shortcuts (r, Delete, ArrowLeft) are suppressed while modal is open
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
			await nextPaint();

			expect(controller.getRenderState().viewport.rightIndex).toBe(rightIndexBeforeDblClick);
			expect(deletes).toHaveLength(0);
			expect(controller.getRenderState().selectedDrawingId).toBe('rect-settings-trigger');

			// 3. Pressing Escape closes modal cleanly WITHOUT deselecting the Rectangle
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
			await nextPaint();

			expect(host.querySelector('[data-testid="rectangle-settings-modal"]')).toBeNull();
			expect(controller.getRenderState().selectedDrawingId).toBe('rect-settings-trigger');

			// 4. Double-clicking selected Rectangle interior opens Settings modal
			canvas.dispatchEvent(
				new MouseEvent('dblclick', {
					clientX: rect.left + (geom.left + geom.right) / 2,
					clientY: rect.top + (geom.top + geom.bottom) / 2,
					bubbles: true
				})
			);
			await nextPaint();
			expect(host.querySelector('[data-testid="rectangle-settings-modal"]')).not.toBeNull();

			// 5. Clicking close button dismisses modal cleanly WITHOUT deselecting
			const closeBtn = host.querySelector(
				'[data-testid="settings-close-btn"]'
			) as HTMLButtonElement;
			closeBtn.click();
			await nextPaint();

			expect(host.querySelector('[data-testid="rectangle-settings-modal"]')).toBeNull();
			expect(controller.getRenderState().selectedDrawingId).toBe('rect-settings-trigger');

			// 6. Clicking floating toolbar settings gear button opens Settings modal
			const gearBtn = host.querySelector(
				'[data-testid="toolbar-settings-btn"]'
			) as HTMLButtonElement;
			gearBtn.click();
			await nextPaint();

			expect(host.querySelector('[data-testid="rectangle-settings-modal"]')).not.toBeNull();
			expect(controller.getRenderState().selectedDrawingId).toBe('rect-settings-trigger');
		} finally {
			host.remove();
		}
	});

	it('edits Rectangle Style (border color, opacity, width 1px-4px, fill color, opacity) in Settings modal with live canvas preview and sticky localStorage sync', async () => {
		window.localStorage.removeItem('tradingeye:rectangle-style');
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const candles = makeSampleCandles();
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			const c30 = candles[30];
			const rectDrawing: RectangleDrawing = {
				locked: false,
				id: 'rect-settings-style',
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: candles[22].openTime, price: c30.high + 400 },
					{ time: candles[32].openTime, price: c30.low - 400 }
				],
				style: {
					borderColor: '#2962ff',
					borderOpacity: 1,
					borderWidth: 1,
					fillColor: '#2962ff',
					fillOpacity: 0.2
				},
				createdAt: 1,
				updatedAt: 1
			};

			const styleCommits: Array<{ id: string; style: RectangleDrawing['style'] }> = [];

			const editing = testDrawingEditing({
				instrument: 'KRAKEN:BTC/USD',
				drawings: [rectDrawing],
				onUpdate: (id, patch) => {
					if (patch.style && 'borderColor' in patch.style)
						styleCommits.push({ id, style: patch.style });
				}
			});
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					controller,
					editing,
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();

			editing.select('rect-settings-style');
			await nextPaint();

			(host.querySelector('[data-testid="toolbar-settings-btn"]') as HTMLButtonElement).click();
			await nextPaint();

			const borderColor = host.querySelector(
				'[data-testid="settings-border-color"]'
			) as HTMLInputElement;
			const borderOpacity = host.querySelector(
				'[data-testid="settings-border-opacity"]'
			) as HTMLInputElement;
			const width4Btn = host.querySelector(
				'[data-testid="settings-border-width-4"]'
			) as HTMLButtonElement;
			const fillColor = host.querySelector(
				'[data-testid="settings-fill-color"]'
			) as HTMLInputElement;
			const fillOpacity = host.querySelector(
				'[data-testid="settings-fill-opacity"]'
			) as HTMLInputElement;

			expect(borderColor).not.toBeNull();
			expect(borderOpacity).not.toBeNull();
			expect(width4Btn).not.toBeNull();
			expect(fillColor).not.toBeNull();
			expect(fillOpacity).not.toBeNull();

			// Live preview fill color & opacity before commit
			fillColor.value = '#00e676';
			fillColor.dispatchEvent(new Event('input', { bubbles: true }));
			fillOpacity.value = String(Math.sqrt(80 * 100));
			fillOpacity.dispatchEvent(new Event('input', { bubbles: true }));
			await nextPaint();

			const canvas = host.querySelector('canvas')!;
			const ctx = canvas.getContext('2d')!;
			const dpr = Math.max(1, window.devicePixelRatio || 1);
			const geom = controller.getDrawingGeometry('rect-settings-style')!;
			const fillSample = ctx.getImageData(
				Math.round((geom.left + 8) * dpr),
				Math.round((geom.top + 8) * dpr),
				1,
				1
			).data;
			expect(fillSample[1]).toBeGreaterThan(150);
			expect(fillSample[1]).toBeGreaterThan(fillSample[0] + 80);

			// Commit border color, border opacity, border width 4px, and fill changes
			borderColor.value = '#ff5722';
			borderColor.dispatchEvent(new Event('input', { bubbles: true }));
			borderColor.dispatchEvent(new Event('change', { bubbles: true }));

			borderOpacity.value = String(Math.sqrt(70 * 100));
			borderOpacity.dispatchEvent(new Event('input', { bubbles: true }));
			borderOpacity.dispatchEvent(new Event('change', { bubbles: true }));

			width4Btn.click();
			await nextPaint();

			expect(width4Btn.getAttribute('aria-pressed')).toBe('true');

			const expectedStyle = {
				borderColor: '#ff5722',
				borderOpacity: 0.7,
				borderWidth: 4,
				fillColor: '#00e676',
				fillOpacity: 0.8
			};

			expect(styleCommits[styleCommits.length - 1]).toEqual({
				id: 'rect-settings-style',
				style: expectedStyle
			});
			expect(get(editing).defaultRectangleStyle).toEqual(expectedStyle);
			expect(JSON.parse(window.localStorage.getItem('tradingeye:rectangle-style') ?? '{}')).toEqual(
				expectedStyle
			);
		} finally {
			host.remove();
			window.localStorage.removeItem('tradingeye:rectangle-style');
		}
	});

	it('displays and edits exact Rectangle Coordinates in UTC and Local timezones and rejects invalid inputs without mutating', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const candles = makeSampleCandles();
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			// candles[0].openTime = 1704067200 (2024-01-01 00:00 UTC)
			const initialTime1 = 1704067200 + 10 * 86400; // 2024-01-11 00:00 UTC
			const initialTime2 = 1704067200 + 20 * 86400; // 2024-01-21 00:00 UTC
			const rectDrawing: RectangleDrawing = {
				locked: false,
				id: 'rect-settings-coords',
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: initialTime1, price: 42500.5 },
					{ time: initialTime2, price: 41200.25 }
				],
				style: {
					borderColor: '#2962ff',
					borderOpacity: 1,
					borderWidth: 2,
					fillColor: '#2962ff',
					fillOpacity: 0.2
				},
				createdAt: 1,
				updatedAt: 1
			};

			const pointUpdates: Array<{
				id: string;
				points: [{ time: number; price: number }, { time: number; price: number }];
			}> = [];

			const editing = testDrawingEditing({
				instrument: 'KRAKEN:BTC/USD',
				drawings: [rectDrawing],
				onUpdate: (id, patch) => {
					if (patch.points && patch.points.length === 2)
						pointUpdates.push({ id, points: patch.points });
				}
			});
			const mounted = await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					timezone: 'utc',
					candles,
					controller,
					editing,
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();

			editing.select('rect-settings-coords');
			await nextPaint();
			(host.querySelector('[data-testid="toolbar-settings-btn"]') as HTMLButtonElement).click();
			await nextPaint();

			const price1Input = host.querySelector(
				'[data-testid="settings-price-1"]'
			) as HTMLInputElement;
			const price2Input = host.querySelector(
				'[data-testid="settings-price-2"]'
			) as HTMLInputElement;
			const time1Input = host.querySelector('[data-testid="settings-time-1"]') as HTMLInputElement;
			const time2Input = host.querySelector('[data-testid="settings-time-2"]') as HTMLInputElement;
			const applyBtn = host.querySelector(
				'[data-testid="settings-apply-coordinates"]'
			) as HTMLButtonElement;

			expect(price1Input.value).toBe('42500.5');
			expect(price2Input.value).toBe('41200.25');
			expect(time1Input.value).toBe('2024-01-11 00:00');
			expect(time2Input.value).toBe('2024-01-21 00:00');

			expect(applyBtn.disabled).toBe(true);

			const setInput = (el: HTMLInputElement, val: string) => {
				el.value = val;
				el.dispatchEvent(new Event('input', { bubbles: true }));
			};

			// 1. Invalid inputs: empty price, non-numeric price, invalid date
			for (const badCase of [
				{ p1: '', p2: '41200.25', t1: '2024-01-11 00:00', t2: '2024-01-21 00:00' },
				{ p1: 'not-a-num', p2: '41200.25', t1: '2024-01-11 00:00', t2: '2024-01-21 00:00' },
				{ p1: '42500.5', p2: '41200.25', t1: 'invalid-date', t2: '2024-01-21 00:00' },
				{ p1: '42500.5', p2: '41200.25', t1: '2024-02-30 12:00', t2: '2024-01-21 00:00' }
			]) {
				setInput(price1Input, badCase.p1);
				setInput(price2Input, badCase.p2);
				setInput(time1Input, badCase.t1);
				setInput(time2Input, badCase.t2);
				await nextPaint();
				applyBtn.click();
				await nextPaint();

				const errorEl = host.querySelector('[data-testid="settings-coordinates-error"]');
				expect(errorEl).not.toBeNull();
				expect(errorEl?.textContent?.trim().length).toBeGreaterThan(0);
				expect(pointUpdates).toHaveLength(0);
				expect(controller.getRenderState().drawings[0].points).toEqual(rectDrawing.points);
			}

			// 1b. Zero and negative coordinates are accepted and committed
			setInput(price1Input, '0');
			setInput(price2Input, '-50.25');
			setInput(time1Input, '2024-01-11 00:00');
			setInput(time2Input, '2024-01-21 00:00');
			await nextPaint();
			applyBtn.click();
			await nextPaint();
			expect(host.querySelector('[data-testid="settings-coordinates-error"]')).toBeNull();
			expect(pointUpdates).toHaveLength(1);
			expect(pointUpdates[0]).toEqual({
				id: 'rect-settings-coords',
				points: [
					{ time: rectDrawing.points[0].time, price: 0 },
					{ time: rectDrawing.points[1].time, price: -50.25 }
				]
			});
			pointUpdates.length = 0;

			// 2. Valid UTC coordinates update Rectangle and persist UTC Unix seconds
			setInput(price1Input, '43100.75');
			setInput(price2Input, '40900');
			setInput(time1Input, '2024-01-12 06:30');
			setInput(time2Input, '2024-01-22 18:45');
			await nextPaint();
			applyBtn.click();
			await nextPaint();

			expect(host.querySelector('[data-testid="settings-coordinates-error"]')).toBeNull();
			expect(pointUpdates).toHaveLength(1);
			const expectedUtc1 = Date.UTC(2024, 0, 12, 6, 30, 0) / 1000;
			const expectedUtc2 = Date.UTC(2024, 0, 22, 18, 45, 0) / 1000;
			expect(pointUpdates[0]).toEqual({
				id: 'rect-settings-coords',
				points: [
					{ time: expectedUtc1, price: 43100.75 },
					{ time: expectedUtc2, price: 40900 }
				]
			});
			expect(controller.getRenderState().drawings[0].points).toEqual(pointUpdates[0].points);

			// 3. Switch timezone prop to 'local' -> inputs reformat in Local time and parse Local time back to UTC Unix seconds
			await mounted.rerender({
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				timezone: 'local',
				candles,
				controller
			});
			await nextPaint();

			const pad2 = (n: number) => (n < 10 ? `0${n}` : `${n}`);
			const dLocal1 = new Date(expectedUtc1 * 1000);
			const expectedLocalFormatted1 = `${dLocal1.getFullYear()}-${pad2(dLocal1.getMonth() + 1)}-${pad2(dLocal1.getDate())} ${pad2(dLocal1.getHours())}:${pad2(dLocal1.getMinutes())}`;
			expect(time1Input.value).toBe(expectedLocalFormatted1);

			// Edit Time 1 in Local time
			setInput(time1Input, '2024-01-15 14:15');
			await nextPaint();
			applyBtn.click();
			await nextPaint();

			expect(pointUpdates).toHaveLength(2);
			const expectedLocalParsedUtc = Math.floor(new Date(2024, 0, 15, 14, 15, 0).getTime() / 1000);
			expect(pointUpdates[1].points[0].time).toBe(expectedLocalParsedUtc);
			expect(pointUpdates[1].points[1].time).toBe(expectedUtc2);
		} finally {
			host.remove();
		}
	});

	it('opens Settings modal when double-clicking an unselected Rectangle interior without breaking single-click pan', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const candles = makeSampleCandles();
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			const c30 = candles[30];
			const rectBottom: RectangleDrawing = {
				locked: false,
				id: 'rect-unselected-bottom',
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: candles[20].openTime, price: c30.high + 500 },
					{ time: candles[34].openTime, price: c30.low - 500 }
				],
				style: {
					borderColor: '#2962ff',
					borderOpacity: 1,
					borderWidth: 2,
					fillColor: '#2962ff',
					fillOpacity: 0.2
				},
				createdAt: 1,
				updatedAt: 1
			};
			const rectTop: RectangleDrawing = {
				locked: false,
				id: 'rect-unselected-top',
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: candles[24].openTime, price: c30.high + 300 },
					{ time: candles[32].openTime, price: c30.low - 300 }
				],
				style: {
					borderColor: '#ff9800',
					borderOpacity: 1,
					borderWidth: 2,
					fillColor: '#ff9800',
					fillOpacity: 0.2
				},
				createdAt: 2,
				updatedAt: 2
			};

			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					controller,
					editing: testDrawingEditing({
						instrument: 'KRAKEN:BTC/USD',
						drawings: [rectBottom, rectTop]
					}),
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();

			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();
			const geomTop = controller.getDrawingGeometry('rect-unselected-top')!;
			const interiorX = (geomTop.left + geomTop.right) / 2;
			const interiorY = (geomTop.top + geomTop.bottom) / 2;

			// Single-click drag over unselected interior still pans viewport without selecting
			const rightIndexBeforePan = controller.getRenderState().viewport.rightIndex;
			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 50,
					button: 0,
					clientX: rect.left + interiorX,
					clientY: rect.top + interiorY,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 50,
					clientX: rect.left + interiorX - 30,
					clientY: rect.top + interiorY,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 50,
					clientX: rect.left + interiorX - 30,
					clientY: rect.top + interiorY,
					bubbles: true
				})
			);
			await nextPaint();

			expect(controller.getRenderState().selectedDrawingId).toBeNull();
			expect(controller.getRenderState().viewport.rightIndex).toBeGreaterThan(rightIndexBeforePan);

			// Double-clicking unselected interior selects topmost Rectangle and opens Settings modal
			const geomTopAfterPan = controller.getDrawingGeometry('rect-unselected-top')!;
			const dblX = (geomTopAfterPan.left + geomTopAfterPan.right) / 2;
			const dblY = (geomTopAfterPan.top + geomTopAfterPan.bottom) / 2;
			canvas.dispatchEvent(
				new MouseEvent('dblclick', {
					clientX: rect.left + dblX,
					clientY: rect.top + dblY,
					bubbles: true
				})
			);
			await nextPaint();

			expect(controller.getRenderState().selectedDrawingId).toBe('rect-unselected-top');
			const modal = host.querySelector<HTMLElement>('[data-testid="rectangle-settings-modal"]');
			expect(modal).not.toBeNull();
			expect(modal?.getAttribute('data-drawing-id')).toBe('rect-unselected-top');
		} finally {
			host.remove();
		}
	});

	it('preserves unsubmitted Coordinate edits in Settings modal when Style controls are edited', async () => {
		window.localStorage.removeItem('tradingeye:rectangle-style');
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const candles = makeSampleCandles();
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			const initialTime1 = 1704067200 + 10 * 86400;
			const initialTime2 = 1704067200 + 20 * 86400;
			const rectDrawing: RectangleDrawing = {
				locked: false,
				id: 'rect-preserve-coords',
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: initialTime1, price: 42500.5 },
					{ time: initialTime2, price: 41200.25 }
				],
				style: {
					borderColor: '#2962ff',
					borderOpacity: 1,
					borderWidth: 2,
					fillColor: '#2962ff',
					fillOpacity: 0.2
				},
				createdAt: 1,
				updatedAt: 1
			};

			const editing = testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [rectDrawing] });
			const mounted = await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					timezone: 'utc',
					candles,
					controller,
					editing,
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();

			editing.select('rect-preserve-coords');
			await nextPaint();
			(host.querySelector('[data-testid="toolbar-settings-btn"]') as HTMLButtonElement).click();
			await nextPaint();

			const price1Input = host.querySelector(
				'[data-testid="settings-price-1"]'
			) as HTMLInputElement;
			const borderWidth4Btn = host.querySelector(
				'[data-testid="settings-border-width-4"]'
			) as HTMLButtonElement;

			// Type a new Price 1 without clicking Apply Coordinates
			price1Input.value = '44999.99';
			price1Input.dispatchEvent(new Event('input', { bubbles: true }));
			await nextPaint();
			expect(price1Input.value).toBe('44999.99');

			// Edit a Style control AND simulate parent replacing the drawing object after PATCH
			borderWidth4Btn.click();
			await nextPaint();

			await mounted.rerender({
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				timezone: 'utc',
				candles,
				controller
			});
			await nextPaint();

			expect(price1Input.value).toBe('44999.99');
		} finally {
			host.remove();
			window.localStorage.removeItem('tradingeye:rectangle-style');
		}
	});

	it('positions the last Candle at the middle right on mount and across page refresh even when autoFit was disabled', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		const candles = makeSampleCandles();
		const lastIndex = candles.length - 1;
		const lastClose = candles[lastIndex].close;

		try {
			const controller1 = new ChartController(testDrawingEditing({ instrument: '' }));
			const mounted1 = await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					controller: controller1,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();

			const state1 = controller1.getRenderState();
			expect(scaleY(controller1, lastClose)).toBeCloseTo(state1.layout.plotHeight / 2, 2);
			expect(state1.lastPrice?.y).toBeCloseTo(state1.layout.plotHeight / 2, 2);
			expect(
				(state1.layout.plotWidth - slotX(controller1, lastIndex)) / state1.viewport.candleStep
			).toBeCloseTo(DEFAULT_RIGHT_OFFSET_SLOTS + 0.5, 4);

			// Pan vertically so autoFit switches to false and gets persisted in localStorage
			panByPixels(controller1, 80, 120);
			await nextPaint();
			expect(controller1.getRenderState().priceScale.autoFit).toBe(false);
			expect(scaleY(controller1, lastClose)).not.toBeCloseTo(state1.layout.plotHeight / 2, 1);

			// Unmount and remount fresh instance (simulates browser page refresh)
			await mounted1.unmount();

			const controller2 = new ChartController(testDrawingEditing({ instrument: '' }));
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					controller: controller2,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();

			const state2 = controller2.getRenderState();
			expect(state2.priceScale.autoFit).toBe(false);
			expect(scaleY(controller2, lastClose)).toBeCloseTo(state2.layout.plotHeight / 2, 2);
			expect(state2.lastPrice?.y).toBeCloseTo(state2.layout.plotHeight / 2, 2);
			expect(
				(state2.layout.plotWidth - slotX(controller2, lastIndex)) / state2.viewport.candleStep
			).toBeCloseTo(DEFAULT_RIGHT_OFFSET_SLOTS + 0.5, 4);
		} finally {
			host.remove();
		}
	});

	it('formats US Stock prices (2 decimals, 4 below $1.00) and whole-integer share volumes while supporting Indicators and Drawings', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		const aaplCandles: Candle[] = Array.from({ length: 25 }, (_, i) => ({
			openTime: 1704067200 + i * 86400,
			open: 185.1 + i * 0.5,
			high: 187.25 + i * 0.5,
			low: 184.05 + i * 0.5,
			close: 186.4 + i * 0.5,
			volume: 82_488_674,
			isClosed: true
		}));

		const subDollarCandles: Candle[] = Array.from({ length: 5 }, (_, i) => ({
			openTime: 1704067200 + i * 86400,
			open: 0.4512,
			high: 0.4895,
			low: 0.4321,
			close: 0.4678,
			volume: 850,
			isClosed: true
		}));

		const stockDrawing: Drawing = {
			locked: false,
			id: 'stock-rect-1',
			instrument: 'NASDAQ:AAPL',
			type: 'rectangle',
			points: [
				{ time: aaplCandles[5].openTime, price: 188 },
				{ time: aaplCandles[15].openTime, price: 194 }
			],
			style: {
				borderColor: '#2962ff',
				borderOpacity: 1,
				borderWidth: 1,
				fillColor: '#2962ff',
				fillOpacity: 0.2
			},
			createdAt: 1704067200000,
			updatedAt: 1704067200000
		};

		try {
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			const screen = await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'NASDAQ:AAPL',
					timeframe: '1D',
					candles: aaplCandles,
					priceDecimals: 2,
					volumeDecimals: 0,
					controller,
					editing: testDrawingEditing({ instrument: 'NASDAQ:AAPL', drawings: [stockDrawing] }),
					indicatorSettings: testIndicatorSettings({
						rsi: { enabled: true, length: 14 },
						bollinger: { enabled: true, length: 20, multiplier: 2 }
					})
				}
			});

			await nextPaint();

			await expect.element(page.getByTestId('legend-instrument')).toHaveTextContent('NASDAQ:AAPL');
			await expect.element(page.getByTestId('legend-close')).toHaveTextContent('198.40');
			await expect.element(page.getByTestId('legend-volume')).toHaveTextContent('82,488,674');
			await expect.element(page.getByTestId('bollinger-readout')).toBeVisible();
			expect(host.querySelector('.chart-container')?.getAttribute('data-drawing-count')).toBe('1');
			expect(controller.getRenderState().rsi).not.toBeNull();

			await screen.rerender({
				instrument: 'NASDAQ:PENNY',
				timeframe: '1D',
				candles: subDollarCandles,
				priceDecimals: 2,
				volumeDecimals: 0,
				controller,
				editing: testDrawingEditing({ instrument: 'NASDAQ:PENNY', drawings: [] })
			});
			await nextPaint();

			await expect.element(page.getByTestId('legend-open')).toHaveTextContent('0.4512');
			await expect.element(page.getByTestId('legend-close')).toHaveTextContent('0.4678');
			await expect.element(page.getByTestId('legend-volume')).toHaveTextContent('850');
		} finally {
			host.remove();
		}
	});
});

describe('Magnet Mode visible feedback', () => {
	it('renders a blue dot at the snapped crosshair before pressing and commits the same coordinates', async () => {
		const host = document.createElement('div');
		host.style.cssText = 'width:900px;height:500px';
		document.body.append(host);
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		const candles = makeSampleCandles();
		const created: DrawingDraft[] = [];
		try {
			const editing = testDrawingEditing({
				instrument: 'KRAKEN:BTC/USD',
				onCreate: (input) => created.push(input)
			});
			editing.setActiveTool('ray');
			const view = await render(CandlestickChart, {
				target: host,
				props: {
					candles,
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					controller,
					magnetMode: { enabled: true, strength: 'strong' },
					editing,
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();
			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();
			const x = slotX(controller, 30),
				y = scaleY(controller, candles[30].high) - 15;
			const pointer = (type: string, px = x, py = y) =>
				canvas.dispatchEvent(
					new PointerEvent(type, {
						pointerId: 1,
						pointerType: 'mouse',
						button: 0,
						clientX: rect.left + px,
						clientY: rect.top + py
					})
				);
			pointer('pointermove');
			await nextPaint();
			const target = controller.getRenderState().magnetTarget!;
			expect(target.price).toBe(candles[30].high);
			expect(controller.getRenderState().crosshair).toMatchObject({
				x: target.x,
				y: target.y,
				price: target.price
			});
			const dpr = canvas.width / rect.width;
			expect(
				Array.from(
					canvas
						.getContext('2d')!
						.getImageData(Math.round(target.x * dpr), Math.round(target.y * dpr), 1, 1).data
				)
			).toEqual([41, 98, 255, 255]);
			pointer('pointerdown');
			pointer('pointermove', slotX(controller, 32), scaleY(controller, candles[32].low) + 15);
			expect(controller.getRenderState().draftDrawing?.points[0]).toEqual({
				time: candles[30].openTime,
				price: candles[30].high
			});
			expect(controller.getRenderState().draftDrawing?.points[1]).toEqual({
				time: candles[32].openTime,
				price: candles[32].low
			});
			pointer('pointerup', slotX(controller, 32), scaleY(controller, candles[32].low) + 15);
			expect(created[0].points).toEqual([
				{ time: candles[30].openTime, price: candles[30].high },
				{ time: candles[32].openTime, price: candles[32].low }
			]);
			expect(controller.getRenderState().magnetTarget).toBeNull();
			await view.unmount();
		} finally {
			host.remove();
		}
	});

	it('renders signed changes, adaptive tiny prices, and auto-falls back from log to linear without overwriting persisted log preference', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '500px';
		document.body.appendChild(host);

		try {
			const baseTime = 1704067200;
			const savedPreferences: { autoFit: boolean; mode: 'linear' | 'log' }[] = [];
			const positiveTinyCandles: Candle[] = Array.from({ length: 10 }, (_, i) => ({
				openTime: baseTime + i * 86400,
				open: 0.000012345 + i * 1e-8,
				high: 0.000012355 + i * 1e-8,
				low: 0.00001234 + i * 1e-8,
				close: 0.00001235 + i * 1e-8,
				volume: 0,
				isClosed: i < 9
			}));
			const signedCandles: Candle[] = [
				{
					openTime: baseTime,
					open: -15,
					high: -8,
					low: -18,
					close: -10,
					volume: 0,
					isClosed: true
				},
				{
					openTime: baseTime + 86400,
					open: -10,
					high: -4,
					low: -12,
					close: -5,
					volume: 0,
					isClosed: false
				}
			];

			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			const view = await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'KRAKEN:BTC/USD / 1000000000',
					timeframe: '1D',
					candles: positiveTinyCandles,
					priceScalePreferences: { autoFit: true, mode: 'log' },
					onPriceScaleChange: (prefs: { autoFit: boolean; mode: 'linear' | 'log' }) =>
						savedPreferences.push(prefs),
					controller,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD / 1000000000', drawings: [] }),
					indicatorSettings: testIndicatorSettings()
				}
			});
			await nextPaint();

			// Tiny positive ratio preserves 6 significant digits and stays on log scale
			await expect.element(page.getByTestId('legend-close')).not.toHaveTextContent('0.000000');
			await expect.element(page.getByTestId('toggle-log')).toHaveAttribute('aria-pressed', 'true');
			expect(controller.getRenderState().priceScale.mode).toBe('log');

			// Switch to signed expression crossing below zero -> auto-linear without clobbering log pref
			await view.rerender({
				instrument: 'KRAKEN:BTC/USD - 45000',
				candles: signedCandles
			});
			await nextPaint();

			await expect.element(page.getByTestId('legend-open')).toHaveTextContent('-10');
			await expect.element(page.getByTestId('legend-close')).toHaveTextContent('-5');
			await expect.element(page.getByTestId('legend-change')).toHaveTextContent('+5 (—)');
			await expect.element(page.getByTestId('toggle-log')).toHaveAttribute('aria-pressed', 'false');
			expect(controller.getRenderState().priceScale.mode).toBe('linear');
			expect(controller.getRenderState().priceScale.preferredMode).toBe('log');
			expect(savedPreferences.some((p) => p.mode === 'linear')).toBe(false);

			// Switch back to positive expression -> logarithmic preference restores automatically
			await view.rerender({
				instrument: 'KRAKEN:BTC/USD / 1000000000',
				candles: positiveTinyCandles
			});
			await nextPaint();

			await expect.element(page.getByTestId('toggle-log')).toHaveAttribute('aria-pressed', 'true');
			expect(controller.getRenderState().priceScale.mode).toBe('log');

			await view.unmount();
		} finally {
			host.remove();
		}
	});

	it('displays explained undefined-calculation gaps, restarts RSI and Bollinger warm-up across gaps, and preserves weekend continuity', async () => {
		const host = document.createElement('div');
		host.style.width = '900px';
		host.style.height = '560px';
		document.body.appendChild(host);

		try {
			// Segment 1 across a weekend closure (Fri -> Mon -> Tue -> Wed -> Thu)
			// Gap slot on Fri (index 5)
			// Segment 2 across a weekend closure (Mon -> Tue -> Wed -> Thu -> Fri)
			const timestamps = [
				1704412800, // 0: Fri
				1704672000, // 1: Mon (weekend omitted)
				1704758400, // 2: Tue
				1704844800, // 3: Wed
				1704931200, // 4: Thu
				1705017600, // 5: Fri (undefined calculation gap)
				1705276800, // 6: Mon (weekend omitted)
				1705363200, // 7: Tue
				1705449600, // 8: Wed
				1705536000, // 9: Thu
				1705622400 // 10: Fri
			];
			const series: Candle[] = [
				{
					openTime: timestamps[0],
					open: 10,
					high: 11,
					low: 9,
					close: 10,
					volume: 0,
					isClosed: true
				},
				{
					openTime: timestamps[1],
					open: 11,
					high: 12,
					low: 10,
					close: 12,
					volume: 0,
					isClosed: true
				},
				{
					openTime: timestamps[2],
					open: 12,
					high: 14,
					low: 11,
					close: 14,
					volume: 0,
					isClosed: true
				},
				{
					openTime: timestamps[3],
					open: 14,
					high: 15,
					low: 13,
					close: 15,
					volume: 0,
					isClosed: true
				},
				{
					openTime: timestamps[4],
					open: 15,
					high: 17,
					low: 14,
					close: 16,
					volume: 0,
					isClosed: true
				},
				{
					openTime: timestamps[5],
					open: Number.NaN,
					high: Number.NaN,
					low: Number.NaN,
					close: Number.NaN,
					volume: 0,
					isClosed: true,
					gapReason: 'Denominator range includes zero'
				},
				{
					openTime: timestamps[6],
					open: 20,
					high: 21,
					low: 19,
					close: 20,
					volume: 0,
					isClosed: true
				},
				{
					openTime: timestamps[7],
					open: 20,
					high: 21,
					low: 18,
					close: 18,
					volume: 0,
					isClosed: true
				},
				{
					openTime: timestamps[8],
					open: 18,
					high: 19,
					low: 15,
					close: 16,
					volume: 0,
					isClosed: true
				},
				{
					openTime: timestamps[9],
					open: 16,
					high: 17,
					low: 13,
					close: 14,
					volume: 0,
					isClosed: true
				},
				{
					openTime: timestamps[10],
					open: 14,
					high: 15,
					low: 11,
					close: 12,
					volume: 0,
					isClosed: false
				}
			];

			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			const indicatorSettings = testIndicatorSettings({
				rsi: { enabled: true, length: 2 },
				bollinger: { enabled: true, length: 3, multiplier: 2 }
			});

			const view = await render(CandlestickChart, {
				target: host,
				props: {
					instrument: 'NASDAQ:AAPL / (NASDAQ:NVDA - 100)',
					timeframe: '1D',
					candles: series,
					controller,
					editing: testDrawingEditing({
						instrument: 'NASDAQ:AAPL / (NASDAQ:NVDA - 100)',
						drawings: []
					}),
					indicatorSettings
				}
			});
			await nextPaint();

			// Hover over the undefined-calculation gap slot (index 5)
			const gapX = slotX(controller, 5);
			controller.interact({
				type: 'pointermove',
				pointerId: 1,
				pointerType: 'mouse',
				x: gapX,
				y: 120
			});
			await nextPaint();

			await expect
				.element(page.getByTestId('legend-gap-reason'))
				.toHaveTextContent('Gap — Denominator range includes zero');
			await expect.element(page.getByTestId('legend-theoretical-bounds')).toBeVisible();
			expect(host.querySelector('[data-testid="legend-volume"]')).toBeNull();
			await expect.element(page.getByTestId('rsi-readout')).toHaveTextContent('RSI (2) —');
			expect(host.querySelector('[data-testid="bollinger-readout"]')?.textContent).toContain(
				'Middle —'
			);

			// Hover over index 7 (second candle after gap: still warming up for RSI(2) and Bollinger(3))
			const warmupX = slotX(controller, 7);
			controller.interact({
				type: 'pointermove',
				pointerId: 1,
				pointerType: 'mouse',
				x: warmupX,
				y: 120
			});
			await nextPaint();

			expect(host.querySelector('[data-testid="legend-gap-reason"]')).toBeNull();
			await expect.element(page.getByTestId('legend-close')).toHaveTextContent('18');
			await expect.element(page.getByTestId('rsi-readout')).toHaveTextContent('RSI (2) —');
			expect(host.querySelector('[data-testid="bollinger-readout"]')?.textContent).toContain(
				'Middle —'
			);

			// Hover over index 8 (third candle after gap: both RSI(2) and Bollinger(3) warmed up)
			const readyX = slotX(controller, 8);
			controller.interact({
				type: 'pointermove',
				pointerId: 1,
				pointerType: 'mouse',
				x: readyX,
				y: 120
			});
			await nextPaint();

			await expect.element(page.getByTestId('rsi-readout')).toHaveTextContent('RSI (2) 0.00');
			expect(host.querySelector('[data-testid="bollinger-readout"]')?.textContent).toContain(
				'Middle 18'
			);

			// Hover over index 2 (continuous across Fri -> Mon -> Tue weekend closure)
			const weekendContinuousX = slotX(controller, 2);
			controller.interact({
				type: 'pointermove',
				pointerId: 1,
				pointerType: 'mouse',
				x: weekendContinuousX,
				y: 120
			});
			await nextPaint();

			await expect.element(page.getByTestId('rsi-readout')).toHaveTextContent('RSI (2) 100.00');
			expect(host.querySelector('[data-testid="bollinger-readout"]')?.textContent).toContain(
				'Middle 12'
			);

			await view.unmount();
		} finally {
			host.remove();
		}
	});
});
