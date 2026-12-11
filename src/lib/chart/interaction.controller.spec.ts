import { describe, expect, it } from 'vitest';
import { ChartController } from './controller';
import type { Candle } from '#lib/types/market.ts';

function chart(): ChartController {
	const controller = new ChartController();
	controller.resize(1000, 600);
	controller.setCandles(
		Array.from({ length: 200 }, (_, i): Candle => ({
			openTime: 1704067200 + i * 86400,
			open: 100 + i,
			high: 110 + i,
			low: 90 + i,
			close: 105 + i,
			volume: 100,
			isClosed: i < 199
		}))
	);
	return controller;
}

describe('ChartController normalized interactions', () => {
	it('tracks plot dragging in pixels and stops navigating after pointer cancellation', () => {
		const controller = chart();
		const x = controller.indexToX(199);
		const y = controller.priceToY(304);
		expect(
			controller.interact({
				type: 'pointerdown',
				pointerId: 1,
				pointerType: 'mouse',
				button: 0,
				x: 300,
				y: 200
			})
		).toEqual({
			cursor: 'grabbing',
			effects: [{ type: 'capture-pointer', pointerId: 1 }]
		});
		controller.interact({
			type: 'pointermove',
			pointerId: 1,
			pointerType: 'mouse',
			x: 425,
			y: 275
		});
		expect(controller.indexToX(199)).toBeCloseTo(x + 125, 5);
		expect(controller.priceToY(304)).toBeCloseTo(y + 75, 5);
		expect(controller.interact({ type: 'pointercancel', pointerId: 1, x: 425, y: 275 })).toEqual({
			cursor: 'crosshair',
			effects: [{ type: 'release-pointer', pointerId: 1 }]
		});
		const viewport = controller.getRenderState().viewport;
		controller.interact({
			type: 'pointermove',
			pointerId: 1,
			pointerType: 'mouse',
			x: 500,
			y: 300
		});
		expect(controller.getRenderState().viewport).toEqual(viewport);
	});
	it('zooms at the pinch midpoint, translates it, and resumes only with a fresh pointerdown', () => {
		const controller = chart();
		controller.interact({
			type: 'pointerdown',
			pointerId: 1,
			pointerType: 'touch',
			button: 0,
			x: 200,
			y: 200
		});
		controller.interact({
			type: 'pointerdown',
			pointerId: 2,
			pointerType: 'touch',
			button: 0,
			x: 400,
			y: 200
		});
		const anchor = controller.xToIndex(350);
		controller.interact({
			type: 'pointermove',
			pointerId: 2,
			pointerType: 'touch',
			x: 500,
			y: 200
		});
		expect(controller.getRenderState().viewport.candleStep).toBe(15);
		expect(controller.xToIndex(400)).toBeCloseTo(anchor, 5);
		controller.interact({ type: 'pointerup', pointerId: 2, x: 500, y: 200 });
		const afterPinch = controller.getRenderState().viewport;
		controller.interact({
			type: 'pointermove',
			pointerId: 1,
			pointerType: 'touch',
			x: 250,
			y: 200
		});
		expect(controller.getRenderState().viewport).toEqual(afterPinch);
		controller.interact({ type: 'pointercancel', pointerId: 1, x: 250, y: 200 });
		controller.interact({
			type: 'pointerdown',
			pointerId: 3,
			pointerType: 'touch',
			button: 0,
			x: 250,
			y: 200
		});
		controller.interact({
			type: 'pointermove',
			pointerId: 3,
			pointerType: 'touch',
			x: 280,
			y: 200
		});
		expect(controller.getRenderState().viewport.rightIndex).toBeCloseTo(
			afterPinch.rightIndex - 2,
			5
		);
	});

	it('preserves wheel zoom anchors and damping, horizontal swipe, and Price Scale wheel priority', () => {
		const controller = chart();
		const anchor = controller.xToIndex(300);
		expect(
			controller.interact({
				type: 'wheel',
				x: 300,
				y: 200,
				deltaX: 0,
				deltaY: -40,
				deltaMode: 0,
				ctrlKey: false
			}).effects
		).toEqual([{ type: 'prevent-default' }]);
		expect(controller.getRenderState().viewport.candleStep).toBe(10);
		for (let i = 0; i < 50; i++) controller.stepAnimation(16);
		expect(controller.getRenderState().viewport.candleStep).toBeCloseTo(11.051709, 5);
		expect(controller.xToIndex(300)).toBeCloseTo(anchor, 5);
		const right = controller.getRenderState().viewport.rightIndex;
		controller.interact({
			type: 'wheel',
			x: 300,
			y: 200,
			deltaX: 20,
			deltaY: 1,
			deltaMode: 0,
			ctrlKey: false
		});
		expect(controller.getRenderState().viewport.rightIndex).toBeGreaterThan(right);
		const viewport = controller.getRenderState().viewport;
		controller.interact({
			type: 'wheel',
			x: 950,
			y: 200,
			deltaX: 0,
			deltaY: 2,
			deltaMode: 1,
			ctrlKey: true
		});
		expect(controller.getRenderState().priceScale.autoFit).toBe(false);
		expect(controller.getRenderState().viewport).toEqual(viewport);
	});

	it('handles keyboard navigation and double-click resets through the normalized seam', () => {
		const controller = chart();
		expect(controller.interact({ type: 'keydown', key: 'ArrowLeft' }).effects).toEqual([
			{ type: 'prevent-default' }
		]);
		expect(controller.getRenderState().viewport.rightIndex).toBe(202);
		controller.interact({ type: 'keydown', key: 'ArrowRight' });
		expect(controller.getRenderState().viewport.rightIndex).toBe(207);
		controller.interact({ type: 'keydown', key: '+' });
		for (let i = 0; i < 50; i++) controller.stepAnimation(16);
		expect(controller.getRenderState().viewport.candleStep).toBe(12.5);
		controller.interact({ type: 'keydown', key: '-' });
		for (let i = 0; i < 50; i++) controller.stepAnimation(16);
		expect(controller.getRenderState().viewport.candleStep).toBe(10);
		controller.scalePriceByDrag(100);
		controller.interact({ type: 'dblclick', x: 950, y: 200 });
		expect(controller.getRenderState().priceScale.autoFit).toBe(true);
		controller.panBySlots(-20);
		controller.interact({ type: 'dblclick', x: 300, y: 590 });
		expect(controller.getRenderState().viewport.rightIndex).toBe(207);
		controller.panBySlots(-20);
		controller.interact({ type: 'keydown', key: 'R' });
		expect(controller.getRenderState().viewport.rightIndex).toBe(207);
		expect(controller.interact({ type: 'keydown', key: 'x' }).effects).toEqual([]);
	});

	it('positions and clears the crosshair through normalized hover commands', () => {
		const controller = chart();
		const x = controller.indexToX(190);
		expect(
			controller.interact({ type: 'pointermove', pointerId: 1, pointerType: 'mouse', x, y: 200 })
				.cursor
		).toBe('crosshair');
		expect(controller.getRenderState().crosshair?.candleIndex).toBe(190);
		expect(controller.getRenderState().crosshair?.y).toBe(200);
		expect(
			controller.interact({
				type: 'pointermove',
				pointerId: 1,
				pointerType: 'mouse',
				x: 950,
				y: 200
			}).cursor
		).toBe('ns-resize');
		expect(controller.getRenderState().crosshair).toBeNull();
		controller.interact({ type: 'pointermove', pointerId: 1, pointerType: 'mouse', x, y: 200 });
		controller.interact({ type: 'pointerleave' });
		expect(controller.getRenderState().crosshair).toBeNull();
	});
});
