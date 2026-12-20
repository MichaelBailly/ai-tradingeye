import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import { describe, expect, it } from 'vitest';
import { DEFAULT_RECTANGLE_STYLE, type Drawing } from '#lib/types/drawings.ts';
import { ChartController } from './controller';
import { hitTestDrawings, resolveDrawingGeometry } from './drawings';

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
});
