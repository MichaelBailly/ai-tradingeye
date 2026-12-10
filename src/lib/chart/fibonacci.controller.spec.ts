import { describe, expect, it } from 'vitest';
import { ChartController } from './controller';
import {
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	type FibonacciRetracementDrawing
} from '#lib/types/drawings.ts';

function setup() {
	const controller = new ChartController();
	controller.resize(1000, 600);
	controller.setTimeframe('1D');
	controller.setCandles(
		Array.from({ length: 10 }, (_, i) => ({
			openTime: 1704067200 + i * 86400,
			open: 100,
			high: 450,
			low: 90,
			close: 400,
			volume: 1,
			isClosed: true
		}))
	);
	const drawing: FibonacciRetracementDrawing = {
		id: 'fib',
		pair: 'BTC/USD',
		type: 'fibonacci_retracement',
		points: [
			{ time: 1704067200, price: 100 },
			{ time: 1704067200 + 5 * 86400, price: 400 }
		],
		style: {
			...DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
			levels: [
				{ ratio: 0, enabled: true, color: '#ffffff' },
				{ ratio: 0.5, enabled: true, color: '#ffffff' },
				{ ratio: 1, enabled: true, color: '#ffffff' },
				{ ratio: 2, enabled: true, color: '#ffffff' }
			]
		},
		createdAt: 0,
		updatedAt: 0
	};
	return { controller, drawing };
}

describe('Fibonacci Retracement controller projection', () => {
	it('projects scale-coupled level prices and skips non-positive linear extensions without changing Auto fitting', () => {
		const { controller, drawing } = setup();
		const before = controller.getRenderState().priceScale;
		controller.setDrawings([drawing]);
		expect(controller.getDrawingGeometry('fib')).toMatchObject({
			levels: [
				{ ratio: 0, price: 400 },
				{ ratio: 0.5, price: 250 },
				{ ratio: 1, price: 100 }
			]
		});
		expect(controller.getRenderState().priceScale).toEqual(before);
		controller.setPriceScaleMode('log');
		expect(controller.getDrawingGeometry('fib')).toMatchObject({
			levels: [
				{ ratio: 0, price: expect.closeTo(400) as unknown },
				{ ratio: 0.5, price: expect.closeTo(200) as unknown },
				{ ratio: 1, price: expect.closeTo(100) as unknown },
				{ ratio: 2, price: expect.closeTo(25) as unknown }
			]
		});
	});
	it('keeps anchors visible with a 24px span centered on a collapsed higher-Timeframe Candle slot', () => {
		const { controller, drawing } = setup();
		drawing.points[1].time = drawing.points[0].time + 3600;
		controller.setDrawings([drawing]);
		const center = controller.indexToX(0);
		expect(controller.getDrawingGeometry('fib')).toMatchObject({
			left: center - 12,
			right: center + 12,
			width: 24
		});
	});

	it('snaps placement to projected future Candle slots while preserving free-floating prices and anchor order', () => {
		const { controller } = setup();
		controller.setActiveTool('fibonacci_retracement');
		const x1 = controller.indexToX(11) + 1;
		const y1 = controller.priceToY(123.456);
		expect(controller.startDrawingPlacement(x1, y1)).toBe(true);
		expect(controller.getRenderState().draftDrawing).toMatchObject({
			points: [
				{ time: 1705017600, price: expect.closeTo(123.456) as unknown },
				{ time: 1705017600, price: expect.closeTo(123.456) as unknown }
			]
		});
		expect(controller.cancelDrawingPlacement()).toBe(true);
		expect(controller.getActiveTool()).toBe('fibonacci_retracement');
		expect(controller.hasDraftDrawing()).toBe(false);
		controller.startDrawingPlacement(x1, y1);
		controller.updateDrawingPlacement(controller.indexToX(12), controller.priceToY(321.987));
		expect(controller.getRenderState().draftDrawing).toMatchObject({
			points: [
				{ time: 1705017600, price: expect.closeTo(123.456) as unknown },
				{ time: 1705104000, price: expect.closeTo(321.987) as unknown }
			]
		});
		const committed = controller.commitDrawingPlacement(
			controller.indexToX(12),
			controller.priceToY(321.987)
		);
		expect(committed).toMatchObject({
			type: 'fibonacci_retracement',
			points: [
				{ price: expect.closeTo(123.456) as unknown },
				{ price: expect.closeTo(321.987) as unknown }
			]
		});
		expect(controller.getActiveTool()).toBe('pointer');
		expect(controller.hasDraftDrawing()).toBe(false);
	});
});
