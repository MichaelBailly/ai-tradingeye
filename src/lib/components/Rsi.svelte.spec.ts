import { testDrawingEditing as controllerEditing } from './chartFixtures.test-support.ts';
import { testDrawingEditing, testIndicatorSettings } from './chartFixtures.test-support.ts';
import { get as getEditing } from 'svelte/store';
import { DEFAULT_RSI_APPEARANCE } from '#lib/indicators/appearance.ts';
import { DEFAULT_APPLIED_INDICATOR_SETTINGS } from '#lib/indicators/appliedSettings.ts';
import { page } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { ChartController } from '#lib/chart/controller.ts';
import { priceToY } from '#lib/chart/priceScale.ts';
import { indexToX, xToIndex } from '#lib/chart/timeScale.ts';
import { DEFAULT_RECTANGLE_STYLE, type Drawing } from '#lib/types/drawings.ts';
import type { Candle } from '#lib/types/market.ts';
import CandlestickChart from './CandlestickChart.svelte';

function slotX(controller: ChartController, index: number) {
	const state = controller.getRenderState();
	return indexToX(index, state.viewport, state.layout.plotWidth);
}
function slotAtX(controller: ChartController, x: number) {
	const state = controller.getRenderState();
	return xToIndex(x, state.viewport, state.layout.plotWidth);
}
function scaleY(controller: ChartController, price: number) {
	const state = controller.getRenderState();
	return priceToY(
		price,
		state.priceScale.min,
		state.priceScale.max,
		state.layout.plotHeight,
		state.priceScale.mode
	);
}
function panBySlots(controller: ChartController, deltaSlots: number) {
	const step = controller.getRenderState().viewport.candleStep;
	controller.interact({
		type: 'wheel',
		x: 200,
		y: 50,
		deltaX: deltaSlots * step,
		deltaY: 0,
		deltaMode: 0,
		ctrlKey: false
	});
}
function zoomAt(controller: ChartController, factor: number, anchorX: number) {
	controller.interact({
		type: 'wheel',
		x: anchorX,
		y: 50,
		deltaX: 0,
		deltaY: -Math.log(factor) / 0.0025,
		deltaMode: 0,
		ctrlKey: false
	});
	for (let i = 0; i < 120 && controller.stepAnimation(16); i++) {
		// settle zoom animation
	}
}

const visibleRsiSettings = {
	...DEFAULT_APPLIED_INDICATOR_SETTINGS,
	rsi: { enabled: true, length: 14 }
};

const candles: Candle[] = Array.from({ length: 20 }, (_, i) => ({
	openTime: 1704067200 + i * 86400,
	open: 100 + i,
	close: 100 + i,
	high: 102 + i,
	low: 98 + i,
	volume: 100,
	isClosed: i < 19
}));
const paint = () =>
	new Promise<void>((resolve) =>
		requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
	);

it('renders an optional RSI pane with latest provisional readout and restores full price height', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		const mounted = await render(CandlestickChart, {
			target: host,
			props: {
				candles,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings()
			}
		});
		expect(host.querySelector('[data-testid="rsi-readout"]')).toBeNull();
		await mounted.rerender({ indicatorSettings: testIndicatorSettings(visibleRsiSettings) });
		await expect.element(page.getByTestId('rsi-readout')).toHaveTextContent('RSI (14) 100.00');
		await paint();
		expect(controller.getRenderState().layout.plotHeight).toBe(347);
		const canvas = host.querySelector('canvas')!;
		const ctx = canvas.getContext('2d')!;
		const dpr = devicePixelRatio;
		// The bright-blue RSI trace at 100 and shaded middle band are visible in the lower pane.
		const trace = ctx.getImageData(
			Math.round(slotX(controller, 16) * dpr),
			Math.round(348 * dpr),
			1,
			1
		).data;
		expect(trace[2]).toBeGreaterThan(150);
		expect(trace[0]).toBeLessThan(30);
		// All three fixed reference levels are brighter than the nearby background.
		for (const y of [384, 409, 434]) {
			const line = ctx.getImageData(2 * dpr, y * dpr, 1, 1).data;
			const nearby = ctx.getImageData(2 * dpr, (y - 2) * dpr, 1, 1).data;
			expect(line[0]).toBeGreaterThan(nearby[0]);
		}
		const shade = ctx.getImageData(20 * dpr, 410 * dpr, 1, 1).data;
		expect(shade[2]).toBeGreaterThan(shade[0]);
		await mounted.rerender({
			indicatorSettings: testIndicatorSettings(DEFAULT_APPLIED_INDICATOR_SETTINGS)
		});
		await paint();
		expect(host.querySelector('[data-testid="rsi-readout"]')).toBeNull();
		expect(controller.getRenderState().layout.plotHeight).toBe(472);
	} finally {
		host.remove();
	}
});

it('pans horizontally from RSI without changing the Price Scale', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		await render(CandlestickChart, {
			target: host,
			props: {
				candles,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(visibleRsiSettings)
			}
		});
		await paint();
		const canvas = host.querySelector('canvas')!;
		const rect = canvas.getBoundingClientRect();
		controller.setAutoFit(false);
		const before = controller.getRenderState();
		canvas.dispatchEvent(
			new PointerEvent('pointerdown', {
				pointerId: 1,
				pointerType: 'mouse',
				button: 0,
				clientX: rect.left + 300,
				clientY: rect.top + 400,
				bubbles: true
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointermove', {
				pointerId: 1,
				pointerType: 'mouse',
				clientX: rect.left + 350,
				clientY: rect.top + 430,
				bubbles: true
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointerup', {
				pointerId: 1,
				pointerType: 'mouse',
				clientX: rect.left + 350,
				clientY: rect.top + 430,
				bubbles: true
			})
		);
		expect(controller.getRenderState().viewport.rightIndex).toBe(before.viewport.rightIndex - 5);
		expect(controller.getRenderState().viewport.candleStep).toBe(before.viewport.candleStep);
		expect(controller.getRenderState().priceScale).toEqual(before.priceScale);
	} finally {
		host.remove();
	}
});

it('zooms horizontally from RSI around the pointed Candle without changing the Price Scale', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		await render(CandlestickChart, {
			target: host,
			props: {
				candles,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(visibleRsiSettings)
			}
		});
		await paint();
		const canvas = host.querySelector('canvas')!;
		const rect = canvas.getBoundingClientRect();
		controller.setAutoFit(false);
		const before = controller.getRenderState();
		const anchorBefore = slotAtX(controller, 300);
		canvas.dispatchEvent(
			new WheelEvent('wheel', {
				deltaY: -100,
				clientX: rect.left + 300,
				clientY: rect.top + 400,
				bubbles: true,
				cancelable: true
			})
		);
		for (let i = 0; i < 30; i++) await paint();
		expect(controller.getRenderState().viewport.candleStep).toBeGreaterThan(
			before.viewport.candleStep
		);
		expect(slotAtX(controller, 300)).toBeCloseTo(anchorBefore, 5);
		expect(controller.getRenderState().priceScale).toEqual(before.priceScale);
	} finally {
		host.remove();
	}
});

it('adjusts the Price Scale without resizing the RSI Pane', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		await render(CandlestickChart, {
			target: host,
			props: {
				candles,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(visibleRsiSettings)
			}
		});
		await paint();
		const canvas = host.querySelector('canvas')!;
		const rect = canvas.getBoundingClientRect();
		controller.setAutoFit(false);
		const before = controller.getRenderState();
		// Price Scale drag still changes price only; RSI stays in the same fixed pane.
		canvas.dispatchEvent(
			new PointerEvent('pointerdown', {
				pointerId: 3,
				pointerType: 'mouse',
				button: 0,
				clientX: rect.left + 860,
				clientY: rect.top + 100,
				bubbles: true
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointermove', {
				pointerId: 3,
				pointerType: 'mouse',
				clientX: rect.left + 860,
				clientY: rect.top + 150,
				bubbles: true
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointerup', {
				pointerId: 3,
				pointerType: 'mouse',
				clientX: rect.left + 860,
				clientY: rect.top + 150,
				bubbles: true
			})
		);
		expect(
			controller.getRenderState().priceScale.max - controller.getRenderState().priceScale.min
		).toBeGreaterThan(before.priceScale.max - before.priceScale.min);
		expect(controller.getRenderState().layout.rsiHeight).toBe(125);
	} finally {
		host.remove();
	}
});

it('rejects Drawing placement in the RSI Pane', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		const editing = testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] });
		await render(CandlestickChart, {
			target: host,
			props: {
				candles,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing,
				indicatorSettings: testIndicatorSettings(visibleRsiSettings)
			}
		});
		await paint();
		const canvas = host.querySelector('canvas')!;
		const rect = canvas.getBoundingClientRect();
		controller.setAutoFit(false);
		editing.setActiveTool('rectangle');
		canvas.dispatchEvent(
			new PointerEvent('pointerdown', {
				pointerId: 2,
				pointerType: 'mouse',
				button: 0,
				clientX: rect.left + 300,
				clientY: rect.top + 400,
				bubbles: true
			})
		);
		expect(controller.getRenderState().draftDrawing).toBeNull();
		canvas.dispatchEvent(
			new PointerEvent('pointerup', {
				pointerId: 2,
				pointerType: 'mouse',
				clientX: rect.left + 300,
				clientY: rect.top + 400,
				bubbles: true
			})
		);
	} finally {
		host.remove();
	}
});

it.each([false, true])(
	'preserves the last price-pane Drawing anchors when released over RSI (prior move: %s)',
	async (moveInPrice) => {
		const host = document.createElement('div');
		host.style.cssText = 'width:900px;height:500px';
		document.body.appendChild(host);
		try {
			const controller = new ChartController(controllerEditing({ instrument: '' }));
			const drawing: Drawing = {
				locked: false,
				id: 'saved',
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				createdAt: 0,
				updatedAt: 0,
				points: [
					{ time: candles[15].openTime, price: 110 },
					{ time: candles[17].openTime, price: 115 }
				],
				style: { ...DEFAULT_RECTANGLE_STYLE }
			};
			const persisted: Drawing['points'][] = [];
			await render(CandlestickChart, {
				target: host,
				props: {
					candles,
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					controller,
					editing: (() => {
						const editing = testDrawingEditing({
							instrument: 'KRAKEN:BTC/USD',
							drawings: [drawing],
							persistence: {
								update: (id, patch) => {
									if (patch.points) {
										((_id: string, points: Drawing['points']) => persisted.push(points))(
											id,
											patch.points
										);
									}
									const current = getEditing(editing).drawings.find((d) => d.id === id)!;
									return Promise.resolve({ ...current, ...patch } as Drawing);
								}
							}
						});
						editing.select(drawing.id);
						return editing;
					})(),
					indicatorSettings: testIndicatorSettings(visibleRsiSettings)
				}
			});
			await paint();
			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();
			const x = slotX(controller, 16);
			const y = scaleY(controller, 112.5);
			const pointer = (type: string, localX: number, localY: number) =>
				canvas.dispatchEvent(
					new PointerEvent(type, {
						pointerId: 1,
						pointerType: 'mouse',
						button: 0,
						clientX: rect.left + localX,
						clientY: rect.top + localY,
						bubbles: true
					})
				);
			pointer('pointerdown', x, y);
			if (moveInPrice) pointer('pointermove', x + 20, y - 10);
			const lastPricePoints = structuredClone(controller.getRenderState().drawings[0].points);
			if (moveInPrice) expect(lastPricePoints).not.toEqual(drawing.points);
			pointer('pointermove', x + 40, 420);
			pointer('pointerup', x + 40, 420);
			expect(controller.getRenderState().drawings[0].points).toEqual(lastPricePoints);
			expect(persisted).toEqual(moveInPrice ? [lastPricePoints] : []);
		} finally {
			host.remove();
		}
	}
);

it('updates latest RSI through live replacement, rollover and Pair/Timeframe changes without stale readings', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const mounted = await render(CandlestickChart, {
			target: host,
			props: {
				candles: candles.slice(0, 14),
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(visibleRsiSettings)
			}
		});
		const readout = page.getByTestId('rsi-readout');
		await expect.element(readout).toHaveTextContent('RSI (14) — Insufficient history');
		await mounted.rerender({ candles });
		await expect.element(readout).toHaveTextContent('RSI (14) 100.00');
		const live = candles.map((candle) => ({ ...candle }));
		live[19].close = 117;
		for (let i = 0; i < 3; i++)
			await mounted.rerender({ candles: live.map((candle) => ({ ...candle })) });
		// 13/14 average gain, 1/14 average loss after the final -1 change.
		await expect.element(readout).toHaveTextContent('RSI (14) 92.86');
		await mounted.rerender({
			candles: [
				...live.slice(0, -1),
				{ ...live[19], isClosed: true },
				{ ...live[19], openTime: live[19].openTime + 86400, close: 118 }
			]
		});
		await expect.element(readout).toHaveTextContent('RSI (14) 93.37');
		await mounted.rerender({ instrument: 'KRAKEN:ETH/USD', candles: [] });
		await expect.element(readout).toHaveTextContent('RSI (14) — Insufficient history');
		await mounted.rerender({
			timeframe: '1M',
			candles: candles.map((candle) => ({ ...candle, close: 100, isClosed: true }))
		});
		await expect.element(readout).toHaveTextContent('RSI (14) 50.00');
		expect(host.querySelector('[data-testid="rsi-readout"]')!.textContent).not.toContain('Forming');
	} finally {
		host.remove();
	}
});

it('resizes RSI by keyboard within 15–50% without changing navigation or the Price Scale', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		await render(CandlestickChart, {
			target: host,
			props: {
				candles,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(visibleRsiSettings)
			}
		});
		await paint();
		const divider = page.getByRole('separator', { name: 'RSI Pane height' });
		await expect.element(divider).toHaveAttribute('aria-valuenow', '25');
		await expect.element(divider).toHaveAttribute('aria-valuemin', '15');
		await expect.element(divider).toHaveAttribute('aria-valuemax', '50');
		controller.setAutoFit(false);
		const before = controller.getRenderState();
		const element = host.querySelector<HTMLElement>('[role="separator"]')!;
		element.focus();
		expect(document.activeElement).toBe(element);
		const press = (key: string) =>
			element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
		press('ArrowLeft');
		press('r');
		press('ArrowUp');
		await expect.element(divider).toHaveAttribute('aria-valuenow', '26');
		expect(controller.getRenderState().layout.rsiHeight).toBe(130);
		press('End');
		press('ArrowUp');
		await expect.element(divider).toHaveAttribute('aria-valuenow', '50');
		expect(controller.getRenderState().layout.plotHeight).toBe(222);
		press('Home');
		press('ArrowDown');
		await expect.element(divider).toHaveAttribute('aria-valuenow', '15');
		expect(controller.getRenderState().layout.rsiHeight).toBe(75);
		expect(controller.getRenderState().viewport).toEqual(before.viewport);
		expect(controller.getRenderState().priceScale).toEqual(before.priceScale);
	} finally {
		host.remove();
		localStorage.removeItem('tradingeye:rsi-pane-height');
	}
});

it('drags the divider to both limits while preserving Drawings, volume and shared Candle positions', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		await render(CandlestickChart, {
			target: host,
			props: {
				candles,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: (() => {
					const editing = testDrawingEditing({
						instrument: 'KRAKEN:BTC/USD',
						drawings: [
							{
								locked: false,
								id: 'saved',
								createdAt: 0,
								updatedAt: 0,
								instrument: 'KRAKEN:BTC/USD',
								type: 'rectangle',
								points: [
									{ time: candles[15].openTime, price: 110 },
									{ time: candles[17].openTime, price: 115 }
								],
								style: {
									borderColor: '#ff0000',
									borderOpacity: 1,
									borderWidth: 1,
									fillColor: '#ff0000',
									fillOpacity: 0.1
								}
							}
						],
						persistence: {}
					});
					editing.setActiveTool('rectangle');
					return editing;
				})(),
				indicatorSettings: testIndicatorSettings(visibleRsiSettings)
			}
		});
		await paint();
		controller.setAutoFit(false);
		const before = controller.getRenderState();
		const candleX = slotX(controller, 16);
		const divider = host.querySelector<HTMLElement>('[role="separator"]')!;
		const rect = host.getBoundingClientRect();
		const pointer = (type: string, y: number) =>
			divider.dispatchEvent(
				new PointerEvent(type, {
					pointerId: 7,
					pointerType: 'mouse',
					button: 0,
					clientX: rect.left + 300,
					clientY: rect.top + y,
					bubbles: true,
					cancelable: true
				})
			);
		pointer('pointerdown', 347);
		pointer('pointermove', 100);
		expect(controller.getRenderState().layout.rsiHeight).toBe(250);
		pointer('pointermove', 470);
		expect(controller.getRenderState().layout.rsiHeight).toBe(75);
		pointer('pointermove', 297);
		pointer('pointerup', 297);
		await paint();
		const after = controller.getRenderState();
		expect(after.layout.rsiHeight).toBe(175);
		expect(after.viewport).toEqual(before.viewport);
		expect(after.priceScale).toEqual(before.priceScale);
		expect(after.drawings).toEqual(before.drawings);
		expect(controller.getRenderState().draftDrawing).toBeNull();
		expect(slotX(controller, 16)).toBe(candleX);
		const ctx = host.querySelector('canvas')!.getContext('2d')!;
		const volume = ctx.getImageData(
			Math.round(candleX * devicePixelRatio),
			280 * devicePixelRatio,
			1,
			1
		).data;
		expect(volume[1]).toBeGreaterThan(volume[0]);
		expect(localStorage.getItem('tradingeye:rsi-pane-height')).toBe('0.35');
		// The 100 RSI trace still uses the Candle's x coordinate after resizing.
		const trace = ctx.getImageData(
			Math.round(candleX * devicePixelRatio),
			Math.round(298 * devicePixelRatio),
			1,
			1
		).data;
		expect(trace[2]).toBeGreaterThan(150);
		// The fixed 50 reference level moves to the middle of the resized pane.
		const level = ctx.getImageData(2 * devicePixelRatio, 384 * devicePixelRatio, 1, 1).data;
		const nearby = ctx.getImageData(2 * devicePixelRatio, 383 * devicePixelRatio, 1, 1).data;
		expect(level[0]).toBeGreaterThan(nearby[0]);
	} finally {
		host.remove();
		localStorage.removeItem('tradingeye:rsi-pane-height');
	}
});

it('restores global RSI height across remount, container resize, Pair/Timeframe changes and toggling', async () => {
	localStorage.setItem('tradingeye:rsi-pane-height', '0.4');
	localStorage.setItem('tradingeye:rsi', JSON.stringify({ enabled: true, length: 28 }));
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		const mounted = await render(CandlestickChart, {
			target: host,
			props: {
				candles,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(visibleRsiSettings)
			}
		});
		await paint();
		expect(controller.getRenderState().layout.rsiHeight).toBe(200);
		const divider = host.querySelector<HTMLElement>('[role="separator"]')!;
		divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		await paint();
		expect(localStorage.getItem('tradingeye:rsi-pane-height')).toBe('0.39');
		expect(JSON.parse(localStorage.getItem('tradingeye:rsi')!)).toEqual({
			enabled: true,
			length: 28
		});
		host.style.height = '600px';
		await expect.poll(() => controller.getRenderState().layout.rsiHeight).toBe(234);
		await mounted.rerender({ instrument: 'KRAKEN:ETH/USD', timeframe: '4H' });
		await paint();
		expect(controller.getRenderState().layout.rsiHeight).toBe(234);
		await mounted.rerender({
			indicatorSettings: testIndicatorSettings(DEFAULT_APPLIED_INDICATOR_SETTINGS)
		});
		await paint();
		expect(host.querySelector('[role="separator"]')).toBeNull();
		expect(controller.getRenderState().layout.plotHeight).toBe(572);
		expect(localStorage.getItem('tradingeye:rsi-pane-height')).toBe('0.39');
		await mounted.rerender({ indicatorSettings: testIndicatorSettings(visibleRsiSettings) });
		await paint();
		expect(controller.getRenderState().layout.rsiHeight).toBe(234);
		await mounted.unmount();
		const restored = new ChartController(controllerEditing({ instrument: '' }));
		await render(CandlestickChart, {
			target: host,
			props: {
				candles,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller: restored,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(visibleRsiSettings)
			}
		});
		await paint();
		expect(restored.getRenderState().layout.rsiHeight).toBe(234);
		await expect.element(page.getByRole('separator')).toHaveAttribute('aria-valuenow', '39');
	} finally {
		host.remove();
		localStorage.removeItem('tradingeye:rsi-pane-height');
		localStorage.removeItem('tradingeye:rsi');
	}
});

it.each(['broken', 'null', '"0.4"', '{}', '[]', '0.14', '0.51', '1e999'])(
	'falls back to 25%% for invalid saved RSI height %s',
	async (saved) => {
		localStorage.setItem('tradingeye:rsi-pane-height', saved);
		const host = document.createElement('div');
		host.style.cssText = 'width:900px;height:500px';
		document.body.appendChild(host);
		try {
			const controller = new ChartController(controllerEditing({ instrument: '' }));
			await render(CandlestickChart, {
				target: host,
				props: {
					candles,
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					controller,
					editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
					indicatorSettings: testIndicatorSettings(visibleRsiSettings)
				}
			});
			await paint();
			expect(controller.getRenderState().layout.rsiHeight).toBe(125);
			await expect.element(page.getByRole('separator')).toHaveAttribute('aria-valuenow', '25');
		} finally {
			host.remove();
			localStorage.removeItem('tradingeye:rsi-pane-height');
		}
	}
);

it('keeps RSI resizing usable when browser preference storage throws', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
		throw new Error('Storage blocked');
	});
	const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
		throw new Error('Storage blocked');
	});
	try {
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		await render(CandlestickChart, {
			target: host,
			props: {
				candles,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(visibleRsiSettings)
			}
		});
		await paint();
		expect(controller.getRenderState().layout.rsiHeight).toBe(125);
		host
			.querySelector('[role="separator"]')!
			.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
		await paint();
		expect(controller.getRenderState().layout.rsiHeight).toBe(250);
	} finally {
		get.mockRestore();
		set.mockRestore();
		host.remove();
	}
});

it('selects the same Candle in either pane, shows warmup gaps, and restores latest RSI on leave', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		await render(CandlestickChart, {
			target: host,
			props: {
				candles: candles.map((c, i) => (i === 19 ? { ...c, close: 117 } : c)),
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(visibleRsiSettings)
			}
		});
		await paint();
		const canvas = host.querySelector('canvas')!;
		const rect = canvas.getBoundingClientRect();
		const readout = page.getByTestId('rsi-readout');
		for (const y of [100, 400]) {
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					clientX: rect.left + slotX(controller, 15),
					clientY: rect.top + y,
					bubbles: true
				})
			);
			await expect.element(readout).toHaveTextContent('RSI (14) 100.00');
			expect(host.querySelector('[data-testid="rsi-readout"]')!.textContent).not.toContain(
				'Forming'
			);
			expect(controller.getRenderState().crosshair?.candleIndex).toBe(15);
			await expect.element(page.getByTestId('legend-close')).toHaveTextContent('115.00');
		}
		canvas.dispatchEvent(
			new PointerEvent('pointermove', {
				clientX: rect.left + slotX(controller, 13),
				clientY: rect.top + 400,
				bubbles: true
			})
		);
		await expect.element(readout).toHaveTextContent('RSI (14) —');
		expect(host.querySelector('[data-testid="rsi-readout"]')!.textContent).not.toContain(
			'Insufficient history'
		);
		canvas.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }));
		await expect.element(readout).toHaveTextContent('RSI (14) 92.86');
		expect(controller.getRenderState().crosshair).toBeNull();
	} finally {
		host.remove();
	}
});

it('paints a shared vertical crosshair after pan and zoom without a price guide for RSI hover', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		await render(CandlestickChart, {
			target: host,
			props: {
				candles,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(visibleRsiSettings)
			}
		});
		await paint();
		panBySlots(controller, -3);
		zoomAt(controller, 1.3, slotX(controller, 15));
		await paint();
		const canvas = host.querySelector('canvas')!;
		const ctx = canvas.getContext('2d')!;
		const rect = canvas.getBoundingClientRect();
		const { layout } = controller.getRenderState();
		const x = slotX(controller, 15);
		const strip = (y: number, height: number) =>
			Array.from(
				ctx.getImageData(
					Math.floor(x) * devicePixelRatio,
					y * devicePixelRatio,
					2 * devicePixelRatio,
					height * devicePixelRatio
				).data
			);
		const priceBefore = strip(20, 200);
		const rsiBefore = strip(layout.plotHeight + 20, 80);
		canvas.dispatchEvent(
			new PointerEvent('pointermove', {
				clientX: rect.left + x,
				clientY: rect.top + layout.plotHeight + 60,
				bubbles: true
			})
		);
		await paint();
		expect(controller.getRenderState().crosshair?.x).toBeCloseTo(x);
		expect(strip(20, 200)).not.toEqual(priceBefore);
		expect(strip(layout.plotHeight + 20, 80)).not.toEqual(rsiBefore);
		// An RSI pointer must not paint a misleading price pill at the bottom of price.
		const pricePill = ctx.getImageData(
			(layout.plotWidth + 2) * devicePixelRatio,
			(layout.plotHeight - 15) * devicePixelRatio,
			devicePixelRatio,
			devicePixelRatio
		).data;
		expect(Array.from(pricePill).slice(0, 3)).toEqual([19, 23, 34]);
	} finally {
		host.remove();
	}
});

it('refreshes both readouts under a fixed pointer through live changes, rollover and series replacement', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		const mounted = await render(CandlestickChart, {
			target: host,
			props: {
				candles,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(visibleRsiSettings)
			}
		});
		await paint();
		const canvas = host.querySelector('canvas')!;
		const rect = canvas.getBoundingClientRect();
		canvas.dispatchEvent(
			new PointerEvent('pointermove', {
				clientX: rect.left + slotX(controller, 19),
				clientY: rect.top + 400,
				bubbles: true
			})
		);
		const readout = page.getByTestId('rsi-readout');
		await expect.element(readout).toHaveTextContent('RSI (14) 100.00');
		const live = candles.map((candle) => ({ ...candle }));
		live[19].close = 117;
		await mounted.rerender({ candles: live });
		await expect.element(readout).toHaveTextContent('RSI (14) 92.86');
		await expect.element(page.getByTestId('legend-close')).toHaveTextContent('117.00');
		await mounted.rerender({
			candles: [
				...live.slice(0, -1),
				{ ...live[19], isClosed: true },
				{ ...live[19], openTime: live[19].openTime + 86400, close: 118 }
			]
		});
		await expect.element(readout).toHaveTextContent('RSI (14) 93.37');
		await expect.element(page.getByTestId('legend-close')).toHaveTextContent('118.00');
		// Navigation must reselect the Candle under the stationary pointer for both legends.
		panBySlots(controller, -1);
		await expect.element(readout).toHaveTextContent('RSI (14) 92.86');
		await expect.element(page.getByTestId('legend-close')).toHaveTextContent('117.00');
		await mounted.rerender({
			instrument: 'KRAKEN:ETH/USD',
			candles: candles.map((c) => ({ ...c, close: 80, isClosed: true }))
		});
		await expect.element(readout).toHaveTextContent('RSI (14) 50.00');
		await expect.element(page.getByTestId('legend-close')).toHaveTextContent('80.00');
		await mounted.rerender({
			timeframe: '1M',
			candles: candles.slice(0, 10).map((c) => ({ ...c, close: 70, isClosed: true }))
		});
		await expect.element(readout).toHaveTextContent('RSI (14) — Insufficient history');
		await expect.element(page.getByTestId('legend-close')).toHaveTextContent('70.00');
	} finally {
		host.remove();
	}
});

it('updates the visible label, warmup and latest readout when length changes', async () => {
	const mounted = await render(CandlestickChart, {
		props: {
			candles,
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D',
			editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
			indicatorSettings: testIndicatorSettings(visibleRsiSettings)
		}
	});
	await mounted.rerender({
		indicatorSettings: testIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			rsi: { enabled: true, length: 500 }
		})
	});
	await expect
		.element(page.getByTestId('rsi-readout'))
		.toHaveTextContent('RSI (500) — Insufficient history');
	await mounted.rerender({
		indicatorSettings: testIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			rsi: { enabled: true, length: 1 }
		})
	});
	await expect.element(page.getByTestId('rsi-readout')).toHaveTextContent('RSI (1) 100.00');
});

it('allows a new divider drag after RSI is disabled during an unfinished drag', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		const mounted = await render(CandlestickChart, {
			target: host,
			props: {
				candles,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(visibleRsiSettings)
			}
		});
		await paint();
		const pointer = (type: string, pointerId: number, y: number) =>
			host.querySelector('[role="separator"]')!.dispatchEvent(
				new PointerEvent(type, {
					pointerId,
					button: 0,
					clientY: y,
					bubbles: true,
					cancelable: true
				})
			);
		pointer('pointerdown', 1, 347);
		await mounted.rerender({
			indicatorSettings: testIndicatorSettings(DEFAULT_APPLIED_INDICATOR_SETTINGS)
		});
		await mounted.rerender({ indicatorSettings: testIndicatorSettings(visibleRsiSettings) });
		pointer('pointerdown', 2, 347);
		pointer('pointermove', 2, 297);
		pointer('pointerup', 2, 297);
		expect(controller.getRenderState().layout.rsiHeight).toBe(175);
	} finally {
		host.remove();
		localStorage.removeItem('tradingeye:rsi-pane-height');
	}
});

it('applies independent RSI appearance to Canvas without changing values or navigation', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		const mounted = await render(CandlestickChart, {
			target: host,
			props: {
				candles,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(visibleRsiSettings)
			}
		});
		await paint();
		const before = controller.getRenderState();
		await mounted.rerender({
			indicatorSettings: testIndicatorSettings({
				...visibleRsiSettings,
				rsi: {
					...visibleRsiSettings.rsi,
					thresholds: { lower: 30, upper: 100 },
					appearance: {
						...DEFAULT_RSI_APPEARANCE,
						line: { color: '#ff0000', transparency: 0 },
						shade: { color: '#00ff00', transparency: 0 },
						lowerGuide: { color: '#0000ff', transparency: 0 },
						centerGuide: { color: '#ffff00', transparency: 0 },
						upperGuide: { color: '#00ffff', transparency: 0 }
					}
				}
			})
		});
		await paint();
		const ctx = host.querySelector('canvas')!.getContext('2d')!;
		const pixel = (x: number, y: number) =>
			Array.from(
				ctx.getImageData(Math.round(x * devicePixelRatio), Math.round(y * devicePixelRatio), 1, 1)
					.data
			).slice(0, 3);
		// Fully covered interior pixels. Guide samples fall on the first dash, away from the trace.
		expect(pixel(20, 410)).toEqual([0, 255, 0]);
		expect(pixel(2, 434)).toEqual([0, 0, 255]);
		expect(pixel(2, 409)).toEqual([255, 255, 0]);
		expect(pixel(2, 347)).toEqual([0, 255, 255]);
		const trace = pixel(slotX(controller, 16), 348);
		expect(trace[0]).toBeGreaterThan(180);
		expect(trace[1]).toBeLessThan(80);
		expect(trace[2]).toBeLessThan(40);
		const appearance = {
			line: { color: '#ff0000', transparency: 0 },
			shade: { color: '#00ff00', transparency: 0 },
			lowerGuide: { color: '#0000ff', transparency: 0 },
			centerGuide: { color: '#ffff00', transparency: 0 },
			upperGuide: { color: '#00ffff', transparency: 0 }
		};
		const samples = {
			line: [slotX(controller, 16), 348],
			shade: [20, 410],
			lowerGuide: [2, 434],
			centerGuide: [2, 409],
			upperGuide: [2, 347]
		};
		const keys = Object.keys(appearance) as (keyof typeof appearance)[];
		const visible = keys.map((key) => pixel(samples[key][0], samples[key][1]));
		for (const hidden of keys) {
			await mounted.rerender({
				indicatorSettings: testIndicatorSettings({
					...visibleRsiSettings,
					rsi: {
						...visibleRsiSettings.rsi,
						thresholds: { lower: 30, upper: 100 },
						appearance: {
							...DEFAULT_RSI_APPEARANCE,
							...appearance,
							[hidden]: { ...appearance[hidden], transparency: 100 }
						}
					}
				})
			});
			await paint();
			for (const [i, key] of keys.entries()) {
				const observed = pixel(samples[key][0], samples[key][1]);
				if (key === hidden) expect(observed).not.toEqual(visible[i]);
				else if (hidden === 'shade' && key === 'line') {
					// With upper=100, the antialiased trace blends over the shaded area.
					expect(observed[0]).toBeGreaterThan(180);
					expect(observed[1]).toBeLessThan(30);
				} else expect(observed).toEqual(visible[i]);
			}
			if (hidden === 'line' || hidden === 'shade')
				expect(pixel(samples[hidden][0], samples[hidden][1])).toEqual(
					hidden === 'line' ? [0, 255, 0] : [19, 23, 34]
				);
		}
		await mounted.rerender({
			indicatorSettings: testIndicatorSettings({
				...visibleRsiSettings,
				rsi: {
					...visibleRsiSettings.rsi,
					thresholds: { lower: 30, upper: 100 },
					appearance: {
						...DEFAULT_RSI_APPEARANCE,
						...appearance,
						shade: { color: '#00ff00', transparency: 50 }
					}
				}
			})
		});
		await paint();
		// Half green over #131722, allowing one channel unit for browser rounding.
		const halfShade = pixel(20, 410);
		for (const [i, expected] of [10, 139, 17].entries())
			expect(Math.abs(halfShade[i] - expected)).toBeLessThanOrEqual(1);
		const after = controller.getRenderState();
		expect(after.rsi!.values).toEqual(before.rsi!.values);
		expect(after.viewport).toEqual(before.viewport);
		expect(after.priceScale).toEqual(before.priceScale);
	} finally {
		host.remove();
	}
});

it('splits excursions at both thresholds and keeps exact-boundary segments neutral on Canvas', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		// At length 2 these closes give 75, 30, 13.636..., 10, 75, then >75 and <30.
		const prices = [1000, 1003, 1002, 999, 996, 995, 999.875, 1049.875, 849.875];
		const series = prices.map((close, i) => ({
			...candles[i],
			open: close,
			close,
			high: close + 1,
			low: close - 1,
			isClosed: i < prices.length - 1
		}));
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		await render(CandlestickChart, {
			target: host,
			props: {
				candles: series,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings({
					...visibleRsiSettings,
					rsi: { enabled: true, length: 2, thresholds: { lower: 30, upper: 75 } }
				})
			}
		});
		zoomAt(controller, 6, slotX(controller, 5));
		panBySlots(
			controller,
			(slotX(controller, 5) - 400) / controller.getRenderState().viewport.candleStep
		);
		await paint();
		const ctx = host.querySelector('canvas')!.getContext('2d')!;
		const sample = (slot: number, value: number) => {
			const { layout } = controller.getRenderState();
			const x = slotX(controller, slot);
			const y = layout.plotHeight + (1 - value / 100) * layout.rsiHeight!;
			const patch = ctx.getImageData(
				Math.round(x * devicePixelRatio) - 1,
				Math.round(y * devicePixelRatio) - 1,
				3,
				3
			).data;
			const pixels = Array.from({ length: 9 }, (_, i) => Array.from(patch.slice(i * 4, i * 4 + 3)));
			return pixels.sort((a, b) => b[2] - a[2])[0];
		};
		const blue = (slot: number, value: number) => {
			const color = sample(slot, value);
			expect(color[2]).toBeGreaterThan(150);
			expect(color[0]).toBeLessThan(30);
		};
		const normal = (slot: number, value: number) => {
			const color = sample(slot, value);
			expect(color[0]).toBeGreaterThan(100);
			expect(color[2]).toBeGreaterThan(color[1]);
		};
		// Exact 75 -> exact 30 stays normal; entry and sustained lows stay bright blue.
		normal(2.5, 52.5);
		blue(3.5, 240 / 11);
		blue(4.5, 130 / 11);
		blue(5.15, 19.75);
		normal(5.6, 49);
		// One later segment traverses both boundaries: inspect all three portions.
		// Hand-worked Wilder gain/loss ratios: 1681/27, then 1681/12827.
		const from = (100 * 1681) / 1708;
		const to = (100 * 1681) / 14508;
		const slotAt = (value: number) => 7 + (value - from) / (to - from);
		blue(slotAt(85), 85);
		normal(slotAt(50), 50);
		blue(slotAt(25), 25);
	} finally {
		host.remove();
	}
});

it('keeps excursion styles independent, moves guides and shading, and repaints live readings after navigation', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		// Length 1 gives horizontal 100, 0 and 50 runs, including a Forming Candle at 100.
		const series = [100, 101, 102, 101, 100, 100, 100, 101, 102].map((close, i) => ({
			...candles[i],
			open: close,
			close,
			high: close + 1,
			low: close - 1,
			isClosed: i < 8
		}));
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		const mounted = await render(CandlestickChart, {
			target: host,
			props: {
				candles: series,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings({
					...visibleRsiSettings,
					rsi: { enabled: true, length: 1 }
				})
			}
		});
		await paint();
		const ctx = host.querySelector('canvas')!.getContext('2d')!;
		const pixel = (x: number, y: number) =>
			Array.from(
				ctx.getImageData(Math.floor(x * devicePixelRatio), Math.floor(y * devicePixelRatio), 1, 1)
					.data
			).slice(0, 3);
		const yFor = (value: number) => {
			const { layout } = controller.getRenderState();
			return Math.max(
				layout.plotHeight + 1,
				Math.min(
					layout.plotHeight + layout.rsiHeight! - 1,
					layout.plotHeight + (1 - value / 100) * layout.rsiHeight!
				)
			);
		};
		const trace = (slot: number, value: number) => pixel(slotX(controller, slot), yFor(value));
		for (const color of [trace(1.5, 100), trace(3.5, 0), trace(7.5, 100)]) {
			expect(color[0]).toBeLessThan(30);
			expect(color[2]).toBeGreaterThan(150);
		}
		const appearance = {
			...DEFAULT_RSI_APPEARANCE,
			shade: { color: '#00ff00', transparency: 0 },
			lowerGuide: { color: '#ff0000', transparency: 0 },
			centerGuide: { color: '#ffff00', transparency: 0 },
			upperGuide: { color: '#ffffff', transparency: 0 }
		};
		const settings = {
			...visibleRsiSettings,
			rsi: {
				enabled: true,
				length: 1,
				thresholds: { lower: 20, upper: 85 },
				appearance
			}
		};
		const before = controller.getRenderState();
		const priceBefore = Array.from(ctx.getImageData(20, 20, 100, 100).data);
		await mounted.rerender({ indicatorSettings: testIndicatorSettings(settings) });
		await paint();
		expect(pixel(20, yFor(60))).toEqual([0, 255, 0]);
		expect(pixel(20, yFor(25))).toEqual([0, 255, 0]);
		expect(pixel(20, yFor(90))).toEqual([19, 23, 34]);
		expect(pixel(2, yFor(20))).toEqual([255, 0, 0]);
		expect(pixel(2, yFor(50))).toEqual([255, 255, 0]);
		expect(pixel(2, yFor(85))).toEqual([255, 255, 255]);
		expect(Array.from(ctx.getImageData(20, 20, 100, 100).data)).toEqual(priceBefore);
		expect(controller.getRenderState().rsi!.values).toEqual(before.rsi!.values);
		expect(controller.getRenderState().viewport).toEqual(before.viewport);
		const lowerVisible = trace(3.5, 0);
		const upperVisible = trace(1.5, 100);
		for (const hidden of ['aboveThreshold', 'belowThreshold'] as const) {
			await mounted.rerender({
				indicatorSettings: testIndicatorSettings({
					...settings,
					rsi: {
						...settings.rsi,
						appearance: { ...appearance, [hidden]: { color: '#00b0ff', transparency: 100 } }
					}
				})
			});
			await paint();
			expect(trace(3.5, 0)).toEqual(hidden === 'belowThreshold' ? [19, 23, 34] : lowerVisible);
			expect(trace(1.5, 100)).toEqual(hidden === 'aboveThreshold' ? [19, 23, 34] : upperVisible);
		}
		// User-chosen excursion colors remain independent of the purple neutral trace.
		await mounted.rerender({
			indicatorSettings: testIndicatorSettings({
				...settings,
				rsi: {
					...settings.rsi,
					appearance: {
						...appearance,
						aboveThreshold: { color: '#ff0000', transparency: 0 },
						belowThreshold: { color: '#00ffff', transparency: 0 }
					}
				}
			})
		});
		await paint();
		expect(trace(1.5, 100)[0]).toBeGreaterThan(150);
		expect(trace(3.5, 0)[1]).toBeGreaterThan(150);
		panBySlots(controller, -1);
		zoomAt(controller, 2, slotX(controller, 4));
		controller.setRsiHeightFraction(0.35);
		await paint();
		expect(trace(1.5, 100)[0]).toBeGreaterThan(150);
		expect(trace(3.5, 0)[1]).toBeGreaterThan(150);
		const live = series.map((candle) => ({ ...candle }));
		live[8] = { ...live[8], close: 100, low: 99 };
		for (let update = 0; update < 3; update++) await mounted.rerender({ candles: [...live] });
		await paint();
		// Latest RSI 0 makes the final part of the 100 -> 0 stroke cyan.
		expect(controller.getRenderState().rsi!.values.at(-1)).toBe(0);
		expect(trace(7.9, 10)[1]).toBeGreaterThan(150);
		expect(trace(7.9, 10)[0]).toBeLessThan(30);
		await mounted.rerender({
			candles: [
				...live.slice(0, -1),
				{ ...live[8], isClosed: true },
				{ ...live[8], openTime: live[8].openTime + 86400, close: 101, high: 102, isClosed: false }
			]
		});
		await paint();
		expect(controller.getRenderState().rsi!.values.slice(-2)).toEqual([0, 100]);
		expect(trace(8.9, 90)[0]).toBeGreaterThan(150);
		// With thresholds at the scale endpoints, even flat 0/100 runs are neutral.
		await mounted.rerender({
			indicatorSettings: testIndicatorSettings({
				...settings,
				rsi: {
					...settings.rsi,
					thresholds: { lower: 0, upper: 100 },
					appearance: { ...appearance, shade: { color: '#00ff00', transparency: 100 } }
				}
			})
		});
		await paint();
		for (const color of [trace(1.5, 100), trace(3.5, 0)]) {
			expect(color[0]).toBeGreaterThan(100);
			expect(color[2]).toBeGreaterThan(150);
		}
	} finally {
		host.remove();
	}
});

it('paints divergence connectors and direction labels only inside RSI, retaining anchors during navigation and resizing', async () => {
	const data: Candle[] = [100, 102, 104, 102, 104, 103.5, 105.5, 106].map((close, i) => ({
		openTime: 1704067200 + i * 86400,
		open: close,
		close,
		high: close + 1,
		low: i === 3 ? 90 : i === 5 ? 80 : close - 1,
		volume: 100,
		isClosed: i < 7
	}));
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		const settings = { ...DEFAULT_APPLIED_INDICATOR_SETTINGS, rsi: { enabled: true, length: 2 } };
		const mounted = await render(CandlestickChart, {
			target: host,
			props: {
				candles: data,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(settings)
			}
		});
		await paint();
		const canvas = host.querySelector('canvas')!;
		const ctx = canvas.getContext('2d')!;
		const pixels = (x: number, y: number, width: number, height: number) =>
			Array.from(
				ctx.getImageData(
					Math.round(x * devicePixelRatio),
					Math.round(y * devicePixelRatio),
					Math.round(width * devicePixelRatio),
					Math.round(height * devicePixelRatio)
				).data
			);
		const connectorPixels = () => {
			const { layout } = controller.getRenderState();
			return pixels(
				slotX(controller, 4) - 2,
				layout.plotHeight + layout.rsiHeight! * 0.45 - 2,
				5,
				5
			);
		};
		const blue = (data: number[]) =>
			data.some((red, i) => i % 4 === 0 && data[i + 2] > 170 && data[i + 1] > 80 && red < 80);
		expect(blue(connectorPixels())).toBe(true);
		const { layout } = controller.getRenderState();
		const priceBefore = pixels(0, 0, layout.width, layout.plotHeight);
		// The label sits above the connector's middle and contains actual colored glyph pixels.
		const labelBefore = pixels(
			slotX(controller, 4) - 55,
			layout.plotHeight + layout.rsiHeight! * 0.45 - 20,
			110,
			14
		);
		expect(blue(labelBefore)).toBe(true);
		const qualified = controller.getRenderState().rsi!.divergences;
		await mounted.rerender({
			indicatorSettings: testIndicatorSettings({
				...settings,
				rsi: { ...settings.rsi, divergenceEnabled: false }
			})
		});
		await paint();
		expect(blue(connectorPixels())).toBe(false);
		expect(pixels(0, 0, layout.width, layout.plotHeight)).toEqual(priceBefore);
		expect(
			pixels(slotX(controller, 4) - 55, layout.plotHeight + layout.rsiHeight! * 0.45 - 20, 110, 14)
		).not.toEqual(labelBefore);
		const hiddenConnector = connectorPixels();
		const peakRed = (data: number[]) => Math.max(...data.filter((_, i) => i % 4 === 0));
		for (const transparency of [0, 50, 100]) {
			await mounted.rerender({
				indicatorSettings: testIndicatorSettings({
					...settings,
					rsi: {
						...settings.rsi,
						appearance: {
							...DEFAULT_RSI_APPEARANCE,
							divergence: { color: '#ff3300', transparency }
						}
					}
				})
			});
			await paint();
			if (transparency === 0) expect(peakRed(connectorPixels())).toBeGreaterThan(200);
			else if (transparency === 50) {
				expect(peakRed(connectorPixels())).toBeGreaterThan(100);
				expect(peakRed(connectorPixels())).toBeLessThan(180);
			} else expect(connectorPixels()).toEqual(hiddenConnector);
			expect(pixels(0, 0, layout.width, layout.plotHeight)).toEqual(priceBefore);
			expect(controller.getRenderState().rsi!.divergences).toEqual(qualified);
		}
		await mounted.rerender({ indicatorSettings: testIndicatorSettings(settings) });
		panBySlots(controller, -1);
		zoomAt(controller, 1.7, slotX(controller, 4));
		host
			.querySelector('[role="separator"]')!
			.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
		await paint();
		expect(blue(connectorPixels())).toBe(true);
		expect(controller.getRenderState().rsi!.divergences).toEqual(qualified);
		// Straddle the right plot boundary: the connector must not bleed onto the RSI scale.
		const edge = controller.getRenderState();
		panBySlots(
			controller,
			(slotX(controller, 4) - edge.layout.plotWidth) / edge.viewport.candleStep
		);
		await paint();
		expect(slotX(controller, 3)).toBeLessThan(edge.layout.plotWidth);
		expect(slotX(controller, 5)).toBeGreaterThan(edge.layout.plotWidth);
		const scaleWithPattern = pixels(
			edge.layout.plotWidth + 2,
			edge.layout.plotHeight,
			60,
			edge.layout.rsiHeight!
		);
		await mounted.rerender({
			indicatorSettings: testIndicatorSettings({
				...settings,
				rsi: { ...settings.rsi, divergenceEnabled: false }
			})
		});
		await paint();
		expect(controller.getRenderState().layout).toEqual(edge.layout);
		expect(
			blue(pixels(edge.layout.plotWidth + 2, edge.layout.plotHeight, 60, edge.layout.rsiHeight!))
		).toBe(false);
		expect(blue(scaleWithPattern)).toBe(false);
		await mounted.rerender({
			indicatorSettings: testIndicatorSettings({
				...settings,
				rsi: { ...settings.rsi, enabled: false }
			})
		});
		expect(controller.getRenderState().rsi).toBeNull();
		await mounted.rerender({ indicatorSettings: testIndicatorSettings(settings) });
		expect(controller.getRenderState().rsi!.divergences).toEqual(qualified);
		await mounted.rerender({ instrument: 'KRAKEN:ETH/USD', timeframe: '1M', candles: [] });
		expect(controller.getRenderState().rsi!.divergences).toEqual([]);
	} finally {
		localStorage.removeItem('tradingeye:rsi-pane-height');
		host.remove();
	}
});

it('paints dashed failure-swing structure beside solid divergence, with independent visibility and pane-only marks', async () => {
	// Length-2 RSI 25 → 50 → 40 → 50 → 65.3846. Wick lows also qualify bullish divergence.
	const data: Candle[] = [100, 102, 100, 98, 99, 98.625, 98.8125, 99.0625, 99].map((close, i) => ({
		openTime: 1704067200 + i * 86400,
		open: close,
		close,
		high: close + 1,
		low: i === 3 ? 90 : i === 5 ? 80 : close - 1,
		volume: 100,
		isClosed: i < 8
	}));
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		// Make the trace transparent to observe actual connector gaps, without matching Canvas calls.
		const appearance = {
			...DEFAULT_RSI_APPEARANCE,
			line: { color: '#b39ddb', transparency: 100 },
			belowThreshold: { color: '#00b0ff', transparency: 100 },
			aboveThreshold: { color: '#00b0ff', transparency: 100 }
		};
		const settings = {
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			rsi: { enabled: true, length: 2, appearance }
		};
		const mounted = await render(CandlestickChart, {
			target: host,
			props: {
				candles: data,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(settings)
			}
		});
		zoomAt(controller, 8, slotX(controller, 4));
		await paint();
		const canvas = host.querySelector('canvas')!;
		const ctx = canvas.getContext('2d')!;
		const pixels = (x: number, y: number, width: number, height: number) =>
			Array.from(
				ctx.getImageData(
					Math.round(x * devicePixelRatio),
					Math.round(y * devicePixelRatio),
					Math.round(width * devicePixelRatio),
					Math.round(height * devicePixelRatio)
				).data
			);
		const blue = (data: number[]) =>
			data.some((r, i) => i % 4 === 0 && r < 80 && data[i + 1] > 80 && data[i + 2] > 170);
		const coverage = (start: number, end: number, from: number, to: number) => {
			const { layout } = controller.getRenderState();
			const x1 = slotX(controller, start),
				x2 = slotX(controller, end);
			return Array.from({ length: 30 }, (_, i) => {
				const f = 0.2 + (i * 0.35) / 29;
				return blue(
					pixels(
						x1 + (x2 - x1) * f,
						layout.plotHeight + (1 - (from + (to - from) * f) / 100) * layout.rsiHeight! - 1,
						1,
						3
					)
				);
			}).filter(Boolean).length;
		};
		const qualified = controller.getRenderState().rsi!;
		expect(qualified.failureSwings).toMatchObject([
			{ label: 'Bullish failure swing', breakout: { index: 7 } }
		]);
		expect(qualified.divergences).toHaveLength(1);
		const dashed = coverage(3, 4, 25, 50);
		expect(dashed).toBeGreaterThan(8);
		expect(dashed).toBeLessThan(26);
		expect(coverage(3, 5, 25, 40)).toBeGreaterThan(27);
		const { layout } = controller.getRenderState();
		const priceBefore = pixels(0, 0, layout.plotWidth, layout.plotHeight);
		await mounted.rerender({
			indicatorSettings: testIndicatorSettings({
				...settings,
				rsi: { ...settings.rsi, failureSwingsEnabled: false }
			})
		});
		await paint();
		expect(coverage(3, 4, 25, 50)).toBe(0);
		expect(coverage(3, 5, 25, 40)).toBeGreaterThan(27);
		expect(pixels(0, 0, layout.plotWidth, layout.plotHeight)).toEqual(priceBefore);
		await mounted.rerender({
			indicatorSettings: testIndicatorSettings({
				...settings,
				rsi: { ...settings.rsi, divergenceEnabled: false }
			})
		});
		await paint();
		expect(coverage(3, 4, 25, 50)).toBe(dashed);
		expect(coverage(3, 5, 25, 40)).toBe(0);
		const withoutDivergence = { ...settings, rsi: { ...settings.rsi, divergenceEnabled: false } };
		const readPane = () => {
			const { layout } = controller.getRenderState();
			return pixels(0, layout.plotHeight, layout.plotWidth, layout.rsiHeight!);
		};
		const breakout = qualified.failureSwings[0].breakout;
		const labelPixels = pixels(
			Math.min(slotX(controller, 7) - 60, layout.plotWidth - 135),
			layout.plotHeight + (1 - breakout.value / 100) * layout.rsiHeight! - 24,
			120,
			14
		);
		expect(blue(labelPixels)).toBe(true);
		await mounted.rerender({
			indicatorSettings: testIndicatorSettings({
				...withoutDivergence,
				rsi: { ...withoutDivergence.rsi, failureSwingsEnabled: false }
			})
		});
		await paint();
		const hidden = readPane();
		let opaqueIndex = -1;
		for (const transparency of [0, 50, 100]) {
			await mounted.rerender({
				indicatorSettings: testIndicatorSettings({
					...withoutDivergence,
					rsi: {
						...withoutDivergence.rsi,
						appearance: { ...appearance, failureSwing: { color: '#ff3300', transparency } }
					}
				})
			});
			await paint();
			const pane = readPane();
			if (transparency === 0) {
				opaqueIndex = pane.findIndex(
					(r, i) => i % 4 === 0 && r > 245 && pane[i + 1] < 80 && pane[i + 2] < 40
				);
				expect(opaqueIndex).toBeGreaterThan(-1);
			} else if (transparency === 50) {
				expect(pane[opaqueIndex]).toBeGreaterThan(115);
				expect(pane[opaqueIndex]).toBeLessThan(180);
			} else expect(pane).toEqual(hidden);
			expect(controller.getRenderState().rsi!.failureSwings).toEqual(qualified.failureSwings);
			expect(controller.getRenderState().rsi!.divergences).toEqual(qualified.divergences);
			expect(pixels(0, 0, layout.plotWidth, layout.plotHeight)).toEqual(priceBefore);
		}
		await mounted.rerender({ indicatorSettings: testIndicatorSettings(settings) });
		panBySlots(controller, -1);
		zoomAt(controller, 1.2, slotX(controller, 4));
		host
			.querySelector('[role="separator"]')!
			.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
		await paint();
		expect(coverage(3, 4, 25, 50)).toBeGreaterThan(8);
		expect(coverage(3, 4, 25, 50)).toBeLessThan(27);
		expect(coverage(3, 5, 25, 40)).toBeGreaterThan(27);
		const edge = controller.getRenderState();
		panBySlots(
			controller,
			(slotX(controller, 4) - edge.layout.plotWidth) / edge.viewport.candleStep
		);
		await paint();
		const scale = () =>
			pixels(edge.layout.plotWidth + 2, edge.layout.plotHeight, 60, edge.layout.rsiHeight!);
		const scaleBefore = scale();
		await mounted.rerender({
			indicatorSettings: testIndicatorSettings({
				...settings,
				rsi: { ...settings.rsi, failureSwingsEnabled: false, divergenceEnabled: false }
			})
		});
		await paint();
		expect(controller.getRenderState().layout).toEqual(edge.layout);
		expect(scale().every((value, i) => value === scaleBefore[i])).toBe(true);
		expect(blue(scale())).toBe(false);
		await mounted.rerender({
			indicatorSettings: testIndicatorSettings({
				...settings,
				rsi: { ...settings.rsi, enabled: false }
			})
		});
		expect(controller.getRenderState().rsi).toBeNull();
		await mounted.rerender({ indicatorSettings: testIndicatorSettings(settings) });
		expect(controller.getRenderState().rsi!.failureSwings).toEqual(qualified.failureSwings);
		await mounted.rerender({ instrument: 'KRAKEN:ETH/USD', timeframe: '1M', candles: [] });
		expect(controller.getRenderState().rsi!.failureSwings).toEqual([]);
	} finally {
		localStorage.removeItem('tradingeye:rsi-pane-height');
		host.remove();
	}
});

it('reconstructs both patterns from older loaded history after remount and live replacement', async () => {
	const prices = [100, 102, 100, 98, 99, 98.625, 98.8125, 99.0625, ...Array<number>(100).fill(99)];
	const history: Candle[] = prices.map((close, i) => ({
		openTime: 1704067200 + i * 86400,
		open: close,
		close,
		high: close + 1,
		low: i === 3 ? 90 : i === 5 ? 80 : close - 1,
		volume: 100,
		isClosed: i < prices.length - 1
	}));
	const settings = {
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		rsi: {
			enabled: true,
			length: 2,
			maxPatternSpan: 4,
			appearance: {
				...DEFAULT_RSI_APPEARANCE,
				divergence: { color: '#ff0000', transparency: 0 },
				failureSwing: { color: '#00ff00', transparency: 0 }
			}
		}
	};
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		for (let mount = 0; mount < 2; mount++) {
			const controller = new ChartController(controllerEditing({ instrument: '' }));
			const mounted = await render(CandlestickChart, {
				target: host,
				props: {
					candles: history,
					instrument: mount ? 'KRAKEN:ETH/USD' : 'KRAKEN:BTC/USD',
					timeframe: mount ? '4H' : '1D',
					controller,
					editing: testDrawingEditing({
						instrument: mount ? 'KRAKEN:ETH/USD' : 'KRAKEN:BTC/USD',
						drawings: []
					}),
					indicatorSettings: testIndicatorSettings(settings)
				}
			});
			const patterns = controller.getRenderState().rsi!;
			expect(patterns.failureSwings).toMatchObject([
				{ from: { index: 3 }, breakout: { index: 7 } }
			]);
			expect(patterns.divergences).toHaveLength(1);
			const state = controller.getRenderState();
			panBySlots(
				controller,
				(slotX(controller, 4) - state.layout.plotWidth / 2) / state.viewport.candleStep
			);
			zoomAt(controller, 4, slotX(controller, 4));
			await paint();
			const canvas = host.querySelector('canvas')!;
			const { layout } = controller.getRenderState();
			const pane = canvas
				.getContext('2d')!
				.getImageData(
					0,
					Math.round(layout.plotHeight * devicePixelRatio),
					Math.round(layout.plotWidth * devicePixelRatio),
					Math.round(layout.rsiHeight! * devicePixelRatio)
				).data;
			expect(
				pane.some((r, i) => i % 4 === 0 && r < 60 && pane[i + 1] > 180 && pane[i + 2] < 60)
			).toBe(true);
			expect(
				pane.some((r, i) => i % 4 === 0 && r > 200 && pane[i + 1] < 80 && pane[i + 2] < 80)
			).toBe(true);
			const adverse = history.map((c, i) =>
				i === history.length - 1 ? { ...c, close: 90, low: 89 } : c
			);
			await mounted.rerender({ candles: adverse });
			expect(controller.getRenderState().rsi!.failureSwings).toEqual(patterns.failureSwings);
			expect(controller.getRenderState().rsi!.divergences).toEqual(patterns.divergences);
			await mounted.unmount();
		}
	} finally {
		host.remove();
	}
});
