import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import { describe, expect, it } from 'vitest';
import {
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	DEFAULT_HORIZONTAL_LINE_STYLE,
	DEFAULT_RAY_STYLE,
	DEFAULT_RECTANGLE_STYLE,
	type Drawing
} from '#lib/types/drawings.ts';
import { ChartController } from './controller';
import { hitTestDrawings, resolveDrawingGeometry, resolveFibonacciGeometry } from './drawings';
import { scaleY, slotX } from './chart.test-support';

describe('Drawing geometry and hit-testing', () => {
	it('projects a Drawing by type and preserves handle, border and interior priority', () => {
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(800, 500);
		controller.setCandles(
			Array.from({ length: 30 }, (_, i) => ({
				openTime: 1704067200 + i * 86400,
				open: 100,
				high: 200,
				low: 50,
				close: 150,
				volume: 1,
				isClosed: true
			}))
		);
		const bottom: Drawing = {
			locked: false,
			id: 'bottom',
			instrument: 'KRAKEN:BTC/USD',
			type: 'rectangle',
			points: [
				{ time: 1704931200, price: 180 },
				{ time: 1705795200, price: 80 }
			],
			style: { ...DEFAULT_RECTANGLE_STYLE },
			createdAt: 1,
			updatedAt: 1
		};
		const top: Drawing = { ...bottom, id: 'top' };
		const state = controller.getRenderState();
		const geom = resolveDrawingGeometry(bottom, state);
		expect(geom).not.toBeNull();
		if (!geom) throw new Error('Expected projected bounds');
		const x = (geom.left + geom.right) / 2;
		const y = (geom.top + geom.bottom) / 2;
		expect(hitTestDrawings(x, y, [bottom, top], null, state)).toBeNull();
		expect(hitTestDrawings(geom.left, y, [bottom, top], null, state)).toEqual({
			kind: 'border',
			drawingId: 'top'
		});
		expect(hitTestDrawings(geom.left, geom.top, [bottom, top], 'bottom', state)).toEqual({
			kind: 'handle',
			drawingId: 'bottom',
			handle: 'nw'
		});
		expect(hitTestDrawings(x, y, [bottom, top], 'bottom', state)).toEqual({
			kind: 'interior',
			drawingId: 'bottom'
		});
		expect(
			hitTestDrawings(x, y, [bottom, top], null, state, { includeUnselectedInterior: true })
		).toEqual({ kind: 'interior', drawingId: 'top' });
	});

	it('creates, projects, moves, resizes, and preserves all Drawing types across Timeframes at zero and negative prices', () => {
		const editing = testDrawingEditing({ instrument: 'NASDAQ:AAPL - NASDAQ:NVDA' });
		const controller = new ChartController(editing);
		controller.resize(800, 500);
		const dailyCandles = Array.from({ length: 30 }, (_, i) => ({
			openTime: 1704067200 + i * 86400,
			open: -40 + i * 2,
			high: -20 + i * 2,
			low: -60 + i * 2,
			close: -30 + i * 2,
			volume: 0,
			isClosed: true
		}));
		controller.setCandles(dailyCandles);

		// 1. Create a Horizontal Line at a negative price via pointerdown
		editing.setActiveTool('horizontal_line');
		controller.interact({
			type: 'pointerdown',
			pointerId: 1,
			pointerType: 'mouse',
			button: 0,
			x: slotX(controller, 10),
			y: scaleY(controller, -35)
		});
		const createdHLine = controller.getRenderState().drawings[0];
		expect(createdHLine?.type).toBe('horizontal_line');
		expect(createdHLine?.points[0].price).toBeCloseTo(-35, 6);

		// 2. Create a Rectangle spanning across zero (-50 to +20) via pointer drag
		editing.setActiveTool('rectangle');
		controller.interact({
			type: 'pointerdown',
			pointerId: 2,
			pointerType: 'mouse',
			button: 0,
			x: slotX(controller, 5),
			y: scaleY(controller, -50)
		});
		controller.interact({
			type: 'pointermove',
			pointerId: 2,
			pointerType: 'mouse',
			x: slotX(controller, 15),
			y: scaleY(controller, 20)
		});
		controller.interact({
			type: 'pointerup',
			pointerId: 2,
			x: slotX(controller, 15),
			y: scaleY(controller, 20)
		});
		const createdRect = controller.getRenderState().drawings.find((d) => d.type === 'rectangle');
		expect(createdRect?.points[0].price).toBeCloseTo(-50, 6);
		expect(createdRect?.points[1].price).toBeCloseTo(20, 6);

		// 3. Project Ray and Fibonacci Retracement with zero and cross-zero anchors
		const ray: Drawing = {
			locked: false,
			id: 'signed-ray',
			instrument: 'NASDAQ:AAPL - NASDAQ:NVDA',
			type: 'ray',
			points: [
				{ time: dailyCandles[5].openTime, price: -40 },
				{ time: dailyCandles[15].openTime, price: 0 }
			],
			style: { ...DEFAULT_RAY_STYLE },
			createdAt: 1,
			updatedAt: 1
		};
		const fib: Drawing = {
			locked: false,
			id: 'signed-fib',
			instrument: 'NASDAQ:AAPL - NASDAQ:NVDA',
			type: 'fibonacci_retracement',
			points: [
				{ time: dailyCandles[6].openTime, price: -40 },
				{ time: dailyCandles[16].openTime, price: 40 }
			],
			style: {
				...DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
				levels: [
					{ ratio: 0, enabled: true, color: '#787b86' },
					{ ratio: 0.25, enabled: true, color: '#ff9800' },
					{ ratio: 0.5, enabled: true, color: '#ffeb3b' },
					{ ratio: 1, enabled: true, color: '#2962ff' }
				]
			},
			createdAt: 2,
			updatedAt: 2
		};
		editing.replace('NASDAQ:AAPL - NASDAQ:NVDA', [createdHLine!, createdRect!, ray, fib]);

		const state = controller.getRenderState();
		expect(resolveDrawingGeometry(ray, state)).not.toBeNull();
		const fibGeom = resolveFibonacciGeometry(fib.points, fib.style, state);
		expect(fibGeom?.levels).toEqual([
			expect.objectContaining({ ratio: 0, price: -40 }),
			expect.objectContaining({ ratio: 0.25, price: -20 }),
			expect.objectContaining({ ratio: 0.5, price: 0 }),
			expect.objectContaining({ ratio: 1, price: 40 })
		]);

		// In log mode, Fibonacci with non-positive anchors does not emit NaN levels
		const logFibGeom = resolveFibonacciGeometry(fib.points, fib.style, {
			...state,
			priceScale: { ...state.priceScale, mode: 'log', min: 1, max: 100 }
		});
		expect(logFibGeom?.levels ?? []).toEqual([]);

		// 4. Move the Rectangle further into negative prices (preserving its 70-unit height)
		const rectGeom = controller.getDrawingGeometry(createdRect!.id)!;
		controller.interact({
			type: 'pointerdown',
			pointerId: 3,
			pointerType: 'mouse',
			button: 0,
			x: rectGeom.left,
			y: scaleY(controller, -10)
		});
		controller.interact({
			type: 'pointermove',
			pointerId: 3,
			pointerType: 'mouse',
			x: rectGeom.left,
			y: scaleY(controller, -30)
		});
		controller.interact({
			type: 'pointerup',
			pointerId: 3,
			x: rectGeom.left,
			y: scaleY(controller, -30)
		});
		const movedRect = controller.getRenderState().drawings.find((d) => d.id === createdRect!.id);
		expect(movedRect?.points[0].price).toBeCloseTo(-70, 5);
		expect(movedRect?.points[1].price).toBeCloseTo(0, 5);

		// 5. Switch Timeframe (1D -> 4H) and verify signed anchors and projected geometry remain intact
		const fourHourCandles = Array.from({ length: 60 }, (_, i) => ({
			openTime: 1704067200 + i * 14400,
			open: -40 + i,
			high: -20 + i,
			low: -60 + i,
			close: -30 + i,
			volume: 0,
			isClosed: true
		}));
		controller.switchCandlesForTimeframe(fourHourCandles, '4H');
		expect(controller.getDrawingGeometry(createdHLine!.id)).not.toBeNull();
		expect(controller.getDrawingGeometry(createdRect!.id)).not.toBeNull();
		expect(controller.getDrawingGeometry(ray.id)).not.toBeNull();
		expect(controller.getDrawingGeometry(fib.id)).not.toBeNull();
		expect(
			controller
				.getRenderState()
				.drawings.find((d) => d.id === fib.id)
				?.points.map((p) => p.price)
		).toEqual([-40, 40]);
	});
});
