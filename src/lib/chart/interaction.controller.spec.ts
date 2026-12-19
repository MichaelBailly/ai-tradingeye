import { describe, expect, it } from 'vitest';
import { ChartController } from '#lib/chart/controller.ts';
import { indexToTimestamp } from '#lib/chart/drawings.ts';

import { DEFAULT_APPLIED_INDICATOR_SETTINGS } from '#lib/indicators/appliedSettings.ts';
import {
	DEFAULT_RECTANGLE_STYLE,
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	type Drawing,
	type RectangleDrawing
} from '#lib/types/drawings.ts';
import type { Candle } from '#lib/types/market.ts';

function pointAt(controller: ChartController, x: number, y: number) {
	const { candles, timeframe } = controller.getRenderState();
	return {
		time: indexToTimestamp(Math.round(controller.xToIndex(x)), candles, timeframe)!,
		price: controller.yToPrice(y)
	};
}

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
	it('keeps RSI Pane drags horizontal, scales each gutter, and ignores corner and secondary mouse drags', () => {
		const controller = chart();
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
		'places a %s preview and commits once on pointer release',
		(type) => {
			const controller = chart();
			controller.setActiveTool(type);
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
			expect(result.effects).toEqual([
				{ type: 'release-pointer', pointerId: 1 },
				{ type: 'active-tool', tool: 'pointer' },
				{
					type: 'create-drawing',
					draft: expect.objectContaining({
						type,
						points: [pointAt(controller, 300, 200), pointAt(controller, 420, 320)]
					})
				}
			]);
			expect(controller.getRenderState().draftDrawing).toBeNull();
			expect(controller.getActiveTool()).toBe('pointer');
			expect(
				controller.interact({ type: 'pointerup', pointerId: 1, x: 420, y: 320 }).effects
			).toEqual([{ type: 'release-pointer', pointerId: 1 }]);
		}
	);

	it.each(['Escape', 'pointercancel', 'pinch', 'detach'] as const)(
		'cancels placement on %s and permits fresh placement and navigation without stale effects',
		(cancel) => {
			const controller = chart();
			controller.setActiveTool('rectangle');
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
			const cancelled =
				cancel === 'Escape'
					? controller.interact({ type: 'keydown', key: 'Escape' })
					: cancel === 'pinch'
						? controller.interact({
								type: 'pointerdown',
								pointerId: 2,
								pointerType: 'touch',
								button: 0,
								x: 500,
								y: 200
							})
						: cancel === 'detach'
							? controller.interact({ type: 'detach' })
							: controller.interact({ type: 'pointercancel', pointerId: 1, x: 400, y: 300 });
			expect(cancelled.effects.some((effect) => effect.type === 'create-drawing')).toBe(false);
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
				expect(
					controller
						.interact({ type: 'pointerup', pointerId, x: 400, y: 300 })
						.effects.some((effect) => effect.type === 'create-drawing')
				).toBe(false);
			}
			controller.interact({
				type: 'pointerdown',
				pointerId: 3,
				pointerType: 'mouse',
				button: 0,
				x: 300,
				y: 200
			});
			expect(
				controller
					.interact({ type: 'pointerup', pointerId: 3, x: 400, y: 300 })
					.effects.filter((effect) => effect.type === 'create-drawing')
			).toHaveLength(1);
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
			const controller = chart();
			controller.applyIndicatorSettings({
				...DEFAULT_APPLIED_INDICATOR_SETTINGS,
				rsi: { enabled: true, length: 14 }
			});
			controller.setActiveTool(type);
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
			expect(controller.getRenderState().draftDrawing).toBeNull();
			expect(controller.getActiveTool()).toBe(type);
		}
	);

	it('copies last-used styles into drafts and cancels them when the active tool changes', () => {
		const controller = chart();
		controller.setDefaultRectangleStyle({ ...DEFAULT_RECTANGLE_STYLE, borderColor: '#abcdef' });
		controller.setActiveTool('rectangle');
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
		controller.setDefaultRectangleStyle({ ...DEFAULT_RECTANGLE_STYLE, borderColor: '#123456' });
		expect(controller.getRenderState().draftDrawing?.style).toMatchObject({
			borderColor: '#abcdef'
		});
		controller.setActiveTool('fibonacci_retracement');
		expect(controller.getRenderState().draftDrawing).toBeNull();
		expect(
			controller.interact({ type: 'pointerup', pointerId: 1, x: 400, y: 300 }).effects
		).toEqual([{ type: 'release-pointer', pointerId: 1 }]);
	});

	it('reverts a Drawing move before pinch and keeps selection/settings/delete effects working', () => {
		const controller = chart();
		const drawing: RectangleDrawing = {
			id: 'rectangle',
			instrument: 'KRAKEN:BTC/USD',
			type: 'rectangle',
			points: [pointAt(controller, 300, 200), pointAt(controller, 500, 300)],
			style: { ...DEFAULT_RECTANGLE_STYLE },
			createdAt: 1,
			updatedAt: 1
		};
		controller.setDrawings([drawing]);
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
		expect(down.effects).toContainEqual({ type: 'select-drawing', drawingId: drawing.id });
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
		expect(controller.interact({ type: 'dblclick', x: 400, y: 250 }).effects).toContainEqual({
			type: 'open-settings',
			drawingId: drawing.id
		});
		expect(controller.interact({ type: 'keydown', key: 'Delete' }).effects).toEqual([
			{ type: 'prevent-default' },
			{ type: 'delete-drawing', drawingId: drawing.id },
			{ type: 'select-drawing', drawingId: null }
		]);
	});
	it('deletes a selected Drawing once and discards an active preview before release', () => {
		const controller = chart();
		const drawing: RectangleDrawing = {
			id: 'delete-me',
			instrument: 'KRAKEN:BTC/USD',
			type: 'rectangle',
			points: [pointAt(controller, 300, 200), pointAt(controller, 500, 300)],
			style: { ...DEFAULT_RECTANGLE_STYLE },
			createdAt: 1,
			updatedAt: 1
		};
		controller.setDrawings([drawing]);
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
			{ type: 'prevent-default' },
			{ type: 'delete-drawing', drawingId: drawing.id },
			{ type: 'select-drawing', drawingId: null }
		]);
		expect(controller.getSelectedDrawingId()).toBeNull();
		expect(controller.getRenderState().drawings[0].points).toEqual(drawing.points);
		expect(controller.interact({ type: 'keydown', key: 'Backspace' }).effects).toEqual([]);
		expect(
			controller.interact({ type: 'pointerup', pointerId: 1, x: 340, y: 270 }).effects
		).toEqual([{ type: 'release-pointer', pointerId: 1 }]);
	});

	it('delivers deletion effects before publishing deselection to synchronous subscribers', () => {
		const { controller } = drawingChart('rectangle');
		const notifications: string[] = [];
		controller.subscribe(() => {
			if (controller.getSelectedDrawingId() === null) notifications.push('deselected');
		});
		controller.interact({ type: 'keydown', key: 'Delete' }, (result) => {
			for (const effect of result.effects)
				if (effect.type === 'delete-drawing') {
					notifications.push('deleted');
					controller.setDrawings([]);
				}
		});
		expect(notifications).toEqual(['deleted', 'deselected']);
		expect(controller.getSelectedDrawingId()).toBeNull();
	});
	it('keeps RSI Pane navigation active when Escape only deselects a Drawing', () => {
		const controller = chart();
		controller.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			rsi: { enabled: true, length: 14 }
		});
		controller.setDrawings([
			{
				id: 'rectangle',
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [pointAt(controller, 300, 200), pointAt(controller, 500, 300)],
				style: { ...DEFAULT_RECTANGLE_STYLE },
				createdAt: 1,
				updatedAt: 1
			}
		]);
		controller.setSelectedDrawingId('rectangle');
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
		expect(controller.getSelectedDrawingId()).toBeNull();
		controller.interact({ type: 'pointermove', pointerId: 1, pointerType: 'mouse', x: 350, y });
		expect(controller.getRenderState().viewport.rightIndex).toBe(202);
	});
});

function drawingChart(type: Drawing['type']) {
	const controller = chart();
	const drawing = {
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
	controller.setDrawings([drawing]);
	controller.setSelectedDrawingId(drawing.id);
	return { controller, drawing };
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
				const { controller, drawing } = drawingChart(type);
				const down = manipulate(controller, kind);
				expect(down.cursor).toBe(
					kind === 'move' ? 'grabbing' : type === 'rectangle' ? 'nwse-resize' : 'move'
				);
				expect(controller.getRenderState().drawings[0].points).not.toEqual(drawing.points);
				const cancelled = controller.interact({ type: 'keydown', key: 'Escape' });
				expect(cancelled.cursor).toBe('move');
				expect(controller.getRenderState().drawings[0].points).toEqual(drawing.points);
				expect(controller.getSelectedDrawingId()).toBe(drawing.id);
				expect(
					controller.interact({ type: 'pointerup', pointerId: 1, x: 440, y: 270 }).effects
				).toEqual([{ type: 'release-pointer', pointerId: 1 }]);
			}
		);
		it.each(['move', 'resize'] as const)(
			'preserves %s previews across background updates and transfers identity for one commit',
			(kind) => {
				const { controller, drawing } = drawingChart(type);
				manipulate(controller, kind);
				const preview = controller.getRenderState().drawings[0].points;
				controller.setDrawings([{ ...drawing, updatedAt: 2 }]);
				expect(controller.getRenderState().drawings[0].points).toEqual(preview);
				controller.setDrawings([{ ...drawing, id: 'saved', updatedAt: 3 }], {
					temporaryId: drawing.id,
					savedId: 'saved'
				});
				expect(controller.getSelectedDrawingId()).toBe('saved');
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
				).toEqual([
					{ type: 'release-pointer', pointerId: 1 },
					{ type: 'update-drawing', drawingId: 'saved', points: committed }
				]);
				expect(
					controller.interact({ type: 'pointerup', pointerId: 1, x: 460, y: 280 }).effects
				).toEqual([{ type: 'release-pointer', pointerId: 1 }]);
			}
		);
		it.each(['move', 'resize'] as const)(
			'discards a removed Drawing during %s without stale cursor or commit',
			(kind) => {
				const { controller } = drawingChart(type);
				manipulate(controller, kind);
				controller.setDrawings([]);
				expect(controller.getSelectedDrawingId()).toBeNull();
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
			}
		);
		it.each(['pointercancel', 'pinch', 'detach'] as const)(
			'reverts anchors on %s and permits navigation without persisting',
			(cancel) => {
				const { controller, drawing } = drawingChart(type);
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
					expect(
						controller
							.interact({ type: 'pointerup', pointerId, x: 500, y: 200 })
							.effects.some((effect) => effect.type === 'update-drawing')
					).toBe(false);
			}
		);
	}
);

describe('Magnet Mode Drawing placement', () => {
	it.each(['high', 'low', 'open', 'close'] as const)(
		'previews and captures the exact Candle %s',
		(field) => {
			const controller = chart();
			controller.setMagnetMode({ enabled: true, strength: 'weak' });
			controller.setActiveTool('ray');
			const candle = controller.getRenderState().candles[190];
			const x = controller.indexToX(190);
			const y = controller.priceToY(candle[field]) + 3;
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
			const result = controller.interact({
				type: 'pointerup',
				pointerId: 1,
				x: controller.indexToX(191),
				y
			});
			expect(result.effects.find((effect) => effect.type === 'create-drawing')).toMatchObject({
				draft: { points: [{ time: candle.openTime, price: candle[field] }, expect.anything()] }
			});
			expect(controller.getRenderState().magnetTarget).toBeNull();
		}
	);
});
