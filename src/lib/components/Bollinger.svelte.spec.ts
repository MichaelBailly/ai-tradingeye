import { testDrawingEditing as controllerEditing } from './chartFixtures.test-support.ts';
import { testDrawingEditing, testIndicatorSettings } from './chartFixtures.test-support.ts';
import { DEFAULT_APPLIED_INDICATOR_SETTINGS } from '#lib/indicators/appliedSettings.ts';
import '../../routes/layout.css';
import { expect, it, beforeEach, afterEach } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import CandlestickChart from './CandlestickChart.svelte';

let testHost: HTMLDivElement;
beforeEach(() => {
	testHost = document.createElement('div');
	testHost.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(testHost);
});
afterEach(() => testHost.remove());

it('shows configured prices and insufficient history for the selected Candle', async () => {
	await render(CandlestickChart, {
		target: testHost,
		props: {
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D',
			priceDecimals: 3,
			candles: [1, 3].map((close, i) => ({
				openTime: 1704067200 + i * 86400,
				open: close,
				close,
				high: close,
				low: close,
				volume: 1,
				isClosed: false
			})),
			editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
			indicatorSettings: testIndicatorSettings({
				...DEFAULT_APPLIED_INDICATOR_SETTINGS,
				bollinger: { enabled: true, length: 2, multiplier: 2 }
			})
		}
	});
	await expect.element(page.getByTestId('bollinger-readout')).toMatchTextContent('Upper 4.000');
	await page.getByRole('button', { name: 'Bollinger Bands settings' }).click();
	await expect.element(page.getByRole('dialog')).toBeVisible();
});

import { ChartController } from '#lib/chart/controller.ts';
import { indexToX } from '#lib/chart/timeScale.ts';

it('follows shared hover, refreshes a stationary selection, and returns to latest on leave', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	const controller = new ChartController(controllerEditing({ instrument: '' }));
	const candles = [1, 3, 5].map((close, i) => ({
		openTime: 1704067200 + i * 86400,
		open: close,
		close,
		high: close,
		low: close,
		volume: 1,
		isClosed: i < 2
	}));
	try {
		const mounted = await render(CandlestickChart, {
			target: host,
			props: {
				candles,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				priceDecimals: 2,
				controller,
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings({
					rsi: { enabled: true, length: 14 },
					bollinger: { enabled: true, length: 2, multiplier: 2 }
				})
			}
		});
		const readout = page.getByTestId('bollinger-readout');
		await expect.element(readout).toMatchTextContent('Upper 6.00');
		const canvas = host.querySelector('canvas')!;
		const rect = canvas.getBoundingClientRect();
		const hover = (i: number) => {
			const state = controller.getRenderState();
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					clientX: rect.left + indexToX(i, state.viewport, state.layout.plotWidth),
					clientY: rect.top + 100,
					bubbles: true
				})
			);
		};
		hover(0);
		await expect.element(readout).toMatchTextContent('Upper —');
		hover(2);
		await mounted.rerender({ candles: candles.map((c, i) => (i === 2 ? { ...c, close: 7 } : c)) });
		await expect.element(readout).toMatchTextContent('Upper 9.00');
		hover(1);
		await expect.element(readout).toMatchTextContent('Upper 4.00');
		canvas.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }));
		await expect.element(readout).toMatchTextContent('Upper 9.00');
		await mounted.rerender({ instrument: 'KRAKEN:ETH/USD', timeframe: '1M', candles: [] });
		await expect.element(readout).toMatchTextContent('Insufficient history');
	} finally {
		host.remove();
	}
});

it('applies valid settings immediately, retains last valid values and traps/restores keyboard focus', async () => {
	const indicatorSettings = {
		...DEFAULT_APPLIED_INDICATOR_SETTINGS,
		bollinger: { enabled: true, length: 20, multiplier: 2 }
	};
	await render(CandlestickChart, {
		target: testHost,
		props: {
			candles: [],
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D',
			editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
			indicatorSettings: testIndicatorSettings(indicatorSettings)
		}
	});
	const gear = page.getByRole('button', { name: 'Bollinger Bands settings' });
	await gear.click();
	const length = page.getByRole('textbox', { name: 'Bollinger Bands length' });
	const multiplier = page.getByRole('textbox', { name: 'Bollinger Bands multiplier' });
	await expect.element(length).toHaveFocus();
	await length.fill('500');
	await multiplier.fill('0.1');
	await expect.element(page.getByTestId('bollinger-readout')).toMatchTextContent('(500, 0.1)');
	await length.fill('1');
	await multiplier.fill('2.25');
	await expect.element(length).toHaveAttribute('aria-invalid', 'true');
	await expect.element(multiplier).toHaveAttribute('aria-invalid', 'true');
	await expect.element(page.getByTestId('bollinger-readout')).toMatchTextContent('(500, 0.1)');
	const input = document.getElementById('bollinger-length')!;
	input.focus();
	window.dispatchEvent(
		new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true })
	);
	await expect
		.element(page.getByRole('button', { name: 'Close Bollinger Bands Settings' }))
		.toHaveFocus();
	window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', cancelable: true }));
	await expect.element(length).toHaveFocus();
	window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
	await expect.element(gear).toHaveFocus();
	await gear.click();
	await expect.element(length).toHaveValue('500');
	await page.getByRole('button', { name: 'Close Bollinger Bands Settings' }).click();
	await expect.element(gear).toHaveFocus();
});

import { drawBollinger } from '#lib/chart/bollingerRenderer.ts';

it('leaves log line and fill gaps for nonpositive lower bands while drawing positive bands', () => {
	const controller = new ChartController(controllerEditing({ instrument: '' }));
	controller.resize(500, 300);
	controller.setCandles(
		[1, 2, 3].map((close, i) => ({
			openTime: 1704067200 + i * 86400,
			open: close,
			close,
			high: close,
			low: close,
			volume: 1,
			isClosed: true
		}))
	);
	const state = controller.getRenderState();
	state.viewport = { rightIndex: 2, candleStep: 100 };
	state.viewportRange = { startIndex: 0, endIndex: 2 };
	state.priceScale = { min: 1, max: 100, mode: 'log', autoFit: false };
	state.bollinger = {
		length: 2,
		multiplier: 2,
		values: [
			{ upper: 40, middle: 20, lower: 10 },
			{ upper: 40, middle: 20, lower: -1 },
			{ upper: 40, middle: 20, lower: 10 }
		]
	};
	const canvas = document.createElement('canvas');
	canvas.width = 500;
	canvas.height = 300;
	const ctx = canvas.getContext('2d')!;
	drawBollinger(ctx, state);
	const x = state.layout.plotWidth - 100;
	const alphaAt = (price: number) => {
		const y = state.layout.plotHeight * (1 - Math.log(price) / Math.log(100));
		return ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data[3];
	};
	expect(alphaAt(10)).toBe(0);
	expect(alphaAt(15)).toBe(0);
	expect(alphaAt(20)).toBeGreaterThan(0);
	expect(alphaAt(40)).toBeGreaterThan(0);
});

it('propagates one replacement snapshot to both readouts, calculations and visibility', async () => {
	const controller = new ChartController(controllerEditing({ instrument: '' }));
	const mounted = await render(CandlestickChart, {
		target: testHost,
		props: {
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D',
			controller,
			candles: [1, 3, 5].map((close, i) => ({
				openTime: 1704067200 + i * 86400,
				open: close,
				high: close,
				low: close,
				close,
				volume: 1,
				isClosed: true
			})),
			editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
			indicatorSettings: testIndicatorSettings({
				rsi: { enabled: true, length: 1 },
				bollinger: { enabled: true, length: 2, multiplier: 2 }
			})
		}
	});
	await expect.element(page.getByTestId('rsi-readout')).toMatchTextContent('RSI (1) 100.00');
	await expect.element(page.getByTestId('bollinger-readout')).toMatchTextContent('Upper 6.00');
	await mounted.rerender({
		indicatorSettings: testIndicatorSettings({
			rsi: { enabled: true, length: 500 },
			bollinger: { enabled: true, length: 2, multiplier: 1 }
		})
	});
	await expect.element(page.getByTestId('rsi-readout')).toMatchTextContent('RSI (500) —');
	await expect.element(page.getByTestId('bollinger-readout')).toMatchTextContent('Upper 5.00');
	expect(controller.getRenderState().rsi!.values).toEqual([null, null, null]);
	await mounted.rerender({
		indicatorSettings: testIndicatorSettings({
			rsi: { enabled: false, length: 500 },
			bollinger: { enabled: true, length: 2, multiplier: 1 }
		})
	});
	await expect.element(page.getByTestId('rsi-readout')).not.toBeInTheDocument();
	await expect.element(page.getByTestId('bollinger-readout')).toMatchTextContent('(2, 1)');
});
