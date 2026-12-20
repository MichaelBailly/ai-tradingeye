import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import { describe, expect, it } from 'vitest';
import { renderChart } from './renderer';
import { ChartController } from './controller';
import { drawDrawings } from './drawings';

function hover(controller: ChartController, x: number, y: number) {
	return controller.interact({ type: 'pointermove', pointerId: 1, pointerType: 'mouse', x, y })
		.cursor;
}
import {
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	type FibonacciRetracementDrawing
} from '#lib/types/drawings.ts';

function press(controller: ChartController, x: number, y: number) {
	controller.interact({ type: 'dblclick', x, y });
	controller.interact({ type: 'pointerdown', pointerId: 1, pointerType: 'mouse', button: 0, x, y });
}
function move(controller: ChartController, x: number, y: number) {
	controller.interact({ type: 'pointermove', pointerId: 1, pointerType: 'mouse', x, y });
}
function release(controller: ChartController) {
	return (
		controller
			.interact({ type: 'pointerup', pointerId: 1, x: 500, y: 200 })
			.effects.find((effect) => effect.type === 'update-drawing') ?? null
	);
}
function setup() {
	const controller = new ChartController(testDrawingEditing({ instrument: '' }));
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
		locked: false,
		id: 'fib',
		instrument: 'KRAKEN:BTC/USD',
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
		drawing.style.levels.push({ ratio: -1, enabled: true, color: '#ffffff' });
		const before = controller.getRenderState().priceScale;
		controller.setDrawings([drawing]);
		expect(controller.getDrawingGeometry('fib')).toMatchObject({
			levels: [
				{ ratio: 0, price: 100 },
				{ ratio: 0.5, price: 250 },
				{ ratio: 1, price: 400 },
				{ ratio: 2, price: 700 }
			]
		});
		expect(controller.getRenderState().priceScale).toEqual(before);
		controller.setPriceScaleMode('log');
		expect(controller.getDrawingGeometry('fib')).toMatchObject({
			levels: [
				{ ratio: 0, price: expect.closeTo(100) as unknown },
				{ ratio: 0.5, price: expect.closeTo(200) as unknown },
				{ ratio: 1, price: expect.closeTo(400) as unknown },
				{ ratio: 2, price: expect.closeTo(1600) as unknown },
				{ ratio: -1, price: expect.closeTo(25) as unknown }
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
		controller.interact({
			type: 'pointerdown',
			pointerId: 1,
			pointerType: 'mouse',
			button: 0,
			x: x1,
			y: y1
		});
		expect(controller.getRenderState().draftDrawing).toMatchObject({
			points: [
				{ time: 1705017600, price: expect.closeTo(123.456) as unknown },
				{ time: 1705017600, price: expect.closeTo(123.456) as unknown }
			]
		});
		expect(controller.interact({ type: 'keydown', key: 'Escape' }).effects).toEqual([
			{ type: 'prevent-default' }
		]);
		controller.interact({ type: 'pointerup', pointerId: 1, x: x1, y: y1 });
		expect(controller.getActiveTool()).toBe('fibonacci_retracement');
		expect(controller.getRenderState().draftDrawing).toBeNull();
		controller.interact({
			type: 'pointerdown',
			pointerId: 1,
			pointerType: 'mouse',
			button: 0,
			x: x1,
			y: y1
		});
		controller.interact({
			type: 'pointermove',
			pointerId: 1,
			pointerType: 'mouse',
			x: controller.indexToX(12),
			y: controller.priceToY(321.987)
		});
		expect(controller.getRenderState().draftDrawing).toMatchObject({
			points: [
				{ time: 1705017600, price: expect.closeTo(123.456) as unknown },
				{ time: 1705104000, price: expect.closeTo(321.987) as unknown }
			]
		});
		const result = controller.interact({
			type: 'pointerup',
			pointerId: 1,
			x: controller.indexToX(12),
			y: controller.priceToY(321.987)
		});
		const committed = result.effects.find((effect) => effect.type === 'create-drawing')?.draft;
		expect(committed).toMatchObject({
			type: 'fibonacci_retracement',
			points: [
				{ price: expect.closeTo(123.456) as unknown },
				{ price: expect.closeTo(321.987) as unknown }
			]
		});
		expect(controller.getActiveTool()).toBe('pointer');
		expect(controller.getRenderState().draftDrawing).toBeNull();
	});
});

describe('Fibonacci Retracement selection', () => {
	it('selects enabled levels within 6px and visible trendline, passes interiors through, and exposes exactly two selected anchors', () => {
		const { controller, drawing } = setup();
		controller.setDrawings([drawing]);
		const x = controller.indexToX(2);
		const middleY = controller.priceToY(250);
		expect(hover(controller, controller.indexToX(0), middleY + 6)).toBe('move');
		expect(hover(controller, controller.indexToX(0), middleY + 7)).toBe('crosshair');
		expect(hover(controller, controller.indexToX(0) - 4, middleY + 4)).toBe('move');
		expect(hover(controller, controller.indexToX(1), controller.priceToY(160))).toBe('move');
		expect(hover(controller, x, controller.priceToY(330))).toBe('crosshair');
		expect(
			controller.interact({ type: 'dblclick', x, y: controller.priceToY(330) }).effects
		).toContainEqual({ type: 'open-settings', drawingId: 'fib' });
		controller.setSelectedDrawingId('fib');
		expect(hover(controller, controller.indexToX(0), controller.priceToY(100))).toBe('move');
		expect(hover(controller, controller.indexToX(5), controller.priceToY(400))).toBe('move');
		expect(hover(controller, x, controller.priceToY(330))).toBe('move');
		controller.setSelectedDrawingId(null);
		controller.updateDrawingStyle('fib', {
			...drawing.style,
			showTrendline: false,
			levels: drawing.style.levels.map((level) => ({ ...level, enabled: level.ratio === 0 }))
		});
		expect(hover(controller, x, middleY)).toBe('crosshair');
		expect(hover(controller, controller.indexToX(1), controller.priceToY(160))).toBe('crosshair');
	});
});

describe('Fibonacci Retracement direct manipulation', () => {
	it('preserves the linear price range when a move reaches the positive price floor', () => {
		const { controller, drawing } = setup();
		controller.setDrawings([drawing]);
		press(controller, controller.indexToX(2), controller.priceToY(200));
		move(controller, controller.indexToX(4), controller.priceToY(50));

		const moved = release(controller);
		expect(moved?.points.map((point) => point.time)).toEqual([1704240000, 1704672000]);
		expect(moved?.points[0].price).toBeGreaterThanOrEqual(1e-12);
		expect(moved?.points[0].price).toBeCloseTo(1e-12, 14);
		expect(moved?.points[1].price).toBeCloseTo(300, 10);
		expect(moved!.points[1].price - moved!.points[0].price).toBeCloseTo(300, 10);
	});

	it('preserves the logarithmic anchor ratio when a move reaches the positive price floor', () => {
		const { controller, drawing } = setup();
		controller.setPriceScaleMode('log');
		controller.setDrawings([drawing]);
		press(controller, controller.indexToX(2), controller.priceToY(200));
		move(controller, controller.indexToX(4), controller.priceToY(1e-13));

		const moved = release(controller);
		expect(moved?.points.map((point) => point.time)).toEqual([1704240000, 1704672000]);
		expect(moved?.points[0].price).toBeGreaterThanOrEqual(1e-12);
		expect(moved?.points[0].price).toBeCloseTo(1e-12, 24);
		expect(moved?.points[1].price).toBeCloseTo(4e-12, 24);
		expect(moved!.points[1].price / moved!.points[0].price).toBeCloseTo(4, 10);
	});

	it.each(['linear', 'log'] as const)(
		'moves by Candle slots and %s prices, restores cancelled moves, and commits only changed points',
		(mode) => {
			const { controller, drawing } = setup();
			controller.setPriceScaleMode(mode);
			controller.setDrawings([drawing]);
			press(controller, controller.indexToX(2), controller.priceToY(200));
			move(controller, controller.indexToX(4), controller.priceToY(300));
			expect(controller.getRenderState().drawings[0].points).toEqual([
				{ time: 1704240000, price: expect.closeTo(mode === 'linear' ? 200 : 150) as unknown },
				{ time: 1704672000, price: expect.closeTo(mode === 'linear' ? 500 : 600) as unknown }
			]);
			expect(controller.interact({ type: 'keydown', key: 'Escape' }).effects).toContainEqual({
				type: 'prevent-default'
			});
			expect(controller.getRenderState().drawings[0].points).toEqual(drawing.points);
			expect(release(controller)).toBeNull();
			press(controller, controller.indexToX(2), controller.priceToY(200));
			move(controller, controller.indexToX(4), controller.priceToY(300));
			expect(release(controller)).toMatchObject({
				drawingId: 'fib',
				points: [{ time: 1704240000 }, { time: 1704672000 }]
			});
		}
	);
});

describe('Fibonacci Retracement anchor dragging', () => {
	it.each(['p1', 'p2'] as const)(
		'independently snaps %s to future Candle slots, restores cancellation, and preserves free price on commit',
		(handle) => {
			const { controller, drawing } = setup();
			controller.setDrawings([drawing]);
			press(
				controller,
				controller.indexToX(handle === 'p1' ? 0 : 5),
				controller.priceToY(handle === 'p1' ? 100 : 400)
			);
			move(controller, controller.indexToX(12) + 1, controller.priceToY(321.987));
			const expected =
				handle === 'p1'
					? [{ time: 1705104000, price: expect.closeTo(321.987) as unknown }, drawing.points[1]]
					: [drawing.points[0], { time: 1705104000, price: expect.closeTo(321.987) as unknown }];
			expect(controller.getRenderState().drawings[0].points).toEqual(expected);
			expect(controller.interact({ type: 'keydown', key: 'Escape' }).effects).toContainEqual({
				type: 'prevent-default'
			});
			expect(controller.getRenderState().drawings[0].points).toEqual(drawing.points);
			expect(release(controller)).toBeNull();
			press(
				controller,
				controller.indexToX(handle === 'p1' ? 0 : 5),
				controller.priceToY(handle === 'p1' ? 100 : 400)
			);
			move(controller, controller.indexToX(12), controller.priceToY(321.987));
			expect(release(controller)).toMatchObject({ drawingId: 'fib', points: expected });
		}
	);
});

describe('Fibonacci Retracement Extend Right', () => {
	it('extends the level-line selection span to the plot edge and restores the bounded span when disabled', () => {
		const { controller, drawing } = setup();
		controller.setDrawings([drawing]);
		const right = controller.getRenderState().layout.plotWidth - 10;
		const y = controller.priceToY(250);
		expect(hover(controller, right, y)).toBe('crosshair');
		controller.updateDrawingStyle('fib', { ...drawing.style, extendRight: true });
		expect(controller.getDrawingGeometry('fib')?.right).toBe(924);
		expect(hover(controller, right, y)).toBe('move');
		controller.updateDrawingStyle('fib', drawing.style);
		expect(hover(controller, right, y)).toBe('crosshair');
	});
});

describe('Fibonacci Retracement settings', () => {
	it('reverses level prices without changing anchors and extends left to the plot edge', () => {
		const { controller, drawing } = setup();
		controller.setDrawings([drawing]);
		controller.updateDrawingStyle('fib', { ...drawing.style, reverse: true, extendLeft: true });
		expect(controller.getDrawingGeometry('fib')).toMatchObject({
			left: 0,
			levels: [
				{ ratio: 0, price: 400 },
				{ ratio: 0.5, price: 250 },
				{ ratio: 1, price: 100 }
			]
		});
		expect(controller.getRenderState().drawings[0].points).toEqual(drawing.points);
		expect(hover(controller, 0, controller.priceToY(250))).toBe('move');
	});
});

describe.each(['linear', 'log'] as const)('Fibonacci bands on the %s Price Scale', (mode) => {
	it.each([
		{ first: 100, second: 400, reverse: false, zero: 100, one: 400 },
		{ first: 100, second: 400, reverse: true, zero: 400, one: 100 },
		{ first: 400, second: 100, reverse: false, zero: 400, one: 100 },
		{ first: 400, second: 100, reverse: true, zero: 100, one: 400 }
	])(
		'projects $first → $second with reverse=$reverse and colors bands by numeric ratio',
		({ first, second, reverse, zero, one }) => {
			const { controller, drawing } = setup();
			drawing.points[0].price = first;
			drawing.points[1].price = second;
			drawing.style = {
				...drawing.style,
				reverse,
				showLabels: false,
				backgroundOpacity: 0.2,
				// Settings order and disabled levels must not determine band boundaries or colors.
				levels: [
					{ ratio: 1, enabled: true, color: '#808080' },
					{ ratio: 0.1, enabled: false, color: '#ff0000' },
					{ ratio: 0, enabled: true, color: '#00ff00' },
					{ ratio: 0.2, enabled: true, color: '#0000ff' }
				]
			};
			controller.setPriceScaleMode(mode);
			controller.setDrawings([drawing]);
			const middle =
				mode === 'linear' ? (zero === 100 ? 160 : 340) : zero === 100 ? 131.950791 : 303.143313;
			expect(controller.getDrawingGeometry('fib')).toMatchObject({
				levels: [
					{ ratio: 1, price: expect.closeTo(one) as unknown, color: '#808080' },
					{ ratio: 0, price: expect.closeTo(zero) as unknown, color: '#00ff00' },
					{ ratio: 0.2, price: expect.closeTo(middle) as unknown, color: '#0000ff' }
				]
			});

			const fills: Array<{ color: string; top: number; height: number }> = [];
			const context = new Proxy(
				{
					fillStyle: '',
					fillRect(_x: number, y: number, _width: number, height: number) {
						fills.push({ color: this.fillStyle, top: y, height });
					}
				},
				{
					get: (target, key) => {
						const value: unknown = Reflect.get(target, key);
						return value ?? (() => {});
					}
				}
			) as unknown as CanvasRenderingContext2D;
			drawDrawings(context, controller.getRenderState());
			const [zeroY, middleY, oneY] = [zero, middle, one].map((price) => controller.priceToY(price));
			expect(fills).toHaveLength(2);
			expect(fills).toEqual(
				expect.arrayContaining([
					{
						color: 'rgba(0, 255, 0, 0.2)',
						top: expect.closeTo(Math.min(zeroY, middleY)) as unknown,
						height: expect.closeTo(Math.abs(zeroY - middleY)) as unknown
					},
					{
						color: 'rgba(0, 0, 255, 0.2)',
						top: expect.closeTo(Math.min(middleY, oneY)) as unknown,
						height: expect.closeTo(Math.abs(middleY - oneY)) as unknown
					}
				])
			);
		}
	);
});

// Canvas is the platform boundary: record visible label positions from real controller render state.
it.each(['left', 'right'] as const)(
	'clamps %s-aligned extended Fibonacci labels inside the visible plot',
	(labelAlign) => {
		const { controller, drawing } = setup();
		controller.setDrawings([
			{ ...drawing, style: { ...drawing.style, extendLeft: true, extendRight: true, labelAlign } }
		]);
		const labels: Array<{ text: string; x: number }> = [];
		const context = new Proxy(
			{
				measureText: () => ({ width: 100 }),
				fillText: (text: string, x: number) => labels.push({ text, x })
			},
			{
				get: (target, key) => {
					const value: unknown = Reflect.get(target, key);
					return value ?? (() => {});
				}
			}
		) as unknown as CanvasRenderingContext2D;
		renderChart(context, controller.getRenderState());
		expect(labels.filter(({ text }) => text.startsWith('0.5 ('))).toEqual([
			{ text: '0.5 (250.00)', x: labelAlign === 'left' ? 4 : 920 }
		]);
	}
);
