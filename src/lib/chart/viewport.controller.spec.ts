import { createViewportModel, getModelRenderState } from '#lib/chart/chart.test-support.ts';
import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import { describe, expect, it } from 'vitest';
import { DEFAULT_APPLIED_INDICATOR_SETTINGS } from '#lib/indicators/appliedSettings.ts';
import type { Candle } from '#lib/types/market.ts';
import { ChartController } from '#lib/chart/controller.ts';
import { resolveMagnetTarget } from '#lib/chart/magnet.ts';
import { priceToY, yToPrice } from '#lib/chart/priceScale.ts';
import type { ViewportModel } from '#lib/chart/viewportModel.ts';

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
			const s = chart.getRenderState();
			publishedTop = yToPrice(
				0,
				s.priceScale.min,
				s.priceScale.max,
				s.layout.plotHeight,
				s.priceScale.mode
			);
			notifications++;
		});
		chart.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			bollinger: { enabled: true, length: 2, multiplier: 10 }
		});
		// The known two-Candle bands are -17 / 3 / 23, centered on the last close.
		expect(publishedTop).toBeGreaterThan(23);
		const before = chart.getRenderState();
		const topBeforeRead = yToPrice(
			0,
			before.priceScale.min,
			before.priceScale.max,
			before.layout.plotHeight,
			before.priceScale.mode
		);
		chart.consumeDirty();
		const state = chart.getRenderState();
		expect(chart.getRenderState()).toEqual(state);
		expect(chart.getRenderState().priceScale).toBe(state.priceScale);
		expect(
			yToPrice(
				0,
				state.priceScale.min,
				state.priceScale.max,
				state.layout.plotHeight,
				state.priceScale.mode
			)
		).toBe(topBeforeRead);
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
		const state = chart.getRenderState();
		expect(
			priceToY(
				100,
				state.priceScale.min,
				state.priceScale.max,
				state.layout.plotHeight,
				state.priceScale.mode
			)
		).toBeCloseTo(236, 5);
		expect(
			yToPrice(
				0,
				state.priceScale.min,
				state.priceScale.max,
				state.layout.plotHeight,
				state.priceScale.mode
			)
		).toBeGreaterThan(145);
	});
});

describe('ViewportModel transitions', () => {
	it.each([
		['pan', (model: ViewportModel) => model.panBySlots(-10)],
		['zoom', (model: ViewportModel) => model.zoomAt(0.5, 100)],
		[
			'animation',
			(model: ViewportModel) => {
				model.zoomSmoothAt(0.5, 100);
				for (let frame = 0; frame < 60 && model.hasActiveAnimation(); frame++)
					model.stepAnimation(16);
			}
		],
		[
			'resize',
			(model: ViewportModel) => {
				model.setViewport({ rightIndex: 19 });
				model.resize(276, 228);
			}
		],
		['explicit Viewport', (model: ViewportModel) => model.setViewport({ rightIndex: 17 })]
	] as const)('fits immediately after %s, without a render read', (_name, transition) => {
		const model = createViewportModel();
		model.resize(176, 228);
		model.setCandles(candles([...Array<number>(10).fill(10), ...Array<number>(10).fill(100)]));
		transition(model);
		// Visible prices span 10–100, with 8% padding on each side.
		expect(model.yToPrice(0)).toBeCloseTo(107.2, 5);
		expect(model.yToPrice(200)).toBeCloseTo(2.8, 5);
	});

	it.each(['linear', 'log'] as const)(
		'keeps snapshot reads independent of subsequent %s navigation and manual scaling',
		(mode) => {
			let dirtyCount = 0;
			const inspected = createViewportModel(() => {
				dirtyCount++;
			});
			const unread = createViewportModel();
			for (const model of [inspected, unread]) {
				model.resize(900, 500);
				model.setPriceScaleMode(mode);
				model.setNowMs(1704153600000);
				model.setCandles(candles([10, 100]));
			}
			const operations = [
				(model: ViewportModel) => model.scalePriceByFactor(1.5),
				(model: ViewportModel) => model.panByPixels(20, 35),
				(model: ViewportModel) => model.setAutoFit(true),
				(model: ViewportModel) => model.zoomSmoothAt(2, 300),
				(model: ViewportModel) => model.stepAnimation(16),
				(model: ViewportModel) => model.resetPriceScale(),
				(model: ViewportModel) => model.resetViewport()
			];
			for (const operation of operations) {
				const beforeRead = inspected.yToPrice(0);
				const dirtyBeforeRead = dirtyCount;
				getModelRenderState(inspected);
				getModelRenderState(inspected);
				expect(inspected.yToPrice(0)).toBe(beforeRead);
				expect(dirtyCount).toBe(dirtyBeforeRead);
				operation(inspected);
				operation(unread);
				expect(inspected.yToPrice(0)).toBe(unread.yToPrice(0));
				expect(inspected.xToIndex(300)).toBe(unread.xToIndex(300));
			}
			expect(getModelRenderState(inspected)).toEqual(getModelRenderState(unread));
		}
	);

	it('keeps a panned Viewport anchored when older Candles are prepended', () => {
		const model = createViewportModel();
		model.resize(900, 500);
		const original = candles(Array.from({ length: 200 }, (_, i) => i + 100));
		model.setCandles(original);
		model.panBySlots(-60);
		const before = model.indexToX(100);
		const older = { ...original[0], openTime: original[0].openTime - 86400 };
		model.updateCandlesLive([older, ...original]);
		expect(model.indexToX(101)).toBeCloseTo(before, 8);
	});

	it('auto-switches logarithmic preference to linear on non-positive visible candles and restores log when compatible', () => {
		const model = createViewportModel();
		model.resize(276, 228); // plotWidth = 200 => 20 candles visible at default step 10
		model.setPriceScaleMode('log');

		// 30 earlier positive candles, followed by 30 candles crossing zero/negative
		const mixed = candles([
			...Array.from({ length: 30 }, (_, i) => 10 + i),
			...Array.from({ length: 30 }, (_, i) => 5 - i)
		]);
		model.setCandles(mixed);

		// Latest visible candles include negative values -> effective mode is linear, preferred stays log
		expect(model.priceScale.mode).toBe('linear');
		expect(model.priceScale.preferredMode).toBe('log');
		expect(model.priceScale.min).toBeLessThan(0);

		// Pan left into strictly positive history -> effective mode automatically restores to log
		model.panBySlots(-50);
		expect(model.priceScale.mode).toBe('log');
		expect(model.priceScale.preferredMode).toBe('log');
		expect(model.priceScale.min).toBeGreaterThan(0);

		// Pan back right into non-positive values -> falls back to linear again
		model.panBySlots(50);
		expect(model.priceScale.mode).toBe('linear');
		expect(model.priceScale.preferredMode).toBe('log');

		// Switching to an all-positive series restores logarithmic scale automatically
		model.setCandles(candles([100, 120, 140]));
		expect(model.priceScale.mode).toBe('log');
		expect(model.priceScale.preferredMode).toBe('log');
	});

	it('auto-falls back to linear when a live update introduces a non-positive value and restores when positive again', () => {
		const model = createViewportModel();
		model.resize(900, 500);
		model.setPriceScaleMode('log');
		const base = candles([10, 12, 14]);
		model.setCandles(base);
		expect(model.priceScale.mode).toBe('log');

		// Live Forming Candle dips to 0
		model.updateCandlesLive([base[0], base[1], { ...base[2], low: 0, close: 0 }]);
		expect(model.priceScale.mode).toBe('linear');
		expect(model.priceScale.preferredMode).toBe('log');

		// Live Forming Candle recovers strictly positive
		model.updateCandlesLive([base[0], base[1], { ...base[2], low: 8, close: 15 }]);
		expect(model.priceScale.mode).toBe('log');
		expect(model.priceScale.preferredMode).toBe('log');
	});

	it('preserves tiny price scale spans during manual vertical scaling without clamping to 1e-6', () => {
		const model = createViewportModel();
		model.resize(900, 500);
		model.setCandles(candles([1e-8, 1.2e-8, 1.5e-8]));
		const initialSpan = model.priceScale.max - model.priceScale.min;
		expect(initialSpan).toBeGreaterThan(0);
		expect(initialSpan).toBeLessThan(1e-7);

		model.scalePriceByFactor(0.5);
		const zoomedSpan = model.priceScale.max - model.priceScale.min;
		expect(zoomedSpan).toBeCloseTo(initialSpan * 0.5, 14);
	});

	it('skips undefined-calculation gap candles in price-scale auto-fit, centering, log mode, and Magnet Mode', () => {
		const model = createViewportModel();
		model.resize(900, 500);
		model.setPriceScaleMode('log');

		const base = candles([10, 12, 14]);
		const gap: Candle = {
			openTime: base[2].openTime + 86400,
			open: Number.NaN,
			high: Number.NaN,
			low: Number.NaN,
			close: Number.NaN,
			volume: 0,
			isClosed: false,
			gapReason: 'Denominator range includes zero'
		};
		model.setCandles([...base, gap]);

		// Auto-fit and log mode stay valid even when the latest candle is a gap
		expect(model.priceScale.mode).toBe('log');
		expect(Number.isFinite(model.priceScale.min)).toBe(true);
		expect(Number.isFinite(model.priceScale.max)).toBe(true);
		expect(model.priceScale.min).toBeGreaterThan(0);
		expect(model.priceScale.max).toBeGreaterThan(14);

		// Magnet Mode returns null on the gap slot and still snaps on defined slots
		const renderState = model.getRenderState({
			bollinger: null,
			rsi: null,
			drawings: [],
			draftDrawing: null,
			selectedDrawingId: null,
			activeTool: 'pointer'
		});
		const gapX = model.indexToX(3);
		const definedX = model.indexToX(2);
		const midY = model.priceToY(14);
		expect(resolveMagnetTarget({ x: gapX, y: midY }, renderState, 'strong')).toBeNull();
		expect(resolveMagnetTarget({ x: definedX, y: midY }, renderState, 'strong')).not.toBeNull();
	});
});
