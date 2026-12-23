import { get } from 'svelte/store';
import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import { describe, expect, it, vi } from 'vitest';
import { ChartController } from './controller';
import { drawDrawings, getDrawingHandles, hitTestDrawings, resolveRayGeometry } from './drawings';
import { priceToY } from './priceScale';
import { indexToX } from './timeScale';
import { DEFAULT_RAY_STYLE, type RayDrawing } from '#lib/types/drawings.ts';

const start = 1704067200;
function setup() {
	const drawing: RayDrawing = {
		locked: false,
		id: 'ray',
		instrument: 'KRAKEN:BTC/USD',
		type: 'ray',
		points: [
			{ time: start + 35 * 86400, price: 250 },
			{ time: start + 45 * 86400, price: 250 }
		],
		style: { ...DEFAULT_RAY_STYLE },
		createdAt: 0,
		updatedAt: 0
	};
	const editing = testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [drawing] });
	const controller = new ChartController(editing);
	controller.resize(1000, 600);
	controller.setTimeframe('1D');
	controller.setCandles(
		Array.from({ length: 60 }, (_, i) => ({
			openTime: start + i * 86400,
			open: 100,
			high: 450,
			low: 90,
			close: 400,
			volume: 1,
			isClosed: true
		}))
	);
	return { controller, editing, drawing };
}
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
function pointer(
	controller: ChartController,
	type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
	x: number,
	y: number
) {
	return controller.interact({ type, pointerId: 1, pointerType: 'mouse', button: 0, x, y });
}

describe('Ray projection and interaction', () => {
	it('clips forward and leftward half-lines and selects the extension without a rectangular interior', () => {
		const { controller, drawing } = setup();
		const state = controller.getRenderState();
		const geom = resolveRayGeometry(drawing.points, state)!;
		const [a, b] = geom.anchors;
		expect(geom.segment).toEqual([a, { x: state.layout.plotWidth, y: a.y }]);
		expect(hitTestDrawings(b.x + 30, b.y, [drawing], null, state)).toEqual({
			kind: 'border',
			drawingId: 'ray'
		});
		expect(hitTestDrawings(a.x - 20, a.y, [drawing], null, state)).toBeNull();
		expect(
			hitTestDrawings(b.x, b.y + 20, [drawing], 'ray', state, { includeUnselectedInterior: true })
		).toBeNull();
		expect(hitTestDrawings(a.x, a.y, [drawing], 'ray', state)).toEqual({
			kind: 'handle',
			drawingId: 'ray',
			handle: 'p1'
		});
		drawing.points.reverse();
		const leftward = resolveRayGeometry(drawing.points, state)!;
		expect(leftward.segment).toEqual([b, { x: 0, y: b.y }]);
	});

	it('renders entering Rays with both anchors offscreen and culls Rays directed away from the plot', () => {
		const { controller, drawing } = setup();
		drawing.points = [
			{ time: start - 100 * 86400, price: 250 },
			{ time: start - 90 * 86400, price: 250 }
		];
		const state = controller.getRenderState();
		const geom = resolveRayGeometry(drawing.points, state)!;
		expect(geom.anchors.every((point) => point.x < 0)).toBe(true);
		expect(geom.segment[0].x).toBeCloseTo(0);
		expect(geom.segment[1].x).toBeCloseTo(state.layout.plotWidth);
		drawing.points.reverse();
		expect(resolveRayGeometry(drawing.points, state)).toBeNull();
	});

	it.each(['linear', 'log'] as const)(
		'stays straight through anchors on the %s scale without affecting Auto fitting',
		(mode) => {
			const { controller, editing, drawing } = setup();
			controller.setPriceScaleMode(mode);
			const before = controller.getRenderState().priceScale;
			drawing.points[0].price = 150;
			drawing.points[1].price = 350;
			editing.replace('KRAKEN:BTC/USD', [drawing]);
			const geom = resolveRayGeometry(drawing.points, controller.getRenderState())!;
			const [a, b] = geom.anchors;
			const end = geom.segment[1];
			expect(a.y).toBeCloseTo(scaleY(controller, 150));
			expect(b.y).toBeCloseTo(scaleY(controller, 350));
			expect((end.y - a.y) / (end.x - a.x)).toBeCloseTo((b.y - a.y) / (b.x - a.x));
			expect(controller.getRenderState().priceScale).toEqual(before);
		}
	);

	it('projects vertical Rays and collapsed origin markers without changing stored anchors', () => {
		const { controller, drawing } = setup();
		drawing.points[1] = { time: drawing.points[0].time + 3600, price: 350 };
		const state = controller.getRenderState();
		const vertical = resolveRayGeometry(drawing.points, state)!;
		expect(vertical.width).toBe(0);
		expect(vertical.segment[1].y).toBeCloseTo(0);
		drawing.points[1].price = drawing.points[0].price;
		const saved = structuredClone(drawing.points);
		const collapsed = resolveRayGeometry(drawing.points, state)!;
		expect(collapsed.collapsed).toBe(true);
		expect(getDrawingHandles(drawing, state)).toHaveLength(1);
		expect(hitTestDrawings(collapsed.left, collapsed.top, [drawing], null, state)).toMatchObject({
			drawingId: 'ray'
		});
		controller.setTimeframe('1H');
		controller.setCandles(
			Array.from({ length: 60 }, (_, i) => ({
				...state.candles[0],
				openTime: drawing.points[0].time - 30 * 3600 + i * 3600
			}))
		);
		expect(resolveRayGeometry(drawing.points, controller.getRenderState())!.collapsed).toBe(false);
		expect(drawing.points).toEqual(saved);
	});

	it('creates by dragging, discards identical anchors, and cancels placement with Escape', async () => {
		const { controller, editing } = setup();
		const x = slotX(controller, 35),
			y = scaleY(controller, 250);
		await editing.commitStyle('ray', { ...DEFAULT_RAY_STYLE, lineStyle: 'dashed' });
		editing.setActiveTool('ray');
		pointer(controller, 'pointerdown', x, y);
		pointer(controller, 'pointerup', x, y);
		expect(get(editing).drawings).toHaveLength(1);
		pointer(controller, 'pointerdown', x, y);
		pointer(controller, 'pointermove', slotX(controller, 45), y - 50);
		pointer(controller, 'pointerup', slotX(controller, 45), y - 50);
		expect(get(editing).drawings).toHaveLength(2);
		expect(get(editing).drawings[1]).toMatchObject({
			type: 'ray',
			style: { lineStyle: 'dashed' },
			points: [{ time: start + 35 * 86400 }, { time: start + 45 * 86400 }]
		});
		expect(get(editing).activeTool).toBe('pointer');
		editing.setActiveTool('ray');
		pointer(controller, 'pointerdown', x, y);
		controller.interact({ type: 'keydown', key: 'Escape' });
		expect(controller.getRenderState().draftDrawing).toBeNull();
		pointer(controller, 'pointerup', x + 10, y);
		expect(get(editing).drawings).toHaveLength(2);
	});

	it('moves from the extension, restores coincident handle edits, reverses direction, and cancels edits', async () => {
		const { controller, editing, drawing } = setup();
		const original = structuredClone(drawing.points);
		const x1 = slotX(controller, 35),
			x2 = slotX(controller, 45),
			y = scaleY(controller, 250);
		pointer(controller, 'pointerdown', x2 + 30, y);
		pointer(controller, 'pointermove', x2 + 50, y + 10);
		pointer(controller, 'pointerup', x2 + 50, y + 10);
		expect(controller.getRenderState().drawings[0].points).not.toEqual(original);
		await Promise.resolve();
		editing.replace('KRAKEN:BTC/USD', [drawing]);
		editing.select('ray');
		pointer(controller, 'pointerdown', x2, y);
		pointer(controller, 'pointermove', x1, y);
		pointer(controller, 'pointerup', x1, y);
		expect(controller.getRenderState().drawings[0].points).toEqual(original);
		pointer(controller, 'pointerdown', x2, y);
		pointer(controller, 'pointermove', x1 - 20, y);
		pointer(controller, 'pointerup', x1 - 20, y);
		const reversed = controller.getRenderState().drawings[0];
		expect(reversed.points[1].time).toBeLessThan(reversed.points[0].time);
		const geometry = resolveRayGeometry(reversed.points, controller.getRenderState())!;
		expect(geometry.segment[1].x).toBeCloseTo(0);
		pointer(controller, 'pointerdown', x1, y);
		pointer(controller, 'pointermove', x1 + 20, y + 20);
		pointer(controller, 'pointercancel', x1 + 20, y + 20);
		expect(controller.getRenderState().drawings[0].points).toEqual(reversed.points);
	});

	it('renders style and origin markers with finite canvas coordinates', () => {
		const { controller, editing, drawing } = setup();
		const context = {
			save: vi.fn(),
			restore: vi.fn(),
			beginPath: vi.fn(),
			moveTo: vi.fn(),
			lineTo: vi.fn(),
			stroke: vi.fn(),
			arc: vi.fn(),
			fill: vi.fn(),
			setLineDash: vi.fn()
		};
		drawing.style = { color: '#aabbcc', opacity: 0.4, lineWidth: 3, lineStyle: 'dotted' };
		editing.replace('KRAKEN:BTC/USD', [drawing]);
		drawDrawings(context as unknown as CanvasRenderingContext2D, controller.getRenderState());
		expect(context.setLineDash).toHaveBeenCalledWith([2, 3]);
		expect(context.lineTo).toHaveBeenCalledWith(
			controller.getRenderState().layout.plotWidth,
			scaleY(controller, 250)
		);
		drawing.points[1] = { time: drawing.points[0].time + 3600, price: 250 };
		editing.replace('KRAKEN:BTC/USD', [drawing]);
		drawDrawings(context as unknown as CanvasRenderingContext2D, controller.getRenderState());
		expect(context.arc).toHaveBeenCalled();
		expect(context.fill).toHaveBeenCalled();
	});
});
