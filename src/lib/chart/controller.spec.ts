import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import { describe, expect, it } from 'vitest';
import type { Candle } from '#lib/types/market.ts';
import {
	ChartController,
	DEFAULT_RIGHT_OFFSET_SLOTS,
	MAX_CANDLE_STEP_PX,
	MIN_CANDLE_STEP_PX
} from './controller';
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

describe('ChartController (Viewport, Time Scale, Price Scale)', () => {
	it('frames the latest Candle with ~8 empty slots of right-side breathing room', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(1000, 600);
		controller.setCandles(makeCandles(200));

		const state = controller.getRenderState();
		const lastIndex = 199;
		const lastX = controller.indexToX(lastIndex);
		const expectedSlotsFromRight = DEFAULT_RIGHT_OFFSET_SLOTS + 0.5;
		const actualSlotsFromRight = (state.layout.plotWidth - lastX) / state.viewport.candleStep;

		expect(DEFAULT_RIGHT_OFFSET_SLOTS).toBe(8);
		expect(actualSlotsFromRight).toBeCloseTo(expectedSlotsFromRight, 5);
		expect(controller.xToIndex(lastX)).toBeCloseTo(lastIndex, 5);
	});

	it('culls off-screen Candles so only the visible Viewport slice is rendered', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(800, 500);
		controller.setCandles(makeCandles(500));

		const state = controller.getRenderState();
		expect(state.viewportRange.startIndex).toBeGreaterThan(0);
		expect(state.viewportRange.endIndex).toBe(499);
		expect(state.viewportRange.endIndex - state.viewportRange.startIndex).toBeLessThan(200);
	});

	it('auto-fits linear Price Scale strictly to visible Candles with vertical padding', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(800, 500);

		const candles = makeCandles(300);
		// Put an extreme outlier far off-screen at index 0
		candles[0] = {
			...candles[0],
			high: 999999,
			low: 1
		};
		controller.setCandles(candles);

		const state = controller.getRenderState();
		const visible = candles.slice(state.viewportRange.startIndex, state.viewportRange.endIndex + 1);
		const visibleLow = Math.min(...visible.map((c) => c.low));
		const visibleHigh = Math.max(...visible.map((c) => c.high));

		// Price Scale must ignore the off-screen outlier and pad around visible highs/lows
		expect(state.priceScale.min).toBeLessThan(visibleLow);
		expect(state.priceScale.max).toBeGreaterThan(visibleHigh);
		expect(state.priceScale.max).toBeLessThan(200000);
		expect(state.priceScale.min).toBeGreaterThan(10000);

		// priceToY / yToPrice roundtrip and orientation (higher price => smaller Y)
		const yHigh = controller.priceToY(visibleHigh);
		const yLow = controller.priceToY(visibleLow);
		expect(yHigh).toBeLessThan(yLow);
		expect(controller.yToPrice(yHigh)).toBeCloseTo(visibleHigh, 4);
		expect(controller.yToPrice(yLow)).toBeCloseTo(visibleLow, 4);
	});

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

	it('zooms Time Scale anchored at the cursor X and clamps Candle width', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(1000, 600);
		controller.setCandles(makeCandles(200));

		const anchorX = 320;
		const indexBefore = controller.xToIndex(anchorX);
		const stepBefore = controller.getRenderState().viewport.candleStep;

		controller.zoomAt(1.5, anchorX);
		const stepAfterIn = controller.getRenderState().viewport.candleStep;
		expect(stepAfterIn).toBeCloseTo(stepBefore * 1.5, 5);
		expect(controller.xToIndex(anchorX)).toBeCloseTo(indexBefore, 5);

		// Extreme zoom in clamps to MAX_CANDLE_STEP_PX
		controller.zoomAt(1000, anchorX);
		expect(controller.getRenderState().viewport.candleStep).toBe(MAX_CANDLE_STEP_PX);
		expect(controller.xToIndex(anchorX)).toBeCloseTo(indexBefore, 5);

		// Extreme zoom out clamps to MIN_CANDLE_STEP_PX
		controller.zoomAt(0.0001, anchorX);
		expect(controller.getRenderState().viewport.candleStep).toBe(MIN_CANDLE_STEP_PX);
		expect(controller.xToIndex(anchorX)).toBeCloseTo(indexBefore, 5);
	});

	it('smoothly damps zoom toward target while keeping the cursor slot anchored', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(1000, 600);
		controller.setCandles(makeCandles(200));

		const anchorX = 450;
		const indexBefore = controller.xToIndex(anchorX);
		const stepBefore = controller.getRenderState().viewport.candleStep;

		controller.zoomSmoothAt(2.0, anchorX);
		// Immediately after queueing, step hasn't jumped all the way yet
		expect(controller.getRenderState().viewport.candleStep).toBe(stepBefore);

		// First frame moves smoothly part-way toward target
		const stillAnimating = controller.stepAnimation(16);
		const stepAfterOneFrame = controller.getRenderState().viewport.candleStep;
		expect(stillAnimating).toBe(true);
		expect(stepAfterOneFrame).toBeGreaterThan(stepBefore);
		expect(stepAfterOneFrame).toBeLessThan(stepBefore * 2.0);
		expect(controller.xToIndex(anchorX)).toBeCloseTo(indexBefore, 5);

		// Stepping forward settles cleanly at the target
		let active = true;
		for (let i = 0; i < 60 && active; i++) {
			active = controller.stepAnimation(16);
		}
		expect(active).toBe(false);
		expect(controller.getRenderState().viewport.candleStep).toBeCloseTo(stepBefore * 2.0, 2);
		expect(controller.xToIndex(anchorX)).toBeCloseTo(indexBefore, 5);
	});

	it('pans horizontally with crisp 1:1 pixel tracking and allows panning into future whitespace', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(1000, 600);
		controller.setCandles(makeCandles(200));

		const lastIndex = 199;
		const xBefore = controller.indexToX(lastIndex);
		const priceRangeBefore = { ...controller.getRenderState().priceScale };

		// Drag right by +125px => Candle moves right by exactly +125px (revealing older history)
		controller.panByPixels(125);
		expect(controller.indexToX(lastIndex)).toBeCloseTo(xBefore + 125, 5);

		// Pan far left into older history and verify auto-fit Price Scale updates to lower prices
		controller.panByPixels(1000);
		const priceRangeOlder = controller.getRenderState().priceScale;
		expect(priceRangeOlder.max).toBeLessThan(priceRangeBefore.max);

		// Reset and pan left (negative deltaX) into empty future space past the latest Candle
		controller.resetViewport();
		const resetRightIndex = controller.getRenderState().viewport.rightIndex;
		controller.panByPixels(-250);
		expect(controller.getRenderState().viewport.rightIndex).toBeCloseTo(
			resetRightIndex + 250 / controller.getRenderState().viewport.candleStep,
			5
		);
		expect(controller.indexToX(lastIndex)).toBeCloseTo(xBefore - 250, 5);

		// panBySlots shifts rightIndex directly
		const beforeSlots = controller.getRenderState().viewport.rightIndex;
		controller.panBySlots(-5);
		expect(controller.getRenderState().viewport.rightIndex).toBeCloseTo(beforeSlots - 5, 5);
	});

	it('switches Price Scale to manual on vertical drag and restores auto-fit on reset', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(1000, 600);
		controller.setCandles(makeCandles(200));

		const initial = controller.getRenderState().priceScale;
		expect(initial.autoFit).toBe(true);
		const initialSpan = initial.max - initial.min;
		const initialMid = (initial.max + initial.min) / 2;

		// Drag down (+100px) compresses Candles (widens price span) and disables autoFit
		controller.scalePriceByDrag(100);
		const afterDown = controller.getRenderState().priceScale;
		expect(afterDown.autoFit).toBe(false);
		expect(afterDown.max - afterDown.min).toBeGreaterThan(initialSpan);
		expect((afterDown.max + afterDown.min) / 2).toBeCloseTo(initialMid, 4);

		// Panning while manual does NOT overwrite manual min/max
		controller.panByPixels(600);
		const afterPan = controller.getRenderState().priceScale;
		expect(afterPan.min).toBeCloseTo(afterDown.min, 4);
		expect(afterPan.max).toBeCloseTo(afterDown.max, 4);

		// Resetting Price Scale restores auto-fit for the currently visible Candles
		controller.resetPriceScale();
		const afterReset = controller.getRenderState().priceScale;
		expect(afterReset.autoFit).toBe(true);
		expect(afterReset.max).not.toBeCloseTo(afterDown.max, 1);
	});

	it('zooms Time Scale on horizontal gutter drag and resets Viewport cleanly', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(1000, 600);
		controller.setCandles(makeCandles(200));

		const stepBefore = controller.getRenderState().viewport.candleStep;
		controller.zoomTimeScaleByDrag(80);
		expect(controller.getRenderState().viewport.candleStep).toBeGreaterThan(stepBefore);

		const stepExpanded = controller.getRenderState().viewport.candleStep;
		controller.zoomTimeScaleByDrag(-160);
		expect(controller.getRenderState().viewport.candleStep).toBeLessThan(stepExpanded);

		controller.resetViewport();
		expect(controller.getRenderState().viewport.candleStep).toBe(stepBefore);
		expect(controller.getRenderState().viewport.rightIndex).toBe(199 + DEFAULT_RIGHT_OFFSET_SLOTS);
	});

	it('maps prices logarithmically in Log mode with geometric midpoints and readable ticks', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(1000, 600);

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
		controller.setCandles(logCandles);
		controller.setPriceScaleMode('log');

		const state = controller.getRenderState();
		expect(state.priceScale.mode).toBe('log');
		expect(state.priceScale.min).toBeGreaterThan(0);
		expect(state.priceScale.min).toBeLessThan(100);
		expect(state.priceScale.max).toBeGreaterThan(10000);

		// Geometric mean of 100 and 10,000 is 1,000 => must sit halfway in pixel Y
		const y100 = controller.priceToY(100);
		const y1000 = controller.priceToY(1000);
		const y10000 = controller.priceToY(10000);
		expect(y1000).toBeCloseTo((y100 + y10000) / 2, 4);

		// Roundtrip yToPrice(priceToY(p)) === p
		expect(controller.yToPrice(y100)).toBeCloseTo(100, 4);
		expect(controller.yToPrice(y1000)).toBeCloseTo(1000, 4);
		expect(controller.yToPrice(y10000)).toBeCloseTo(10000, 4);

		// Produces multiple monotonically increasing positive ticks inside the plot
		expect(state.priceTicks.length).toBeGreaterThanOrEqual(3);
		for (let i = 1; i < state.priceTicks.length; i++) {
			expect(state.priceTicks[i].price).toBeGreaterThan(state.priceTicks[i - 1].price);
			expect(state.priceTicks[i].y).toBeLessThan(state.priceTicks[i - 1].y);
		}

		// Manual drag in log mode keeps min > 0 and disables autoFit
		controller.scalePriceByDrag(120);
		const manualLog = controller.getRenderState().priceScale;
		expect(manualLog.autoFit).toBe(false);
		expect(manualLog.min).toBeGreaterThan(0);
		expect(manualLog.max).toBeGreaterThan(manualLog.min);

		// Toggle back to linear
		expect(controller.togglePriceScaleMode()).toBe('linear');
		expect(controller.getRenderState().priceScale.mode).toBe('linear');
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

	it('keeps the right edge anchored on the latest Candle when switching Timeframes while viewing live/recent data', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(1000, 600);
		controller.setCandles(makeCandles(200));

		// Switch from 1D (200 candles) to 1W (50 candles) while anchored at the live right edge
		const weeklyCandles = makeCandles(50, 1704067200).map((c, i) => ({
			...c,
			openTime: 1704067200 + i * 604800
		}));
		controller.switchCandlesForTimeframe(weeklyCandles, '1W');

		const state = controller.getRenderState();
		const lastIndex = weeklyCandles.length - 1;
		const lastX = controller.indexToX(lastIndex);
		const slotsFromRight = (state.layout.plotWidth - lastX) / state.viewport.candleStep;

		expect(state.viewportRange.endIndex).toBe(lastIndex);
		expect(slotsFromRight).toBeCloseTo(DEFAULT_RIGHT_OFFSET_SLOTS + 0.5, 5);
	});

	it('preserves the Viewport center timestamp when switching Timeframes while scrolled back into history', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(1000, 600);

		const startTime = 1704067200; // 2024-01-01T00:00:00Z
		const dailyCandles = makeCandles(200, startTime);
		controller.setCandles(dailyCandles);

		// Scroll back into history so candle index 50 is centered in the viewport
		const initialState = controller.getRenderState();
		const halfPlotSlots = initialState.layout.plotWidth / 2 / initialState.viewport.candleStep;
		const targetOldCenterIndex = 50;
		const targetCenterTimestamp = dailyCandles[targetOldCenterIndex].openTime;
		controller.setViewport({ rightIndex: targetOldCenterIndex + halfPlotSlots - 0.5 });

		// Verify we are scrolled back (latest candle 199 is off-screen)
		const scrolledState = controller.getRenderState();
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

		controller.switchCandlesForTimeframe(fourHourCandles, '4H');

		const afterState = controller.getRenderState();
		const centerIndexAfter = controller.xToIndex(afterState.layout.plotWidth / 2);
		const centeredCandle = fourHourCandles[Math.round(centerIndexAfter)];

		expect(centeredCandle?.openTime).toBe(targetCenterTimestamp);
	});

	it('clamps to the earliest available Candle when historical center timestamp predates the new Timeframe series', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(1000, 600);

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
		controller.setCandles(weeklyCandles);

		// Scroll way back to index 10 (2021)
		const state = controller.getRenderState();
		const halfPlotSlots = state.layout.plotWidth / 2 / state.viewport.candleStep;
		controller.setViewport({ rightIndex: 10 + halfPlotSlots - 0.5 });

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
		controller.switchCandlesForTimeframe(hourlyCandles, '1H');

		const afterState = controller.getRenderState();
		const centerIndex = controller.xToIndex(afterState.layout.plotWidth / 2);
		expect(Math.round(centerIndex)).toBe(0);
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

		controller.setCrosshairPointer(state.layout.plotWidth / 2, state.layout.plotHeight / 2);
		const hovered = controller.getRenderState();
		expect(hovered.crosshair?.priceLabel).toMatch(/^0\.\d{4}$/);
	});

	it('updates Forming Candle live without resetting pan/zoom, shifts rightIndex on rollover, and exposes lastPrice countdown', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(1000, 600);
		controller.setTimeframe('1D');
		controller.setPriceDecimals(1);

		const initial = makeCandles(50, 1704067200);
		controller.setCandles(initial);
		controller.zoomAt(1.5, 900);
		const zoomedStep = controller.getRenderState().viewport.candleStep;
		const initialRightIndex = controller.getRenderState().viewport.rightIndex;

		// In-place Forming Candle tick preserves zoom and rightIndex
		const updated = initial.slice();
		const last = updated[updated.length - 1];
		updated[updated.length - 1] = {
			...last,
			close: last.open + 500,
			high: Math.max(last.high, last.open + 550)
		};
		controller.setNowMs((last.openTime + 86400 - 3665) * 1000);
		controller.updateCandlesLive(updated);

		const stateAfterTick = controller.getRenderState();
		expect(stateAfterTick.viewport.candleStep).toBeCloseTo(zoomedStep, 6);
		expect(stateAfterTick.viewport.rightIndex).toBeCloseTo(initialRightIndex, 6);
		expect(stateAfterTick.lastPrice?.price).toBe(last.open + 500);
		expect(stateAfterTick.lastPrice?.isBullish).toBe(true);
		expect(stateAfterTick.lastPrice?.countdownLabel).toBe('01:01:05');

		controller.setShowCountdown(false);
		expect(controller.getRenderState().lastPrice?.countdownLabel).toBeNull();
		controller.setShowCountdown(true);
		expect(controller.getRenderState().lastPrice?.countdownLabel).toBe('01:01:05');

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
		controller.updateCandlesLive(rolledOver);

		const stateAfterRollover = controller.getRenderState();
		expect(stateAfterRollover.viewport.candleStep).toBeCloseTo(zoomedStep, 6);
		expect(stateAfterRollover.viewport.rightIndex).toBeCloseTo(initialRightIndex + 1, 6);
		expect(stateAfterRollover.lastPrice?.isBullish).toBe(false);
	});

	it('pans vertically with 1:1 pixel tracking in linear and log modes and disables autoFit', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(1000, 600);
		const candles = makeCandles(200);
		controller.setCandles(candles);

		const lastIndex = 199;
		const refPrice = candles[lastIndex].close;
		const xBefore = controller.indexToX(lastIndex);
		const yBefore = controller.priceToY(refPrice);
		const spanBefore =
			controller.getRenderState().priceScale.max - controller.getRenderState().priceScale.min;

		// Diagonal pan: +100px right, +75px down => candle moves +100px right and +75px down
		controller.panByPixels(100, 75);
		const afterLinear = controller.getRenderState();
		expect(afterLinear.priceScale.autoFit).toBe(false);
		expect(controller.indexToX(lastIndex)).toBeCloseTo(xBefore + 100, 5);
		expect(controller.priceToY(refPrice)).toBeCloseTo(yBefore + 75, 5);
		expect(afterLinear.priceScale.max - afterLinear.priceScale.min).toBeCloseTo(spanBefore, 5);

		// Pan up by -40px vertically only
		controller.panByPixels(0, -40);
		expect(controller.priceToY(refPrice)).toBeCloseTo(yBefore + 35, 5);

		// Log mode vertical pan preserves geometric ratio and 1:1 pixel tracking
		controller.setPriceScaleMode('log');
		controller.resetPriceScale();
		const logStateBefore = controller.getRenderState().priceScale;
		const logRatioBefore = logStateBefore.max / logStateBefore.min;
		const logYBefore = controller.priceToY(refPrice);

		controller.panByPixels(-60, -80);
		const logStateAfter = controller.getRenderState().priceScale;
		expect(logStateAfter.autoFit).toBe(false);
		expect(logStateAfter.min).toBeGreaterThan(0);
		expect(logStateAfter.max / logStateAfter.min).toBeCloseTo(logRatioBefore, 5);
		expect(controller.priceToY(refPrice)).toBeCloseTo(logYBefore - 80, 5);
	});

	it('positions the last Candle at the middle right on initial load and Viewport reset in linear and log modes', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(1000, 600);
		// Strong uptrend so the last Candle sits near the top of the Price Scale range without centering
		const candles = makeCandles(200);
		const lastIndex = candles.length - 1;
		const lastClose = candles[lastIndex].close;

		controller.setCandles(candles);

		const linearState = controller.getRenderState();
		const expectedMidY = linearState.layout.plotHeight / 2;
		const lastX = controller.indexToX(lastIndex);
		const slotsFromRight = (linearState.layout.plotWidth - lastX) / linearState.viewport.candleStep;

		expect(slotsFromRight).toBeCloseTo(DEFAULT_RIGHT_OFFSET_SLOTS + 0.5, 5);
		expect(controller.priceToY(lastClose)).toBeCloseTo(expectedMidY, 4);
		expect(linearState.lastPrice?.y).toBeCloseTo(expectedMidY, 4);

		// Pan away vertically and horizontally, then reset Viewport -> last Candle returns to middle right
		controller.panByPixels(200, 120);
		expect(controller.priceToY(lastClose)).not.toBeCloseTo(expectedMidY, 1);

		controller.resetViewport();
		const afterReset = controller.getRenderState();
		expect(controller.priceToY(lastClose)).toBeCloseTo(afterReset.layout.plotHeight / 2, 4);
		expect(
			(afterReset.layout.plotWidth - controller.indexToX(lastIndex)) /
				afterReset.viewport.candleStep
		).toBeCloseTo(DEFAULT_RIGHT_OFFSET_SLOTS + 0.5, 5);

		// Log mode also centers the last Candle vertically on reset / load
		controller.setPriceScaleMode('log');
		controller.resetViewport();
		const logState = controller.getRenderState();
		expect(controller.priceToY(lastClose)).toBeCloseTo(logState.layout.plotHeight / 2, 4);
		expect(logState.priceScale.min).toBeGreaterThan(0);
	});

	it('positions the last Candle at the middle right when setCandles runs before resize with autoFit disabled', () => {
		const candles = makeCandles(200);
		const lastIndex = candles.length - 1;
		const lastClose = candles[lastIndex].close;

		for (const mode of ['linear', 'log'] as const) {
			const controller = new ChartController(testDrawingEditing({ instrument: '' }));
			controller.setAutoFit(false);
			controller.setPriceScaleMode(mode);
			controller.setCandles(candles);

			// Container size arrives after initial setCandles (as in Svelte mount / page refresh)
			controller.resize(1000, 600);

			const state = controller.getRenderState();
			expect(state.priceScale.autoFit).toBe(false);
			expect(state.priceScale.mode).toBe(mode);
			expect(controller.priceToY(lastClose)).toBeCloseTo(state.layout.plotHeight / 2, 4);
			expect(state.lastPrice?.y).toBeCloseTo(state.layout.plotHeight / 2, 4);
			expect(
				(state.layout.plotWidth - controller.indexToX(lastIndex)) / state.viewport.candleStep
			).toBeCloseTo(DEFAULT_RIGHT_OFFSET_SLOTS + 0.5, 5);
		}
	});
});
