import { get } from 'svelte/store';
import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import { describe, expect, it, vi } from 'vitest';
import { renderChart } from './renderer';
import { ChartController } from './controller';
import { drawDrawings } from './drawings';
import { priceToY } from './priceScale';
import { indexToX } from './timeScale';
import {
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	type Drawing,
	type FibonacciRetracementDrawing,
	type UpdateDrawingInput
} from '#lib/types/drawings.ts';

function slotX(controller: ChartController, index: number) {
	const state = controller.getRenderState();
	return indexToX(index, state.viewport, state.layout.plotWidth);
}
function scaleY(controller: ChartController, price: number) {
	const state = controller.getRenderState();
	return priceToY(
		price,
		state.priceScale.min,
		state.priceScale.max,
		state.layout.plotHeight,
		state.priceScale.mode
	);
}
function hover(controller: ChartController, x: number, y: number) {
	return controller.interact({ type: 'pointermove', pointerId: 1, pointerType: 'mouse', x, y })
		.cursor;
}
function press(controller: ChartController, x: number, y: number) {
	controller.interact({ type: 'dblclick', x, y });
	controller.interact({ type: 'pointerdown', pointerId: 1, pointerType: 'mouse', button: 0, x, y });
}
function move(controller: ChartController, x: number, y: number) {
	controller.interact({ type: 'pointermove', pointerId: 1, pointerType: 'mouse', x, y });
}
function setup() {
	const updates: Array<{ drawingId: string; points: Drawing['points'] }> = [];
	const updateSpy = vi.fn((id: string, patch: UpdateDrawingInput) => {
		if (patch.points) updates.push({ drawingId: id, points: patch.points });
		const current = get(editing).drawings.find((d) => d.id === id);
		return Promise.resolve(current ? ({ ...current, ...patch } as Drawing) : undefined);
	});
	const editing = testDrawingEditing({
		instrument: 'KRAKEN:BTC/USD',
		persistence: { update: updateSpy }
	});
	const controller = new ChartController(editing);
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
	function release() {
		const before = updates.length;
		controller.interact({ type: 'pointerup', pointerId: 1, x: 500, y: 200 });
		return updates.length > before ? updates[updates.length - 1] : null;
	}
	return { controller, editing, drawing, release };
}

describe('Fibonacci Retracement controller projection', () => {
	it('projects scale-coupled level prices and skips non-positive linear extensions without changing Auto fitting', () => {
		const { controller, editing, drawing } = setup();
		drawing.style.levels.push({ ratio: -1, enabled: true, color: '#ffffff' });
		const before = controller.getRenderState().priceScale;
		editing.replace('KRAKEN:BTC/USD', [drawing]);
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
		const { controller, editing, drawing } = setup();
		drawing.points[1].time = drawing.points[0].time + 3600;
		editing.replace('KRAKEN:BTC/USD', [drawing]);
		const center = slotX(controller, 0);
		expect(controller.getDrawingGeometry('fib')).toMatchObject({
			left: center - 12,
			right: center + 12,
			width: 24
		});
	});

	it('snaps placement to projected future Candle slots while preserving free-floating prices and anchor order', () => {
		const { controller, editing } = setup();
		editing.setActiveTool('fibonacci_retracement');
		const x1 = slotX(controller, 11) + 1;
		const y1 = scaleY(controller, 123.456);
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
		expect(get(editing).activeTool).toBe('fibonacci_retracement');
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
			x: slotX(controller, 12),
			y: scaleY(controller, 321.987)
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
			x: slotX(controller, 12),
			y: scaleY(controller, 321.987)
		});
		expect(result.effects).toEqual([{ type: 'release-pointer', pointerId: 1 }]);
		expect(get(editing).drawings).toHaveLength(1);
		expect(get(editing).drawings[0]).toMatchObject({
			type: 'fibonacci_retracement',
			points: [
				{ price: expect.closeTo(123.456) as unknown },
				{ price: expect.closeTo(321.987) as unknown }
			]
		});
		expect(get(editing).activeTool).toBe('pointer');
		expect(controller.getRenderState().draftDrawing).toBeNull();
	});
});

describe('Fibonacci Retracement selection', () => {
	it('selects enabled levels within 6px and visible trendline, passes interiors through, and exposes exactly two selected anchors', () => {
		const { controller, editing, drawing } = setup();
		editing.replace('KRAKEN:BTC/USD', [drawing]);
		const x = slotX(controller, 2);
		const middleY = scaleY(controller, 250);
		expect(hover(controller, slotX(controller, 0), middleY + 6)).toBe('move');
		expect(hover(controller, slotX(controller, 0), middleY + 7)).toBe('crosshair');
		expect(hover(controller, slotX(controller, 0) - 4, middleY + 4)).toBe('move');
		expect(hover(controller, slotX(controller, 1), scaleY(controller, 160))).toBe('move');
		expect(hover(controller, x, scaleY(controller, 330))).toBe('crosshair');
		expect(
			controller.interact({ type: 'dblclick', x, y: scaleY(controller, 330) }).effects
		).toContainEqual({ type: 'open-settings', drawingId: 'fib' });
		editing.select('fib');
		expect(hover(controller, slotX(controller, 0), scaleY(controller, 100))).toBe('move');
		expect(hover(controller, slotX(controller, 5), scaleY(controller, 400))).toBe('move');
		expect(hover(controller, x, scaleY(controller, 330))).toBe('move');
		editing.select(null);
		editing.previewStyle(
			'fib',
			{
				...drawing.style,
				showTrendline: false,
				levels: drawing.style.levels.map((level) => ({ ...level, enabled: level.ratio === 0 }))
			},
			true
		);
		expect(hover(controller, x, middleY)).toBe('crosshair');
		expect(hover(controller, slotX(controller, 1), scaleY(controller, 160))).toBe('crosshair');
	});
});

describe('Fibonacci Retracement direct manipulation', () => {
	it('preserves the linear price range when a move reaches the positive price floor', () => {
		const { controller, editing, drawing, release } = setup();
		editing.replace('KRAKEN:BTC/USD', [drawing]);
		press(controller, slotX(controller, 2), scaleY(controller, 200));
		move(controller, slotX(controller, 4), scaleY(controller, 50));

		const moved = release();
		expect(moved?.points.map((point) => point.time)).toEqual([1704240000, 1704672000]);
		expect(moved?.points[0].price).toBeGreaterThanOrEqual(1e-12);
		expect(moved?.points[0].price).toBeCloseTo(1e-12, 14);
		expect(moved?.points[1].price).toBeCloseTo(300, 10);
		expect(moved!.points[1].price - moved!.points[0].price).toBeCloseTo(300, 10);
	});

	it('preserves the logarithmic anchor ratio when a move reaches the positive price floor', () => {
		const { controller, editing, drawing, release } = setup();
		controller.setPriceScaleMode('log');
		editing.replace('KRAKEN:BTC/USD', [drawing]);
		press(controller, slotX(controller, 2), scaleY(controller, 200));
		move(controller, slotX(controller, 4), scaleY(controller, 1e-13));

		const moved = release();
		expect(moved?.points.map((point) => point.time)).toEqual([1704240000, 1704672000]);
		expect(moved?.points[0].price).toBeGreaterThanOrEqual(1e-12);
		expect(moved?.points[0].price).toBeCloseTo(1e-12, 24);
		expect(moved?.points[1].price).toBeCloseTo(4e-12, 24);
		expect(moved!.points[1].price / moved!.points[0].price).toBeCloseTo(4, 10);
	});

	it.each(['linear', 'log'] as const)(
		'moves by Candle slots and %s prices, restores cancelled moves, and commits only changed points',
		(mode) => {
			const { controller, editing, drawing, release } = setup();
			controller.setPriceScaleMode(mode);
			editing.replace('KRAKEN:BTC/USD', [drawing]);
			press(controller, slotX(controller, 2), scaleY(controller, 200));
			move(controller, slotX(controller, 4), scaleY(controller, 300));
			expect(controller.getRenderState().drawings[0].points).toEqual([
				{ time: 1704240000, price: expect.closeTo(mode === 'linear' ? 200 : 150) as unknown },
				{ time: 1704672000, price: expect.closeTo(mode === 'linear' ? 500 : 600) as unknown }
			]);
			expect(controller.interact({ type: 'keydown', key: 'Escape' }).effects).toContainEqual({
				type: 'prevent-default'
			});
			expect(controller.getRenderState().drawings[0].points).toEqual(drawing.points);
			expect(release()).toBeNull();
			press(controller, slotX(controller, 2), scaleY(controller, 200));
			move(controller, slotX(controller, 4), scaleY(controller, 300));
			expect(release()).toMatchObject({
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
			const { controller, editing, drawing, release } = setup();
			editing.replace('KRAKEN:BTC/USD', [drawing]);
			press(
				controller,
				slotX(controller, handle === 'p1' ? 0 : 5),
				scaleY(controller, handle === 'p1' ? 100 : 400)
			);
			move(controller, slotX(controller, 12) + 1, scaleY(controller, 321.987));
			const expected =
				handle === 'p1'
					? [{ time: 1705104000, price: expect.closeTo(321.987) as unknown }, drawing.points[1]]
					: [drawing.points[0], { time: 1705104000, price: expect.closeTo(321.987) as unknown }];
			expect(controller.getRenderState().drawings[0].points).toEqual(expected);
			expect(controller.interact({ type: 'keydown', key: 'Escape' }).effects).toContainEqual({
				type: 'prevent-default'
			});
			expect(controller.getRenderState().drawings[0].points).toEqual(drawing.points);
			expect(release()).toBeNull();
			press(
				controller,
				slotX(controller, handle === 'p1' ? 0 : 5),
				scaleY(controller, handle === 'p1' ? 100 : 400)
			);
			move(controller, slotX(controller, 12), scaleY(controller, 321.987));
			expect(release()).toMatchObject({ drawingId: 'fib', points: expected });
		}
	);
});

describe('Fibonacci Retracement Extend Right', () => {
	it('extends the level-line selection span to the plot edge and restores the bounded span when disabled', () => {
		const { controller, editing, drawing } = setup();
		editing.replace('KRAKEN:BTC/USD', [drawing]);
		const right = controller.getRenderState().layout.plotWidth - 10;
		const y = scaleY(controller, 250);
		expect(hover(controller, right, y)).toBe('crosshair');
		editing.previewStyle('fib', { ...drawing.style, extendRight: true }, true);
		expect(controller.getDrawingGeometry('fib')?.right).toBe(924);
		expect(hover(controller, right, y)).toBe('move');
		editing.previewStyle('fib', drawing.style, true);
		expect(hover(controller, right, y)).toBe('crosshair');
	});
});

describe('Fibonacci Retracement settings', () => {
	it('reverses level prices without changing anchors and extends left to the plot edge', () => {
		const { controller, editing, drawing } = setup();
		editing.replace('KRAKEN:BTC/USD', [drawing]);
		editing.previewStyle('fib', { ...drawing.style, reverse: true, extendLeft: true }, true);
		expect(controller.getDrawingGeometry('fib')).toMatchObject({
			left: 0,
			levels: [
				{ ratio: 0, price: 400 },
				{ ratio: 0.5, price: 250 },
				{ ratio: 1, price: 100 }
			]
		});
		expect(controller.getRenderState().drawings[0].points).toEqual(drawing.points);
		expect(hover(controller, 0, scaleY(controller, 250))).toBe('move');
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
			const { controller, editing, drawing } = setup();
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
			editing.replace('KRAKEN:BTC/USD', [drawing]);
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
			const [zeroY, middleY, oneY] = [zero, middle, one].map((price) => scaleY(controller, price));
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
		const { controller, editing, drawing } = setup();
		editing.replace('KRAKEN:BTC/USD', [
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
