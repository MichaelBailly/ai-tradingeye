import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import { describe, expect, it } from 'vitest';
import type { Candle } from '#lib/types/market.ts';
import { ChartController } from './controller';

function makeCandles(count: number, startTime = 1705276800): Candle[] {
	return Array.from({ length: count }, (_, i) => {
		const open = 42000 + i * 100;
		const close = i % 2 === 0 ? open + 300 : open - 200;
		return {
			openTime: startTime + i * 86400,
			open,
			high: Math.max(open, close) + 150,
			low: Math.min(open, close) - 150,
			close,
			volume: 1200 + i * 50,
			isClosed: i < count - 1
		};
	});
}

describe('ChartController crosshair snapping and timezone formatting', () => {
	it('snaps crosshair horizontally to the nearest Candle center while remaining free-floating vertically', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(900, 500);
		const candles = makeCandles(60);
		controller.setCandles(candles);
		controller.setTimezone('utc');

		const targetIndex = 45;
		const exactCenterX = controller.indexToX(targetIndex);
		// Offset by 3px (less than half of default 10px candleStep) -> should still snap to targetIndex
		const pointerX = exactCenterX + 3;
		const pointerY = 187.5;

		controller.setCrosshairPointer(pointerX, pointerY);
		const state = controller.getRenderState();

		expect(state.crosshair).not.toBeNull();
		expect(state.crosshair!.candleIndex).toBe(targetIndex);
		expect(state.crosshair!.candle).toEqual(candles[targetIndex]);
		expect(state.crosshair!.x).toBeCloseTo(exactCenterX, 5);
		expect(state.crosshair!.y).toBe(pointerY);
		expect(state.crosshair!.price).toBeCloseTo(controller.yToPrice(pointerY), 5);
		expect(state.crosshair!.priceLabel.length).toBeGreaterThan(0);
		expect(state.crosshair!.timeLabel).toContain('UTC');
	});

	it('clears crosshair when pointer moves outside plot bounds or clearCrosshair is called', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(900, 500);
		controller.setCandles(makeCandles(40));

		const stateBefore = controller.getRenderState();
		const insideX = controller.indexToX(30);
		controller.setCrosshairPointer(insideX, 200);
		expect(controller.getRenderState().crosshair).not.toBeNull();

		// Move into Price Scale gutter (x > plotWidth)
		controller.setCrosshairPointer(stateBefore.layout.plotWidth + 10, 200);
		expect(controller.getRenderState().crosshair).toBeNull();

		// Re-enter then explicitly clear
		controller.setCrosshairPointer(insideX, 200);
		expect(controller.getRenderState().crosshair).not.toBeNull();
		controller.clearCrosshair();
		expect(controller.getRenderState().crosshair).toBeNull();
	});

	it('updates crosshair and Time Scale formatting when timezone switches without mutating UTC Candle boundaries', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(900, 500);
		const candles = makeCandles(40, 1705276800);
		const originalOpenTimes = candles.map((c) => c.openTime);
		controller.setCandles(candles);

		const targetX = controller.indexToX(35);
		controller.setCrosshairPointer(targetX, 150);

		controller.setTimezone('utc');
		const utcState = controller.getRenderState();
		expect(utcState.timezone).toBe('utc');
		expect(utcState.crosshair!.timeLabel).toContain('UTC');

		controller.setTimezone('local');
		const localState = controller.getRenderState();
		expect(localState.timezone).toBe('local');
		expect(localState.crosshair!.timeLabel).not.toContain('UTC');

		// Underlying Candle UTC openTimes remain strictly unchanged
		expect(localState.candles.map((c) => c.openTime)).toEqual(originalOpenTimes);
	});
});
