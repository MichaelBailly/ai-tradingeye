import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import { describe, expect, it } from 'vitest';
import type { Candle } from '#lib/types/market.ts';
import { ChartController } from '#lib/chart/controller.ts';
import { yToPrice } from '#lib/chart/priceScale.ts';
import { indexToX } from '#lib/chart/timeScale.ts';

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

function movePointer(controller: ChartController, x: number, y: number) {
	controller.interact({ type: 'pointermove', x, y, pointerId: 1, pointerType: 'mouse' });
}

describe('ChartController crosshair snapping and timezone formatting', () => {
	it('snaps crosshair horizontally to the nearest Candle center while remaining free-floating vertically', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(900, 500);
		const candles = makeCandles(60);
		controller.setCandles(candles);
		controller.setTimezone('utc');

		const initial = controller.getRenderState();
		const targetIndex = 45;
		const exactCenterX = indexToX(targetIndex, initial.viewport, initial.layout.plotWidth);
		// Offset by 3px (less than half of default 10px candleStep) -> should still snap to targetIndex
		const pointerX = exactCenterX + 3;
		const pointerY = 187.5;

		movePointer(controller, pointerX, pointerY);
		const state = controller.getRenderState();

		expect(state.crosshair).not.toBeNull();
		expect(state.crosshair!.candleIndex).toBe(targetIndex);
		expect(state.crosshair!.candle).toEqual(candles[targetIndex]);
		expect(state.crosshair!.x).toBeCloseTo(exactCenterX, 5);
		expect(state.crosshair!.y).toBe(pointerY);
		expect(state.crosshair!.price).toBeCloseTo(
			yToPrice(
				pointerY,
				state.priceScale.min,
				state.priceScale.max,
				state.layout.plotHeight,
				state.priceScale.mode
			),
			5
		);
		expect(state.crosshair!.priceLabel.length).toBeGreaterThan(0);
		expect(state.crosshair!.timeLabel).toContain('UTC');
	});

	it('clears crosshair when pointer moves outside plot bounds or leaves the chart', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(900, 500);
		controller.setCandles(makeCandles(40));

		const stateBefore = controller.getRenderState();
		const insideX = indexToX(30, stateBefore.viewport, stateBefore.layout.plotWidth);
		movePointer(controller, insideX, 200);
		expect(controller.getRenderState().crosshair).not.toBeNull();

		// Move into Price Scale gutter (x > plotWidth)
		movePointer(controller, stateBefore.layout.plotWidth + 10, 200);
		expect(controller.getRenderState().crosshair).toBeNull();

		// Re-enter then explicitly leave
		movePointer(controller, insideX, 200);
		expect(controller.getRenderState().crosshair).not.toBeNull();
		controller.interact({ type: 'pointerleave' });
		expect(controller.getRenderState().crosshair).toBeNull();
	});

	it('updates crosshair and Time Scale formatting when timezone switches without mutating UTC Candle boundaries', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(900, 500);
		const candles = makeCandles(40, 1705276800);
		const originalOpenTimes = candles.map((c) => c.openTime);
		controller.setCandles(candles);

		const initial = controller.getRenderState();
		const targetX = indexToX(35, initial.viewport, initial.layout.plotWidth);
		movePointer(controller, targetX, 150);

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
