import { describe, expect, it } from 'vitest';
import type { Candle } from '#lib/types/market.ts';
import { ChartController, DEFAULT_RIGHT_OFFSET_SLOTS } from './controller';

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
		const controller = new ChartController();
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
		const controller = new ChartController();
		controller.resize(800, 500);
		controller.setCandles(makeCandles(500));

		const state = controller.getRenderState();
		expect(state.visibleRange.startIndex).toBeGreaterThan(0);
		expect(state.visibleRange.endIndex).toBe(499);
		expect(state.visibleRange.endIndex - state.visibleRange.startIndex).toBeLessThan(200);
	});

	it('auto-fits linear Price Scale strictly to visible Candles with vertical padding', () => {
		const controller = new ChartController();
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
		const visible = candles.slice(state.visibleRange.startIndex, state.visibleRange.endIndex + 1);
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
		const controller = new ChartController();
		controller.resize(900, 500);
		expect(controller.consumeDirty()).toBe(true);
		expect(controller.consumeDirty()).toBe(false);

		controller.setCandles(makeCandles(50));
		expect(controller.consumeDirty()).toBe(true);
		expect(controller.consumeDirty()).toBe(false);

		controller.resize(1200, 700);
		expect(controller.consumeDirty()).toBe(true);
	});

	it('keeps the right edge anchored on the latest Candle when switching Timeframes while viewing live/recent data', () => {
		const controller = new ChartController();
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

		expect(state.visibleRange.endIndex).toBe(lastIndex);
		expect(slotsFromRight).toBeCloseTo(DEFAULT_RIGHT_OFFSET_SLOTS + 0.5, 5);
	});

	it('preserves the Viewport center timestamp when switching Timeframes while scrolled back into history', () => {
		const controller = new ChartController();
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
		expect(scrolledState.visibleRange.endIndex).toBeLessThan(dailyCandles.length - 1);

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
		const controller = new ChartController();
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
});
