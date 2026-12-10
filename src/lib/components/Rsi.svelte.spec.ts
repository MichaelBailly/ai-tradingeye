import { page } from 'vitest/browser';
import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { ChartController } from '#lib/chart/controller.ts';
import type { Candle } from '#lib/types/market.ts';
import CandlestickChart from './CandlestickChart.svelte';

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
		const controller = new ChartController();
		const mounted = await render(CandlestickChart, {
			target: host,
			props: { candles, pair: 'BTC/USD', timeframe: '1D', controller }
		});
		expect(host.querySelector('[data-testid="rsi-readout"]')).toBeNull();
		await mounted.rerender({ rsiEnabled: true });
		await expect
			.element(page.getByTestId('rsi-readout'))
			.toHaveTextContent('RSI (14) 100.00 Forming');
		await paint();
		expect(controller.getRenderState().layout.plotHeight).toBe(347);
		const canvas = host.querySelector('canvas')!;
		const ctx = canvas.getContext('2d')!;
		const dpr = devicePixelRatio;
		// The purple RSI trace at 100 and shaded middle band are visible in the lower pane.
		const trace = ctx.getImageData(
			Math.round(controller.indexToX(16) * dpr),
			Math.round(348 * dpr),
			1,
			1
		).data;
		expect(trace[0]).toBeGreaterThan(100);
		// All three fixed reference levels are brighter than the nearby background.
		for (const y of [384, 409, 434]) {
			const line = ctx.getImageData(2 * dpr, y * dpr, 1, 1).data;
			const nearby = ctx.getImageData(2 * dpr, (y - 2) * dpr, 1, 1).data;
			expect(line[0]).toBeGreaterThan(nearby[0]);
		}
		const shade = ctx.getImageData(20 * dpr, 410 * dpr, 1, 1).data;
		expect(shade[2]).toBeGreaterThan(shade[0]);
		await mounted.rerender({ rsiEnabled: false });
		await paint();
		expect(host.querySelector('[data-testid="rsi-readout"]')).toBeNull();
		expect(controller.getRenderState().layout.plotHeight).toBe(472);
	} finally {
		host.remove();
	}
});

it('pans horizontally from RSI without changing the Price Scale or placing Drawings there', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController();
		await render(CandlestickChart, {
			target: host,
			props: { candles, pair: 'BTC/USD', timeframe: '1D', rsiEnabled: true, controller }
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
		const anchorBefore = controller.xToIndex(300);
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
		expect(controller.xToIndex(300)).toBeCloseTo(anchorBefore, 5);
		expect(controller.getRenderState().priceScale).toEqual(before.priceScale);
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
		controller.setActiveTool('rectangle');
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
		expect(controller.hasDraftDrawing()).toBe(false);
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

it('updates latest RSI through live replacement, rollover and Pair/Timeframe changes without stale readings', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const mounted = await render(CandlestickChart, {
			target: host,
			props: { candles: candles.slice(0, 14), pair: 'BTC/USD', timeframe: '1D', rsiEnabled: true }
		});
		const readout = page.getByTestId('rsi-readout');
		await expect.element(readout).toHaveTextContent('RSI (14) — Insufficient history');
		await mounted.rerender({ candles });
		await expect.element(readout).toHaveTextContent('RSI (14) 100.00 Forming');
		const live = candles.map((candle) => ({ ...candle }));
		live[19].close = 117;
		for (let i = 0; i < 3; i++)
			await mounted.rerender({ candles: live.map((candle) => ({ ...candle })) });
		// 13/14 average gain, 1/14 average loss after the final -1 change.
		await expect.element(readout).toHaveTextContent('RSI (14) 92.86 Forming');
		await mounted.rerender({
			candles: [
				...live.slice(0, -1),
				{ ...live[19], isClosed: true },
				{ ...live[19], openTime: live[19].openTime + 86400, close: 118 }
			]
		});
		await expect.element(readout).toHaveTextContent('RSI (14) 93.37 Forming');
		await mounted.rerender({ pair: 'ETH/USD', candles: [] });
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

it('updates the visible label, warmup and latest readout when length changes', async () => {
	const mounted = await render(CandlestickChart, {
		props: { candles, pair: 'BTC/USD', timeframe: '1D', rsiEnabled: true }
	});
	await mounted.rerender({ rsiLength: 500 });
	await expect
		.element(page.getByTestId('rsi-readout'))
		.toHaveTextContent('RSI (500) — Forming Insufficient history');
	await mounted.rerender({ rsiLength: 1 });
	await expect.element(page.getByTestId('rsi-readout')).toHaveTextContent('RSI (1) 100.00 Forming');
});

it('selects the same Candle in either pane, shows warmup gaps, and restores latest RSI on leave', async () => {
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
	try {
		const controller = new ChartController();
		await render(CandlestickChart, {
			target: host,
			props: {
				candles: candles.map((c, i) => (i === 19 ? { ...c, close: 117 } : c)),
				pair: 'BTC/USD',
				timeframe: '1D',
				rsiEnabled: true,
				controller
			}
		});
		await paint();
		const canvas = host.querySelector('canvas')!;
		const rect = canvas.getBoundingClientRect();
		const readout = page.getByTestId('rsi-readout');
		for (const y of [100, 400]) {
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					clientX: rect.left + controller.indexToX(15),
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
				clientX: rect.left + controller.indexToX(13),
				clientY: rect.top + 400,
				bubbles: true
			})
		);
		await expect.element(readout).toHaveTextContent('RSI (14) —');
		expect(host.querySelector('[data-testid="rsi-readout"]')!.textContent).not.toContain(
			'Insufficient history'
		);
		canvas.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }));
		await expect.element(readout).toHaveTextContent('RSI (14) 92.86 Forming');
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
		const controller = new ChartController();
		await render(CandlestickChart, {
			target: host,
			props: { candles, pair: 'BTC/USD', timeframe: '1D', rsiEnabled: true, controller }
		});
		await paint();
		controller.panBySlots(-3);
		controller.zoomAt(1.3, controller.indexToX(15));
		await paint();
		const canvas = host.querySelector('canvas')!;
		const ctx = canvas.getContext('2d')!;
		const rect = canvas.getBoundingClientRect();
		const { layout } = controller.getRenderState();
		const x = controller.indexToX(15);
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
		const controller = new ChartController();
		const mounted = await render(CandlestickChart, {
			target: host,
			props: { candles, pair: 'BTC/USD', timeframe: '1D', rsiEnabled: true, controller }
		});
		await paint();
		const canvas = host.querySelector('canvas')!;
		const rect = canvas.getBoundingClientRect();
		canvas.dispatchEvent(
			new PointerEvent('pointermove', {
				clientX: rect.left + controller.indexToX(19),
				clientY: rect.top + 400,
				bubbles: true
			})
		);
		const readout = page.getByTestId('rsi-readout');
		await expect.element(readout).toHaveTextContent('RSI (14) 100.00 Forming');
		const live = candles.map((candle) => ({ ...candle }));
		live[19].close = 117;
		await mounted.rerender({ candles: live });
		await expect.element(readout).toHaveTextContent('RSI (14) 92.86 Forming');
		await expect.element(page.getByTestId('legend-close')).toHaveTextContent('117.00');
		await mounted.rerender({
			candles: [
				...live.slice(0, -1),
				{ ...live[19], isClosed: true },
				{ ...live[19], openTime: live[19].openTime + 86400, close: 118 }
			]
		});
		await expect.element(readout).toHaveTextContent('RSI (14) 93.37 Forming');
		await expect.element(page.getByTestId('legend-close')).toHaveTextContent('118.00');
		// Navigation must reselect the Candle under the stationary pointer for both legends.
		controller.panBySlots(-1);
		await expect.element(readout).toHaveTextContent('RSI (14) 92.86');
		await expect.element(page.getByTestId('legend-close')).toHaveTextContent('117.00');
		await mounted.rerender({
			pair: 'ETH/USD',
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
