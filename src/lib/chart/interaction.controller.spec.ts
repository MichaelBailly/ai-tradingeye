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
});
