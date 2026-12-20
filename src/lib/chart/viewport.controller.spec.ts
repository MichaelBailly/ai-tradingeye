import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import { describe, expect, it } from 'vitest';
import { DEFAULT_APPLIED_INDICATOR_SETTINGS } from '#lib/indicators/appliedSettings.ts';
import type { Candle } from '#lib/types/market.ts';
import { ChartController } from '#lib/chart/controller.ts';

function candles(prices: number[]): Candle[] {
	return prices.map((close, i) => ({
		openTime: 1704067200 + i * 86400,
		open: close,
		close,
		high: close,
		low: close,
		volume: 1,
		isClosed: i < prices.length - 1
	}));
}

describe('Viewport transitions through the Chart Controller', () => {
	it('fits Bollinger Bands before publishing the settings transition, with pure snapshot reads', () => {
		const chart = new ChartController(testDrawingEditing({ instrument: '' }));
		chart.resize(900, 500);
		chart.setCandles(candles([1, 5]));
		chart.setNowMs(1704153600000);
		let publishedTop = 0;
		let notifications = 0;
		chart.subscribe(() => {
			publishedTop = chart.yToPrice(0);
			notifications++;
		});
		chart.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			bollinger: { enabled: true, length: 2, multiplier: 10 }
		});
		// The known two-Candle bands are -17 / 3 / 23, centered on the last close.
		expect(publishedTop).toBeGreaterThan(23);
		const topBeforeRead = chart.yToPrice(0);
		chart.consumeDirty();
		const state = chart.getRenderState();
		expect(chart.getRenderState()).toEqual(state);
		expect(chart.getRenderState().priceScale).toBe(state.priceScale);
		expect(chart.yToPrice(0)).toBe(topBeforeRead);
		expect(notifications).toBe(1);
		expect(chart.consumeDirty()).toBe(false);
	});
	it('defers initial fitting until layout arrives even when Indicator settings change', () => {
		const chart = new ChartController(testDrawingEditing({ instrument: '' }));
		chart.setPriceScaleMode('log');
		const unfitted = { ...chart.getRenderState().priceScale };
		chart.setCandles(candles([10, 100]));
		chart.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			bollinger: { enabled: true, length: 2, multiplier: 2 }
		});
		chart.resize(0, 500);
		expect(chart.getRenderState().priceScale).toEqual(unfitted);
		chart.resize(900, 500);
		expect(chart.priceToY(100)).toBeCloseTo(236, 5);
		expect(chart.yToPrice(0)).toBeGreaterThan(145);
	});

	it.each([
		['pan', (chart: ChartController) => chart.panBySlots(-10)],
		['zoom', (chart: ChartController) => chart.zoomAt(0.5, 100)],
		[
			'animation',
			(chart: ChartController) => {
				chart.zoomSmoothAt(0.5, 100);
				for (let frame = 0; frame < 60 && chart.hasActiveAnimation(); frame++)
					chart.stepAnimation(16);
			}
		],
		[
			'resize',
			(chart: ChartController) => {
				chart.setViewport({ rightIndex: 19 });
				chart.resize(276, 228);
			}
		],
		['explicit Viewport', (chart: ChartController) => chart.setViewport({ rightIndex: 17 })]
	] as const)('fits immediately after %s, without a render read', (_name, transition) => {
		const chart = new ChartController(testDrawingEditing({ instrument: '' }));
		chart.resize(176, 228);
		chart.setCandles(candles([...Array<number>(10).fill(10), ...Array<number>(10).fill(100)]));
		transition(chart);
		// Visible prices span 10–100, with 8% padding on each side.
		expect(chart.yToPrice(0)).toBeCloseTo(107.2, 5);
		expect(chart.yToPrice(200)).toBeCloseTo(2.8, 5);
	});

	it.each(['linear', 'log'] as const)(
		'keeps snapshot reads independent of subsequent %s navigation and manual scaling',
		(mode) => {
			const inspected = new ChartController(testDrawingEditing({ instrument: '' }));
			const unread = new ChartController(testDrawingEditing({ instrument: '' }));
			for (const chart of [inspected, unread]) {
				chart.resize(900, 500);
				chart.setPriceScaleMode(mode);
				chart.setNowMs(1704153600000);
				chart.setCandles(candles([10, 100]));
			}
			const operations = [
				(chart: ChartController) => chart.scalePriceByFactor(1.5),
				(chart: ChartController) => chart.panByPixels(20, 35),
				(chart: ChartController) => chart.setAutoFit(true),
				(chart: ChartController) => chart.zoomSmoothAt(2, 300),
				(chart: ChartController) => chart.stepAnimation(16),
				(chart: ChartController) => chart.resetPriceScale(),
				(chart: ChartController) => chart.resetViewport()
			];
			for (const operation of operations) {
				const beforeRead = inspected.yToPrice(0);
				inspected.consumeDirty();
				inspected.getRenderState();
				inspected.getRenderState();
				expect(inspected.yToPrice(0)).toBe(beforeRead);
				expect(inspected.consumeDirty()).toBe(false);
				operation(inspected);
				operation(unread);
				expect(inspected.yToPrice(0)).toBe(unread.yToPrice(0));
				expect(inspected.xToIndex(300)).toBe(unread.xToIndex(300));
			}
			expect(inspected.getRenderState()).toEqual(unread.getRenderState());
		}
	);
});

it('keeps a panned Viewport anchored when older Candles are prepended', () => {
	const chart = new ChartController(testDrawingEditing({ instrument: '' }));
	chart.resize(900, 500);
	const original = candles(Array.from({ length: 200 }, (_, i) => i + 100));
	chart.setCandles(original);
	chart.panBySlots(-60);
	const before = chart.indexToX(100);
	const older = { ...original[0], openTime: original[0].openTime - 86400 };
	chart.updateCandlesLive([older, ...original]);
	expect(chart.indexToX(101)).toBeCloseTo(before, 8);
});
