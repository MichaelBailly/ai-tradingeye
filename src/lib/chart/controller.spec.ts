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

	it('formats Price Scale tick labels using the configured Pair priceDecimals', () => {
		const controller = new ChartController();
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
});
