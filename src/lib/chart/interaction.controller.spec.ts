import { slotX, slotAtX, scaleY, priceAtY } from '#lib/chart/chart.test-support.ts';
import { get } from 'svelte/store';
import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import { describe, expect, it, vi } from 'vitest';
import { ChartController } from '#lib/chart/controller.ts';
import { indexToTimestamp } from '#lib/chart/drawings.ts';
import { DEFAULT_APPLIED_INDICATOR_SETTINGS } from '#lib/indicators/appliedSettings.ts';
import {
	DEFAULT_RECTANGLE_STYLE,
	DEFAULT_RAY_STYLE,
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	type Drawing,
	type RectangleDrawing
} from '#lib/types/drawings.ts';
import type { Candle } from '#lib/types/market.ts';

function pointAt(controller: ChartController, x: number, y: number) {
	const { candles, timeframe } = controller.getRenderState();
	return {
		time: indexToTimestamp(Math.round(slotAtX(controller, x)), candles, timeframe)!,
		price: priceAtY(controller, y)
	};
}

function chart() {
	const editing = testDrawingEditing({ instrument: 'KRAKEN:BTC/USD' });
	const controller = new ChartController(editing);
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
	return { controller, editing };
}

describe('ChartController normalized interactions', () => {
	it('tracks plot dragging in pixels and stops navigating after pointer cancellation', () => {
		const { controller } = chart();
		const x = slotX(controller, 199);
		const y = scaleY(controller, 304);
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
		expect(slotX(controller, 199)).toBeCloseTo(x + 125, 5);
		expect(scaleY(controller, 304)).toBeCloseTo(y + 75, 5);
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
		const { controller } = chart();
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
		const anchor = slotAtX(controller, 350);
		controller.interact({
			type: 'pointermove',
			pointerId: 2,
			pointerType: 'touch',
			x: 500,
			y: 200
		});
		expect(controller.getRenderState().viewport.candleStep).toBe(15);
		expect(slotAtX(controller, 400)).toBeCloseTo(anchor, 5);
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
		const { controller } = chart();
		const anchor = slotAtX(controller, 300);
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
		expect(controller.getRenderState().viewport.candleStep).toBeCloseTo(10.618365, 5);
		expect(slotAtX(controller, 300)).toBeCloseTo(anchor, 5);
		const stepBeforePinch = controller.getRenderState().viewport.candleStep;
		controller.interact({
			type: 'wheel',
			x: 300,
			y: 200,
			deltaX: 0,
			deltaY: -10,
			deltaMode: 0,
			ctrlKey: true
		});
		for (let i = 0; i < 50; i++) controller.stepAnimation(16);
		expect(controller.getRenderState().viewport.candleStep).toBeCloseTo(
			stepBeforePinch * Math.exp(10 * 0.01),
			5
		);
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
		const priceSpanBefore =
			controller.getRenderState().priceScale.max - controller.getRenderState().priceScale.min;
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
		expect(
			controller.getRenderState().priceScale.max - controller.getRenderState().priceScale.min
		).toBeCloseTo(priceSpanBefore * Math.exp(32 * 0.0015), 5);
		expect(controller.getRenderState().viewport).toEqual(viewport);
	});

	it('handles keyboard navigation and double-click resets through the normalized seam', () => {
		const { controller } = chart();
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
		controller.interact({
			type: 'pointerdown',
			pointerId: 1,
			pointerType: 'mouse',
			button: 0,
			x: 950,
			y: 200
		});
		controller.interact({
			type: 'pointermove',
			pointerId: 1,
			pointerType: 'mouse',
			x: 950,
			y: 300
		});
		controller.interact({ type: 'pointerup', pointerId: 1, x: 950, y: 300 });
		expect(controller.getRenderState().priceScale.autoFit).toBe(false);
		controller.interact({ type: 'dblclick', x: 950, y: 200 });
		expect(controller.getRenderState().priceScale.autoFit).toBe(true);
		for (let i = 0; i < 4; i++) controller.interact({ type: 'keydown', key: 'ArrowLeft' });
		expect(controller.getRenderState().viewport.rightIndex).toBe(187);
		controller.interact({ type: 'dblclick', x: 300, y: 590 });
		expect(controller.getRenderState().viewport.rightIndex).toBe(207);
		for (let i = 0; i < 4; i++) controller.interact({ type: 'keydown', key: 'ArrowLeft' });
		controller.interact({ type: 'keydown', key: 'R' });
		expect(controller.getRenderState().viewport.rightIndex).toBe(207);
		expect(controller.interact({ type: 'keydown', key: 'x' }).effects).toEqual([]);
	});

	it('positions and clears the crosshair through normalized hover commands', () => {
		const { controller } = chart();
		const x = slotX(controller, 190);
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
	it('keeps RSI Pane drags horizontal, scales each gutter, and ignores corner and secondary mouse drags', () => {
		const { controller } = chart();
		controller.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			rsi: { enabled: true, length: 14 }
		});
		const layout = controller.getRenderState().layout;
		const rsiY = layout.plotHeight + 20;
		expect(
			controller.interact({
				type: 'pointermove',
				pointerId: 1,
				pointerType: 'mouse',
				x: 300,
				y: rsiY
			}).cursor
		).toBe('crosshair');
		expect(controller.getRenderState().crosshair?.y).toBe(rsiY);
		controller.interact({
			type: 'pointerdown',
			pointerId: 1,
			pointerType: 'mouse',
			button: 0,
			x: 300,
			y: rsiY
		});
		controller.interact({
			type: 'pointermove',
			pointerId: 1,
			pointerType: 'mouse',
			x: 350,
			y: rsiY + 10
		});
		expect(controller.getRenderState().viewport.rightIndex).toBe(202);
		expect(controller.getRenderState().priceScale.autoFit).toBe(true);
		controller.interact({ type: 'pointerup', pointerId: 1, x: 350, y: rsiY + 10 });
		expect(
			controller.interact({
				type: 'pointerdown',
				pointerId: 2,
				pointerType: 'mouse',
				button: 0,
				x: 950,
				y: 200
			}).cursor
		).toBe('ns-resize');
		controller.interact({
			type: 'pointermove',
			pointerId: 2,
			pointerType: 'mouse',
			x: 950,
			y: 250
		});
		expect(controller.getRenderState().priceScale.autoFit).toBe(false);
		controller.interact({ type: 'pointerup', pointerId: 2, x: 950, y: 250 });
		expect(
			controller.interact({
				type: 'pointerdown',
				pointerId: 3,
				pointerType: 'mouse',
				button: 0,
				x: 300,
				y: 590
			}).cursor
		).toBe('ew-resize');
		controller.interact({
			type: 'pointermove',
			pointerId: 3,
			pointerType: 'mouse',
			x: 380,
			y: 590
		});
		expect(controller.getRenderState().viewport.candleStep).toBeGreaterThan(10);
		controller.interact({ type: 'pointerup', pointerId: 3, x: 380, y: 590 });
		const viewport = controller.getRenderState().viewport;
		expect(
			controller.interact({
				type: 'pointerdown',
				pointerId: 4,
				pointerType: 'mouse',
				button: 0,
				x: 950,
				y: 590
			}).cursor
		).toBe('default');
		controller.interact({
			type: 'pointermove',
			pointerId: 4,
			pointerType: 'mouse',
			x: 500,
			y: 200
		});
		controller.interact({ type: 'pointerup', pointerId: 4, x: 500, y: 200 });
		expect(
			controller.interact({
				type: 'pointerdown',
				pointerId: 5,
				pointerType: 'mouse',
				button: 2,
				x: 300,
				y: 200
			}).effects
		).toEqual([]);
		controller.interact({
			type: 'pointermove',
			pointerId: 5,
			pointerType: 'mouse',
			x: 350,
			y: 250
		});
		expect(controller.getRenderState().viewport).toEqual(viewport);
	});

	it.each(['rectangle', 'fibonacci_retracement'] as const)(
		'places a %s preview and commits once on pointer release with DOM-only effects',
		(type) => {
			const { controller, editing } = chart();
			editing.setActiveTool(type);
			controller.interact({
				type: 'pointerdown',
				pointerId: 1,
				pointerType: 'mouse',
				button: 0,
				x: 300,
				y: 200
			});
			controller.interact({
				type: 'pointermove',
				pointerId: 1,
				pointerType: 'mouse',
				x: 400,
				y: 300
			});
			expect(controller.getRenderState().draftDrawing).toMatchObject({ type });
			const result = controller.interact({ type: 'pointerup', pointerId: 1, x: 420, y: 320 });
			expect(result.effects).toEqual([{ type: 'release-pointer', pointerId: 1 }]);
			expect(get(editing).drawings).toHaveLength(1);
			expect(get(editing).drawings[0]).toMatchObject({
				type,
				points: [pointAt(controller, 300, 200), pointAt(controller, 420, 320)]
			});
			expect(controller.getRenderState().draftDrawing).toBeNull();
			expect(get(editing).activeTool).toBe('pointer');
			expect(
				controller.interact({ type: 'pointerup', pointerId: 1, x: 420, y: 320 }).effects
			).toEqual([{ type: 'release-pointer', pointerId: 1 }]);
			expect(get(editing).drawings).toHaveLength(1);
		}
	);

	it.each(['Escape', 'pointercancel', 'pinch', 'detach'] as const)(
		'cancels placement on %s and permits fresh placement and navigation without stale effects',
		(cancel) => {
			const { controller, editing } = chart();
			editing.setActiveTool('rectangle');
			controller.interact({
				type: 'pointerdown',
				pointerId: 1,
				pointerType: 'touch',
				button: 0,
				x: 300,
				y: 200
			});
			if (cancel === 'pinch')
				controller.interact({
					type: 'pointermove',
					pointerId: 1,
					pointerType: 'touch',
					x: 400,
					y: 200
				});
			if (cancel === 'Escape') controller.interact({ type: 'keydown', key: 'Escape' });
			else if (cancel === 'pinch')
				controller.interact({
					type: 'pointerdown',
					pointerId: 2,
					pointerType: 'touch',
					button: 0,
					x: 500,
					y: 200
				});
			else if (cancel === 'detach') controller.interact({ type: 'detach' });
			else controller.interact({ type: 'pointercancel', pointerId: 1, x: 400, y: 300 });
			expect(get(editing).drawings).toHaveLength(0);
			expect(controller.getRenderState().draftDrawing).toBeNull();
			if (cancel === 'pinch') {
				controller.interact({
					type: 'pointermove',
					pointerId: 2,
					pointerType: 'touch',
					x: 600,
					y: 200
				});
				expect(controller.getRenderState().viewport.candleStep).toBe(20);
			}
			for (const pointerId of [1, 2]) {
				controller.interact({ type: 'pointerup', pointerId, x: 400, y: 300 });
			}
			expect(get(editing).drawings).toHaveLength(0);
			controller.interact({
				type: 'pointerdown',
				pointerId: 3,
				pointerType: 'mouse',
				button: 0,
				x: 300,
				y: 200
			});
			controller.interact({ type: 'pointerup', pointerId: 3, x: 400, y: 300 });
			expect(get(editing).drawings).toHaveLength(1);
			editing.replace('KRAKEN:BTC/USD', []);
			const before = controller.getRenderState().viewport.rightIndex;
			controller.interact({
				type: 'pointerdown',
				pointerId: 4,
				pointerType: 'mouse',
				button: 0,
				x: 300,
				y: 200
			});
			controller.interact({
				type: 'pointermove',
				pointerId: 4,
				pointerType: 'mouse',
				x: 330,
				y: 200
			});
			expect(controller.getRenderState().viewport.rightIndex).toBeLessThan(before);
		}
	);

	it.each(['rectangle', 'fibonacci_retracement'] as const)(
		'keeps %s drafts out of the RSI Pane and discards an invalid release',
		(type) => {
			const { controller, editing } = chart();
			controller.applyIndicatorSettings({
				...DEFAULT_APPLIED_INDICATOR_SETTINGS,
				rsi: { enabled: true, length: 14 }
			});
			editing.setActiveTool(type);
			controller.interact({
				type: 'pointerdown',
				pointerId: 1,
				pointerType: 'mouse',
				button: 0,
				x: 300,
				y: 200
			});
			const preview = controller.getRenderState().draftDrawing;
			const y = controller.getRenderState().layout.plotHeight + 20;
			controller.interact({ type: 'pointermove', pointerId: 1, pointerType: 'mouse', x: 400, y });
			expect(controller.getRenderState().draftDrawing).toEqual(preview);
			expect(controller.interact({ type: 'pointerup', pointerId: 1, x: 400, y }).effects).toEqual([
				{ type: 'release-pointer', pointerId: 1 }
			]);
			expect(get(editing).drawings).toHaveLength(0);
			expect(controller.getRenderState().draftDrawing).toBeNull();
			expect(get(editing).activeTool).toBe(type);
		}
	);

	it('keeps the crosshair on release when creating a Rectangle', () => {
		const { controller, editing } = chart();
		editing.setActiveTool('rectangle');
		controller.interact({
			type: 'pointerdown',
			pointerId: 1,
			pointerType: 'mouse',
			button: 0,
			x: 300,
			y: 200
		});
		const release = controller.interact({ type: 'pointerup', pointerId: 1, x: 500, y: 300 });
		expect(get(editing).drawings).toHaveLength(1);
		expect(release.cursor).toBe('crosshair');
	});

	it('reads last-used styles directly from DrawingEditing into drafts and cancels them when the active tool changes', async () => {
		const { controller, editing } = chart();
		const seed: RectangleDrawing = {
			locked: false,
			id: 'seed',
			instrument: 'KRAKEN:BTC/USD',
			type: 'rectangle',
			points: [pointAt(controller, 200, 200), pointAt(controller, 250, 250)],
			style: { ...DEFAULT_RECTANGLE_STYLE },
			createdAt: 1,
			updatedAt: 1
		};
		editing.replace('KRAKEN:BTC/USD', [seed]);
		await editing.commitStyle('seed', { ...DEFAULT_RECTANGLE_STYLE, borderColor: '#abcdef' });
		editing.setActiveTool('rectangle');
		controller.interact({
			type: 'pointerdown',
			pointerId: 1,
			pointerType: 'mouse',
			button: 0,
			x: 300,
			y: 200
		});
		expect(controller.getRenderState().draftDrawing?.style).toMatchObject({
			borderColor: '#abcdef'
		});
		await editing.commitStyle('seed', { ...DEFAULT_RECTANGLE_STYLE, borderColor: '#123456' });
		expect(controller.getRenderState().draftDrawing?.style).toMatchObject({
			borderColor: '#abcdef'
		});
		editing.setActiveTool('fibonacci_retracement');
		expect(controller.getRenderState().draftDrawing).toBeNull();
		expect(
			controller.interact({ type: 'pointerup', pointerId: 1, x: 400, y: 300 }).effects
		).toEqual([{ type: 'release-pointer', pointerId: 1 }]);
	});

	it('applies default Ray and Fibonacci style updates from DrawingEditing immediately to newly created Drawings', async () => {
		const { controller, editing } = chart();
		const seedRay: Drawing = {
			locked: false,
			id: 'seed-ray',
			instrument: 'KRAKEN:BTC/USD',
			type: 'ray',
			points: [pointAt(controller, 200, 200), pointAt(controller, 260, 220)],
			style: { ...DEFAULT_RAY_STYLE },
			createdAt: 1,
			updatedAt: 1
		};
		const seedFib: Drawing = {
			locked: false,
			id: 'seed-fib',
			instrument: 'KRAKEN:BTC/USD',
			type: 'fibonacci_retracement',
			points: [pointAt(controller, 200, 200), pointAt(controller, 260, 260)],
			style: structuredClone(DEFAULT_FIBONACCI_RETRACEMENT_STYLE),
			createdAt: 1,
			updatedAt: 1
		};
		editing.replace('KRAKEN:BTC/USD', [seedRay, seedFib]);
		await editing.commitStyle('seed-ray', {
			...DEFAULT_RAY_STYLE,
			color: '#00ff88',
			lineStyle: 'dotted'
		});
		await editing.commitStyle('seed-fib', {
			...structuredClone(DEFAULT_FIBONACCI_RETRACEMENT_STYLE),
			extendRight: true,
			reverse: true
		});

		editing.setActiveTool('ray');
		controller.interact({
			type: 'pointerdown',
			pointerId: 1,
			pointerType: 'mouse',
			button: 0,
			x: 300,
			y: 200
		});
		controller.interact({
			type: 'pointerup',
			pointerId: 1,
			x: 420,
			y: 260
		});
		expect(get(editing).drawings.at(-1)).toMatchObject({
			type: 'ray',
			style: { color: '#00ff88', lineStyle: 'dotted' }
		});

		editing.setActiveTool('fibonacci_retracement');
		controller.interact({
			type: 'pointerdown',
			pointerId: 2,
			pointerType: 'mouse',
			button: 0,
			x: 300,
			y: 200
		});
		controller.interact({
			type: 'pointerup',
			pointerId: 2,
			x: 420,
			y: 280
		});
		expect(get(editing).drawings.at(-1)).toMatchObject({
			type: 'fibonacci_retracement',
			style: { extendRight: true, reverse: true }
		});
	});

	it('reverts a Drawing move before pinch and keeps selection/settings/delete working with DOM-only effects', () => {
		const { controller, editing } = chart();
		const drawing: RectangleDrawing = {
			locked: false,
			id: 'rectangle',
			instrument: 'KRAKEN:BTC/USD',
			type: 'rectangle',
			points: [pointAt(controller, 300, 200), pointAt(controller, 500, 300)],
			style: { ...DEFAULT_RECTANGLE_STYLE },
			createdAt: 1,
			updatedAt: 1
		};
		editing.replace('KRAKEN:BTC/USD', [drawing]);
		const geometry = controller.getDrawingGeometry(drawing.id)!;
		const x = geometry.left;
		const y = geometry.top + geometry.height / 2;
		expect(
			controller.interact({ type: 'pointermove', pointerId: 1, pointerType: 'mouse', x, y }).cursor
		).toBe('move');
		const down = controller.interact({
			type: 'pointerdown',
			pointerId: 1,
			pointerType: 'touch',
			button: 0,
			x,
			y
		});
		expect(down.effects).toEqual([{ type: 'capture-pointer', pointerId: 1 }]);
		expect(get(editing).selectedDrawingId).toBe(drawing.id);
		controller.interact({
			type: 'pointermove',
			pointerId: 1,
			pointerType: 'touch',
			x: x + 40,
			y: y + 20
		});
		expect(controller.getRenderState().drawings[0].points).not.toEqual(drawing.points);
		controller.interact({
			type: 'pointerdown',
			pointerId: 2,
			pointerType: 'touch',
			button: 0,
			x: 600,
			y: 200
		});
		expect(controller.getRenderState().drawings[0].points).toEqual(drawing.points);
		controller.interact({ type: 'pointercancel', pointerId: 1, x, y });
		controller.interact({ type: 'pointercancel', pointerId: 2, x: 600, y: 200 });
		expect(controller.interact({ type: 'dblclick', x: 400, y: 250 }).effects).toEqual([
			{ type: 'open-settings', drawingId: drawing.id }
		]);
		expect(controller.interact({ type: 'keydown', key: 'Delete' }).effects).toEqual([
			{ type: 'prevent-default' }
		]);
		expect(get(editing).drawings).toEqual([]);
		expect(get(editing).selectedDrawingId).toBeNull();
	});
	it('deletes a selected Drawing once and discards an active preview before release', () => {
		const { controller, editing } = chart();
		const drawing: RectangleDrawing = {
			locked: false,
			id: 'delete-me',
			instrument: 'KRAKEN:BTC/USD',
			type: 'rectangle',
			points: [pointAt(controller, 300, 200), pointAt(controller, 500, 300)],
			style: { ...DEFAULT_RECTANGLE_STYLE },
			createdAt: 1,
			updatedAt: 1
		};
		editing.replace('KRAKEN:BTC/USD', [drawing]);
		controller.interact({
			type: 'pointerdown',
			pointerId: 1,
			pointerType: 'mouse',
			button: 0,
			x: 300,
			y: 250
		});
		controller.interact({
			type: 'pointermove',
			pointerId: 1,
			pointerType: 'mouse',
			x: 340,
			y: 270
		});
		expect(controller.interact({ type: 'keydown', key: 'Delete' }).effects).toEqual([
			{ type: 'prevent-default' }
		]);
		expect(get(editing).selectedDrawingId).toBeNull();
		expect(controller.getRenderState().drawings).toEqual([]);
		expect(controller.interact({ type: 'keydown', key: 'Backspace' }).effects).toEqual([]);
		expect(
			controller.interact({ type: 'pointerup', pointerId: 1, x: 340, y: 270 }).effects
		).toEqual([{ type: 'release-pointer', pointerId: 1 }]);
	});

	it('discards pending edits before subscribers observe deselection and batches dirty notifications', () => {
		const update = vi.fn(() => Promise.resolve(undefined));
		const del = vi.fn(() => Promise.resolve());
		const editing = testDrawingEditing({
			instrument: 'KRAKEN:BTC/USD',
			persistence: { update, delete: del }
		});
		const controller = new ChartController(editing);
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
		const drawing: RectangleDrawing = {
			locked: false,
			id: 'pending-delete',
			instrument: 'KRAKEN:BTC/USD',
			type: 'rectangle',
			points: [pointAt(controller, 300, 200), pointAt(controller, 500, 300)],
			style: { ...DEFAULT_RECTANGLE_STYLE },
			createdAt: 1,
			updatedAt: 1
		};
		editing.replace('KRAKEN:BTC/USD', [drawing]);
		editing.select(drawing.id);
		editing.previewStyle(drawing.id, { ...DEFAULT_RECTANGLE_STYLE, borderColor: '#ff00ff' }, true);

		const observations: string[] = [];
		editing.subscribe((state) => {
			if (state.selectedDrawingId === null && state.drawings.length === 0) {
				observations.push('deleted-and-deselected');
			}
		});
		let dirtyNotifications = 0;
		controller.subscribe(() => {
			dirtyNotifications++;
		});
		const result = controller.interact({ type: 'keydown', key: 'Delete' });
		expect(result.effects).toEqual([{ type: 'prevent-default' }]);
		expect(observations).toEqual(['deleted-and-deselected']);
		expect(del).toHaveBeenCalledWith(drawing.id);
		expect(update).not.toHaveBeenCalled();
		expect(dirtyNotifications).toBe(1);
	});
	it('keeps RSI Pane navigation active when Escape only deselects a Drawing', () => {
		const { controller, editing } = chart();
		controller.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			rsi: { enabled: true, length: 14 }
		});
		editing.replace('KRAKEN:BTC/USD', [
			{
				locked: false,
				id: 'rectangle',
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [pointAt(controller, 300, 200), pointAt(controller, 500, 300)],
				style: { ...DEFAULT_RECTANGLE_STYLE },
				createdAt: 1,
				updatedAt: 1
			}
		]);
		editing.select('rectangle');
		const y = controller.getRenderState().layout.plotHeight + 20;
		controller.interact({
			type: 'pointerdown',
			pointerId: 1,
			pointerType: 'mouse',
			button: 0,
			x: 300,
			y
		});
		controller.interact({ type: 'keydown', key: 'Escape' });
		expect(get(editing).selectedDrawingId).toBeNull();
		controller.interact({ type: 'pointermove', pointerId: 1, pointerType: 'mouse', x: 350, y });
		expect(controller.getRenderState().viewport.rightIndex).toBe(202);
	});
});

function drawingChart(type: Drawing['type']) {
	const updates: Array<{ id: string; points: Drawing['points'] }> = [];
	const editing = testDrawingEditing({
		instrument: 'KRAKEN:BTC/USD',
		onUpdate: (id, patch) => {
			if (patch.points) updates.push({ id, points: patch.points });
		}
	});
	const controller = new ChartController(editing);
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
	const drawing = {
		locked: false,
		id: 'temporary',
		instrument: 'KRAKEN:BTC/USD',
		type,
		points: [pointAt(controller, 300, 200), pointAt(controller, 500, 300)],
		style:
			type === 'rectangle'
				? { ...DEFAULT_RECTANGLE_STYLE }
				: structuredClone(DEFAULT_FIBONACCI_RETRACEMENT_STYLE),
		createdAt: 1,
		updatedAt: 1
	} as Drawing;
	editing.replace('KRAKEN:BTC/USD', [drawing]);
	editing.select(drawing.id);
	return { controller, editing, drawing, updates };
}
function manipulate(controller: ChartController, kind: 'move' | 'resize') {
	const x = kind === 'move' ? 400 : 300;
	const y = kind === 'move' ? 250 : 200;
	const down = controller.interact({
		type: 'pointerdown',
		pointerId: 1,
		pointerType: 'touch',
		button: 0,
		x,
		y
	});
	controller.interact({
		type: 'pointermove',
		pointerId: 1,
		pointerType: 'touch',
		x: x + 40,
		y: y + 20
	});
	return down;
}

describe.each(['rectangle', 'fibonacci_retracement'] as const)(
	'%s manipulation commands',
	(type) => {
		it.each(['move', 'resize'] as const)(
			'restores a cancelled %s and immediately resolves its idle cursor',
			(kind) => {
				const { controller, editing, drawing, updates } = drawingChart(type);
				const down = manipulate(controller, kind);
				expect(down.cursor).toBe(
					kind === 'move' ? 'grabbing' : type === 'rectangle' ? 'nwse-resize' : 'move'
				);
				expect(controller.getRenderState().drawings[0].points).not.toEqual(drawing.points);
				const cancelled = controller.interact({ type: 'keydown', key: 'Escape' });
				expect(cancelled.cursor).toBe('move');
				expect(controller.getRenderState().drawings[0].points).toEqual(drawing.points);
				expect(get(editing).selectedDrawingId).toBe(drawing.id);
				expect(
					controller.interact({ type: 'pointerup', pointerId: 1, x: 440, y: 270 }).effects
				).toEqual([{ type: 'release-pointer', pointerId: 1 }]);
				expect(updates).toEqual([]);
			}
		);
		it.each(['move', 'resize'] as const)(
			'preserves %s previews across background updates and transfers identity for one commit',
			(kind) => {
				const { controller, editing, drawing, updates } = drawingChart(type);
				manipulate(controller, kind);
				const preview = controller.getRenderState().drawings[0].points;
				editing.replace('KRAKEN:BTC/USD', [{ ...drawing, updatedAt: 2 }]);
				expect(controller.getRenderState().drawings[0].points).toEqual(preview);
				editing.replace('KRAKEN:BTC/USD', [{ ...drawing, id: 'saved', updatedAt: 3 }], {
					temporaryId: drawing.id,
					savedId: 'saved'
				});
				expect(get(editing).selectedDrawingId).toBe('saved');
				expect(controller.getRenderState().drawings[0].points).toEqual(preview);
				controller.interact({
					type: 'pointermove',
					pointerId: 1,
					pointerType: 'touch',
					x: kind === 'move' ? 460 : 360,
					y: kind === 'move' ? 280 : 230
				});
				const committed = controller.getRenderState().drawings[0].points;
				expect(committed).not.toEqual(preview);
				expect(
					controller.interact({ type: 'pointerup', pointerId: 1, x: 460, y: 280 }).effects
				).toEqual([{ type: 'release-pointer', pointerId: 1 }]);
				expect(updates).toEqual([{ id: 'saved', points: committed }]);
				expect(
					controller.interact({ type: 'pointerup', pointerId: 1, x: 460, y: 280 }).effects
				).toEqual([{ type: 'release-pointer', pointerId: 1 }]);
				expect(updates).toHaveLength(1);
			}
		);
		it.each(['move', 'resize'] as const)(
			'discards a removed Drawing during %s without stale cursor or commit',
			(kind) => {
				const { controller, editing, updates } = drawingChart(type);
				manipulate(controller, kind);
				editing.replace('KRAKEN:BTC/USD', []);
				expect(get(editing).selectedDrawingId).toBeNull();
				const viewport = controller.getRenderState().viewport;
				expect(
					controller.interact({
						type: 'pointermove',
						pointerId: 1,
						pointerType: 'mouse',
						x: 400,
						y: 250
					}).cursor
				).toBe('crosshair');
				expect(controller.getRenderState().viewport).toEqual(viewport);
				expect(
					controller.interact({ type: 'pointerup', pointerId: 1, x: 400, y: 250 }).effects
				).toEqual([{ type: 'release-pointer', pointerId: 1 }]);
				expect(updates).toEqual([]);
			}
		);
		it.each(['pointercancel', 'pinch', 'detach'] as const)(
			'reverts anchors on %s and permits navigation without persisting',
			(cancel) => {
				const { controller, drawing, updates } = drawingChart(type);
				manipulate(controller, 'resize');
				if (cancel === 'pinch')
					controller.interact({
						type: 'pointerdown',
						pointerId: 2,
						pointerType: 'touch',
						button: 0,
						x: 600,
						y: 200
					});
				else if (cancel === 'detach') controller.interact({ type: 'detach' });
				else controller.interact({ type: 'pointercancel', pointerId: 1, x: 340, y: 220 });
				expect(controller.getRenderState().drawings[0].points).toEqual(drawing.points);
				if (cancel === 'pinch') {
					const before = controller.getRenderState().viewport.candleStep;
					controller.interact({
						type: 'pointermove',
						pointerId: 2,
						pointerType: 'touch',
						x: 700,
						y: 200
					});
					expect(controller.getRenderState().viewport.candleStep).toBeGreaterThan(before);
				}
				for (const pointerId of [1, 2])
					controller.interact({ type: 'pointerup', pointerId, x: 500, y: 200 });
				expect(updates).toEqual([]);
			}
		);
	}
);

describe('Magnet Mode Drawing placement', () => {
	it.each(['high', 'low', 'open', 'close'] as const)(
		'previews and captures the exact Candle %s',
		(field) => {
			const { controller, editing } = chart();
			controller.setMagnetMode({ enabled: true, strength: 'weak' });
			editing.setActiveTool('ray');
			const candle = controller.getRenderState().candles[190];
			const x = slotX(controller, 190);
			const y = scaleY(controller, candle[field]) + 3;
			controller.interact({ type: 'pointermove', pointerId: 1, pointerType: 'mouse', x, y });
			expect(controller.getRenderState().magnetTarget).toMatchObject({
				price: candle[field],
				time: candle.openTime
			});
			expect(controller.getRenderState().crosshair?.price).toBe(candle[field]);
			controller.interact({
				type: 'pointerdown',
				pointerId: 1,
				pointerType: 'mouse',
				button: 0,
				x,
				y
			});
			controller.interact({
				type: 'pointerup',
				pointerId: 1,
				x: slotX(controller, 191),
				y
			});
			expect(get(editing).drawings).toHaveLength(1);
			expect(get(editing).drawings[0]).toMatchObject({
				points: [{ time: candle.openTime, price: candle[field] }, expect.anything()]
			});
			expect(controller.getRenderState().magnetTarget).toBeNull();
		}
	);
});

function magnetHover(controller: ChartController, x: number, y: number) {
	controller.interact({ type: 'pointermove', pointerId: 1, pointerType: 'mouse', x, y });
}
function magnetPress(controller: ChartController, x: number, y: number) {
	controller.interact({ type: 'pointerdown', pointerId: 1, pointerType: 'mouse', button: 0, x, y });
}
function magnetChart(strength: 'weak' | 'strong' = 'strong') {
	const { controller, editing } = chart();
	editing.setActiveTool('ray');
	controller.setMagnetMode({ enabled: true, strength });
	return { controller, editing };
}

describe('Magnet Mode target eligibility', () => {
	it.each([10, 10.01])('uses the inclusive Weak boundary at %s screen pixels', (distance) => {
		const { controller } = magnetChart('weak');
		const x = slotX(controller, 190),
			y = scaleY(controller, 300) - distance;
		magnetHover(controller, x, y);
		expect(controller.getRenderState().magnetTarget?.price ?? null).toBe(
			distance === 10 ? 300 : null
		);
		magnetPress(controller, x, y);
		expect(controller.getRenderState().draftDrawing?.points[0].price).toBe(
			distance === 10 ? 300 : priceAtY(controller, y)
		);
	});

	it.each(['linear', 'log'] as const)(
		'ranks targets in %s screen space rather than price distance',
		(mode) => {
			const editing = testDrawingEditing({ instrument: 'KRAKEN:BTC/USD' });
			const controller = new ChartController(editing);
			controller.resize(1000, 600);
			controller.setCandles([
				{
					openTime: 1704067200,
					open: 100,
					low: 100,
					high: 400,
					close: 400,
					volume: 1,
					isClosed: true
				}
			]);
			controller.setPriceScaleMode(mode);
			editing.setActiveTool('ray');
			controller.setMagnetMode({ enabled: true, strength: 'strong' });
			magnetHover(controller, slotX(controller, 0), scaleY(controller, 220));
			expect(controller.getRenderState().magnetTarget?.price).toBe(mode === 'linear' ? 100 : 400);
		}
	);

	it.each([
		{
			candle: { high: 400, low: 100, open: 100, close: 400 },
			first: 400,
			second: 100,
			expected: 400
		},
		{
			candle: { high: 400, low: 100, open: 200, close: 400 },
			first: 100,
			second: 200,
			expected: 100
		},
		{
			candle: { high: 400, low: 100, open: 200, close: 300 },
			first: 200,
			second: 300,
			expected: 200
		}
	])(
		'breaks equal screen distances in high, low, open, close order ($expected)',
		({ candle, first, second, expected }) => {
			const editing = testDrawingEditing({ instrument: 'KRAKEN:BTC/USD' });
			const controller = new ChartController(editing);
			controller.resize(1000, 600);
			controller.setCandles([{ ...candle, openTime: 1704067200, volume: 1, isClosed: true }]);
			editing.setActiveTool('ray');
			controller.setMagnetMode({ enabled: true, strength: 'strong' });
			magnetHover(
				controller,
				slotX(controller, 0),
				(scaleY(controller, first) + scaleY(controller, second)) / 2
			);
			expect(controller.getRenderState().magnetTarget?.price).toBe(expected);
		}
	);

	it('considers only the rounded slot even when a neighboring wick is closer', () => {
		const { controller } = magnetChart();
		magnetHover(controller, slotX(controller, 190.49), scaleY(controller, 301));
		expect(controller.getRenderState().magnetTarget).toMatchObject({
			price: 300,
			time: 1704067200 + 190 * 86400
		});
		magnetHover(controller, slotX(controller, 191), scaleY(controller, 301));
		expect(controller.getRenderState().magnetTarget?.price).toBe(301);
	});

	it('keeps projected future slots free instead of borrowing the Forming Candle', () => {
		const { controller } = magnetChart();
		const x = slotX(controller, 201),
			y = scaleY(controller, 309) - 25;
		magnetHover(controller, x, y);
		expect(controller.getRenderState().magnetTarget).toBeNull();
		magnetPress(controller, x, y);
		expect(controller.getRenderState().draftDrawing?.points[0]).toEqual(pointAt(controller, x, y));
	});

	it('snaps to zero and negative OHLC values on a linear Price Scale', () => {
		const editing = testDrawingEditing({ instrument: 'NASDAQ:AAPL - NASDAQ:NVDA' });
		const controller = new ChartController(editing);
		controller.resize(1000, 600);
		controller.setCandles([
			{
				openTime: 1704067200,
				open: -20,
				high: 0,
				low: -50,
				close: -10,
				volume: 0,
				isClosed: true
			}
		]);
		editing.setActiveTool('ray');
		controller.setMagnetMode({ enabled: true, strength: 'strong' });

		const x = slotX(controller, 0);
		magnetHover(controller, x, scaleY(controller, -48));
		expect(controller.getRenderState().magnetTarget?.price).toBe(-50);

		magnetHover(controller, x, scaleY(controller, -1));
		expect(controller.getRenderState().magnetTarget?.price).toBe(0);

		magnetPress(controller, x, scaleY(controller, -18));
		expect(controller.getRenderState().draftDrawing?.points[0]).toEqual({
			time: 1704067200,
			price: -20
		});
	});

	it('filters clipped OHLC targets and falls back to free placement when all are clipped', () => {
		const { controller, editing } = magnetChart();
		controller.setAutoFit(false);
		editing.setActiveTool('pointer');
		const dy1 = -10 - scaleY(controller, 300);
		controller.interact({
			type: 'pointerdown',
			pointerId: 1,
			pointerType: 'mouse',
			button: 0,
			x: 300,
			y: 200
		});
		controller.interact({
			type: 'pointermove',
			pointerId: 1,
			pointerType: 'mouse',
			x: 300,
			y: 200 + dy1
		});
		controller.interact({ type: 'pointerup', pointerId: 1, x: 300, y: 200 + dy1 });
		editing.setActiveTool('ray');
		const x = slotX(controller, 190);
		magnetHover(controller, x, 1);
		expect(controller.getRenderState().magnetTarget?.price).toBe(295);
		editing.setActiveTool('pointer');
		controller.interact({
			type: 'pointerdown',
			pointerId: 1,
			pointerType: 'mouse',
			button: 0,
			x: 300,
			y: 200
		});
		controller.interact({
			type: 'pointermove',
			pointerId: 1,
			pointerType: 'mouse',
			x: 300,
			y: 10200
		});
		controller.interact({ type: 'pointerup', pointerId: 1, x: 300, y: 10200 });
		editing.setActiveTool('ray');
		magnetHover(controller, x, 100);
		expect(controller.getRenderState().magnetTarget).toBeNull();
		magnetPress(controller, x, 100);
		expect(controller.getRenderState().draftDrawing?.points[0]).toEqual(
			pointAt(controller, x, 100)
		);
	});

	it('refreshes only the uncommitted anchor with a Forming Candle and preserves captured anchors across Timeframes', () => {
		const { controller, editing } = magnetChart();
		const candles = [...controller.getRenderState().candles];
		magnetPress(controller, slotX(controller, 198), scaleY(controller, 308) - 2);
		magnetHover(controller, slotX(controller, 199), scaleY(controller, 309) - 2);
		const captured = { time: candles[198].openTime, price: 308 };
		candles[198] = { ...candles[198], high: 312 };
		candles[199] = { ...candles[199], high: 311 };
		controller.updateCandlesLive(candles);
		expect(controller.getRenderState().magnetTarget?.price).toBe(311);
		expect(controller.getRenderState().crosshair?.price).toBe(311);
		expect(controller.getRenderState().draftDrawing?.points).toEqual([
			captured,
			{ time: candles[199].openTime, price: 311 }
		]);
		controller.interact({
			type: 'pointerup',
			pointerId: 1,
			x: slotX(controller, 199),
			y: scaleY(controller, 311) - 2
		});
		expect(get(editing).drawings).toHaveLength(1);
		controller.switchCandlesForTimeframe(
			candles.filter((_, i) => i % 4 === 0),
			'1W'
		);
		expect(controller.getRenderState().drawings[0].points).toEqual([
			captured,
			{ time: candles[199].openTime, price: 311 }
		]);
	});

	it.each(['rectangle', 'ray', 'fibonacci_retracement'] as const)(
		'snaps both %s anchors and uses the release target',
		(tool) => {
			const { controller, editing } = magnetChart();
			editing.setActiveTool(tool);
			magnetPress(controller, slotX(controller, 190), scaleY(controller, 280) + 2);
			magnetHover(controller, slotX(controller, 191), scaleY(controller, 301) + 2);
			controller.interact({
				type: 'pointerup',
				pointerId: 1,
				x: slotX(controller, 192),
				y: scaleY(controller, 297) + 2
			});
			expect(get(editing).drawings).toHaveLength(1);
			expect(get(editing).drawings[0]).toMatchObject({
				points: [
					{ time: 1704067200 + 190 * 86400, price: 280 },
					{ time: 1704067200 + 192 * 86400, price: 297 }
				]
			});
		}
	);

	it('discards a Ray whose two snapped anchors coincide', () => {
		const { controller, editing } = magnetChart();
		const x = slotX(controller, 190),
			y = scaleY(controller, 300);
		magnetPress(controller, x, y - 10);
		controller.interact({ type: 'pointerup', pointerId: 1, x, y: y + 5 });
		expect(get(editing).drawings).toHaveLength(0);
		expect(controller.getRenderState().magnetTarget).toBeNull();
	});
});

function editableMagnetDrawing(type: Drawing['type']) {
	const updates: Array<{ id: string; points: Drawing['points'] }> = [];
	const editing = testDrawingEditing({
		instrument: 'KRAKEN:BTC/USD',
		onUpdate: (id, patch) => {
			if (patch.points) updates.push({ id, points: patch.points });
		}
	});
	const controller = new ChartController(editing);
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
	const drawing = {
		locked: false,
		id: 'adjusted',
		instrument: 'KRAKEN:BTC/USD',
		type,
		points: [
			{ time: 1704067200 + 185 * 86400, price: 300 },
			{ time: 1704067200 + 195 * 86400, price: 280 }
		],
		style:
			type === 'ray'
				? DEFAULT_RAY_STYLE
				: type === 'rectangle'
					? DEFAULT_RECTANGLE_STYLE
					: structuredClone(DEFAULT_FIBONACCI_RETRACEMENT_STYLE),
		createdAt: 1,
		updatedAt: 1
	} as Drawing;
	editing.replace('KRAKEN:BTC/USD', [drawing]);
	editing.select(drawing.id);
	controller.setMagnetMode({ enabled: true, strength: 'strong' });
	return { controller, editing, drawing, updates };
}

describe('Magnet Mode Drawing adjustments', () => {
	it.each(['ray', 'fibonacci_retracement'] as const)(
		'adjusts either %s anchor to the target, preserving the other anchor',
		(type) => {
			for (const anchor of [0, 1]) {
				const { controller, drawing, updates } = editableMagnetDrawing(type);
				magnetPress(
					controller,
					slotX(controller, anchor === 0 ? 185 : 195),
					scaleY(controller, drawing.points[anchor].price)
				);
				magnetHover(controller, slotX(controller, 192), scaleY(controller, 297) + 3);
				expect(controller.getRenderState().magnetTarget?.price).toBe(297);
				const expected = [...drawing.points];
				expected[anchor] = { time: 1704067200 + 192 * 86400, price: 297 };
				expect(controller.getRenderState().drawings[0].points).toEqual(expected);
				controller.interact({
					type: 'pointerup',
					pointerId: 1,
					x: slotX(controller, 192),
					y: scaleY(controller, 297) + 3
				});
				expect(updates).toEqual([{ id: 'adjusted', points: expected }]);
				expect(controller.getRenderState().magnetTarget).toBeNull();
			}
		}
	);

	it.each(['nw', 'ne', 'se', 'sw', 'n', 's', 'e', 'w'] as const)(
		'respects the %s Rectangle handle axes',
		(handle) => {
			const { controller } = editableMagnetDrawing('rectangle');
			const x = slotX(controller, handle.includes('w') ? 185 : handle.includes('e') ? 195 : 190);
			const y = scaleY(controller, handle.includes('n') ? 300 : handle.includes('s') ? 280 : 290);
			magnetPress(controller, x, y);
			magnetHover(controller, slotX(controller, 192), scaleY(controller, 297) + 3);
			const priceChanging = handle !== 'e' && handle !== 'w';
			expect(controller.getRenderState().magnetTarget?.price ?? null).toBe(
				priceChanging ? 297 : null
			);
			expect(controller.getRenderState().drawings[0].points).toEqual([
				{
					time: 1704067200 + (handle.includes('w') ? 192 : 185) * 86400,
					price: handle.includes('n') ? 297 : 300
				},
				{
					time: 1704067200 + (handle.includes('e') ? 192 : 195) * 86400,
					price: handle.includes('s') ? 297 : 280
				}
			]);
		}
	);

	it.each(['rectangle', 'ray', 'fibonacci_retracement'] as const)(
		'keeps whole-%s moves and typed coordinates free',
		(type) => {
			const results = [false, true].map((enabled) => {
				const { controller, editing } = editableMagnetDrawing(type);
				controller.setMagnetMode({ enabled, strength: 'strong' });
				magnetHover(controller, slotX(controller, 180), scaleY(controller, 295) + 2);
				expect(controller.getRenderState().magnetTarget).toBeNull();
				magnetPress(controller, slotX(controller, 190), scaleY(controller, 290));
				magnetHover(controller, slotX(controller, 192), scaleY(controller, 293.25));
				expect(controller.getRenderState().magnetTarget).toBeNull();
				const moved = controller.getRenderState().drawings[0].points;
				controller.interact({
					type: 'pointerup',
					pointerId: 1,
					x: slotX(controller, 192),
					y: scaleY(controller, 293.25)
				});
				const typed = [
					{ time: 1704067200, price: 291.2345 },
					{ time: 1704153600, price: 292.3456 }
				] as Drawing['points'];
				void editing.commitPoints('adjusted', typed);
				expect(controller.getRenderState().drawings[0].points).toEqual(typed);
				return moved;
			});
			expect(results[1]).toEqual(results[0]);
		}
	);

	it('restores a Ray when snapping a handle onto its other anchor', async () => {
		const { controller, editing, drawing, updates } = editableMagnetDrawing('ray');
		const points: Drawing['points'] = [
			drawing.points[0],
			{ time: 1704067200 + 190 * 86400, price: 280 }
		];
		await editing.commitPoints(drawing.id, points);
		updates.length = 0;
		magnetPress(controller, slotX(controller, 185), scaleY(controller, 300));
		magnetHover(controller, slotX(controller, 190), scaleY(controller, 280) + 3);
		controller.interact({
			type: 'pointerup',
			pointerId: 1,
			x: slotX(controller, 190),
			y: scaleY(controller, 280) + 3
		});
		expect(updates).toEqual([]);
		expect(controller.getRenderState().drawings[0].points).toEqual(points);
	});
});

describe('Magnet Mode Ray collision handling', () => {
	it('preserves the snapped OHLC when the raw pointer overlaps a free-priced opposite anchor', async () => {
		const { controller, editing, drawing, updates } = editableMagnetDrawing('ray');
		const points: Drawing['points'] = [
			drawing.points[0],
			{ time: 1704067200 + 190 * 86400, price: 292 }
		];
		await editing.commitPoints(drawing.id, points);
		updates.length = 0;
		magnetPress(controller, slotX(controller, 185), scaleY(controller, 300));
		magnetHover(controller, slotX(controller, 190), scaleY(controller, 292));
		expect(controller.getRenderState().magnetTarget?.price).toBe(290);
		expect(controller.getRenderState().drawings[0].points[0]).toEqual({
			time: points[1].time,
			price: 290
		});
		controller.interact({
			type: 'pointerup',
			pointerId: 1,
			x: slotX(controller, 190),
			y: scaleY(controller, 292)
		});
		expect(updates).toEqual([
			{ id: 'adjusted', points: [{ time: points[1].time, price: 290 }, points[1]] }
		]);
	});
});

it.each([false, true])(
	'selects locked Drawings on click and pans on drag (global: %s)',
	(global) => {
		const { controller, editing } = chart();
		const drawing: RectangleDrawing = {
			id: 'locked',
			instrument: 'KRAKEN:BTC/USD',
			type: 'rectangle',
			locked: !global,
			points: [pointAt(controller, 300, 200), pointAt(controller, 500, 300)],
			style: { ...DEFAULT_RECTANGLE_STYLE },
			createdAt: 1,
			updatedAt: 1
		};
		editing.replace('KRAKEN:BTC/USD', [drawing]);
		editing.setLockAllDrawings(global);
		const geometry = controller.getDrawingGeometry(drawing.id)!;
		const x = geometry.left,
			y = geometry.top;
		const down = () =>
			controller.interact({
				type: 'pointerdown',
				pointerId: 1,
				pointerType: 'mouse',
				button: 0,
				x,
				y
			});
		const up = () => controller.interact({ type: 'pointerup', pointerId: 1, x, y });
		down();
		expect(get(editing).selectedDrawingId).toBeNull();
		up();
		expect(get(editing).selectedDrawingId).toBe(drawing.id);
		expect(
			controller.interact({ type: 'pointermove', pointerId: 1, pointerType: 'mouse', x, y }).cursor
		).toBe('crosshair');
		for (const key of ['Delete', 'Backspace']) {
			controller.interact({ type: 'keydown', key });
			expect(get(editing).drawings).toHaveLength(1);
			expect(controller.getRenderState().selectedDrawingId).toBe(drawing.id);
		}
		const before = controller.getRenderState().viewport;
		down();
		controller.interact({
			type: 'pointermove',
			pointerId: 1,
			pointerType: 'mouse',
			x: x + 40,
			y: y + 10
		});
		up();
		expect(controller.getRenderState().viewport).not.toEqual(before);
		expect(controller.getRenderState().drawings[0].points).toEqual(drawing.points);
		expect(controller.getRenderState().selectedDrawingId).toBe(drawing.id);
	}
);
