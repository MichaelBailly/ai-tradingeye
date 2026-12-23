import { get } from 'svelte/store';
import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import { describe, expect, it } from 'vitest';
import type { Candle } from '#lib/types/market.ts';
import {
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	DEFAULT_RAY_STYLE,
	DEFAULT_RECTANGLE_STYLE,
	type DrawingDraft,
	type RectangleDrawing
} from '#lib/types/drawings.ts';
import { ChartController } from './controller';
import { indexToTimestamp, timestampToIndex } from './drawings';
import { priceToY, yToPrice } from './priceScale';
import { indexToX, xToIndex } from './timeScale';
import {
	DEFAULT_RIGHT_OFFSET_SLOTS,
	MAX_CANDLE_STEP_PX,
	MIN_CANDLE_STEP_PX,
	ViewportModel
} from './viewportModel';
import {
	PRICE_SCALE_STORAGE_KEY,
	loadPriceScalePreferences,
	savePriceScalePreferences
} from './preferences';

function makeCandles(count: number, startTime = 1704067200): Candle[] {
	return Array.from({ length: count }, (_, i) => {
		const base = 40000 + i * 100;
		return {
			openTime: startTime + i * 86400,
			open: base,
			high: base + 400,
			low: base - 300,
			close: base + (i % 2 === 0 ? 250 : -150),
			volume: 1000 + i * 10,
			isClosed: i < count - 1
		};
	});
}

function createViewportModel(): ViewportModel {
	const model = new ViewportModel(
		() => {},
		() => model.candles
	);
	return model;
}

function getModelRenderState(model: ViewportModel) {
	return model.getRenderState({
		bollinger: null,
		rsi: null,
		drawings: [],
		draftDrawing: null,
		selectedDrawingId: null,
		activeTool: 'pointer'
	});
}

describe('ViewportModel (Viewport, Time Scale, Price Scale)', () => {
	it('frames the latest Candle with ~8 empty slots of right-side breathing room', () => {
		const model = createViewportModel();
		model.resize(1000, 600);
		model.setCandles(makeCandles(200));

		const state = getModelRenderState(model);
		const lastIndex = 199;
		const lastX = model.indexToX(lastIndex);
		const expectedSlotsFromRight = DEFAULT_RIGHT_OFFSET_SLOTS + 0.5;
		const actualSlotsFromRight = (state.layout.plotWidth - lastX) / state.viewport.candleStep;

		expect(DEFAULT_RIGHT_OFFSET_SLOTS).toBe(8);
		expect(actualSlotsFromRight).toBeCloseTo(expectedSlotsFromRight, 5);
		expect(model.xToIndex(lastX)).toBeCloseTo(lastIndex, 5);
	});

	it('culls off-screen Candles so only the visible Viewport slice is rendered', () => {
		const model = createViewportModel();
		model.resize(800, 500);
		model.setCandles(makeCandles(500));

		const state = getModelRenderState(model);
		expect(state.viewportRange.startIndex).toBeGreaterThan(0);
		expect(state.viewportRange.endIndex).toBe(499);
		expect(state.viewportRange.endIndex - state.viewportRange.startIndex).toBeLessThan(200);
	});

	it('auto-fits linear Price Scale strictly to visible Candles with vertical padding', () => {
		const model = createViewportModel();
		model.resize(800, 500);

		const candles = makeCandles(300);
		// Put an extreme outlier far off-screen at index 0
		candles[0] = {
			...candles[0],
			high: 999999,
			low: 1
		};
		model.setCandles(candles);

		const state = getModelRenderState(model);
		const visible = candles.slice(state.viewportRange.startIndex, state.viewportRange.endIndex + 1);
		const visibleLow = Math.min(...visible.map((c) => c.low));
		const visibleHigh = Math.max(...visible.map((c) => c.high));

		// Price Scale must ignore the off-screen outlier and pad around visible highs/lows
		expect(state.priceScale.min).toBeLessThan(visibleLow);
		expect(state.priceScale.max).toBeGreaterThan(visibleHigh);
		expect(state.priceScale.max).toBeLessThan(200000);
		expect(state.priceScale.min).toBeGreaterThan(10000);

		// priceToY / yToPrice roundtrip and orientation (higher price => smaller Y)
		const yHigh = model.priceToY(visibleHigh);
		const yLow = model.priceToY(visibleLow);
		expect(yHigh).toBeLessThan(yLow);
		expect(model.yToPrice(yHigh)).toBeCloseTo(visibleHigh, 4);
		expect(model.yToPrice(yLow)).toBeCloseTo(visibleLow, 4);
	});

	it('zooms Time Scale anchored at the cursor X and clamps Candle width', () => {
		const model = createViewportModel();
		model.resize(1000, 600);
		model.setCandles(makeCandles(200));

		const anchorX = 320;
		const indexBefore = model.xToIndex(anchorX);
		const stepBefore = model.viewport.candleStep;

		model.zoomAt(1.5, anchorX);
		const stepAfterIn = model.viewport.candleStep;
		expect(stepAfterIn).toBeCloseTo(stepBefore * 1.5, 5);
		expect(model.xToIndex(anchorX)).toBeCloseTo(indexBefore, 5);

		// Extreme zoom in clamps to MAX_CANDLE_STEP_PX
		model.zoomAt(1000, anchorX);
		expect(model.viewport.candleStep).toBe(MAX_CANDLE_STEP_PX);
		expect(model.xToIndex(anchorX)).toBeCloseTo(indexBefore, 5);

		// Extreme zoom out clamps to MIN_CANDLE_STEP_PX
		model.zoomAt(0.0001, anchorX);
		expect(model.viewport.candleStep).toBe(MIN_CANDLE_STEP_PX);
		expect(model.xToIndex(anchorX)).toBeCloseTo(indexBefore, 5);
	});

	it('smoothly damps zoom toward target while keeping the cursor slot anchored', () => {
		const model = createViewportModel();
		model.resize(1000, 600);
		model.setCandles(makeCandles(200));

		const anchorX = 450;
		const indexBefore = model.xToIndex(anchorX);
		const stepBefore = model.viewport.candleStep;

		model.zoomSmoothAt(2.0, anchorX);
		// Immediately after queueing, step hasn't jumped all the way yet
		expect(model.viewport.candleStep).toBe(stepBefore);

		// First frame moves smoothly part-way toward target
		const stillAnimating = model.stepAnimation(16);
		const stepAfterOneFrame = model.viewport.candleStep;
		expect(stillAnimating).toBe(true);
		expect(stepAfterOneFrame).toBeGreaterThan(stepBefore);
		expect(stepAfterOneFrame).toBeLessThan(stepBefore * 2.0);
		expect(model.xToIndex(anchorX)).toBeCloseTo(indexBefore, 5);

		// Stepping forward settles cleanly at the target
		let active = true;
		for (let i = 0; i < 60 && active; i++) {
			active = model.stepAnimation(16);
		}
		expect(active).toBe(false);
		expect(model.viewport.candleStep).toBeCloseTo(stepBefore * 2.0, 2);
		expect(model.xToIndex(anchorX)).toBeCloseTo(indexBefore, 5);
	});

	it('pans horizontally with crisp 1:1 pixel tracking and allows panning into future whitespace', () => {
		const model = createViewportModel();
		model.resize(1000, 600);
		model.setCandles(makeCandles(200));

		const lastIndex = 199;
		const xBefore = model.indexToX(lastIndex);
		const priceRangeBefore = { ...model.priceScale };

		// Drag right by +125px => Candle moves right by exactly +125px (revealing older history)
		model.panByPixels(125);
		expect(model.indexToX(lastIndex)).toBeCloseTo(xBefore + 125, 5);

		// Pan far left into older history and verify auto-fit Price Scale updates to lower prices
		model.panByPixels(1000);
		const priceRangeOlder = model.priceScale;
		expect(priceRangeOlder.max).toBeLessThan(priceRangeBefore.max);

		// Reset and pan left (negative deltaX) into empty future space past the latest Candle
		model.resetViewport();
		const resetRightIndex = model.viewport.rightIndex;
		model.panByPixels(-250);
		expect(model.viewport.rightIndex).toBeCloseTo(
			resetRightIndex + 250 / model.viewport.candleStep,
			5
		);
		expect(model.indexToX(lastIndex)).toBeCloseTo(xBefore - 250, 5);

		// panBySlots shifts rightIndex directly
		const beforeSlots = model.viewport.rightIndex;
		model.panBySlots(-5);
		expect(model.viewport.rightIndex).toBeCloseTo(beforeSlots - 5, 5);
	});

	it('switches Price Scale to manual on vertical drag and restores auto-fit on reset', () => {
		const model = createViewportModel();
		model.resize(1000, 600);
		model.setCandles(makeCandles(200));

		const initial = model.priceScale;
		expect(initial.autoFit).toBe(true);
		const initialSpan = initial.max - initial.min;
		const initialMid = (initial.max + initial.min) / 2;

		// Drag down (+100px) compresses Candles (widens price span) and disables autoFit
		model.scalePriceByDrag(100);
		const afterDown = model.priceScale;
		expect(afterDown.autoFit).toBe(false);
		expect(afterDown.max - afterDown.min).toBeGreaterThan(initialSpan);
		expect((afterDown.max + afterDown.min) / 2).toBeCloseTo(initialMid, 4);

		// Panning while manual does NOT overwrite manual min/max
		model.panByPixels(600);
		const afterPan = model.priceScale;
		expect(afterPan.min).toBeCloseTo(afterDown.min, 4);
		expect(afterPan.max).toBeCloseTo(afterDown.max, 4);

		// Resetting Price Scale restores auto-fit for the currently visible Candles
		model.resetPriceScale();
		const afterReset = model.priceScale;
		expect(afterReset.autoFit).toBe(true);
		expect(afterReset.max).not.toBeCloseTo(afterDown.max, 1);
	});

	it('zooms Time Scale on horizontal gutter drag and resets Viewport cleanly', () => {
		const model = createViewportModel();
		model.resize(1000, 600);
		model.setCandles(makeCandles(200));

		const stepBefore = model.viewport.candleStep;
		model.zoomTimeScaleByDrag(80);
		expect(model.viewport.candleStep).toBeGreaterThan(stepBefore);

		const stepExpanded = model.viewport.candleStep;
		model.zoomTimeScaleByDrag(-160);
		expect(model.viewport.candleStep).toBeLessThan(stepExpanded);

		model.resetViewport();
		expect(model.viewport.candleStep).toBe(stepBefore);
		expect(model.viewport.rightIndex).toBe(199 + DEFAULT_RIGHT_OFFSET_SLOTS);
	});

	it('maps prices logarithmically in Log mode with geometric midpoints and readable ticks', () => {
		const model = createViewportModel();
		model.resize(1000, 600);

		// Candles spanning 100 -> 10,000 (2 orders of magnitude)
		const logCandles: Candle[] = [
			{
				openTime: 1704067200,
				open: 100,
				high: 200,
				low: 100,
				close: 180,
				volume: 500,
				isClosed: true
			},
			{
				openTime: 1704153600,
				open: 180,
				high: 10000,
				low: 180,
				close: 9500,
				volume: 800,
				isClosed: false
			}
		];
		model.setCandles(logCandles);
		model.setPriceScaleMode('log');

		const state = getModelRenderState(model);
		expect(state.priceScale.mode).toBe('log');
		expect(state.priceScale.min).toBeGreaterThan(0);
		expect(state.priceScale.min).toBeLessThan(100);
		expect(state.priceScale.max).toBeGreaterThan(10000);

		// Geometric mean of 100 and 10,000 is 1,000 => must sit halfway in pixel Y
		const y100 = model.priceToY(100);
		const y1000 = model.priceToY(1000);
		const y10000 = model.priceToY(10000);
		expect(y1000).toBeCloseTo((y100 + y10000) / 2, 4);

		// Roundtrip yToPrice(priceToY(p)) === p
		expect(model.yToPrice(y100)).toBeCloseTo(100, 4);
		expect(model.yToPrice(y1000)).toBeCloseTo(1000, 4);
		expect(model.yToPrice(y10000)).toBeCloseTo(10000, 4);

		// Produces multiple monotonically increasing positive ticks inside the plot
		expect(state.priceTicks.length).toBeGreaterThanOrEqual(3);
		for (let i = 1; i < state.priceTicks.length; i++) {
			expect(state.priceTicks[i].price).toBeGreaterThan(state.priceTicks[i - 1].price);
			expect(state.priceTicks[i].y).toBeLessThan(state.priceTicks[i - 1].y);
		}

		// Manual drag in log mode keeps min > 0 and disables autoFit
		model.scalePriceByDrag(120);
		const manualLog = model.priceScale;
		expect(manualLog.autoFit).toBe(false);
		expect(manualLog.min).toBeGreaterThan(0);
		expect(manualLog.max).toBeGreaterThan(manualLog.min);

		// Toggle back to linear
		expect(model.togglePriceScaleMode()).toBe('linear');
		expect(model.priceScale.mode).toBe('linear');
	});

	it('keeps the right edge anchored on the latest Candle when switching Timeframes while viewing live/recent data', () => {
		const model = createViewportModel();
		model.resize(1000, 600);
		model.setCandles(makeCandles(200));

		// Switch from 1D (200 candles) to 1W (50 candles) while anchored at the live right edge
		const weeklyCandles = makeCandles(50, 1704067200).map((c, i) => ({
			...c,
			openTime: 1704067200 + i * 604800
		}));
		model.switchCandlesForTimeframe(weeklyCandles, '1W');

		const state = getModelRenderState(model);
		const lastIndex = weeklyCandles.length - 1;
		const lastX = model.indexToX(lastIndex);
		const slotsFromRight = (state.layout.plotWidth - lastX) / state.viewport.candleStep;

		expect(state.viewportRange.endIndex).toBe(lastIndex);
		expect(slotsFromRight).toBeCloseTo(DEFAULT_RIGHT_OFFSET_SLOTS + 0.5, 5);
	});

	it('preserves the Viewport center timestamp when switching Timeframes while scrolled back into history', () => {
		const model = createViewportModel();
		model.resize(1000, 600);

		const startTime = 1704067200; // 2024-01-01T00:00:00Z
		const dailyCandles = makeCandles(200, startTime);
		model.setCandles(dailyCandles);

		// Scroll back into history so candle index 50 is centered in the viewport
		const halfPlotSlots = model.layout.plotWidth / 2 / model.viewport.candleStep;
		const targetOldCenterIndex = 50;
		const targetCenterTimestamp = dailyCandles[targetOldCenterIndex].openTime;
		model.setViewport({ rightIndex: targetOldCenterIndex + halfPlotSlots - 0.5 });

		// Verify we are scrolled back (latest candle 199 is off-screen)
		const scrolledState = getModelRenderState(model);
		expect(scrolledState.viewportRange.endIndex).toBeLessThan(dailyCandles.length - 1);

		// Switch to 4H candles covering the same date range (6 candles per day)
		const fourHourStep = 14400;
		const fourHourCandles: Candle[] = Array.from({ length: 200 * 6 }, (_, i) => ({
			openTime: startTime + i * fourHourStep,
			open: 40000 + i,
			high: 40500 + i,
			low: 39500 + i,
			close: 40200 + i,
			volume: 500,
			isClosed: i < 200 * 6 - 1
		}));

		model.switchCandlesForTimeframe(fourHourCandles, '4H');

		const centerIndexAfter = model.xToIndex(model.layout.plotWidth / 2);
		const centeredCandle = fourHourCandles[Math.round(centerIndexAfter)];

		expect(centeredCandle?.openTime).toBe(targetCenterTimestamp);
	});

	it('clamps to the earliest available Candle when historical center timestamp predates the new Timeframe series', () => {
		const model = createViewportModel();
		model.resize(1000, 600);

		const startTime = 1609459200; // 2021-01-01
		const weeklyCandles = Array.from({ length: 200 }, (_, i) => ({
			openTime: startTime + i * 604800,
			open: 30000,
			high: 31000,
			low: 29000,
			close: 30500,
			volume: 100,
			isClosed: i < 199
		}));
		model.setCandles(weeklyCandles);

		// Scroll way back to index 10 (2021)
		const halfPlotSlots = model.layout.plotWidth / 2 / model.viewport.candleStep;
		model.setViewport({ rightIndex: 10 + halfPlotSlots - 0.5 });

		// Switch to 1H candles that only cover 2024
		const hourlyCandles = Array.from({ length: 100 }, (_, i) => ({
			openTime: 1704067200 + i * 3600,
			open: 42000,
			high: 42500,
			low: 41800,
			close: 42200,
			volume: 50,
			isClosed: i < 99
		}));
		model.switchCandlesForTimeframe(hourlyCandles, '1H');

		const centerIndex = model.xToIndex(model.layout.plotWidth / 2);
		expect(Math.round(centerIndex)).toBe(0);
	});

	it('updates Forming Candle live without resetting pan/zoom, shifts rightIndex on rollover, and exposes lastPrice countdown', () => {
		const model = createViewportModel();
		model.resize(1000, 600);
		model.setTimeframe('1D');
		model.setPriceDecimals(1);

		const initial = makeCandles(50, 1704067200);
		model.setCandles(initial);
		model.zoomAt(1.5, 900);
		const zoomedStep = model.viewport.candleStep;
		const initialRightIndex = model.viewport.rightIndex;

		// In-place Forming Candle tick preserves zoom and rightIndex
		const updated = initial.slice();
		const last = updated[updated.length - 1];
		updated[updated.length - 1] = {
			...last,
			close: last.open + 500,
			high: Math.max(last.high, last.open + 550)
		};
		model.setNowMs((last.openTime + 86400 - 3665) * 1000);
		model.updateCandlesLive(updated);

		const stateAfterTick = getModelRenderState(model);
		expect(stateAfterTick.viewport.candleStep).toBeCloseTo(zoomedStep, 6);
		expect(stateAfterTick.viewport.rightIndex).toBeCloseTo(initialRightIndex, 6);
		expect(stateAfterTick.lastPrice?.price).toBe(last.open + 500);
		expect(stateAfterTick.lastPrice?.isBullish).toBe(true);
		expect(stateAfterTick.lastPrice?.countdownLabel).toBe('01:01:05');

		model.setShowCountdown(false);
		expect(getModelRenderState(model).lastPrice?.countdownLabel).toBeNull();
		model.setShowCountdown(true);
		expect(getModelRenderState(model).lastPrice?.countdownLabel).toBe('01:01:05');

		// Appending a new rolled-over Candle shifts rightIndex by +1 while viewing right edge
		const rolledOver = [
			...updated.slice(0, -1),
			{ ...updated[updated.length - 1], isClosed: true },
			{
				openTime: last.openTime + 86400,
				open: last.open + 500,
				high: last.open + 520,
				low: last.open + 400,
				close: last.open + 450,
				volume: 10,
				isClosed: false
			}
		];
		model.updateCandlesLive(rolledOver);

		const stateAfterRollover = getModelRenderState(model);
		expect(stateAfterRollover.viewport.candleStep).toBeCloseTo(zoomedStep, 6);
		expect(stateAfterRollover.viewport.rightIndex).toBeCloseTo(initialRightIndex + 1, 6);
		expect(stateAfterRollover.lastPrice?.isBullish).toBe(false);
	});

	it('pans vertically with 1:1 pixel tracking in linear and log modes and disables autoFit', () => {
		const model = createViewportModel();
		model.resize(1000, 600);
		const candles = makeCandles(200);
		model.setCandles(candles);

		const lastIndex = 199;
		const refPrice = candles[lastIndex].close;
		const xBefore = model.indexToX(lastIndex);
		const yBefore = model.priceToY(refPrice);
		const spanBefore = model.priceScale.max - model.priceScale.min;

		// Diagonal pan: +100px right, +75px down => candle moves +100px right and +75px down
		model.panByPixels(100, 75);
		expect(model.priceScale.autoFit).toBe(false);
		expect(model.indexToX(lastIndex)).toBeCloseTo(xBefore + 100, 5);
		expect(model.priceToY(refPrice)).toBeCloseTo(yBefore + 75, 5);
		expect(model.priceScale.max - model.priceScale.min).toBeCloseTo(spanBefore, 5);

		// Pan up by -40px vertically only
		model.panByPixels(0, -40);
		expect(model.priceToY(refPrice)).toBeCloseTo(yBefore + 35, 5);

		// Log mode vertical pan preserves geometric ratio and 1:1 pixel tracking
		model.setPriceScaleMode('log');
		model.resetPriceScale();
		const logStateBefore = model.priceScale;
		const logRatioBefore = logStateBefore.max / logStateBefore.min;
		const logYBefore = model.priceToY(refPrice);

		model.panByPixels(-60, -80);
		const logStateAfter = model.priceScale;
		expect(logStateAfter.autoFit).toBe(false);
		expect(logStateAfter.min).toBeGreaterThan(0);
		expect(logStateAfter.max / logStateAfter.min).toBeCloseTo(logRatioBefore, 5);
		expect(model.priceToY(refPrice)).toBeCloseTo(logYBefore - 80, 5);
	});

	it('positions the last Candle at the middle right on initial load and Viewport reset in linear and log modes', () => {
		const model = createViewportModel();
		model.resize(1000, 600);
		// Strong uptrend so the last Candle sits near the top of the Price Scale range without centering
		const candles = makeCandles(200);
		const lastIndex = candles.length - 1;
		const lastClose = candles[lastIndex].close;

		model.setCandles(candles);

		const linearState = getModelRenderState(model);
		const expectedMidY = linearState.layout.plotHeight / 2;
		const lastX = model.indexToX(lastIndex);
		const slotsFromRight = (linearState.layout.plotWidth - lastX) / linearState.viewport.candleStep;

		expect(slotsFromRight).toBeCloseTo(DEFAULT_RIGHT_OFFSET_SLOTS + 0.5, 5);
		expect(model.priceToY(lastClose)).toBeCloseTo(expectedMidY, 4);
		expect(linearState.lastPrice?.y).toBeCloseTo(expectedMidY, 4);

		// Pan away vertically and horizontally, then reset Viewport -> last Candle returns to middle right
		model.panByPixels(200, 120);
		expect(model.priceToY(lastClose)).not.toBeCloseTo(expectedMidY, 1);

		model.resetViewport();
		const afterReset = getModelRenderState(model);
		expect(model.priceToY(lastClose)).toBeCloseTo(afterReset.layout.plotHeight / 2, 4);
		expect(
			(afterReset.layout.plotWidth - model.indexToX(lastIndex)) / afterReset.viewport.candleStep
		).toBeCloseTo(DEFAULT_RIGHT_OFFSET_SLOTS + 0.5, 5);

		// Log mode also centers the last Candle vertically on reset / load
		model.setPriceScaleMode('log');
		model.resetViewport();
		const logState = getModelRenderState(model);
		expect(model.priceToY(lastClose)).toBeCloseTo(logState.layout.plotHeight / 2, 4);
		expect(logState.priceScale.min).toBeGreaterThan(0);
	});

	it('positions the last Candle at the middle right when setCandles runs before resize with autoFit disabled', () => {
		const candles = makeCandles(200);
		const lastIndex = candles.length - 1;
		const lastClose = candles[lastIndex].close;

		for (const mode of ['linear', 'log'] as const) {
			const model = createViewportModel();
			model.setAutoFit(false);
			model.setPriceScaleMode(mode);
			model.setCandles(candles);

			// Container size arrives after initial setCandles (as in Svelte mount / page refresh)
			model.resize(1000, 600);

			const state = getModelRenderState(model);
			expect(state.priceScale.autoFit).toBe(false);
			expect(state.priceScale.mode).toBe(mode);
			expect(model.priceToY(lastClose)).toBeCloseTo(state.layout.plotHeight / 2, 4);
			expect(state.lastPrice?.y).toBeCloseTo(state.layout.plotHeight / 2, 4);
			expect(
				(state.layout.plotWidth - model.indexToX(lastIndex)) / state.viewport.candleStep
			).toBeCloseTo(DEFAULT_RIGHT_OFFSET_SLOTS + 0.5, 5);
		}
	});
});

describe('ChartController (dirty state, preferences, formatting)', () => {
	it('tracks dirty flag across updates and clears it on consumeDirty', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(900, 500);
		expect(controller.consumeDirty()).toBe(true);
		expect(controller.consumeDirty()).toBe(false);

		controller.setCandles(makeCandles(50));
		expect(controller.consumeDirty()).toBe(true);
		expect(controller.consumeDirty()).toBe(false);

		controller.resize(1200, 700);
		expect(controller.consumeDirty()).toBe(true);
	});

	it('persists and restores Auto/Log Price Scale preferences with safe fallbacks', () => {
		const map = new Map<string, string>();
		const fakeStorage = {
			getItem: (key: string) => map.get(key) ?? null,
			setItem: (key: string, value: string) => {
				map.set(key, value);
			}
		};

		// Defaults when storage is empty
		expect(loadPriceScalePreferences(fakeStorage)).toEqual({ autoFit: true, mode: 'linear' });

		// Save and reload
		savePriceScalePreferences({ autoFit: false, mode: 'log' }, fakeStorage);
		expect(loadPriceScalePreferences(fakeStorage)).toEqual({ autoFit: false, mode: 'log' });

		// Corrupt JSON falls back safely
		map.set(PRICE_SCALE_STORAGE_KEY, '{not-valid-json');
		expect(loadPriceScalePreferences(fakeStorage)).toEqual({ autoFit: true, mode: 'linear' });

		// Controller preserves restored autoFit=false across setCandles while still framing prices
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(1000, 600);
		controller.setAutoFit(false);
		controller.setPriceScaleMode('log');
		controller.setCandles(makeCandles(50));

		const state = controller.getRenderState();
		expect(state.priceScale.autoFit).toBe(false);
		expect(state.priceScale.mode).toBe('log');
		expect(state.priceScale.min).toBeGreaterThan(1000);
	});

	it('formats Price Scale tick labels using the configured Pair priceDecimals', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(800, 500);
		controller.setCandles(
			Array.from({ length: 20 }, (_, i) => ({
				openTime: 1704067200 + i * 86400,
				open: 0.14 + i * 0.001,
				high: 0.145 + i * 0.001,
				low: 0.138 + i * 0.001,
				close: 0.142 + i * 0.001,
				volume: 5000,
				isClosed: true
			}))
		);

		controller.setPriceDecimals(5);
		const state5 = controller.getRenderState();
		expect(state5.priceTicks.length).toBeGreaterThan(0);
		for (const tick of state5.priceTicks) {
			expect(tick.label).toMatch(/^\d+\.\d{5}$/);
		}

		controller.setCandles(makeCandles(30));
		controller.setPriceDecimals(2);
		const state2 = controller.getRenderState();
		expect(state2.priceTicks.length).toBeGreaterThan(0);
		for (const tick of state2.priceTicks) {
			expect(tick.label).toMatch(/^\d{1,3}(,\d{3})*\.\d{2}$/);
		}
	});

	it('formats sub-$1 US Stock prices to 4 decimal places across Price Scale, crosshair, and last price when priceDecimals is 2', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(800, 500);
		controller.setPriceDecimals(2);
		controller.setAssetClass('us_equity');
		controller.setCandles(
			Array.from({ length: 20 }, (_, i) => ({
				openTime: 1704067200 + i * 86400,
				open: 0.45 + i * 0.005,
				high: 0.47 + i * 0.005,
				low: 0.44 + i * 0.005,
				close: 0.4625 + i * 0.005,
				volume: 125000,
				isClosed: true
			}))
		);

		const state = controller.getRenderState();
		expect(state.priceTicks.length).toBeGreaterThan(0);
		for (const tick of state.priceTicks) {
			expect(tick.label).toMatch(/^0\.\d{4}$/);
		}
		expect(state.lastPrice?.priceLabel).toBe('0.5575');

		controller.interact({
			type: 'pointermove',
			x: state.layout.plotWidth / 2,
			y: state.layout.plotHeight / 2,
			pointerId: 1,
			pointerType: 'mouse'
		});
		const hovered = controller.getRenderState();
		expect(hovered.crosshair?.priceLabel).toMatch(/^0\.\d{4}$/);
	});

	it('projects Drawing Copy coordinates in linear and logarithmic Price Scale modes and clones style', () => {
		const editing = testDrawingEditing({ instrument: 'KRAKEN:BTC/USD' });
		const controller = new ChartController(editing);
		controller.resize(1000, 600);
		const candles = makeCandles(60);
		controller.setCandles(candles);

		const rectDraft: DrawingDraft = {
			type: 'rectangle',
			points: [
				{ time: candles[30].openTime, price: candles[30].high },
				{ time: candles[40].openTime, price: candles[35].low }
			],
			style: { ...DEFAULT_RECTANGLE_STYLE, borderColor: '#ff00aa' }
		};
		const rayDraft: DrawingDraft = {
			type: 'ray',
			points: [
				{ time: candles[30].openTime, price: candles[30].high },
				{ time: candles[40].openTime, price: candles[40].close }
			],
			style: { ...DEFAULT_RAY_STYLE, lineStyle: 'dashed' }
		};
		const fibDraft: DrawingDraft = {
			type: 'fibonacci_retracement',
			points: [
				{ time: candles[30].openTime, price: candles[30].high },
				{ time: candles[40].openTime, price: candles[40].low }
			],
			style: structuredClone(DEFAULT_FIBONACCI_RETRACEMENT_STYLE)
		};

		for (const mode of ['linear', 'log'] as const) {
			controller.setPriceScaleMode(mode);
			const state = controller.getRenderState();
			for (const draft of [rectDraft, rayDraft, fibDraft]) {
				const projected = controller.projectDrawingCopy(draft, 20);
				expect(projected).not.toBeNull();
				expect(projected!.type).toBe(draft.type);
				expect(projected!.style).toEqual(draft.style);
				expect(projected!.style).not.toBe(draft.style);
				for (const i of [0, 1] as const) {
					const slot = timestampToIndex(draft.points[i].time, state.candles, state.timeframe)!;
					const expectedTime = indexToTimestamp(
						xToIndex(
							indexToX(slot, state.viewport, state.layout.plotWidth) + 20,
							state.viewport,
							state.layout.plotWidth
						),
						state.candles,
						state.timeframe
					);
					const expectedPrice = yToPrice(
						priceToY(
							draft.points[i].price,
							state.priceScale.min,
							state.priceScale.max,
							state.layout.plotHeight,
							state.priceScale.mode
						) + 20,
						state.priceScale.min,
						state.priceScale.max,
						state.layout.plotHeight,
						state.priceScale.mode
					);
					expect(projected!.points[i].time).toBe(expectedTime);
					expect(projected!.points[i].price).toBeCloseTo(expectedPrice, 8);
				}
			}
		}
	});

	it('rejects invalid Drawing Copy projections without consuming a DrawingEditing paste offset', async () => {
		const candles: Candle[] = Array.from({ length: 20 }, (_, i) => ({
			openTime: 1704067200 + i * 86400,
			open: 10 + i,
			high: 20 + i,
			low: 5 + i,
			close: 15 + i,
			volume: 100,
			isClosed: true
		}));
		const source: RectangleDrawing = {
			locked: false,
			id: 'copy-src',
			instrument: 'KRAKEN:BTC/USD',
			type: 'rectangle',
			points: [
				{ time: candles[5].openTime, price: 15 },
				{ time: candles[10].openTime, price: 10 }
			],
			style: { ...DEFAULT_RECTANGLE_STYLE },
			createdAt: 1,
			updatedAt: 1
		};
		const editing = testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [source] });
		const controller = new ChartController(editing);

		// Before layout arrives, projection is rejected
		expect(
			controller.projectDrawingCopy(
				{ type: 'rectangle', points: source.points, style: source.style },
				20
			)
		).toBeNull();

		controller.resize(1000, 600);
		controller.setCandles(candles);

		// Non-finite offset is rejected
		expect(
			controller.projectDrawingCopy(
				{ type: 'rectangle', points: source.points, style: source.style },
				Number.NaN
			)
		).toBeNull();

		// Huge downward pixel offset on linear scale produces non-positive price and is rejected
		expect(
			controller.projectDrawingCopy(
				{ type: 'rectangle', points: source.points, style: source.style },
				10000
			)
		).toBeNull();

		// Non-positive source price on logarithmic scale is rejected
		controller.setPriceScaleMode('log');
		expect(
			controller.projectDrawingCopy(
				{
					type: 'rectangle',
					points: [
						{ time: candles[5].openTime, price: 0 },
						{ time: candles[10].openTime, price: 10 }
					],
					style: source.style
				},
				20
			)
		).toBeNull();

		// Overflowing logarithmic offset is rejected and does not consume paste offset 20
		editing.select(source.id);
		expect(editing.copySelected()).toBe(true);
		const failedId = await editing.paste((snapshot) =>
			controller.projectDrawingCopy(snapshot, -1e9)
		);
		expect(failedId).toBeNull();

		const observedOffsets: number[] = [];
		const pastedId = await editing.paste((snapshot, offset) => {
			observedOffsets.push(offset);
			return controller.projectDrawingCopy(snapshot, offset);
		});
		expect(pastedId).not.toBeNull();
		expect(observedOffsets).toEqual([20]);
		expect(get(editing).drawings).toHaveLength(2);
	});
});
