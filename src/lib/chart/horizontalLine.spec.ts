import { slotX, scaleY } from '#lib/chart/chart.test-support.ts';
import { get } from 'svelte/store';
import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import { describe, expect, it, vi } from 'vitest';
import { ChartController } from '#lib/chart/controller.ts';
import {
	drawDrawings,
	drawHorizontalLinePriceBadges,
	getDrawingHandles,
	hitTestDrawings,
	resolveHorizontalLineGeometry
} from '#lib/chart/drawings.ts';
import { renderChart } from '#lib/chart/renderer.ts';
import { DEFAULT_CHART_THEME } from '#lib/chart/types.ts';
import { DEFAULT_HORIZONTAL_LINE_STYLE, type HorizontalLineDrawing } from '#lib/types/drawings.ts';

const start = 1704067200;

function setup(price = 250) {
	const drawing: HorizontalLineDrawing = {
		locked: false,
		id: 'hline',
		instrument: 'KRAKEN:BTC/USD',
		type: 'horizontal_line',
		points: [{ time: start + 35 * 86400, price }],
		style: { ...DEFAULT_HORIZONTAL_LINE_STYLE },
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
			open: 150,
			high: 450,
			low: 90,
			close: 400,
			volume: 1,
			isClosed: true
		}))
	);
	return { controller, editing, drawing };
}

function pointer(
	controller: ChartController,
	type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
	x: number,
	y: number
) {
	return controller.interact({ type, pointerId: 1, pointerType: 'mouse', button: 0, x, y });
}

describe('Horizontal Line projection, rendering, and interaction', () => {
	it('projects across the full plot width, returns null out of bounds, and hit-tests full width without an interior', () => {
		const { controller, drawing } = setup(250);
		const state = controller.getRenderState();
		const y = scaleY(controller, 250);
		const geom = resolveHorizontalLineGeometry(drawing.points, state)!;
		expect(geom).toEqual({
			y,
			left: 0,
			right: state.layout.plotWidth,
			top: y,
			bottom: y,
			width: state.layout.plotWidth,
			height: 0
		});

		// Full-width hit testing at left edge, middle, and right edge
		expect(hitTestDrawings(5, y, [drawing], null, state)).toEqual({
			kind: 'border',
			drawingId: 'hline'
		});
		expect(hitTestDrawings(state.layout.plotWidth - 5, y, [drawing], null, state)).toEqual({
			kind: 'border',
			drawingId: 'hline'
		});
		// No rectangular interior
		expect(
			hitTestDrawings(state.layout.plotWidth / 2, y + 20, [drawing], 'hline', state, {
				includeUnselectedInterior: true
			})
		).toBeNull();

		// Centered handle when selected and unlocked
		const handles = getDrawingHandles(drawing, state);
		expect(handles).toEqual([{ id: 'p1', x: state.layout.plotWidth / 2, y }]);
		expect(hitTestDrawings(state.layout.plotWidth / 2, y, [drawing], 'hline', state)).toEqual({
			kind: 'handle',
			drawingId: 'hline',
			handle: 'p1'
		});

		// Out of visible Price Scale range returns null
		expect(resolveHorizontalLineGeometry([{ time: start, price: 10000 }], state)).toBeNull();
		expect(
			resolveHorizontalLineGeometry([{ time: start, price: -50 }], {
				...state,
				priceScale: { ...state.priceScale, mode: 'log' }
			})
		).toBeNull();
	});

	it.each(['linear', 'log'] as const)(
		'projects accurately on %s Price Scale without altering automatic fitting',
		(mode) => {
			const { controller, editing, drawing } = setup(250);
			controller.setPriceScaleMode(mode);
			const before = controller.getRenderState().priceScale;
			drawing.points[0].price = 2000;
			editing.replace('KRAKEN:BTC/USD', [drawing]);
			expect(controller.getRenderState().priceScale).toEqual(before);

			drawing.points[0].price = 200;
			editing.replace('KRAKEN:BTC/USD', [drawing]);
			const geom = resolveHorizontalLineGeometry(drawing.points, controller.getRenderState())!;
			expect(geom.y).toBeCloseTo(scaleY(controller, 200));
		}
	);

	it('renders Price Scale badge with full-opacity color, contrasting ink, and proper layering', () => {
		const { controller, editing, drawing } = setup(250);
		drawing.style = {
			color: '#ffff00',
			opacity: 0.25,
			lineWidth: 2,
			lineStyle: 'dashed',
			showPriceLabel: true
		};
		editing.replace('KRAKEN:BTC/USD', [drawing]);

		// Track fillRect & fillText calls during full renderChart to verify layering
		const ops: { kind: 'fillRect' | 'fillText'; fillStyle: string; x: number; text?: string }[] =
			[];
		const ctx = {
			fillStyle: '',
			strokeStyle: '',
			lineWidth: 1,
			font: '',
			textAlign: 'left',
			textBaseline: 'middle',
			globalAlpha: 1,
			filter: 'none',
			save: vi.fn(),
			restore: vi.fn(),
			beginPath: vi.fn(),
			rect: vi.fn(),
			clip: vi.fn(),
			moveTo: vi.fn(),
			lineTo: vi.fn(),
			stroke: vi.fn(),
			strokeRect: vi.fn(),
			arc: vi.fn(),
			fill: vi.fn(),
			setLineDash: vi.fn(),
			measureText: vi.fn(() => ({ width: 40 })),
			fillRect: vi.fn(function (this: { fillStyle: string }, x: number) {
				ops.push({ kind: 'fillRect', fillStyle: this.fillStyle, x });
			}),
			fillText: vi.fn(function (this: { fillStyle: string }, text: string, x: number) {
				ops.push({ kind: 'fillText', fillStyle: this.fillStyle, x, text });
			})
		};

		// Add crosshair so crosshair price pill is also drawn
		controller.interact({
			type: 'pointermove',
			pointerId: 1,
			pointerType: 'mouse',
			x: slotX(controller, 40),
			y: scaleY(controller, 300)
		});
		const state = controller.getRenderState();
		renderChart(ctx as unknown as CanvasRenderingContext2D, state, DEFAULT_CHART_THEME, false);

		// Horizontal line badge uses full opacity '#ffff00' and dark contrasting ink '#131722'
		const axisTickIdx = ops.findIndex(
			(op) =>
				op.kind === 'fillText' &&
				op.fillStyle === DEFAULT_CHART_THEME.axisText &&
				op.x > state.layout.plotWidth
		);
		const badgeRectIdx = ops.findIndex(
			(op) => op.kind === 'fillRect' && op.fillStyle === '#ffff00' && op.x > state.layout.plotWidth
		);
		const badgeTextIdx = ops.findIndex(
			(op) => op.kind === 'fillText' && op.fillStyle === '#131722' && op.text?.includes('250')
		);
		expect(axisTickIdx).toBeGreaterThan(-1);
		expect(badgeRectIdx).toBeGreaterThan(axisTickIdx);
		expect(badgeTextIdx).toBeGreaterThan(badgeRectIdx);

		// Layered after regular axis ticks and before last-price badge and crosshair pill
		const lastPriceRectIdx = ops.findIndex(
			(op) =>
				op.kind === 'fillRect' &&
				op.fillStyle === DEFAULT_CHART_THEME.bullish &&
				op.x > state.layout.plotWidth
		);
		const crosshairPillIdx = ops.findIndex(
			(op) =>
				op.kind === 'fillRect' &&
				op.fillStyle === DEFAULT_CHART_THEME.crosshairPillBg &&
				op.x >= state.layout.plotWidth
		);
		expect(badgeRectIdx).toBeLessThan(lastPriceRectIdx);
		expect(lastPriceRectIdx).toBeLessThan(crosshairPillIdx);

		// When showPriceLabel is false, no badge is drawn
		drawing.style = { ...drawing.style, showPriceLabel: false };
		editing.replace('KRAKEN:BTC/USD', [drawing]);
		const badgeCtx = {
			fillStyle: '',
			font: '',
			textAlign: 'left',
			textBaseline: 'middle',
			save: vi.fn(),
			restore: vi.fn(),
			fillRect: vi.fn(),
			fillText: vi.fn()
		};
		drawHorizontalLinePriceBadges(
			badgeCtx as unknown as CanvasRenderingContext2D,
			controller.getRenderState(),
			DEFAULT_CHART_THEME
		);
		expect(badgeCtx.fillRect).not.toHaveBeenCalled();

		// Dark background color gets white ink
		drawing.style = { ...drawing.style, color: '#2962ff', showPriceLabel: true };
		editing.replace('KRAKEN:BTC/USD', [drawing]);
		const darkOps: string[] = [];
		badgeCtx.fillText = vi.fn(function (this: { fillStyle: string }) {
			darkOps.push(this.fillStyle);
		});
		drawHorizontalLinePriceBadges(
			badgeCtx as unknown as CanvasRenderingContext2D,
			controller.getRenderState(),
			DEFAULT_CHART_THEME
		);
		expect(darkOps).toEqual(['#ffffff']);

		// Line itself renders with configured dash style
		const lineCtx = {
			save: vi.fn(),
			restore: vi.fn(),
			beginPath: vi.fn(),
			moveTo: vi.fn(),
			lineTo: vi.fn(),
			stroke: vi.fn(),
			setLineDash: vi.fn()
		};
		drawDrawings(lineCtx as unknown as CanvasRenderingContext2D, controller.getRenderState());
		expect(lineCtx.setLineDash).toHaveBeenCalledWith([6, 4]);
	});

	it('shows live hover preview, snaps with Magnet Mode, places on pointerdown, and discards cleanly', async () => {
		const { controller, editing } = setup(250);
		await editing.commitStyle('hline', {
			...DEFAULT_HORIZONTAL_LINE_STYLE,
			color: '#ff9800',
			lineStyle: 'dotted',
			showPriceLabel: false
		});

		const x = slotX(controller, 40);
		const y = scaleY(controller, 445); // close to candle high (450)

		editing.setActiveTool('horizontal_line');
		controller.setMagnetMode({ enabled: true, strength: 'strong' });

		// Hover updates live preview and snaps to candle high (450)
		pointer(controller, 'pointermove', x, y);
		expect(controller.getRenderState().draftDrawing).toMatchObject({
			type: 'horizontal_line',
			points: [{ price: 450 }],
			style: { color: '#ff9800', lineStyle: 'dotted', showPriceLabel: false }
		});

		// pointerleave discards unplaced hover preview
		controller.interact({ type: 'pointerleave' });
		expect(controller.getRenderState().draftDrawing).toBeNull();
		expect(get(editing).drawings).toHaveLength(1);

		// Hover again, then Escape discards preview
		pointer(controller, 'pointermove', x, y);
		expect(controller.getRenderState().draftDrawing).not.toBeNull();
		controller.interact({ type: 'keydown', key: 'Escape' });
		expect(controller.getRenderState().draftDrawing).toBeNull();
		expect(get(editing).drawings).toHaveLength(1);

		// Hover again and place with single pointerdown
		pointer(controller, 'pointermove', x, y);
		pointer(controller, 'pointerdown', x, y);
		expect(get(editing).drawings).toHaveLength(2);
		expect(get(editing).drawings[1]).toMatchObject({
			type: 'horizontal_line',
			points: [{ time: start + 40 * 86400, price: 450 }],
			style: { color: '#ff9800', lineStyle: 'dotted', showPriceLabel: false }
		});
		expect(get(editing).selectedDrawingId).toBe(get(editing).drawings[1].id);
		expect(get(editing).activeTool).toBe('pointer');
		expect(controller.getRenderState().draftDrawing).toBeNull();
		expect(controller.canCopyPaste()).toBe(true);
	});

	it('drags vertically from anywhere along the line preserving stored time and snapping with Magnet Mode', () => {
		const { controller, editing, drawing } = setup(250);
		const originalTime = drawing.points[0].time;
		const yStart = scaleY(controller, 250);
		const yTarget = scaleY(controller, 445); // near candle high (450)
		const x = slotX(controller, 45);

		controller.setMagnetMode({ enabled: true, strength: 'strong' });
		pointer(controller, 'pointerdown', x, yStart);
		pointer(controller, 'pointermove', x + 40, yTarget);
		pointer(controller, 'pointerup', x + 40, yTarget);

		expect(get(editing).drawings[0].points).toEqual([{ time: originalTime, price: 450 }]);
	});

	it('offsets Horizontal Line Drawing Copy vertically only and rejects invalid projections without advancing offset', async () => {
		const { controller, editing, drawing } = setup(250);
		const originalTime = drawing.points[0].time;
		editing.select(drawing.id);
		expect(editing.copySelected()).toBe(true);

		const pastedId = await editing.paste((snapshot, offset) =>
			controller.projectDrawingCopy(snapshot, offset)
		);
		expect(pastedId).toBeTruthy();
		const copy = get(editing).drawings.find((d) => d.id === pastedId)!;
		expect(copy.type).toBe('horizontal_line');
		expect(copy.points[0].time).toBe(originalTime);
		expect(copy.points[0].price).toBeLessThan(250);
		expect(copy.locked).toBe(false);

		// Now test rejection without advancing offset when projection is invalid (non-positive price on log scale)
		controller.setPriceScaleMode('log');
		const nonPositiveDrawing: HorizontalLineDrawing = {
			...drawing,
			id: 'hline-zero',
			points: [{ time: originalTime, price: 0 }]
		};
		editing.replace('KRAKEN:BTC/USD', [nonPositiveDrawing]);
		editing.select('hline-zero');
		expect(editing.copySelected()).toBe(true);

		const seenOffsets: number[] = [];
		const failedId = await editing.paste((snapshot, offset) => {
			seenOffsets.push(offset);
			return controller.projectDrawingCopy(snapshot, offset);
		});
		expect(failedId).toBeNull();
		expect(seenOffsets).toEqual([20]);

		// Next paste attempt still starts at offset 20 (offset was not consumed)
		const secondFailedId = await editing.paste((snapshot, offset) => {
			seenOffsets.push(offset);
			return controller.projectDrawingCopy(snapshot, offset);
		});
		expect(secondFailedId).toBeNull();
		expect(seenOffsets).toEqual([20, 20]);
	});
});
