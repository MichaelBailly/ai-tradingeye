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

function dragHorizontally(controller: ChartController, fromX: number, toX: number, y = 200) {
	controller.interact({
		type: 'pointerdown',
		x: fromX,
		y,
		button: 0,
		pointerId: 1,
		pointerType: 'mouse'
	});
	controller.interact({ type: 'pointermove', x: toX, y, pointerId: 1, pointerType: 'mouse' });
	controller.interact({ type: 'pointerup', x: toX, y, pointerId: 1 });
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

	it('continues Time Scale ticks into projected future slots past the Forming Candle', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(900, 500);
		// 40 daily candles starting 2024-01-15T00:00:00Z -> last candle (index 39) is 2024-02-23T00:00:00Z
		const candles = makeCandles(40, Date.UTC(2024, 0, 15) / 1000);
		controller.setTimeframe('1D');
		controller.setCandles(candles);
		controller.setTimezone('utc');

		// Pan left (drag canvas left = view moves into future) by 300px (30 slots at 10px/slot)
		dragHorizontally(controller, 500, 200);

		const state = controller.getRenderState();
		const futureTicks = state.timeTicks.filter((tick) => tick.index > 39);
		expect(futureTicks.length).toBeGreaterThanOrEqual(2);

		// At 10px candleStep and 90px minTickSpacing, stepSlots = 9: slot 45 is 6 days after 2024-02-23 -> 2024-02-29
		// and slot 54 is 15 days after 2024-02-23 -> 2024-03-09 (month transition -> 'Mar')
		const tick45 = futureTicks.find((tick) => tick.index === 45);
		const tick54 = futureTicks.find((tick) => tick.index === 54);
		expect(tick45).toBeDefined();
		expect(tick45!.openTime).toBe(Date.UTC(2024, 1, 29) / 1000);
		expect(tick45!.label).toBe('29 Feb');
		expect(tick54).toBeDefined();
		expect(tick54!.openTime).toBe(Date.UTC(2024, 2, 9) / 1000);
		expect(tick54!.label).toBe('Mar');
	});

	it('continues Time Scale ticks into projected past slots before the first loaded Candle', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(900, 500);
		// 40 daily candles starting 2024-01-15T00:00:00Z
		const candles = makeCandles(40, Date.UTC(2024, 0, 15) / 1000);
		controller.setTimeframe('1D');
		controller.setCandles(candles);
		controller.setTimezone('utc');

		// Pan right (drag canvas right = view moves into the past before candle 0)
		dragHorizontally(controller, 100, 700);

		const state = controller.getRenderState();
		const pastTicks = state.timeTicks.filter((tick) => tick.index < 0);
		expect(pastTicks.length).toBeGreaterThanOrEqual(2);

		// Slot -9 is 9 days before 2024-01-15 -> 2024-01-06
		// Slot -18 is 18 days before 2024-01-15 -> 2023-12-28
		const tickMinus9 = pastTicks.find((tick) => tick.index === -9);
		const tickMinus18 = pastTicks.find((tick) => tick.index === -18);
		expect(tickMinus18).toBeDefined();
		expect(tickMinus18!.openTime).toBe(Date.UTC(2023, 11, 28) / 1000);
		expect(tickMinus9).toBeDefined();
		expect(tickMinus9!.openTime).toBe(Date.UTC(2024, 0, 6) / 1000);
		expect(tickMinus9!.label).toBe('2024');
	});

	it('tracks crosshair pointer and Time Scale pill into projected future and past slots', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(900, 500);
		// 40 daily candles starting 2024-01-15T00:00:00Z -> last candle (index 39) is 2024-02-23T00:00:00Z
		const candles = makeCandles(40, Date.UTC(2024, 0, 15) / 1000);
		controller.setTimeframe('1D');
		controller.setCandles(candles);
		controller.setTimezone('utc');

		// Hover projected future slot 43 (4 days after 2024-02-23 -> 2024-02-27) in default right margin
		const initial = controller.getRenderState();
		const futureSlot = 43;
		const futureX = indexToX(futureSlot, initial.viewport, initial.layout.plotWidth);
		movePointer(controller, futureX + 2, 180);

		const futureState = controller.getRenderState();
		expect(futureState.crosshair).not.toBeNull();
		expect(futureState.crosshair!.slotIndex).toBe(futureSlot);
		expect(futureState.crosshair!.candleIndex).toBeNull();
		expect(futureState.crosshair!.candle).toBeNull();
		expect(futureState.crosshair!.x).toBeCloseTo(futureX, 5);
		expect(futureState.crosshair!.timeLabel).toBe('27 Feb 2024 00:00 UTC');

		// Pan right to expose past slots and hover slot -3 (3 days before 2024-01-15 -> 2024-01-12)
		dragHorizontally(controller, 100, 700);

		const panned = controller.getRenderState();
		const pastSlot = -3;
		const pastX = indexToX(pastSlot, panned.viewport, panned.layout.plotWidth);
		movePointer(controller, pastX - 2, 210);

		const pastState = controller.getRenderState();
		expect(pastState.crosshair).not.toBeNull();
		expect(pastState.crosshair!.slotIndex).toBe(pastSlot);
		expect(pastState.crosshair!.candleIndex).toBeNull();
		expect(pastState.crosshair!.candle).toBeNull();
		expect(pastState.crosshair!.x).toBeCloseTo(pastX, 5);
		expect(pastState.crosshair!.timeLabel).toBe('12 Jan 2024 00:00 UTC');
	});

	it('keeps projected Time Scale ticks and crosshair active when zoomed in and panned past all loaded Candles', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(900, 500);
		// 10 monthly candles starting 2024-01-01 -> last candle (index 9) is 2024-10-01
		const candles: Candle[] = Array.from({ length: 10 }, (_, i) => ({
			openTime: Date.UTC(2024, i, 1) / 1000,
			open: 100 + i,
			high: 110 + i,
			low: 95 + i,
			close: 105 + i,
			volume: 500,
			isClosed: i < 9
		}));
		controller.setTimeframe('1M');
		controller.setCandles(candles);
		controller.setTimezone('utc');

		// Zoom in near the Forming Candle so fewer than 20 slots fit in the viewport, then pan past all loaded candles
		for (let i = 0; i < 14; i++) {
			controller.interact({
				type: 'wheel',
				x: 750,
				y: 200,
				deltaX: 0,
				deltaY: -120,
				deltaMode: 0,
				ctrlKey: false
			});
			for (let s = 0; s < 50; s++) controller.stepAnimation(16);
		}
		for (let i = 0; i < 4; i++) {
			dragHorizontally(controller, 750, 50);
		}

		const panned = controller.getRenderState();
		// Confirm no loaded candles are visible in the clamped viewport range
		expect(panned.viewportRange.endIndex).toBeLessThan(panned.viewportRange.startIndex);
		expect(panned.timeTicks.length).toBeGreaterThan(0);

		const targetTick = panned.timeTicks[0];
		const targetX = indexToX(targetTick.index, panned.viewport, panned.layout.plotWidth);
		movePointer(controller, targetX, 200);

		const hovered = controller.getRenderState();
		expect(hovered.crosshair).not.toBeNull();
		expect(hovered.crosshair!.slotIndex).toBe(targetTick.index);
		expect(hovered.crosshair!.candleIndex).toBeNull();
		expect(hovered.crosshair!.candle).toBeNull();
		// Monthly slots step by calendar months from 2024-01-01 (index 0)
		const expectedDate = new Date(Date.UTC(2024, targetTick.index, 1));
		expect(targetTick.openTime).toBe(expectedDate.getTime() / 1000);
		expect(hovered.crosshair!.timeLabel).toContain(String(expectedDate.getUTCFullYear()));
		expect(hovered.crosshair!.timeLabel).toContain('UTC');
	});
});
